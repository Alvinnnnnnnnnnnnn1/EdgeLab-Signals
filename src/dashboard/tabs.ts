// Read models for the five dashboard tabs (Live, Shadow A, Shadow B, Other models, Status) and the
// read-only machine feed. Every handle is read-only; every query is bounded. Nothing here writes,
// acquires, sends or changes a stored record.
import { livePause } from '../strategy-lab/pause';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../core/config';
import { Store } from '../core/store';
import { readPerformance, groupResult, breakdowns, summarize, type PerformanceRow } from './performance';
import { modelName } from './model-identity';
import { localParts } from '../research/schedule';
import { stakeVsFlat, stakeReviews, drawdowns, type StakedResult } from '../alternate-policy/stake-review';
import { STAKE_POLICY } from '../alternate-policy/stake-policy';
import { ShadowJournal } from '../shadow-models/journal';
import { CURRENT_SHADOW_POLICY_HASH, shadowPolicyFor, account, localDay, type Strategy } from '../shadow-models/ledger';
import { VARIANT_POLICY, type VariantName } from '../alternate-policy/variants';
import { sameQuoteData, variantReview, comparisonMetrics, outcomeReader, type ComparisonPick } from './same-quote';
import { QUICK_E2_MODELS } from '../forecast-shadow/quick-e2';

export const MODEL_STACK = 'Projection-first count model with frozen M1 minutes; each edge pulled 80% towards the bookmaker\'s margin-free price (w = 0.2); standard lines only';
export const ROLLBACK_TRIGGER = { minimumGameDates: 10, maximumGapPoints: 10, minimumDecided: 50, appliesTo: 'flat results', rollbackTo: 'M2/2.2.1' } as const;
export const READ_LIMIT = 2000;

const dbPath = () => process.env.EDGELAB_DB ?? loadConfig().database;
const root = () => process.env.EDGELAB_PROJECT_ROOT ?? process.cwd();
export const forecastShadowPath = () => process.env.EDGELAB_FORECAST_SHADOW_JOURNAL ?? join(root(), '.local/forecast-shadow/journal.sqlite');
const shadowJournalPath = () => process.env.EDGELAB_RESEARCH_JOURNAL ?? process.env.EDGELAB_OPPORTUNITY_JOURNAL ?? null;
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const decided = (r: { result: string | null }) => r.result === 'won' || r.result === 'lost';

/** One read transaction on a read-only store, always rolled back. */
export function withStore<T>(read: (s: Store) => T): T {
  const path = dbPath(), s = existsSync(path) ? new Store(path, true) : new Store(':memory:');
  try { s.db.exec('BEGIN'); return read(s); } finally { if (s.db.isTransaction) s.db.exec('ROLLBACK'); s.close(); }
}

export const staked = (rows: readonly PerformanceRow[]): StakedResult[] => rows.map(r => ({ date: r.date, at: r.at, units: r.units ?? 0, stakeAUD: r.stakeAUD, decided: decided(r) }));

/** Rollback trigger on flat results: after 10 game dates, mean CLV below 0, or claimed minus realised above 10 points with at least 50 decided picks. */
export function rollbackStatus(rows: readonly PerformanceRow[]) {
  const done = rows.filter(decided), dates = new Set(done.map(r => r.date)).size, g = groupResult(rows);
  const gap = g.claimed !== null && g.realised !== null ? (g.claimed - g.realised) * 100 : null;
  const clvBreach = g.meanCLV !== null && g.meanCLV < 0, gapBreach = gap !== null && done.length >= ROLLBACK_TRIGGER.minimumDecided && gap > ROLLBACK_TRIGGER.maximumGapPoints;
  const state = dates < ROLLBACK_TRIGGER.minimumGameDates ? 'COLLECTING' : clvBreach || gapBreach ? 'TRIGGERED' : 'WITHIN_LIMITS';
  return { ...ROLLBACK_TRIGGER, gameDates: dates, decided: done.length, meanCLV: g.meanCLV, clvN: g.clvN, gapPoints: gap, clvBreach, gapBreach, state };
}

export interface LedgerQuery { from?: string; to?: string; version?: string; prop?: string; side?: string; book?: string; result?: string; limit?: number }
export function filterLedger(rows: readonly PerformanceRow[], q: LedgerQuery) {
  const limit = Math.max(1, Math.min(READ_LIMIT, Number(q.limit) || 500));
  return rows.filter(r => (!isDate(q.from) || r.date >= q.from!) && (!isDate(q.to) || r.date <= q.to!) && (!q.version || r.origin.strategy?.strategyVersion === q.version) && (!q.prop || r.quote.prop === q.prop) && (!q.side || r.quote.side === q.side) && (!q.book || r.quote.bookmaker === q.book) && (!q.result || (r.result ?? 'pending') === q.result))
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** Compact public shape of an issued pick (no forecast internals, no source receipts). */
export function pickRow(r: PerformanceRow) {
  return { id: r.id, issuedAt: r.at, date: r.date, version: r.origin.strategy?.strategyVersion ?? null, player: r.quote.player, fixture: `${r.quote.event.away} at ${r.quote.event.home}`, startsAt: r.quote.event.startsAt, prop: r.quote.prop, side: r.quote.side, line: r.quote.line, alternate: !!r.quote.marketKey, bookmaker: r.quote.bookmaker, odds: r.quote.decimalOdds, claimed: r.conditionalProbability, result: r.result, flatUnits: r.units, suggestedStakeAUD: r.stakeAUD, stakeProfitAUD: r.stakeProfitAUD, stakeNote: r.stakeReason, closingOdds: r.closing?.odds ?? null, clv: r.closing?.priceCLV ?? null };
}

export function performanceBlock(rows: readonly PerformanceRow[]) {
  const s = summarize([...rows]);
  return { ...groupResult(rows), stakeVsFlat: stakeVsFlat(staked(rows)), drawdowns: drawdowns(staked(rows)), calibration: s.calibration, breakdowns: breakdowns(rows), reviews: stakeReviews(staked(rows)) };
}

export function liveData(q: LedgerQuery = {}, at = new Date().toISOString()) {
  return withStore(s => {
    const active = s.get<any>('strategy:active') ?? null, perf = readPerformance(s, at, 'research');
    const live = perf.rows.filter(r => r.origin.strategy?.name === 'M2'), version = active?.strategyVersion ?? null;
    const current = live.filter(r => r.origin.strategy?.strategyVersion === version), today = localParts(at).date;
    return {
      at, live: active?.name === 'M2', strategy: active?.name ?? null, version, versionLabel: version ? modelName(version) : null, cohortId: active?.cohortId ?? null, activatedAt: active?.activatedAt ?? null,
      modelStack: MODEL_STACK, stakePolicy: STAKE_POLICY, today, todaysPicks: current.filter(r => r.date === today).sort((a, b) => b.at.localeCompare(a.at)),
      ledger: filterLedger(live, q), versions: [...new Set(live.map(r => r.origin.strategy?.strategyVersion).filter(Boolean))].sort().reverse() as string[],
      performance: performanceBlock(current), rollback: livePause() ? { ...rollbackStatus(current), state: 'SUSPENDED_WHILE_PAUSED' as const } : rollbackStatus(current), accountingWarnings: perf.accountingWarnings.length,
      sameQuote: sameQuoteData(at),
    };
  });
}

/** Live issued M2 picks of the active version as comparison picks (the comparator for the cohort reviews). */
export function liveComparisonPicks(rows: readonly PerformanceRow[]): ComparisonPick[] {
  return rows.map(r => ({ id: r.id, at: r.at, date: localDay(r.quote.event.startsAt), fixture: r.quote.event.id, odds: r.quote.decimalOdds, claimed: r.conditionalProbability ?? r.probability, result: (r.result as ComparisonPick['result']) ?? null, clv: r.closing?.priceCLV ?? null, stakeAUD: r.stakeAUD }));
}
/** One-line identity of a cohort's selection variant (policy 3), or null for earlier cohorts. */
export function variantLabel(c: any) {
  const name = c?.variant as VariantName | undefined; return name && VARIANT_POLICY.variants[name] ? { name, difference: VARIANT_POLICY.variants[name].difference } : null;
}

const units = (odds: number, result: string | undefined) => result === 'won' ? odds - 1 : result === 'lost' ? -1 : 0;
export function shadowCohortSummary(j: ShadowJournal, c: any) {
  const policy = shadowPolicyFor(c.policyHash), positions = j.positions(c.id), revisions = j.revisions(c.id), latest = new Map(revisions.map(r => [r.positionId, r]));
  const rows = positions.map(p => { const r = latest.get(p.id)?.result; return { ...p, result: r ?? null, flatUnits: r ? units(p.odds, r) : null, stakeAUD: p.stakeCents === null ? null : p.stakeCents / 100, stakeProfitAUD: r && p.stakeCents !== null ? Math.round(p.stakeCents * units(p.odds, r)) / 100 : null }; });
  const results: StakedResult[] = rows.map(r => ({ date: localDay(r.at), at: r.at, units: r.flatUnits ?? 0, stakeAUD: r.stakeAUD, decided: r.result === 'won' || r.result === 'lost' }));
  const closed = !!j.db.prepare("SELECT 1 FROM shadow_events WHERE cohort_id=? AND kind='COHORT_CLOSED' LIMIT 1").get(c.id);
  return { cohortId: c.id, strategy: c.strategy as Strategy, policy: policy.version, coreStrategy: policy.coreStrategy, variant: variantLabel(c), openedAt: c.at, closed, account: account(positions, revisions, policy), rows, results };
}

export function shadowData(strategy: Strategy, at = new Date().toISOString()) {
  const path = shadowJournalPath();
  if (!path || !existsSync(path)) return { at, strategy, available: false as const };
  const j = new ShadowJournal(path, () => {}, true);
  try {
    if (!j.db.prepare("SELECT name FROM sqlite_schema WHERE name='shadow_cohorts'").get()) return { at, strategy, available: false as const };
    const cohorts = j.db.prepare('SELECT body FROM shadow_cohorts WHERE strategy=? ORDER BY at').all(strategy).map(r => JSON.parse(String(r.body)));
    const open = cohorts.filter(c => c.policyHash === CURRENT_SHADOW_POLICY_HASH).at(-1) ?? null, today = localDay(at);
    if (!open) return { at, strategy, available: true as const, open: null, previous: cohorts.map(c => compactCohort(shadowCohortSummary(j, c))) };
    const x = shadowCohortSummary(j, open), policy = shadowPolicyFor(open.policyHash), review = cohortReview(x, at);
    return {
      at, strategy, available: true as const, schedule: strategy === 'A' ? 'Registers at the 9:00 and 10:00 Melbourne windows' : `Follows live M2 decisions, at most ${policy.dailyLimitB} per Melbourne day`,
      variant: x.variant, open: { cohortId: x.cohortId, openedAt: x.openedAt, coreStrategy: x.coreStrategy, variant: x.variant, review, account: { ...x.account, equity: x.account.equity.slice(-500) }, today: x.rows.filter(r => localDay(r.at) === today), ledger: [...x.rows].reverse().slice(0, 500), stakeVsFlat: stakeVsFlat(x.results), drawdowns: drawdowns(x.results), reviews: stakeReviews(x.results) },
      previous: cohorts.filter(c => c.id !== open.id).map(c => compactCohort(shadowCohortSummary(j, c))),
    };
  } finally { j.close(); }
}
/** The cohort's pre-registered variant review (50 and 100 decided picks) against live issued picks over the same period. */
function cohortReview(x: ReturnType<typeof shadowCohortSummary>, at: string) {
  if (!x.variant) return null;
  const signals = process.env.EDGELAB_DB, reader = signals && existsSync(signals) ? outcomeReader(signals, at) : null;
  try {
    const picks: ComparisonPick[] = x.rows.map(p => ({ id: p.id, at: p.at, date: localDay(p.startsAt), fixture: p.fixture, odds: p.odds, claimed: p.probability, result: p.result, clv: reader?.clv(p.quote as any) ?? null, stakeAUD: p.stakeAUD }));
    const live = withStore(s => liveComparisonPicks(readPerformance(s, at, 'research').rows.filter(r => r.origin.strategy?.strategyVersion === VARIANT_POLICY.baseStrategy && r.at >= x.openedAt)));
    return { variant: x.variant.name, metrics: comparisonMetrics(picks), live: comparisonMetrics(live), checkpoints: variantReview('cohort', picks, live) };
  } finally { reader?.close(); }
}
function compactCohort(x: ReturnType<typeof shadowCohortSummary>) {
  const a = x.account; return { cohortId: x.cohortId, strategy: x.strategy, policy: x.policy, coreStrategy: x.coreStrategy, variant: x.variant?.name ?? null, openedAt: x.openedAt, closed: x.closed, positions: a.total, won: a.won, lost: a.lost, pending: a.pending, paperBalanceAUD: a.balanceCents / 100, stakeROI: a.roi, flatUnits: a.flatUnits };
}

/** Forecast-shadow scoreboard: each model against M1 on identical graded targets, per prop. */
export function forecastScoreboard(path = forecastShadowPath()) {
  if (!existsSync(path)) return { available: false as const };
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200'); db.exec('BEGIN');
    const has = db.prepare("SELECT name FROM sqlite_schema WHERE name='shadow_grades'").get(); if (!has) return { available: false as const };
    const m1 = (db.prepare("SELECT model_id FROM shadow_registry WHERE json_extract(body,'$.role')='incumbent' LIMIT 1").get() as { model_id: string } | undefined)?.model_id ?? null;
    const registry = db.prepare('SELECT model_id, registered_at, body FROM shadow_registry ORDER BY registered_at, model_id LIMIT 50').all().map((r: any) => { const b = JSON.parse(String(r.body)); return { id: String(r.model_id), role: b.role, props: b.props, registeredAt: String(r.registered_at), freezeAt: b.freezeAt }; });
    const graded = `SELECT f.model_id m, f.event_id e, f.player_id p, f.prop prop, date(f.starts_at,'-12 hours') d, json_extract(g.body,'$.crps') crps, json_extract(g.body,'$.logScore') ls FROM shadow_grades g JOIN shadow_forecasts f ON f.id=g.forecast_id WHERE json_extract(g.body,'$.state')='GRADED' AND g.rowid=(SELECT max(x.rowid) FROM shadow_grades x WHERE x.forecast_id=g.forecast_id)`;
    const rows = m1 ? db.prepare(`WITH g AS (${graded}) SELECT a.m model, a.prop prop, count(*) n, count(DISTINCT a.d) dates, avg(a.crps) crps, avg(b.crps) m1Crps, avg(a.ls) logScore, avg(b.ls) m1LogScore FROM g a JOIN g b ON b.m=? AND b.e=a.e AND b.p=a.p AND b.prop=a.prop GROUP BY a.m, a.prop ORDER BY a.m, a.prop LIMIT 200`).all(m1) as any[] : [];
    const counts = db.prepare('SELECT model_id m, count(*) n FROM shadow_forecasts GROUP BY model_id LIMIT 50').all() as any[];
    const quick = QUICK_E2_MODELS.map(q => q.id), dates = quick.length ? (db.prepare(`WITH g AS (${graded}) SELECT count(DISTINCT d) n FROM g WHERE m IN (${quick.map(() => '?').join(',')})`).get(...quick) as { n: number }).n : 0;
    const heartbeat = db.prepare("SELECT value FROM shadow_meta WHERE key='heartbeat'").get() as { value: string } | undefined;
    return {
      available: true as const, incumbent: m1, registry, forecasts: Object.fromEntries(counts.map(c => [c.m, Number(c.n)])),
      scores: rows.map(r => ({ model: r.model, prop: r.prop, n: Number(r.n), dates: Number(r.dates), crps: r.crps, m1Crps: r.m1Crps, crpsVsM1Pct: r.m1Crps ? (r.crps / r.m1Crps - 1) * 100 : null, logScore: r.logScore, m1LogScore: r.m1LogScore })),
      quickE2: { untouchedDates: dates, checkpoints: [10, 20, 30, 40].map(n => ({ dates: n, reached: dates >= n })) },
      heartbeat: heartbeat ? JSON.parse(heartbeat.value) : null, bytes: statSync(path).size,
    };
  } finally { if (db.isTransaction) db.exec('ROLLBACK'); db.close(); }
}

export const RETIRED_VERSIONS = ['M2/2.2.1', 'M2/2.2.0', 'M2/2.1.0', 'M2/2.0.1', 'M2/2.0.0'] as const;
export function otherModelsData(at = new Date().toISOString()) {
  const history = withStore(s => {
    const rows = readPerformance(s, at, 'research').rows, active = s.get<any>('strategy:active')?.strategyVersion ?? null;
    // Live issuance is paused (owner decision 21 Dec 2026): the last live version is listed here with the retired ones, read-only.
    const strategies = [...(active && !(RETIRED_VERSIONS as readonly string[]).includes(active) ? [active] : []), ...RETIRED_VERSIONS].map(v => ({ version: v, label: modelName(v) + (v === active ? ' (live, paused)' : ''), ...groupResult(rows.filter(r => r.origin.strategy?.strategyVersion === v)) }));
    const earlier = rows.filter(r => r.origin.strategy?.name !== 'M2'), names = [...new Set(earlier.map(r => modelName(r.origin.version)))].sort();
    return { strategies, earlierModels: names.map(n => ({ model: n, ...groupResult(earlier.filter(r => modelName(r.origin.version) === n)) })) };
  });
  const path = shadowJournalPath(); let oldShadow: ReturnType<typeof compactCohort>[] = [];
  if (path && existsSync(path)) { const j = new ShadowJournal(path, () => {}, true); try { if (j.db.prepare("SELECT name FROM sqlite_schema WHERE name='shadow_cohorts'").get()) oldShadow = j.db.prepare('SELECT body FROM shadow_cohorts ORDER BY strategy, at').all().map(r => compactCohort(shadowCohortSummary(j, JSON.parse(String(r.body))))); } finally { j.close(); } }
  return { at, forecastShadow: forecastScoreboard(), oldShadow, ...history };
}

/** Aggregated unissued alternate-line observations for one slate date (alternates cannot qualify since v2.2.1).
 * One indexed, bounded query on the paper-study journal, cached in-process for 30 minutes per date. */
const alternateCache = new Map<string, { until: number; value: unknown }>();
export function alternatesData(q: { date?: string }, at = new Date().toISOString()) {
  const date = isDate(q.date) ? q.date! : new Date(Date.parse(at) - 36 * 3600000).toISOString().slice(0, 10), path = process.env.EDGELAB_V16_JOURNAL;
  const hit = alternateCache.get(date); if (hit && hit.until > Date.now()) return hit.value;
  if (!path || !existsSync(path)) return { date, available: false as const };
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200'); db.exec('BEGIN');
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='paper_quote_evaluations'").get()) return { date, available: false as const };
    const from = date + 'T12:00:00.000Z', to = new Date(Date.parse(from) + 86400000).toISOString();
    const groups = db.prepare(`SELECT json_extract(body,'$.prop') prop, json_extract(body,'$.quote.side') side, json_extract(body,'$.qualified') qualified, count(*) n, avg(json_extract(body,'$.estimatedEV')) meanEstimatedEV, avg(json_extract(body,'$.conservativeEV')) meanConservativeEV, avg(json_extract(body,'$.quote.decimalOdds')) meanOdds FROM paper_quote_evaluations WHERE json_extract(body,'$.event.startsAt') >= ? AND json_extract(body,'$.event.startsAt') < ? AND json_extract(body,'$.quote.marketKey') IS NOT NULL GROUP BY 1,2,3 ORDER BY 1,2,3 LIMIT 64`).all(from, to);
    const value = { date, available: true as const, scope: 'Unissued alternate-line assessments recorded by the paper study for games starting in this slate window; alternates are suspended from qualification since M2 v2.2.1', window: { from, to }, groups };
    alternateCache.set(date, { until: Date.now() + 30 * 60000, value }); if (alternateCache.size > 32) alternateCache.delete(alternateCache.keys().next().value!);
    return value;
  } finally { if (db.isTransaction) db.exec('ROLLBACK'); db.close(); }
}
