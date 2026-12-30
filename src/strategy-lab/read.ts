// Strategy Lab read model: picks, grades, paper balances, gate counts, storage and the pre-registered review.
// Read-only and bounded: short read transactions on the v16 journal and signals.sqlite, no Store (its constructor
// can migrate), nothing acquired, written or delivered.
import { existsSync } from 'node:fs';
import { DatabaseSync as CompactReader } from '../storage/database.mjs';
import { ms, type Quote } from '../core/domain';
import { labAssignStakes, LAB_STAKE_POLICY, LAB_STAKE_POLICY_HASH } from './stake';
import { outcomeReader, type ComparisonPick, type Result } from '../dashboard/same-quote';
import { paperAllocation } from '../shadow-models/allocation';
import { stakeProfitAUD } from '../alternate-policy/stake-policy';
import { LAB_STRATEGIES, LAB_POLICY_HASHES, LAB_POLICY_HASH, LAB_START, LAB_STARTING_BALANCE_AUD, LAB_STORAGE_ALERT_BYTES_PER_DAY, HOLM_FAMILY, OPUS_HOLM_FAMILY, LAB_RETIRED, labStrategy, type LabStrategy, type LabStrategyId } from './policy';
import { melbourneDay, coinDraw, mergeCounts, type GateCounts } from './writer';
import { labMulti, labSteadyMulti, OPUS_MULTI_POLICY, STEADY_MULTI_POLICY, STEADY4_MULTI_POLICY, type Multi } from './multi';
import { stakeVariants, LAB_STAKE_VARIANTS, LAB_STAKE_VARIANTS_HASH, type VariantPick } from './stake-variants';
import { cappedDaily, LAB_CAPPED, LAB_CAPPED_HASH } from './capped';
import { playerTeam } from '../delivery/alert';
import { bestPrice, closingFair, priceRowsReader, LAB_PRICE_EVIDENCE, LAB_PRICE_EVIDENCE_HASH } from './prices';
import { DatabaseSync as PlainReader } from 'node:sqlite';
import { labMetrics, labCheckpoints, promotionTest, reviewStatus, holm, PROMOTION_CHECKPOINT } from './review';

export const LAB_MAX_ROWS = 100_000;
export const LEDGER_LIMIT = 500;
const BATCH = 500, CACHE_MS = 10 * 60000, CUTOFF_MS = 15 * 60000, OUTCOME_MEMO_MS = 6 * 3600000;

interface Row { strategy: LabStrategyId; family: string; evaluationId: string; eventId: string; slate: string; atMs: number; startsMs: number; odds: number; side: 'over' | 'under'; shrunkEV: number | null; conservativeEV: number | null; claimed: number | null }
export interface LabProjection { mean: number; last10: { games: number; average: number } | null }
export interface LabPick extends ComparisonPick {
  strategy: LabStrategyId; evaluationId: string; slate: string; startsAt: string; side: 'over' | 'under'; shrunkEV: number | null; conservativeEV: number | null;
  player: string; prop: string; line: number; bookmaker: string; market: string; settledAt: string | null; units: number | null; stakeProfitAUD: number | null;
  /** Amendment 14: the Aggressive earned stake under the A$500 daily limit (null when skipped or not yet sized), and the value rank within its check. */
  aggressiveAUD?: number | null; aggressiveSkipped?: boolean; valueRank?: number; valueRankOf?: number;
  /** For the bet alert: the fixture's teams, the player's team and the frozen projection (null when unknown). */
  away?: string; home?: string; team?: string | null; projection?: LabProjection | null;
  /** Legacy A and B only: the original bounded paper allocation on the strategy's own balance (cents). */
  allocationStakeCents?: number;
  /** Amendment 7 price evidence (null when the prices are not stored): the best price at the moment taken, flat units at it,
   * the closing fair probability and the EV at the closing market price. */
  bestOdds?: number | null; bestBook?: string | null; bestUnits?: number | null; closeFair?: number | null; marketCLV?: number | null;
}
const toRow = (r: any): Row => ({ strategy: r.strategy, family: String(r.family_key), evaluationId: String(r.evaluation_id), eventId: String(r.event_id), slate: String(r.slate), atMs: Number(r.at_ms), startsMs: Number(r.starts_ms), odds: Number(r.odds), side: r.side, shrunkEV: r.shrunk_ev ?? null, conservativeEV: r.conservative_ev ?? null, claimed: r.claimed ?? null });

/** Reads the lab tables of the v16 journal: picks with game starts in [from, to), every gate-count aggregate, and the quotes they reference. */
function readJournal(journal: string, fromMs: number, toMs: number) {
  const db = new CompactReader(journal, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200');
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='lab_picks'").get()) return null;
    db.exec('BEGIN');
    let rows: Row[], counts: { slate: string; strategy: LabStrategyId; body: GateCounts; bytes: number }[];
    try {
      rows = db.prepare(`SELECT * FROM lab_picks WHERE starts_ms>=? AND starts_ms<? ORDER BY at_ms,strategy,family_key LIMIT ${LAB_MAX_ROWS + 1}`).all(fromMs, toMs).map(toRow);
      counts = db.prepare('SELECT slate,strategy,body,length(body)+length(slate)+length(strategy)+24 bytes FROM lab_gate_counts ORDER BY slate,strategy').all().map((r: any) => ({ slate: String(r.slate), strategy: r.strategy, body: JSON.parse(String(r.body)) as GateCounts, bytes: Number(r.bytes) }));
    } finally { db.exec('COMMIT'); }
    if (rows.length > LAB_MAX_ROWS) throw Error('LAB_ROW_CEILING');
    const quotes = new Map<string, Quote>(), projections = new Map<string, LabProjection>(), body = db.prepare('SELECT edgelab_expand(body) b FROM paper_quote_evaluations WHERE id=?'), ids = [...new Set(rows.map(r => r.evaluationId))];
    for (let i = 0; i < ids.length; i += BATCH) {
      db.exec('BEGIN');
      try { for (const id of ids.slice(i, i + BATCH)) { const b = body.get(id) as { b: string } | undefined; if (b) { const e = JSON.parse(b.b), p = e.projection; quotes.set(id, e.quote as Quote); if (p && Number.isFinite(p.projection?.mean)) projections.set(id, { mean: p.projection.mean, last10: p.last10 && Number.isInteger(p.last10.games) && Number.isFinite(p.last10.average) ? { games: p.last10.games, average: p.last10.average } : null }); } } } finally { db.exec('COMMIT'); }
    }
    return { rows, counts, quotes, projections };
  } finally { db.close(); }
}

/** The slate's cut-off for Best 3: its earliest evaluated tip minus 15 minutes. */
const slateCutoff = (counts: Map<string, GateCounts>, slate: string, rows: readonly Row[]) => {
  const first = counts.get(slate)?.firstStartMs ?? Math.min(...rows.filter(r => r.slate === slate).map(r => r.startsMs));
  return Number.isFinite(first) ? first - CUTOFF_MS : null;
};
/** Applies each strategy's selection rule to the stored first-qualifying rows. */
export function selectPicks(rows: readonly Row[], slateCounts: Map<string, GateCounts>, atMs: number) {
  const by = new Map<LabStrategyId, Row[]>();
  for (const r of rows) (by.get(r.strategy) ?? by.set(r.strategy, []).get(r.strategy)!).push(r);
  const out = new Map<LabStrategyId, Row[]>();
  for (const s of LAB_STRATEGIES) {
    let picks = [...(by.get(s.topNFrom ?? s.id) ?? [])].sort((a, b) => a.atMs - b.atMs || a.family.localeCompare(b.family));
    if (s.dailyCap !== null) { const n = new Map<string, number>(); picks = picks.filter(r => { const d = melbourneDay(r.atMs), k = (n.get(d) ?? 0) + 1; n.set(d, k); return k <= s.dailyCap!; }); }
    if (s.topN !== null) {
      const slates = [...new Set(picks.map(r => r.slate))], kept: Row[] = [];
      for (const slate of slates) {
        const cutoff = slateCutoff(slateCounts, slate, rows); if (cutoff === null || atMs < cutoff) continue;
        kept.push(...picks.filter(r => r.slate === slate && r.atMs <= cutoff).sort((a, b) => (b.shrunkEV ?? -Infinity) - (a.shrunkEV ?? -Infinity) || a.atMs - b.atMs || a.family.localeCompare(b.family)).slice(0, s.topN));
      }
      picks = kept.sort((a, b) => a.atMs - b.atMs);
    }
    if (s.perSlate !== null) {
      const slates = [...new Set(picks.map(r => r.slate))], kept: Row[] = [];
      for (const slate of slates) kept.push(...picks.filter(r => r.slate === slate).sort((a, b) => coinDraw(slate, a.family).rank - coinDraw(slate, b.family).rank).slice(0, s.perSlate));
      picks = kept.sort((a, b) => a.atMs - b.atMs);
    }
    out.set(s.id, picks);
  }
  return out;
}

const memo = new Map<string, { until: number; result: Result | null; settledAt: string | null; clv: number | null }>();
const priceMemo = new Map<string, { best: { odds: number; book: string } | null; close: number | null; final: boolean }>();
const flatUnits = (odds: number, r: Result | null) => r === 'won' ? odds - 1 : r === 'lost' ? -1 : r ? 0 : null;
const SETTLE_FALLBACK_MS = 3 * 3600000;

/** Original bounded-paper-allocation/1 on the strategy's own balance: stakes reserve at registration and settle at the final. */
export function legacyAllocation(picks: readonly LabPick[]) {
  type Ev = { t: number; kind: 0 | 1; p: LabPick };
  const events: Ev[] = [];
  for (const p of picks) { events.push({ t: ms(p.at), kind: 0, p }); if (p.result) events.push({ t: ms(p.settledAt ?? new Date(ms(p.startsAt) + SETTLE_FALLBACK_MS).toISOString()), kind: 1, p }); }
  events.sort((a, b) => a.t - b.t || b.kind - a.kind || a.p.id.localeCompare(b.p.id));
  let balance = LAB_STARTING_BALANCE_AUD * 100, reserved = 0; const stake = new Map<string, number>(), equity: { at: string; balanceAUD: number }[] = [];
  for (const e of events) {
    if (e.kind === 0) {
      const a = paperAllocation(balance, Math.max(0, balance - reserved), Math.max(1.75, e.p.odds), Math.max(0, e.p.conservativeEV ?? 0));
      stake.set(e.p.id, a.stakeCents); reserved += a.stakeCents;
    } else {
      const s = stake.get(e.p.id) ?? 0; reserved -= s; balance += Math.round(s * (flatUnits(e.p.odds, e.p.result) ?? 0));
      equity.push({ at: new Date(e.t).toISOString(), balanceAUD: balance / 100 });
    }
  }
  return { stakes: stake, balanceAUD: balance / 100, reservedAUD: reserved / 100, equity };
}

/** Equity of the suggested-stake paper balance: A$5,000 plus settled stake P/L, in settlement order. */
function stakeEquity(picks: readonly LabPick[]) {
  let balance = LAB_STARTING_BALANCE_AUD; const equity: { at: string; balanceAUD: number }[] = [];
  for (const p of picks.filter(p => p.result).sort((a, b) => (a.settledAt ?? a.startsAt).localeCompare(b.settledAt ?? b.startsAt))) { balance += p.stakeProfitAUD ?? 0; equity.push({ at: p.settledAt ?? p.startsAt, balanceAUD: Math.round(balance * 100) / 100 }); }
  return { balanceAUD: Math.round(balance * 100) / 100, equity };
}
const thin = <T,>(x: T[], n = 400) => x.length <= n ? x : x.filter((_, i) => i % Math.ceil(x.length / n) === 0 || i === x.length - 1);

/** Uncached computation of the whole lab. */
export function computeLab(at = new Date().toISOString(), since = LAB_START) {
  const journal = process.env.EDGELAB_V16_JOURNAL, signals = process.env.EDGELAB_DB;
  const base = { at, version: 'strategy-lab/1', policyHash: LAB_POLICY_HASH, stakePolicy: LAB_STAKE_POLICY.version, stakePolicyHash: LAB_STAKE_POLICY_HASH, since, paused: true as const };
  if (!journal || !existsSync(journal)) return { ...base, available: false as const };
  const data = readJournal(journal, ms(since), ms(at) + 2 * 86400000);
  if (!data) return { ...base, available: false as const };
  const slateCounts = new Map<string, GateCounts>(), perStrategy = new Map<LabStrategyId, Map<string, GateCounts>>(), storage = new Map<string, number>();
  for (const c of data.counts) {
    slateCounts.set(c.slate, slateCounts.has(c.slate) ? mergeCounts(slateCounts.get(c.slate)!, { ...c.body, evaluations: 0, passes: 0, newPicks: 0, gates: {}, nearMiss: {}, bytes: 0 }) : { ...c.body });
    (perStrategy.get(c.strategy) ?? perStrategy.set(c.strategy, new Map()).get(c.strategy)!).set(c.slate, c.body);
    storage.set(c.slate, (storage.get(c.slate) ?? 0) + c.body.bytes + c.bytes);
  }
  const slates = [...new Set(data.counts.map(c => c.slate))].sort(), atMs = ms(at), selected = selectPicks(data.rows, slateCounts, atMs);
  const reader = signals && existsSync(signals) ? outcomeReader(signals, at) : null, today = melbourneDay(at);
  const priceDb = signals && existsSync(signals) ? new PlainReader(signals, { readOnly: true }) : null; priceDb?.exec('PRAGMA busy_timeout=200');
  const priceRows = priceDb ? priceRowsReader(priceDb as any) : null;
  try {
    const outcome = (r: Row, q: Quote) => {
      const hit = memo.get(r.evaluationId); if (hit && hit.until > Date.now()) return hit;
      const f = reader?.final(r.evaluationId, new Date(r.atMs).toISOString(), q) ?? null, value = { until: Date.now() + OUTCOME_MEMO_MS, result: f?.result ?? null, settledAt: f?.observedAt ?? null, clv: reader?.clv(q) ?? null };
      if (value.result && value.clv !== null) memo.set(r.evaluationId, value);
      return value;
    };
    // Amendment 7: best price at the moment taken and the closing fair price, memoised once the game has started.
    const prices = (r: Row, q: Quote) => {
      const hit = priceMemo.get(r.evaluationId); if (hit?.final) return hit;
      let value: { best: { odds: number; book: string } | null; close: number | null; final: boolean } = { best: null, close: null, final: false };
      try { const rows = priceRows?.(q) ?? []; if (rows.length) { const b = bestPrice(rows, q, new Date(r.atMs).toISOString()); value = { best: { odds: b.odds, book: b.book }, close: atMs >= r.startsMs ? closingFair(rows, q)?.fair ?? null : null, final: atMs >= r.startsMs }; } } catch { /* prices unavailable: stays null */ }
      if (value.final) { if (priceMemo.size > 50000) priceMemo.clear(); priceMemo.set(r.evaluationId, value); }
      return value;
    };
    const picks = new Map<LabStrategyId, LabPick[]>();
    for (const s of LAB_STRATEGIES) {
      const list: LabPick[] = [];
      for (const r of selected.get(s.id) ?? []) {
        const q = data.quotes.get(r.evaluationId); if (!q) continue;
        const o = outcome(r, q), at = new Date(r.atMs).toISOString(), pe = prices(r, q), bestOdds = pe.best && pe.best.odds > r.odds ? pe.best.odds : r.odds;
        list.push({ id: r.evaluationId, strategy: s.id, evaluationId: r.evaluationId, at, date: r.slate, slate: r.slate, fixture: r.eventId, startsAt: new Date(r.startsMs).toISOString(), odds: r.odds, side: r.side, claimed: r.claimed, shrunkEV: r.shrunkEV, conservativeEV: r.conservativeEV, result: o.result, clv: o.clv, settledAt: o.settledAt, units: flatUnits(r.odds, o.result), stakeAUD: null, stakeProfitAUD: null, player: q.player, prop: q.prop, line: q.line, bookmaker: q.bookmaker, market: q.marketKey ?? 'player_' + q.prop, away: q.event.away, home: q.event.home, team: playerTeam(q), projection: data.projections.get(r.evaluationId) ?? null,
          bestOdds: pe.best ? bestOdds : null, bestBook: pe.best ? (bestOdds > r.odds ? pe.best.book : q.bookmaker) : null, bestUnits: pe.best ? flatUnits(bestOdds, o.result) : null, closeFair: pe.close, marketCLV: pe.close === null ? null : r.odds * pe.close - 1 });
      }
      const staked = labAssignStakes(list);
      picks.set(s.id, staked.map(p => ({ ...p, stakeProfitAUD: stakeProfitAUD(p.stakeAUD, p.units) })));
    }
    // Amendment 14: every strategy under the Aggressive earned stake with the A$500 daily limit; each pick carries its stake and value rank.
    const aggressive = new Map(LAB_STRATEGIES.map(s => { const r = cappedDaily(s.id, s.name, picks.get(s.id) ?? []); picks.set(s.id, (picks.get(s.id) ?? []).map(p => { const c = r.picks[p.id]; return c ? { ...p, aggressiveAUD: c.stakeAUD, aggressiveSkipped: c.skipped, valueRank: c.rank, valueRankOf: c.of } : p; })); return [s.id, r] as const; }));
    // Holm family: each non-control strategy's CLV p-value over all its graded picks (at its 250 checkpoint once reached).
    const strict = picks.get('strict') ?? [], control = picks.get('coin-flip') ?? [];
    const reviews = new Map(LAB_STRATEGIES.map(s => [s.id, labCheckpoints(picks.get(s.id) ?? [], strict, control)]));
    const pOf = (id: LabStrategyId) => { const cps = reviews.get(id)!, at250 = cps.find(c => c.n === PROMOTION_CHECKPOINT && c.reached); return [id, at250 && at250.reached ? at250.metrics.clvTest.p : labMetrics(picks.get(id) ?? []).clvTest.p] as const; };
    // Amendment 6: the Opus challengers are adjusted within their own family.
    const adjusted = { ...holm(Object.fromEntries(HOLM_FAMILY.map(pOf))), ...holm(Object.fromEntries(OPUS_HOLM_FAMILY.map(pOf))) };
    const strategies = LAB_STRATEGIES.map(s => {
      const list = picks.get(s.id) ?? [], m = labMetrics(list, slates.length), cps = reviews.get(s.id)!, at250 = cps.find(c => c.n === PROMOTION_CHECKPOINT)!;
      const promotion = s.control || LAB_RETIRED[s.id] ? null : promotionTest(at250, adjusted[s.id] ?? null), legacy = s.sizing === 'bounded-paper-allocation/1' ? legacyAllocation(list) : null, eq = stakeEquity(list);
      const gates = mergeAll([...(perStrategy.get(s.topNFrom ?? s.id)?.values() ?? [])]);
      return {
        id: s.id, n: s.n, name: s.name, rule: s.rule, tests: s.tests, formerly: s.formerly, control: s.control, group: s.group ?? 'current', mirrors: s.mirrors ?? null, retired: LAB_RETIRED[s.id] ?? null, policyHash: LAB_POLICY_HASHES[s.id], sizing: s.sizing,
        picks: list.length, today: list.filter(p => p.slate === today).length, picksPerSlate: slates.length ? list.length / slates.length : null,
        record: { won: m.won, lost: m.lost, push: m.pushes, void: m.voids, pending: m.pending }, claimedPct: m.claimedPct, realisedPct: m.realisedPct, claimedMinusRealisedPts: m.claimedMinusRealisedPts,
        flatUnits: m.flatUnits, flatROI: m.flatROI, flatCI95: m.flatCI95, stakeProfitAUD: m.stakeProfitAUD, stakeROI: m.stakeROI,
        paperBalanceAUD: legacy ? legacy.balanceAUD : eq.balanceAUD, paperBalanceBasis: legacy ? 'original bounded-paper-allocation/1 on its own balance' : 'A$5,000 plus suggested-stake P/L ($10–$150 per pick, no game or day limit)',
        suggestedStakeBalanceAUD: eq.balanceAUD, meanCLV: m.meanCLV, clvN: m.clvN, clvCI95: m.clvCI95, clvP: m.clvTest.p, holmAdjustedP: s.control ? null : adjusted[s.id] ?? null, maxDrawdown: m.maxDrawdown,
        status: s.control ? (cps.some(c => c.reached) ? `${Math.max(...cps.filter(c => c.reached).map(c => c.n))} reached` : 'collecting') : reviewStatus(cps, promotion),
        checkpoints: cps, promotion, equity: thin(legacy ? legacy.equity : eq.equity), gateCounts: gates,
        priceEvidence: priceEvidence(list), daily: dailyPerformance(list), stakeVariants: stakeVariants(list), aggressive: cappedSummary(aggressive.get(s.id)!),
      };
    });
    // 3-leg multi (amendment 3): derived from Legacy A and B legs and their grades.
    const multi = withAggressive(labMulti([...(picks.get('legacy-a') ?? []), ...(picks.get('legacy-a-v2') ?? []), ...(picks.get('legacy-b') ?? [])], slates));
    // Amendment 6: the Opus tab's own multi, from the Opus challengers' legs.
    const opusMulti = withAggressive(labMulti(OPUS_MULTI_POLICY.legsFrom.flatMap(id => picks.get(id) ?? []), slates, OPUS_MULTI_POLICY));
    // Amendment 9: the Steady parlays (3 and 4 legs), from the Steady parlay legs, locked at 09:20 Melbourne.
    const steadyMulti = withAggressive(labSteadyMulti(picks.get('steady-leg') ?? [], slates, STEADY_MULTI_POLICY, at)), steady4Multi = withAggressive(labSteadyMulti(picks.get('steady-leg') ?? [], slates, STEADY4_MULTI_POLICY, at));
    // Amendment 11: Agreement and Opus · Agreement under the earned stake rule with an A$500 daily limit.
    const capped = LAB_CAPPED.lines.map(l => { const seen = new Set<string>(), list = l.from.flatMap(id => picks.get(id) ?? []).sort((a, b) => a.at.localeCompare(b.at)).filter(p => { if (seen.has(p.evaluationId)) return false; seen.add(p.evaluationId); return true; }); return cappedSummary(cappedDaily(l.id, l.name, list, l.from)); });
    const days = [...storage.entries()].sort().map(([slate, bytes]) => ({ slate, bytes }));
    return {
      ...base, available: true as const, slatesObserved: slates.length, slates, strategies,
      storage: { perSlate: days, alertBytesPerDay: LAB_STORAGE_ALERT_BYTES_PER_DAY, alert: days.some(d => d.bytes > LAB_STORAGE_ALERT_BYTES_PER_DAY), latestBytes: days.at(-1)?.bytes ?? null, basis: 'estimated stored bytes of pick rows (text lengths, 8 per number, record and index overhead) plus the gate-count aggregate rows' },
      multi,
      opusMulti,
      steadyMulti,
      steady4Multi,
      capped, cappedPolicy: { version: LAB_CAPPED.version, hash: LAB_CAPPED_HASH, dailyLimitAUD: LAB_CAPPED.dailyLimitAUD },
      priceEvidencePolicy: { version: LAB_PRICE_EVIDENCE.version, hash: LAB_PRICE_EVIDENCE_HASH },
      stakeVariantsPolicy: { version: LAB_STAKE_VARIANTS.version, hash: LAB_STAKE_VARIANTS_HASH },
      picksByStrategy: picks,
    };
  } finally { reader?.close(); priceDb?.close(); }
}
/** A capped result without its per-pick map, days newest first (at most 60). */
const cappedSummary = (r: ReturnType<typeof cappedDaily>) => { const { picks: _p, ...rest } = r; return { ...rest, days: rest.days.slice(0, 60) }; };
const MULTI_RESULT: Record<string, string | null> = { won: 'won', lost: 'lost', void: 'void', pending: null, unverified: null };
/** Amendment 14: a parlay model under the Aggressive earned stake with the A$500 daily limit; each multi carries its stake. */
function withAggressive<M extends { policy: { name: string; version: string }; days: { slate: string; multi: Multi | null }[] }>(m: M) {
  const list = m.days.flatMap((d, i) => d.multi ? [{ key: `${d.slate}#${i}`, m: d.multi }] : []);
  const vp: VariantPick[] = list.map(({ key, m: x }) => ({ id: key, at: x.placedAt, slate: x.slate, startsAt: x.legs.map(l => l.startsAt).sort()[0] ?? x.placedAt, odds: x.odds, conservativeEV: x.claimed === null ? null : x.claimed * x.odds - 1, units: MULTI_RESULT[x.result] ? x.units : null, result: MULTI_RESULT[x.result], settledAt: x.settledAt, stakeAUD: x.stakeAUD }));
  const r = cappedDaily(m.policy.version, m.policy.name, vp);
  const days = m.days.map((d, i) => d.multi ? { ...d, multi: { ...d.multi, aggressiveAUD: r.picks[`${d.slate}#${i}`]?.stakeAUD ?? null, aggressiveSkipped: r.picks[`${d.slate}#${i}`]?.skipped ?? false } } : d);
  return { ...m, days, aggressive: cappedSummary(r) };
}
function mergeAll(xs: GateCounts[]) { return xs.reduce((a, b) => mergeCounts(a, b), { evaluations: 0, passes: 0, newPicks: 0, gates: {}, nearMiss: {}, bytes: 0, firstStartMs: null, lastAt: null } as GateCounts); }

const cache = new Map<string, { until: number; value: ReturnType<typeof computeLab> }>();
/** The lab, cached for 10 minutes per process. */
export function labData(at = new Date().toISOString()) {
  const hit = cache.get('lab'); if (hit && hit.until > Date.now()) return hit.value;
  const value = computeLab(at); cache.set('lab', { until: Date.now() + CACHE_MS, value }); return value;
}

/** Per-slate gate counts of every strategy (diagnostics). Read-only, one small query. */
export function labGateCounts(slate: string) {
  const journal = process.env.EDGELAB_V16_JOURNAL; if (!journal || !existsSync(journal)) return null;
  const db = new CompactReader(journal, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200'); if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='lab_gate_counts'").get()) return null;
    const rows = db.prepare('SELECT strategy,body FROM lab_gate_counts WHERE slate=?').all(slate) as { strategy: string; body: string }[], by = new Map(rows.map(r => [r.strategy, JSON.parse(r.body) as GateCounts]));
    return LAB_STRATEGIES.map(s => { const c = by.get(s.topNFrom ?? s.id); return { id: s.id, name: s.name, basedOn: s.topNFrom, evaluations: c?.evaluations ?? 0, passes: c?.passes ?? 0, newPicks: c?.newPicks ?? 0, gates: c?.gates ?? {}, nearMisses: c?.nearMiss ?? {} }; });
  } finally { db.close(); }
}

/** One strategy's ledger between Melbourne dates (inclusive), newest first, at most 500 picks. */
export function labLedger(id: string, from: string, to: string, at = new Date().toISOString()) {
  const s: LabStrategy | null = labStrategy(id); if (!s) return null;
  const d = labData(at); if (!d.available) return { strategy: id, available: false as const };
  const list = (d.picksByStrategy.get(s.id) ?? []).filter(p => p.slate >= from && p.slate <= to).sort((a, b) => b.at.localeCompare(a.at));
  const row = d.strategies.find(x => x.id === s.id)!;
  return { strategy: s.id, name: s.name, rule: s.rule, policyHash: LAB_POLICY_HASHES[s.id], from, to, count: list.length, limit: LEDGER_LIMIT, picks: list.slice(0, LEDGER_LIMIT).map(ledgerRow), equity: row.equity, gateCounts: row.gateCounts, checkpoints: row.checkpoints, promotion: row.promotion };
}
export const ledgerRow = (p: LabPick) => ({ aggressiveAUD: p.aggressiveAUD ?? null, aggressiveSkipped: p.aggressiveSkipped ?? false, valueRank: p.valueRank ?? null, valueRankOf: p.valueRankOf ?? null, bestOdds: p.bestOdds ?? null, bestBook: p.bestBook ?? null, bestUnits: p.bestUnits ?? null, closeFair: p.closeFair ?? null, marketCLV: p.marketCLV ?? null, id: p.id, at: p.at, slate: p.slate, startsAt: p.startsAt, player: p.player, prop: p.prop, market: p.market, side: p.side, line: p.line, bookmaker: p.bookmaker, odds: p.odds, claimed: p.claimed, shrunkEV: p.shrunkEV, conservativeEV: p.conservativeEV, result: p.result, flatUnits: p.units, clv: p.clv, suggestedStakeAUD: p.stakeAUD, stakeProfitAUD: p.stakeProfitAUD });

/** Amendment 7: each strategy's results at the best price on offer when taken, and against the closing market price. */
export function priceEvidence(list: readonly LabPick[]) {
  const priced = list.filter(p => p.bestOdds != null), decided = priced.filter(p => p.bestUnits != null), closed = list.filter(p => p.marketCLV != null);
  const mean = (x: number[]) => x.length ? x.reduce((a, b) => a + b, 0) / x.length : null;
  return {
    pricedPicks: priced.length, improvedPicks: priced.filter(p => p.bestOdds! > p.odds + 1e-9).length,
    meanPriceGain: mean(priced.map(p => p.bestOdds! / p.odds - 1)),
    takenUnits: decided.reduce((n, p) => n + (p.units ?? 0), 0), bestUnits: decided.reduce((n, p) => n + (p.bestUnits ?? 0), 0), decided: decided.length,
    marketCLV: mean(closed.map(p => p.marketCLV!)), marketCLVN: closed.length, beatClosePct: closed.length ? closed.filter(p => p.marketCLV! > 0).length / closed.length * 100 : null,
  };
}

/** Daily performance per strategy (Melbourne slate): picks, record, flat units at the taken and best price, and stake P/L. */
export function dailyPerformance(list: readonly LabPick[]) {
  const by = new Map<string, LabPick[]>();
  for (const p of list) (by.get(p.slate) ?? by.set(p.slate, []).get(p.slate)!).push(p);
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([slate, ps]) => ({
    slate, picks: ps.length, won: ps.filter(p => p.result === 'won').length, lost: ps.filter(p => p.result === 'lost').length, pending: ps.filter(p => p.result === null).length,
    units: Math.round(ps.reduce((n, p) => n + (p.units ?? 0), 0) * 100) / 100, bestUnits: ps.some(p => p.bestUnits != null) ? Math.round(ps.reduce((n, p) => n + (p.bestUnits ?? p.units ?? 0), 0) * 100) / 100 : null,
    stakeProfitAUD: Math.round(ps.reduce((n, p) => n + (p.stakeProfitAUD ?? 0), 0) * 100) / 100,
  }));
}

/** Grade bets on the same player and game at another line, side or price (the owner's placed bets on the Live tab):
 * the evaluation's own frozen quote with only those three changed, graded on the same official final. Read-only. */
export function gradeAtLine(items: readonly { key: string; evaluationId: string; issuedAt: string; side: 'over' | 'under'; line: number; odds: number }[], at = new Date().toISOString()) {
  const out = new Map<string, { result: Result | null; settledAt: string | null; units: number | null }>();
  const journal = process.env.EDGELAB_V16_JOURNAL, signals = process.env.EDGELAB_DB;
  if (!items.length || !journal || !signals || !existsSync(journal) || !existsSync(signals)) return out;
  const db = new CompactReader(journal, { readOnly: true }), reader = outcomeReader(signals, at);
  try {
    db.exec('PRAGMA busy_timeout=200'); const body = db.prepare('SELECT edgelab_expand(body) b FROM paper_quote_evaluations WHERE id=?');
    for (const x of items) {
      const b = body.get(x.evaluationId) as { b: string } | undefined; if (!b) { out.set(x.key, { result: null, settledAt: null, units: null }); continue; }
      const q = { ...(JSON.parse(b.b).quote as Quote), side: x.side, line: x.line, decimalOdds: x.odds } as Quote, f = reader.final(x.evaluationId, x.issuedAt, q);
      out.set(x.key, { result: f?.result ?? null, settledAt: f?.observedAt ?? null, units: !f ? null : f.result === 'won' ? x.odds - 1 : f.result === 'lost' ? -1 : 0 });
    }
  } finally { db.close(); reader.close(); }
  return out;
}
