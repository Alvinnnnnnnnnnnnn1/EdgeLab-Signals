// M2 v2.2.0 retrospective backtest (read-only, private extract only).
// Compares v2.1.0 qualification (projection-first EV > 0 and 25th-percentile scenario EV > 0,
// plus the price, median, history and team gates) with v2.2.0, which applies the fixed-weight
// E6 shrinkage towards the de-vigged same-book price before the two EV gates. Nothing is tuned:
// the weight, windows and gates are the registered SHRINKAGE_POLICY values.
//
// Input: .local/forecasting-review/projection.jsonl.gz from extract-projection.ts --draws.
// Output: .local/forecasting-review/backtest-v220.json (aggregates only).
// With --seed <date>, also writes .local/m2-v220/exponent-seed.json: book|prop standard-line
// exponents for the 14 UTC days before <date>, used read-only by the release (no outcomes).
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { powerExponent, powerFair, shrinkProbabilities } from '../../src/alternate-policy/shrinkage';
import { SHRINKAGE_POLICY } from '../../src/alternate-policy/shrinkage-policy';
import { unitReturn } from '../../src/alternate-policy/returns';
import { clusterInterval } from '../../src/forecast-eval/cluster';

const DIR = '.local/forecasting-review';
export interface Row { kind: string; d: string; fx: string; pl: string; prop: string; market: string; book: string; line: number; side: 'over' | 'under'; odds: number; oppOdds: number | null; projWin: number; projPush: number; projEV: number; projConsEV: number; gates: Record<string, boolean>; result: string | null; retrievedAt: string; drawWin?: number[]; drawPush?: number[] }
const ms = (s: string) => Date.parse(s), day = (t: number) => new Date(t).toISOString().slice(0, 10);
export const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2; };
export const units = (r: Row) => r.result === 'won' ? r.odds - 1 : r.result === 'lost' ? -1 : 0;

export async function load() {
  const rows: Row[] = [];
  for await (const line of createInterface({ input: createReadStream(process.env.BACKTEST_INPUT ?? `${DIR}/projection.jsonl.gz`).pipe(createGunzip()) })) {
    const r = JSON.parse(line); if (r.kind === 'quote') rows.push(r);
  }
  return rows;
}

/** Standard pairs: one exponent per distinct (fixture, player, prop, book, line, retrievedAt) with both prices. */
export function standardExponents(rows: readonly Row[]) {
  const seen = new Set<string>(), byTarget = new Map<string, { t: number; k: number }[]>(), byDay = new Map<string, number[]>();
  for (const r of rows) {
    if (r.market !== 'standard' || !(r.oppOdds! > 1) || !(r.odds > 1)) continue;
    const id = [r.fx, r.pl, r.prop, r.book, r.line, r.retrievedAt].join('|'); if (seen.has(id)) continue; seen.add(id);
    const k = Math.round(powerExponent(r.odds, r.oppOdds!) * 1e5) / 1e5, t = ms(r.retrievedAt);
    const target = [r.fx, r.pl, r.prop, r.book].join('|'); (byTarget.get(target) ?? byTarget.set(target, []).get(target)!).push({ t, k });
    const bucket = `${day(t)}|${r.book}|${r.prop}`; (byDay.get(bucket) ?? byDay.set(bucket, []).get(bucket)!).push(k);
  }
  for (const l of byTarget.values()) l.sort((a, b) => a.t - b.t);
  return { byTarget, byDay };
}

export type Ref = { fair: number; method: string } | null;
export function reference(r: Row, ex: ReturnType<typeof standardExponents>): Ref {
  if (r.market === 'standard') return r.oppOdds! > 1 ? { fair: powerFair(r.odds, powerExponent(r.odds, r.oppOdds!)), method: 'STANDARD_TWO_SIDED_POWER' } : null;
  const t = ms(r.retrievedAt), window = SHRINKAGE_POLICY.sameBookWindowMinutes * 60000;
  const eligible = (ex.byTarget.get([r.fx, r.pl, r.prop, r.book].join('|')) ?? []).filter(e => e.t <= t && t - e.t <= window);
  if (eligible.length) { const latest = eligible.at(-1)!.t; return { fair: powerFair(r.odds, median(eligible.filter(e => e.t === latest).map(e => e.k))), method: 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT' }; }
  const values: number[] = [];
  for (let i = 1; i <= SHRINKAGE_POLICY.medianWindowDays; i++) values.push(...(ex.byDay.get(`${day(t - i * 86400000)}|${r.book}|${r.prop}`) ?? []));
  return values.length >= SHRINKAGE_POLICY.medianMinimumValues ? { fair: powerFair(r.odds, median(values)), method: 'ALTERNATE_14_DAY_MEDIAN_EXPONENT' } : null;
}

export const base = (r: Row) => r.gates.price && r.gates.median && r.gates.history && r.gates.team;
// Draws are stored to 4 dp, so win + push can exceed 1 by rounding: renormalise.
export const triple = (win: number, push: number) => { const t = Math.max(1, win + push); return { win: win / t, push: push / t, loss: Math.max(0, 1 - (win + push) / t) }; };

export function v220(r: Row, ex: ReturnType<typeof standardExponents>) {
  if (!base(r) || !(r.projEV > 0)) return null; // shrinking towards a de-vigged price can only lower EV
  const ref = reference(r, ex); if (!ref) return { qualifies: false, reason: 'MARKET_FAIR_REFERENCE', ref };
  const p = shrinkProbabilities(triple(r.projWin, r.projPush), ref.fair), ev = unitReturn(r.odds, p).expected;
  if (!r.drawWin) throw Error('Extract lacks scenario draws: rerun extract-projection.ts --draws');
  const scen = r.drawWin.map((w, i) => unitReturn(r.odds, shrinkProbabilities(triple(w, r.drawPush?.[i] ?? 0), ref.fair)).expected).sort((a, b) => a - b);
  const cons = scen[Math.floor((scen.length - 1) * .25)];
  return { qualifies: ev > 0 && cons > 0, reason: ev > 0 ? (cons > 0 ? null : 'PROJECTION_CONSERVATIVE_EV') : 'ALT_MODEL_EV', ref, p, ev, cons };
}

export interface Pick { r: Row; claimed: number; ev: number }
function summary(picks: readonly Pick[], allDates: number) {
  const decided = picks.filter(p => p.r.result === 'won' || p.r.result === 'lost'), dates = new Set(picks.map(p => p.r.d));
  const ci = clusterInterval(picks, p => units(p.r), p => p.r.d), total = picks.reduce((n, p) => n + units(p.r), 0);
  const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  return {
    picks: picks.length, datesWithPicks: dates.size, picksPerDate: allDates ? picks.length / allDates : null, picksPerActiveDate: dates.size ? picks.length / dates.size : null,
    decided: decided.length, meanClaimed: mean(decided.map(p => p.claimed)), realisedHitRate: decided.length ? decided.filter(p => p.r.result === 'won').length / decided.length : null,
    meanOdds: mean(picks.map(p => p.r.odds)), meanClaimedEV: mean(picks.map(p => p.ev)),
    units: total, unitsPerPick: picks.length ? total / picks.length : null, unitsPerPickCI95: ci.interval95, clusters: ci.clusters,
    byMarket: Object.fromEntries(['standard', 'alternate'].map(m => { const g = picks.filter(p => (p.r.market === 'standard') === (m === 'standard')); return [m, { picks: g.length, units: g.reduce((n, p) => n + units(p.r), 0) }]; })),
  };
}
/** One pick per player, fixture and prop: the highest claimed EV (production issues one per family). */
export const perFamily = (picks: readonly Pick[]) => [...picks.reduce((m, p) => { const k = [p.r.fx, p.r.pl, p.r.prop].join('|'), o = m.get(k); if (!o || p.ev > o.ev) m.set(k, p); return m; }, new Map<string, Pick>()).values()];

async function main() {
  const rows = (await load()).filter(r => r.result !== null && r.result !== 'void'), ex = standardExponents(rows);
  const seedAt = process.argv.indexOf('--seed');
  if (seedAt > 0) {
    const end = ms(process.argv[seedAt + 1] + 'T00:00:00Z'), days: Record<string, Record<string, number[]>> = {};
    for (const [key, k] of ex.byDay) { const [d, book, prop] = key.split('|'), t = ms(d + 'T00:00:00Z'); if (t < end && t >= end - 14 * 86400000) (days[d] ??= {})[`${book}|${prop}`] = k.slice(0, 200); }
    mkdirSync(process.env.SEED_DIR ?? '.local/m2-v220', { recursive: true }); writeFileSync((process.env.SEED_DIR ?? '.local/m2-v220') + '/exponent-seed.json', JSON.stringify({ version: 'm2-standard-exponent-seed/1', builtFrom: 'stored standard two-sided quotes (no outcomes)', before: process.argv[seedAt + 1], days }), { mode: 0o600 });
    console.log('seed days', Object.keys(days).sort().join(','));
  }
  const allDates = new Set(rows.map(r => r.d)).size, old: Pick[] = [], neu: Pick[] = [], reasons: Record<string, number> = {}, methods: Record<string, number> = {};
  for (const r of rows) {
    if (Object.values(r.gates).every(Boolean)) old.push({ r, claimed: r.projWin / (1 - r.projPush), ev: r.projEV });
    const v = v220(r, ex); if (!v) continue;
    if (v.ref) methods[v.ref.method] = (methods[v.ref.method] ?? 0) + 1;
    if (v.qualifies) neu.push({ r, claimed: v.p!.win / (1 - v.p!.push), ev: v.ev! }); else reasons[v.reason!] = (reasons[v.reason!] ?? 0) + 1;
  }
  const out = {
    generatedAt: new Date().toISOString(), policy: SHRINKAGE_POLICY, scope: 'Retrospective, recomputed projection-first forecasts on stored quotes; decided outcomes only. Not prospective evidence.',
    rows: rows.length, dates: allDates, firstDate: [...new Set(rows.map(r => r.d))].sort()[0], lastDate: [...new Set(rows.map(r => r.d))].sort().at(-1),
    'v2.1.0': summary(old, allDates), 'v2.2.0': summary(neu, allDates),
    'v2.1.0-perFamily': summary(perFamily(old), allDates), 'v2.2.0-perFamily': summary(perFamily(neu), allDates),
    // Same picks restricted to standard lines (M2 v2.2.1 suspends alternates); one-per-family is applied after the restriction.
    'v2.1.0-standard': summary(old.filter(p => p.r.market === 'standard'), allDates), 'v2.2.0-standard': summary(neu.filter(p => p.r.market === 'standard'), allDates),
    'v2.1.0-standard-perFamily': summary(perFamily(old.filter(p => p.r.market === 'standard')), allDates), 'v2.2.0-standard-perFamily': summary(perFamily(neu.filter(p => p.r.market === 'standard')), allDates),
    v220Candidates: { referenceMethods: methods, rejectedBy: reasons },
  };
  writeFileSync(`${DIR}/backtest-v220.json`, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, (k, v) => k === 'policy' ? undefined : typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v, 2));
}
if (process.argv[1]?.endsWith('backtest-v220.ts')) main();
