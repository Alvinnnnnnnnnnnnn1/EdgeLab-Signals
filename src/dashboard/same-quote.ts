// Same-quote comparison and pre-registered variant reviews (owner decision 21 Dec 2026).
// On every live M2 v2.2.2 evaluation the paper study appends one compact verdict per column (live,
// v2.2.2-noCons, v2.2.2-w0.3) to paper_variant_evaluations, keyed by the evaluation id. This module reads
// those verdicts, takes the first passing evaluation of each (column, game, player, prop) family before tip,
// grades it at read time from the stored final box score (flat units) and the last same-book pre-tip price
// (CLV), and evaluates the pre-registered review at 50 and 100 decided picks. Read-only and bounded:
// nothing here writes, acquires or changes a stored record, and promotion is never automatic.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as CompactReader } from '../storage/database.mjs';
import { hash, ms, type Quote } from '../core/domain';
import { grade } from '../core/settlement';
import { closingEvidence } from '../au-intelligence/evidence';
import { rng } from '../research/distributions';
import { stakeRecord } from '../alternate-policy/stake-policy';
import { stakeVsFlat, type StakedResult } from '../alternate-policy/stake-review';
import { VARIANT_POLICY, VARIANT_POLICY_HASH, SAME_QUOTE_COLUMNS, type SameQuoteColumn } from '../alternate-policy/variants';
import { localDay } from '../shadow-models/ledger';

export type Result = 'won' | 'lost' | 'push' | 'void';
/** One pick of a comparison population: a cohort position, an issued live pick or a same-quote would-qualify side. */
export interface ComparisonPick { id: string; at: string; date: string; fixture: string; odds: number; claimed: number | null; result: Result | null; clv: number | null; stakeAUD: number | null }

export const SAME_QUOTE_START = '2026-12-21T00:00:00.000Z';
export const SAME_QUOTE_MAX_ROWS = 20_000;
const CACHE_MS = 10 * 60000, BATCH = 500;
const cache = new Map<string, { until: number; value: unknown }>();
const flat = (odds: number, r: Result | null) => r === 'won' ? odds - 1 : r === 'lost' ? -1 : r ? 0 : null;
const isDecided = (p: ComparisonPick) => p.result === 'won' || p.result === 'lost';
const quantiles = (x: number[]) => { const y = x.filter(Number.isFinite).sort((a, b) => a - b); return y.length ? [y[Math.floor(.025 * y.length)], y[Math.floor(.975 * y.length)]] as [number, number] : null; };

/** Mean with a date-cluster bootstrap 95% interval (null with fewer than 5 dates). */
export function clusteredMean(rows: readonly { date: string; value: number }[], draws = 2000, seed = 20261221) {
  const groups = new Map<string, { sum: number; n: number }>();
  for (const r of rows) { const g = groups.get(r.date) ?? { sum: 0, n: 0 }; g.sum += r.value; g.n++; groups.set(r.date, g); }
  const a = [...groups.values()], n = rows.length, mean = n ? rows.reduce((s, r) => s + r.value, 0) / n : null;
  if (a.length < 5) return { n, clusters: a.length, mean, ci95: null as [number, number] | null };
  const random = rng(seed), out: number[] = [];
  for (let i = 0; i < draws; i++) { let s = 0, k = 0; for (let j = 0; j < a.length; j++) { const g = a[Math.floor(random() * a.length)]; s += g.sum; k += g.n; } out.push(k ? s / k : NaN); }
  return { n, clusters: a.length, mean, ci95: quantiles(out) };
}

/** Flat units per decided pick, variant minus live, with a paired date-cluster bootstrap over the union of dates. */
export function pairedFlatDifference(variant: readonly ComparisonPick[], live: readonly ComparisonPick[], draws = 2000, seed = 20261222) {
  const groups = new Map<string, { a: number; an: number; b: number; bn: number }>(), add = (p: ComparisonPick, side: 'a' | 'b') => {
    if (!isDecided(p)) return; const g = groups.get(p.date) ?? { a: 0, an: 0, b: 0, bn: 0 };
    if (side === 'a') { g.a += flat(p.odds, p.result)!; g.an++; } else { g.b += flat(p.odds, p.result)!; g.bn++; } groups.set(p.date, g);
  };
  variant.forEach(p => add(p, 'a')); live.forEach(p => add(p, 'b'));
  const a = [...groups.values()], t = a.reduce((s, g) => ({ a: s.a + g.a, an: s.an + g.an, b: s.b + g.b, bn: s.bn + g.bn }), { a: 0, an: 0, b: 0, bn: 0 });
  const difference = t.an && t.bn ? t.a / t.an - t.b / t.bn : null;
  if (a.length < 5 || difference === null) return { difference, clusters: a.length, ci95: null as [number, number] | null };
  const random = rng(seed), out: number[] = [];
  for (let i = 0; i < draws; i++) {
    const s = { a: 0, an: 0, b: 0, bn: 0 };
    for (let j = 0; j < a.length; j++) { const g = a[Math.floor(random() * a.length)]; s.a += g.a; s.an += g.an; s.b += g.b; s.bn += g.bn; }
    out.push(s.an && s.bn ? s.a / s.an - s.b / s.bn : NaN);
  }
  return { difference, clusters: a.length, ci95: quantiles(out) };
}

/** Picks per slate, claimed vs realised, flat units (date-clustered CI), mean CLV (CI) and stake ROI. */
export function comparisonMetrics(picks: readonly ComparisonPick[], slates?: number) {
  const decided = picks.filter(isDecided), won = decided.filter(p => p.result === 'won').length, slateCount = slates ?? new Set(picks.map(p => p.date)).size;
  const claimed = decided.filter(p => p.claimed !== null), claimedPct = claimed.length ? 100 * claimed.reduce((s, p) => s + p.claimed!, 0) / claimed.length : null, realisedPct = decided.length ? 100 * won / decided.length : null;
  const results: StakedResult[] = picks.map(p => ({ date: p.date, at: p.at, units: flat(p.odds, p.result) ?? 0, stakeAUD: p.stakeAUD, decided: isDecided(p) })), f = stakeVsFlat(results);
  const clv = clusteredMean(picks.filter(p => p.clv !== null && p.result !== null).map(p => ({ date: p.date, value: p.clv! })));
  return {
    picks: picks.length, slates: slateCount, picksPerSlate: slateCount ? picks.length / slateCount : null, decided: decided.length, won, lost: decided.length - won, pending: picks.filter(p => p.result === null).length,
    claimedPct, realisedPct, claimedMinusRealisedPts: claimedPct !== null && realisedPct !== null ? claimedPct - realisedPct : null,
    flatUnits: f.flatUnits, flatPerPick: decided.length ? f.flatROI : null, flatCI95: f.flatCI95, meanCLV: clv.mean, clvN: clv.n, clvCI95: clv.ci95, stakeROI: Number.isFinite(f.stakeROI) ? f.stakeROI : null, stakeProfitAUD: f.stakeProfitAUD,
  };
}

/** The pre-registered review at 50 and 100 decided picks of one population, against live over the same period.
 * A promotion is only proposed (to the owner) when all three fixed criteria hold; it is never applied. */
export function variantReview(population: 'cohort' | 'sameQuote', variant: readonly ComparisonPick[], live: readonly ComparisonPick[]) {
  const ordered = [...variant].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)), decided = ordered.filter(isDecided);
  return VARIANT_POLICY.review.checkpoints.map(n => {
    if (decided.length < n) return { n, population, reached: false as const, decided: decided.length };
    const cut = decided[n - 1].at, v = ordered.filter(p => p.at <= cut), l = live.filter(p => p.at <= cut && p.at >= (ordered[0]?.at ?? cut));
    const mv = comparisonMetrics(v), ml = comparisonMetrics(l), diff = pairedFlatDifference(v, l);
    const criteria = {
      meanCLVAboveZeroWithCIExcludingZero: mv.clvCI95 ? mv.meanCLV! > 0 && mv.clvCI95[0] > 0 : null,
      claimedMinusRealisedWithin5Points: mv.claimedMinusRealisedPts === null ? null : Math.abs(mv.claimedMinusRealisedPts) <= 5,
      flatUnitsNotWorseThanLive: diff.ci95 ? !(diff.ci95[1] < 0) : null,
    };
    return { n, population, reached: true as const, through: cut, variant: mv, live: ml, flatDifferencePerPick: diff, criteria, proposePromotion: Object.values(criteria).every(c => c === true), automaticPromotion: false as const };
  });
}

/** Stake per the fixed rule, in time order with the $150 fixture cap (the stake input is the shrunk conservative EV, floored at 0). */
export function assignStakes<T extends { at: string; fixture: string; odds: number; conservativeEV: number | null }>(picks: readonly T[]) {
  const used = new Map<string, number>();
  return [...picks].sort((a, b) => a.at.localeCompare(b.at)).map(p => {
    if (p.conservativeEV === null || !(p.odds > 1)) return { ...p, stakeAUD: null };
    const s = stakeRecord(p.conservativeEV, p.odds, used.get(p.fixture) ?? 0); used.set(p.fixture, (used.get(p.fixture) ?? 0) + (s.stakeAUD ?? 0));
    return { ...p, stakeAUD: s.stakeAUD };
  });
}

/** Read-only grading helpers on signals.sqlite (no Store: its constructor can migrate). */
export function outcomeReader(path: string, at: string) {
  const db = new DatabaseSync(path, { readOnly: true }); db.exec('PRAGMA busy_timeout=200');
  const has = (t: string) => !!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get(t);
  const logs = has('logs') ? db.prepare('SELECT body FROM logs WHERE event_id=? AND player_id=? AND observed_at<=? ORDER BY observed_at DESC,id DESC LIMIT 1') : null;
  const receipt = db.prepare('SELECT body FROM receipts WHERE hash=?'), sourceReceipt = db.prepare('SELECT id FROM source_receipts WHERE id=?');
  const prices = has('au_prices') ? db.prepare('SELECT * FROM au_prices WHERE event_id=? AND player=? AND market=? AND side=? AND line=? ORDER BY julianday(observed_at) DESC,rowid DESC LIMIT 500') : null;
  const retained = (r: any) => { const row = receipt.get(r.hash) as { body: string } | undefined; return !r.simulated && !!row && hash(row.body) === r.hash && !!sourceReceipt.get(hash(r)) && ms(r.retrievedAt) <= ms(at); };
  return {
    result(id: string, issuedAt: string, q: Quote): Result | null { return this.final(id, issuedAt, q)?.result ?? null; },
    /** The graded result and when its official final was observed. */
    final(id: string, issuedAt: string, q: Quote): { result: Result; observedAt: string } | null {
      if (!logs || ms(at) <= ms(q.event.startsAt)) return null;
      const row = logs.get(q.event.id, q.playerId, at) as { body: string } | undefined; if (!row) return null;
      try { const g = JSON.parse(row.body); if (!g.final || hash(g.event) !== hash(q.event) || g.observedAt <= q.event.startsAt || ![g.source, ...(g.supportingSources ?? [])].every(retained)) return null; return { result: grade({ id, issuedAt, simulated: false, decision: { quote: q } }, g, at).result, observedAt: String(g.observedAt) }; } catch { return null; }
    },
    clv(q: Quote): number | null {
      const m = (q as any)?.mappingProof; if (!prices || !m?.event?.oddsId || !m?.player?.description || ms(at) < ms(q.event.startsAt)) return null;
      const c = closingEvidence(prices.all(m.event.oddsId, m.player.description, q.marketKey ?? 'player_' + q.prop, q.side, q.line), q); return typeof c.priceCLV === 'number' && Number.isFinite(c.priceCLV) ? c.priceCLV : null;
    },
    close() { db.close(); },
  };
}

interface VariantRow { evaluationId: string; variant: SameQuoteColumn; at: string; startsAt: string; pass: boolean; gate: string | null; shrunkEV: number | null; conservativeEV: number | null; claimed: number | null }
const toRow = (r: any): VariantRow => ({ evaluationId: String(r.evaluation_id), variant: r.variant, at: new Date(Number(r.at_ms)).toISOString(), startsAt: new Date(Number(r.starts_ms)).toISOString(), pass: Number(r.pass) === 1, gate: r.first_failing_gate ?? null, shrunkEV: r.shrunk_ev ?? null, conservativeEV: r.conservative_ev ?? null, claimed: r.claimed ?? null });

/** Same-quote verdicts of the given evaluation ids (diagnostics joins them to the latest pre-tip quote sides). */
export function variantVerdicts(journal: string, ids: readonly string[]) {
  const db = new DatabaseSync(journal, { readOnly: true }), out = new Map<string, Partial<Record<SameQuoteColumn, VariantRow>>>();
  try {
    db.exec('PRAGMA busy_timeout=200'); if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='paper_variant_evaluations'").get()) return null;
    const q = db.prepare('SELECT * FROM paper_variant_evaluations WHERE evaluation_id=?');
    for (let i = 0; i < ids.length; i += BATCH) { db.exec('BEGIN'); try { for (const id of ids.slice(i, i + BATCH)) for (const r of q.all(id)) { const v = toRow(r), m = out.get(id) ?? {}; m[v.variant] = v; out.set(id, m); } } finally { db.exec('COMMIT'); } }
    return out;
  } finally { db.close(); }
}

/** Would-qualify picks per column since the variant policy began: the first passing pre-tip evaluation of each family. */
function readWouldQualify(journal: string, from: string, to: string) {
  const db = new CompactReader(journal, { readOnly: true }), picks = new Map<SameQuoteColumn, { row: VariantRow; quote: Quote }[]>();
  try {
    db.exec('PRAGMA busy_timeout=200'); if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='paper_variant_evaluations'").get()) return null;
    const passing = db.prepare(`SELECT * FROM paper_variant_evaluations WHERE variant=? AND starts_ms>=? AND starts_ms<? AND pass=1 ORDER BY at_ms LIMIT ${SAME_QUOTE_MAX_ROWS + 1}`), body = db.prepare('SELECT edgelab_expand(body) b FROM paper_quote_evaluations WHERE id=?');
    for (const column of SAME_QUOTE_COLUMNS) {
      db.exec('BEGIN'); let rows: VariantRow[]; try { rows = passing.all(column, ms(from), ms(to)).map(toRow); } finally { db.exec('COMMIT'); }
      if (rows.length > SAME_QUOTE_MAX_ROWS) throw Error('SAME_QUOTE_ROW_CEILING');
      const seen = new Set<string>(), out: { row: VariantRow; quote: Quote }[] = [];
      for (let i = 0; i < rows.length; i += BATCH) {
        db.exec('BEGIN');
        try { for (const r of rows.slice(i, i + BATCH)) { if (!(ms(r.at) < ms(r.startsAt))) continue; const b = body.get(r.evaluationId) as { b: string } | undefined; if (!b) continue; const q = JSON.parse(b.b).quote as Quote, family = [q.event.id, q.playerId, q.prop].join('|'); if (seen.has(family)) continue; seen.add(family); out.push({ row: r, quote: q }); } } finally { db.exec('COMMIT'); }
      }
      picks.set(column, out);
    }
    return picks;
  } finally { db.close(); }
}

/** The Live tab's same-quote comparison table, plus the same-quote reviews. Cached for 10 minutes. */
export function sameQuoteData(at = new Date().toISOString()) {
  const hit = cache.get('all'); if (hit && hit.until > Date.now()) return hit.value as ReturnType<typeof computeSameQuote>;
  const value = computeSameQuote(at); cache.set('all', { until: Date.now() + CACHE_MS, value }); return value;
}
/** Uncached computation; `since` defaults to the variant policy start. */
export function computeSameQuote(at: string, since = SAME_QUOTE_START) {
  const journal = process.env.EDGELAB_V16_JOURNAL, signals = process.env.EDGELAB_DB;
  const base = { at, policy: VARIANT_POLICY.version, policyHash: VARIANT_POLICY_HASH, description: VARIANT_POLICY.sameQuote, variants: VARIANT_POLICY.variants, review: VARIANT_POLICY.review };
  if (!journal || !existsSync(journal)) return { ...base, available: false as const };
  const raw = readWouldQualify(journal, since, new Date(Date.parse(at) + 2 * 86400000).toISOString());
  if (!raw) return { ...base, available: false as const };
  const reader = signals && existsSync(signals) ? outcomeReader(signals, at) : null;
  try {
    const slates = new Set<string>(), today = localDay(at), columns = {} as Record<SameQuoteColumn, ComparisonPick[]>;
    for (const [column, rows] of raw) {
      const staked = assignStakes(rows.map(({ row, quote }) => ({ row, quote, at: row.at, fixture: quote.event.id, odds: quote.decimalOdds, conservativeEV: row.conservativeEV })));
      columns[column] = staked.map(p => { slates.add(localDay(p.quote.event.startsAt)); return { id: p.row.evaluationId, at: p.at, date: localDay(p.quote.event.startsAt), fixture: p.fixture, odds: p.odds, claimed: p.row.claimed, result: reader?.result(p.row.evaluationId, p.at, p.quote) ?? null, clv: reader?.clv(p.quote) ?? null, stakeAUD: p.stakeAUD }; });
    }
    const n = slates.size, live = columns.live ?? [];
    return {
      ...base, available: true as const, since, slatesObserved: n,
      table: SAME_QUOTE_COLUMNS.map(c => ({ column: c, label: c === 'live' ? 'Live v2.2.2' : c, difference: c === 'live' ? 'Live rules' : VARIANT_POLICY.variants[c].difference, today: (columns[c] ?? []).filter(p => p.date === today).length, ...comparisonMetrics(columns[c] ?? [], n) })),
      reviews: Object.fromEntries(SAME_QUOTE_COLUMNS.filter(c => c !== 'live').map(c => [c, variantReview('sameQuote', columns[c] ?? [], live)])),
    };
  } finally { reader?.close(); }
}
