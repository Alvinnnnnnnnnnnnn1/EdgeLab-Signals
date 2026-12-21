// Read-only selection diagnostics for one slate (Melbourne operating date): the market cycles that ran,
// and how the slate's standard-line quote sides fared at each M2 gate. Read-only handles, short read
// transactions in bounded batches, a row ceiling and a short cache. Nothing here writes, acquires or sends.
import { labGateCounts } from '../strategy-lab/read';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as CompactReader } from '../storage/database.mjs';
import { variantVerdicts } from './same-quote';
import { SAME_QUOTE_COLUMNS, VARIANT_POLICY, type SameQuoteColumn } from '../alternate-policy/variants';
import { localDay } from '../shadow-models/ledger';

export const DIAGNOSTICS_MAX_ROWS = 200_000;
const BATCH = 2000, CACHE_MS = 10 * 60000, DAY = 86400000;
const cache = new Map<string, { until: number; value: unknown }>();
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z'));
const simpleCode = (k: string) => /^[A-Z0-9_]+(:[0-9.]+)?$/.test(k);
const isRef = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 1 && '$edgelabRef' in (v as object);
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Games of Melbourne operating date D tip between about (D-1)T17:00Z and DT04:00Z. */
export function slateWindow(slate: string) {
  const to = slate + 'T12:00:00.000Z';
  return { from: new Date(Date.parse(to) - DAY).toISOString(), to };
}

export interface QuoteSide { id?: string; at: string; startsAt: string; eventId: string; game: string; playerId: string; player: string | null; prop: string; side: string; line: number; bookmaker: string; odds: number | null; ready: boolean; shrunkEV: number | null; conservativeEV: number | null; fair: number | null; qualified: boolean; issued: boolean; rejections?: string; }

/** Latest pre-tip evaluation of each unique standard-line quote side. */
export function latestPretip(rows: readonly QuoteSide[]) {
  const latest = new Map<string, QuoteSide>();
  for (const r of rows) {
    if (!(Date.parse(r.at) < Date.parse(r.startsAt))) continue;
    const k = [r.eventId, r.playerId, r.prop, r.side, r.line, r.bookmaker].join('|'), o = latest.get(k);
    if (!o || o.at < r.at) latest.set(k, r);
  }
  return [...latest.values()];
}

export const WATERFALL = ['PRICE_BELOW_1.75', 'NO_TWO_SIDED_FAIR_PRICE', 'SHRUNK_EV_NOT_POSITIVE', 'CONSERVATIVE_EV_NOT_POSITIVE', 'CONTEXT_OR_DATA_HOLD', 'PASSED_NUMERIC_GATES'] as const;
/** First failing gate, in the order price, fair price, shrunk EV, conservative EV, then the
 * current-context/data hold (fixture, roster, injury, forecast freshness). Post-qualification
 * suppression (duplicates, exposure, fixture cap, delivery window) is counted separately. */
export function firstFailure(r: QuoteSide): typeof WATERFALL[number] {
  if (r.odds === null || r.odds < 1.75) return 'PRICE_BELOW_1.75';
  if (r.fair === null) return 'NO_TWO_SIDED_FAIR_PRICE';
  if (r.shrunkEV === null || r.shrunkEV <= 0) return 'SHRUNK_EV_NOT_POSITIVE';
  if (r.conservativeEV === null || r.conservativeEV <= 0) return 'CONSERVATIVE_EV_NOT_POSITIVE';
  if (!r.ready) return 'CONTEXT_OR_DATA_HOLD';
  return 'PASSED_NUMERIC_GATES';
}

export function gateSummary(rows: readonly QuoteSide[]) {
  const u = latestPretip(rows), waterfall = Object.fromEntries(WATERFALL.map(k => [k, 0])) as Record<typeof WATERFALL[number], number>;
  for (const r of u) waterfall[firstFailure(r)]++;
  const any = {
    priceBelow175: u.filter(r => r.odds === null || r.odds < 1.75).length,
    noTwoSidedFairPrice: u.filter(r => r.fair === null).length,
    shrunkEVNotPositive: u.filter(r => !(r.shrunkEV! > 0)).length,
    conservativeEVNotPositive: u.filter(r => !(r.conservativeEV! > 0)).length,
    contextOrDataHold: u.filter(r => !r.ready).length,
  };
  const games = new Map<string, QuoteSide[]>();
  for (const r of u) games.set(r.eventId, [...(games.get(r.eventId) ?? []), r]);
  return {
    evaluations: rows.length, uniqueQuoteSides: u.length, waterfall, anyFailure: any,
    passedNumericGates: waterfall.PASSED_NUMERIC_GATES, qualified: u.filter(r => r.qualified).length, issued: u.filter(r => r.issued).length,
    suppressedAfterQualification: Math.max(0, u.filter(r => r.qualified).length - u.filter(r => r.issued).length),
    perGame: [...games.values()].map(xs => ({ startsAt: xs[0].startsAt, game: xs[0].game, sides: xs.length, contextReady: xs.filter(r => r.ready).length, shrunkEVPositive: xs.filter(r => r.shrunkEV! > 0).length, bothEVPositive: xs.filter(r => r.shrunkEV! > 0 && r.conservativeEV! > 0).length, issued: xs.filter(r => r.issued).length })).sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    // Closest near-misses: priced at 1.75+ with a two-sided same-book fair price (so the EV is shrunk), by shrunk EV.
    nearMisses: u.filter(r => r.shrunkEV !== null && r.fair !== null && r.odds !== null && r.odds >= 1.75 && !r.issued).sort((a, b) => b.shrunkEV! - a.shrunkEV!).slice(0, 10).map(r => ({ startsAt: r.startsAt, game: r.game, player: r.player, prop: r.prop, side: r.side, line: r.line, bookmaker: r.bookmaker, odds: r.odds, fair: r.fair, shrunkEV: r.shrunkEV, conservativeEV: r.conservativeEV, contextReady: r.ready, firstFailure: firstFailure(r) })),
  };
}

/** Same-quote gate counts per column (live, v2.2.2-noCons, v2.2.2-w0.3) on the latest pre-tip quote sides, with the
 * closest near-misses by the column's own shrunk EV. Sides evaluated before the variant table existed have no verdict. */
export function variantGateSummary(sides: readonly QuoteSide[], verdicts: ReadonlyMap<string, Partial<Record<SameQuoteColumn, { pass: boolean; gate: string | null; shrunkEV: number | null; conservativeEV: number | null }>>>) {
  const u = latestPretip(sides);
  return Object.fromEntries(SAME_QUOTE_COLUMNS.map(c => {
    const rows = u.map(r => ({ r, v: r.id ? verdicts.get(r.id)?.[c] : undefined })), judged = rows.filter(x => x.v), gates: Record<string, number> = {};
    for (const { v } of judged) if (!v!.pass) gates[v!.gate ?? 'UNKNOWN'] = (gates[v!.gate ?? 'UNKNOWN'] ?? 0) + 1;
    const near = judged.filter(x => !x.v!.pass && x.v!.shrunkEV !== null && x.r.fair !== null && x.r.odds !== null && x.r.odds >= 1.75).sort((a, b) => b.v!.shrunkEV! - a.v!.shrunkEV!).slice(0, 10);
    return [c, {
      difference: c === 'live' ? 'Live rules' : VARIANT_POLICY.variants[c].difference, uniqueQuoteSides: u.length, withVerdict: judged.length, withoutVerdict: u.length - judged.length,
      passed: judged.filter(x => x.v!.pass).length, firstFailingGate: Object.fromEntries(Object.entries(gates).sort((a, b) => b[1] - a[1])),
      nearMisses: near.map(({ r, v }) => ({ startsAt: r.startsAt, game: r.game, player: r.player, prop: r.prop, side: r.side, line: r.line, bookmaker: r.bookmaker, odds: r.odds, fair: r.fair, shrunkEV: v!.shrunkEV, conservativeEV: v!.conservativeEV, firstFailingGate: v!.gate })),
    }];
  }));
}

function quoteSide(at: string, body: any): QuoteSide | null {
  const q = body?.quote, e = body?.event;
  if (!q || !e || isRef(q) || isRef(e) || q.marketKey) return null;
  return { id: typeof body.id === 'string' ? body.id : undefined, at, startsAt: String(e.startsAt), eventId: String(e.id), game: `${e.away} @ ${e.home}`, playerId: String(body.playerId ?? q.playerId), player: typeof q.player === 'string' ? q.player : null, prop: String(body.prop ?? q.prop), side: String(q.side), line: Number(q.line), bookmaker: String(q.bookmaker), odds: num(q.decimalOdds), ready: body.sourceReady === true, shrunkEV: num(body.estimatedEV), conservativeEV: num(body.conservativeEV), fair: num(body.noVig), qualified: body.qualified === true, issued: !!body.actualIssuedId, rejections: body.rejections === undefined ? undefined : JSON.stringify(body.rejections) };
}

function readSides(path: string, window: { from: string; to: string }) {
  const db = new DatabaseSync(path, { readOnly: true }), rows: QuoteSide[] = [];
  try {
    db.exec('PRAGMA busy_timeout=200');
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='paper_quote_evaluations'").get()) return null;
    // Keyset batches per game start time, so every batch is an index search (start = ? AND rowid > ?),
    // never a table scan; each batch is its own short read transaction.
    const ST = "json_extract(body,'$.event.startsAt')";
    db.exec('BEGIN'); let starts: string[];
    try { starts = (db.prepare(`SELECT DISTINCT ${ST} st FROM paper_quote_evaluations WHERE ${ST} >= ? AND ${ST} < ? ORDER BY 1 LIMIT 64`).all(window.from, window.to) as any[]).map(r => String(r.st)); } finally { db.exec('COMMIT'); }
    const q = db.prepare(`SELECT rowid r, at, body FROM paper_quote_evaluations WHERE ${ST} = ? AND rowid > ? ORDER BY rowid LIMIT ${BATCH}`);
    let scanned = 0;
    for (const start of starts) {
      let last = 0;
      for (;;) {
        db.exec('BEGIN'); let batch: any[];
        try { batch = q.all(start, last) as any[]; } finally { db.exec('COMMIT'); }
        if (!batch.length) break;
        last = Number(batch[batch.length - 1].r); scanned += batch.length;
        if (scanned > DIAGNOSTICS_MAX_ROWS) throw Error('DIAGNOSTICS_ROW_CEILING');
        for (const b of batch) { let body: any; try { body = JSON.parse(String(b.body)); } catch { continue; } const s = quoteSide(String(b.at), body); if (s) rows.push(s); }
      }
    }
    return { scanned, rows };
  } finally { db.close(); }
}

export const HOLD_REASON_LIMIT = 500;
/** Exact failing gates for sides that passed price, fair price and both EV gates but were held
 * (injury holds, fixture/roster/forecast freshness). Expands at most HOLD_REASON_LIMIT stored gate lists. */
function holdReasons(path: string, rows: readonly QuoteSide[]) {
  const held = latestPretip(rows).filter(r => firstFailure(r) === 'CONTEXT_OR_DATA_HOLD' && r.rejections).slice(0, HOLD_REASON_LIMIT), reasons: Record<string, number> = {};
  if (!held.length) return { held: 0, reasons };
  const db = new CompactReader(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200'); const ex = db.prepare('SELECT edgelab_expand(?) v');
    for (const r of held) {
      let gates: any[] = [];
      try { const raw = r.rejections!; gates = JSON.parse(raw.includes('$edgelabRef') ? String((ex.get(raw) as any).v) : raw); } catch { reasons.UNREADABLE = (reasons.UNREADABLE ?? 0) + 1; continue; }
      for (const g of Array.isArray(gates) ? gates : []) if (g?.pass === false) { const k = String(g.code) + (typeof g.observed === 'string' ? ': ' + g.observed.slice(0, 160) : ''); reasons[k] = (reasons[k] ?? 0) + 1; }
    }
    return { held: held.length, reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1])) };
  } finally { db.close(); }
}
export interface Cycle { at: string; stage: string | null; startsAt: string | null; game: string | null; preTip: boolean | null; bookmakers: number; capturedQuoteSides: number | null; evaluationAttempts: number | null; fullyEvaluated: number | null; issued: number; strategyVersion: string | null; rejections: Record<string, number>; }
function cycle(at: string, body: any, job: any): Cycle {
  const c = body?.coverage ?? {}, e = job?.event, reasons = Object.fromEntries(Object.entries((c.rejectionReasons ?? {}) as Record<string, number>).filter(([k]) => simpleCode(k)).sort((a, b) => b[1] - a[1]));
  return { at, stage: body?.stage ?? null, startsAt: e?.startsAt ?? null, game: e ? `${e.away} @ ${e.home}` : null, preTip: e?.startsAt ? Date.parse(at) < Date.parse(e.startsAt) : null, bookmakers: Array.isArray(body?.bookmakers) ? body.bookmakers.length : 0, capturedQuoteSides: num(c.capturedQuoteSides), evaluationAttempts: num(c.evaluationAttempts), fullyEvaluated: num(c.fullyEvaluatedOpportunities), issued: Number(body?.issued ?? 0), strategyVersion: body?.strategyVersion ?? null, rejections: reasons };
}

function readCycles(path: string, window: { from: string; to: string }) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=200'); db.exec('BEGIN');
    try {
      const map = (rows: any[]) => rows.map(r => { let b: any = null, j: any = null; try { b = JSON.parse(String(r.body)); } catch {} try { j = r.job ? JSON.parse(String(r.job)) : null; } catch {} return cycle(String(r.at), b, j); });
      const sql = `SELECT m.at, m.body, j.body job FROM v16_stage_metrics m LEFT JOIN recurring_market_jobs j ON j.id = m.job_id`;
      const slate = map(db.prepare(`${sql} WHERE m.at >= ? AND m.at < ? ORDER BY m.at LIMIT 200`).all(new Date(Date.parse(window.from) - DAY).toISOString(), window.to) as any[])
        .filter(c => c.startsAt !== null && c.startsAt >= window.from && c.startsAt < window.to);
      const latest = map(db.prepare(`${sql} ORDER BY m.at DESC LIMIT 12`).all() as any[]);
      return { slate, latest };
    } finally { db.exec('COMMIT'); }
  } finally { db.close(); }
}

export function diagnosticsData(q: { slate?: string | null }, at = new Date().toISOString()) {
  const slate = isDate(q.slate) ? q.slate : localDay(at), window = slateWindow(slate), hit = cache.get(slate);
  if (hit && hit.until > Date.now()) return hit.value;
  const signals = process.env.EDGELAB_DB, journal = process.env.EDGELAB_V16_JOURNAL;
  const cycles = signals && existsSync(signals) ? readCycles(signals, window) : null;
  const sides = journal && existsSync(journal) ? readSides(journal, window) : null;
  const preTip = cycles?.slate.filter(c => c.preTip) ?? [];
  const value = {
    slate, window, computedAt: at, cacheMinutes: CACHE_MS / 60000,
    scope: 'Standard lines only (alternates are suspended from qualification since M2 v2.2.1). Gate outcomes use the latest pre-tip evaluation of each unique quote side (game, player, prop, side, line, bookmaker) recorded by the paper study; EVs are after the E6 shrinkage.',
    cycles: cycles ? { count: cycles.slate.length, preTip: preTip.length, gamesCoveredPreTip: new Set(preTip.map(c => `${c.startsAt}|${c.game}`)).size, issued: cycles.slate.reduce((n, c) => n + c.issued, 0), slate: cycles.slate, latest: cycles.latest } : null,
    gates: sides ? { scanned: sides.scanned, ...gateSummary(sides.rows), heldAfterNumericGates: holdReasons(journal!, sides.rows) } : null,
    /** Strategy Lab per-strategy gate counts for the slate (each evaluation counted once at its first failing check) and near misses (the only failing check). */
    strategyLab: labGateCounts(slate),
    variants: sides ? (() => { const ids = latestPretip(sides.rows).map(r => r.id).filter((x): x is string => !!x), v = variantVerdicts(journal!, ids); return v ? variantGateSummary(sides.rows, v) : null; })() : null,
  };
  cache.set(slate, { until: Date.now() + CACHE_MS, value }); if (cache.size > 16) cache.delete(cache.keys().next().value!);
  return value;
}
