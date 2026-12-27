import { overdueFinalsSnapshot } from '../research/reliability/stale-history';
// Read-only machine feed (owner decision 20 Dec 2026). GET only; read-only handles; bounded queries
// (date range plus limit); 1 MB response cap; compact shapes with no player identifiers beyond names,
// no source receipts, no file paths and no credentials.
import { gzipSync } from 'node:zlib';
import { sameQuoteData } from './same-quote';
import { liveData, shadowData, otherModelsData, forecastScoreboard, alternatesData, pickRow, READ_LIMIT } from './tabs';
import type { Strategy } from '../shadow-models/ledger';
import { diagnosticsData } from './diagnostics';
import { labData, labLedger } from '../strategy-lab/read';
import { labStrategy, LAB_IDS } from '../strategy-lab/policy';
import { livePause, LIVE_PAUSE_DECISION } from '../strategy-lab/pause';

export const READER_VERSION = 'edgelab-reader/1';
export const RESPONSE_CAP_BYTES = 1024 * 1024;
export const MAX_RANGE_DAYS = 62;
const DAY = 86400000;

/** Inclusive date range: defaults to the last 14 days; at most 62 days. */
export function readerRange(params: URLSearchParams, at = new Date().toISOString()) {
  const ok = (v: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z'));
  const to = ok(params.get('to')) ? params.get('to')! : at.slice(0, 10), from = ok(params.get('from')) ? params.get('from')! : new Date(Date.parse(to + 'T00:00:00Z') - 13 * DAY).toISOString().slice(0, 10);
  if (from > to) throw new ReaderError(400, 'FROM_AFTER_TO');
  if ((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY + 1 > MAX_RANGE_DAYS) throw new ReaderError(400, 'RANGE_OVER_62_DAYS');
  return { from, to };
}
export class ReaderError extends Error { constructor(readonly status: number, message: string) { super(message); } }

export function readerJSON(request: Request, build: (params: URLSearchParams) => unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' };
  if (request.method !== 'GET') return new Response(JSON.stringify({ error: 'GET_ONLY' }), { status: 405, headers: { ...headers, Allow: 'GET' } });
  let body: string;
  try { body = JSON.stringify({ version: READER_VERSION, at: new Date().toISOString(), data: build(new URL(request.url).searchParams) }); }
  catch (e) { const status = e instanceof ReaderError ? e.status : 500; return new Response(JSON.stringify({ error: e instanceof ReaderError ? e.message : 'READ_FAILED' }), { status, headers }); }
  if (Buffer.byteLength(body) > RESPONSE_CAP_BYTES) return new Response(JSON.stringify({ error: 'RESPONSE_OVER_1MB', hint: 'narrow the date range' }), { status: 413, headers });
  if (/\bgzip\b/.test(request.headers.get('accept-encoding') ?? '')) return new Response(gzipSync(body), { headers: { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } });
  return new Response(body, { headers });
}

export function readerSummary() {
  const live = liveData({ limit: 1 }), p = live.performance, shadows = (['A', 'B'] as Strategy[]).map(s => { const d = shadowData(s); return { cohort: s, open: d.available && d.open ? { openedAt: d.open.openedAt, coreStrategy: d.open.coreStrategy, paperBalanceAUD: d.open.account.balanceCents / 100, positions: d.open.account.total, pending: d.open.account.pending, flatUnits: d.open.account.flatUnits, stakeROI: d.open.account.roi } : null }; });
  const f = forecastScoreboard();
  return { paused: { ...LIVE_PAUSE_DECISION, active: livePause() !== null }, strategy: live.strategy, version: live.version, live: live.live, activatedAt: live.activatedAt, modelStack: live.modelStack, today: live.today, todaysPicks: live.todaysPicks.length, performance: { n: p.n, decided: p.decided, pending: p.pending, claimed: p.claimed, realised: p.realised, flatUnits: p.flatUnits, flatROI: p.flatROI, stakeROI: p.stakeROI, meanCLV: p.meanCLV, clvN: p.clvN }, rollback: live.rollback, shadows, forecastShadow: f.available ? { heartbeat: f.heartbeat, quickE2: f.quickE2 } : null };
}
export function readerPicks(params: URLSearchParams) {
  const { from, to } = readerRange(params), d = liveData({ from, to, limit: READ_LIMIT });
  return { from, to, limit: READ_LIMIT, count: d.ledger.length, picks: d.ledger.map(pickRow) };
}
export function readerShadow(params: URLSearchParams) {
  const cohort = params.get('cohort'); if (cohort !== 'A' && cohort !== 'B') throw new ReaderError(400, 'COHORT_MUST_BE_A_OR_B');
  const { from, to } = readerRange(params), d = shadowData(cohort);
  if (!d.available || !d.open) return { cohort, from, to, open: null, previous: d.available ? d.previous : [], sameQuote: readerSameQuote() };
  const o = d.open, inRange = (at: string) => { const day = at.slice(0, 10); return day >= from && day <= to; };
  return { cohort, from, to, variant: o.variant, open: { openedAt: o.openedAt, coreStrategy: o.coreStrategy, variant: o.variant, variantReview: o.review, paperBalanceAUD: o.account.balanceCents / 100, startingAUD: o.account.startingCents / 100, positions: o.account.total, won: o.account.won, lost: o.account.lost, pending: o.account.pending, flatUnits: o.account.flatUnits, stakeROI: o.account.roi, stakeVsFlat: o.stakeVsFlat, reviews: o.reviews, equity: o.account.equity.filter(e => inRange(e.at)).slice(-READ_LIMIT) },
    positions: o.ledger.filter(r => inRange(r.at)).slice(0, READ_LIMIT).map(r => ({ id: r.id, registeredAt: r.at, player: r.player, startsAt: r.startsAt, market: r.market, side: r.side, line: r.line, bookmaker: r.bookmaker, odds: r.odds, claimed: r.probability / (1 - (r.pushProbability ?? 0)), result: r.result, flatUnits: r.flatUnits, suggestedStakeAUD: r.stakeAUD, stakeProfitAUD: r.stakeProfitAUD, stakeNote: (r.allocation as any)?.reason ?? null })),
    previous: d.previous, sameQuote: readerSameQuote() };
}
/** Same-quote comparison (live vs v2.2.2-noCons vs v2.2.2-w0.3): aggregates and reviews only. */
function readerSameQuote() { const q = sameQuoteData(); return q.available ? { since: q.since, policyHash: q.policyHash, slatesObserved: q.slatesObserved, table: q.table, reviews: q.reviews } : null; }
export function readerPerformance() { const d = liveData({ limit: 1 }); return { version: d.version, performance: d.performance, rollback: d.rollback }; }
export function readerModels() { const d = otherModelsData(); return { forecastShadow: d.forecastShadow, retiredStrategies: d.strategies, earlierModels: d.earlierModels, earlierShadowCohorts: d.oldShadow }; }
export function readerAlternates(params: URLSearchParams) { return alternatesData({ date: params.get('date') ?? undefined }); }
/** Market cycles and per-gate counts for one slate (Melbourne operating date, `?slate=YYYY-MM-DD`, default today). */
export function readerDiagnostics(params: URLSearchParams) {
  const slate = params.get('slate');
  if (slate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(slate)) throw new ReaderError(400, 'SLATE_MUST_BE_YYYY-MM-DD');
  return diagnosticsData({ slate });
}

/** Strategy Lab: every strategy's row and review (no picks), or with `?strategy=ID&from=&to=` one strategy's ledger (at most 500 picks, 62 days). */
export function readerLab(params: URLSearchParams) {
  const id = params.get('strategy');
  if (id !== null) {
    if (!labStrategy(id)) throw new ReaderError(400, 'STRATEGY_MUST_BE_ONE_OF:' + LAB_IDS.join(','));
    const { from, to } = readerRange(params); return labLedger(id, from, to);
  }
  const d = labData(), paused = { ...LIVE_PAUSE_DECISION, active: livePause() !== null }, overdueFinals = overdueFinalsSnapshot();
  const stake = { stakePolicy: d.stakePolicy, stakePolicyHash: d.stakePolicyHash };
  if (!d.available) return { paused, available: false, since: d.since, policyHash: d.policyHash, ...stake, overdueFinals };
  return {
    paused, available: true, since: d.since, policyHash: d.policyHash, ...stake, slatesObserved: d.slatesObserved, storage: d.storage,
    strategies: d.strategies.map(({ equity, gateCounts, daily, ...s }) => ({ ...s, daily: daily.slice(-60), equity: equity.slice(-100), gateCounts: { evaluations: gateCounts.evaluations, passes: gateCounts.passes, newPicks: gateCounts.newPicks } })),
    multi: { ...d.multi, days: d.multi.days.slice(0, 120) }, opusMulti: { ...d.opusMulti, days: d.opusMulti.days.slice(0, 120) }, steadyMulti: { ...d.steadyMulti, days: d.steadyMulti.days.slice(0, 120) }, steady4Multi: { ...d.steady4Multi, days: d.steady4Multi.days.slice(0, 120) }, capped: d.capped.map(c => ({ ...c, days: c.days.slice(0, 120) })), cappedPolicy: d.cappedPolicy, overdueFinals,
  };
}
