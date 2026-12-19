// Aggregate analysis of .local/forecasting-review/scores.jsonl.gz.
//   node --import tsx scripts/forecasting-review/analyse.ts
// Writes .local/forecasting-review/analysis.json (aggregates only).
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { rng } from '../../src/research/distributions';
import { pitHistogram } from './scoring';

export interface ModelScore { m: number; v: number; crps: number; ls: number; lo: number; hi: number; c50: number; c80: number; c95: number; l80: number }
export interface Row {
  t: string; d: string; fx: string; pl: string; tm: string; prop: string; reg: string; h: number; revs: number; home: number; own: string; starter: boolean | null;
  out: number; doubt: number; fresh: string[]; rest: number | null; priorGames: number; mPred: number; mSD: number; mAct: number; y: number; storedCrps: number | null; s: Record<string, ModelScore>;
}
const PROPS = ['points', 'rebounds', 'assists', 'threes'];
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
const r4 = (x: number) => Number.isFinite(x) ? +x.toFixed(4) : null;

export function load(path = '.local/forecasting-review/scores.jsonl.gz'): Row[] {
  return gunzipSync(readFileSync(path)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

/** Cluster bootstrap of the mean of a per-row statistic; returns [2.5%, 97.5%] and the cluster count. */
export function clusterInterval<T>(rows: T[], value: (r: T) => number, cluster: (r: T) => string, draws = 2000, seed = 20261219) {
  const groups = new Map<string, { n: number; sum: number }>();
  for (const r of rows) { const k = cluster(r), g = groups.get(k) ?? { n: 0, sum: 0 }; g.n++; g.sum += value(r); groups.set(k, g); }
  const a = [...groups.values()], random = rng(seed), samples: number[] = [];
  if (a.length < 5) return { clusters: a.length, interval95: null as [number, number] | null };
  for (let i = 0; i < draws; i++) { let n = 0, sum = 0; for (let k = 0; k < a.length; k++) { const g = a[Math.floor(random() * a.length)]; n += g.n; sum += g.sum; } samples.push(sum / n); }
  samples.sort((x, y) => x - y);
  return { clusters: a.length, interval95: [samples[Math.floor(.025 * draws)], samples[Math.floor(.975 * draws)]] as [number, number] };
}

export function summarise(rows: Row[], model: string) {
  const xs = rows.filter(r => r.s[model]);
  if (!xs.length) return null;
  const s = xs.map(r => r.s[model]);
  const sqErr = mean(xs.map(r => (r.s[model].m - r.y) ** 2)), predVar = mean(s.map(x => x.v));
  return {
    n: xs.length, dates: new Set(xs.map(r => r.d)).size, fixtures: new Set(xs.map(r => r.fx)).size,
    meanForecast: r4(mean(s.map(x => x.m))), meanOutcome: r4(mean(xs.map(r => r.y))), bias: r4(mean(xs.map(r => r.s[model].m - r.y))),
    crps: r4(mean(s.map(x => x.crps))), logScore: r4(mean(s.map(x => x.ls))), mse: r4(sqErr), meanPredictiveVariance: r4(predVar),
    varianceRatio: r4(predVar / sqErr),
    cover50: r4(mean(s.map(x => x.c50))), cover80: r4(mean(s.map(x => x.c80))), cover95: r4(mean(s.map(x => x.c95))), legacyCover80: r4(mean(s.map(x => x.l80))),
    pit: pitHistogram(s.map(x => ({ pitLow: x.lo, pitHigh: x.hi }))).map(r4),
    tailBelow5: r4(mean(s.map(x => x.hi - x.lo < 1e-12 ? Number(x.lo <= .05) : Math.max(0, Math.min(x.hi, .05) - x.lo) / (x.hi - x.lo)))),
    tailAbove95: r4(mean(s.map(x => x.hi - x.lo < 1e-12 ? Number(x.lo >= .95) : Math.max(0, x.hi - Math.max(x.lo, .95)) / (x.hi - x.lo)))),
  };
}

export function paired(rows: Row[], a: string, b: string) {
  const xs = rows.filter(r => r.s[a] && r.s[b]);
  if (xs.length < 30) return null;
  const crps = (r: Row) => r.s[a].crps - r.s[b].crps, ls = (r: Row) => r.s[a].ls - r.s[b].ls;
  const d = mean(xs.map(crps)), base = mean(xs.map(r => r.s[b].crps));
  return {
    n: xs.length, crpsDiff: r4(d), crpsDiffPct: r4(100 * d / base), logScoreDiff: r4(mean(xs.map(ls))),
    crpsDate95: clusterInterval(xs, crps, r => r.d).interval95?.map(r4) ?? null, crpsFixture95: clusterInterval(xs, crps, r => r.fx).interval95?.map(r4) ?? null,
    logScoreDate95: clusterInterval(xs, ls, r => r.d).interval95?.map(r4) ?? null,
  };
}

/** Error decomposition of the M1 mean into minutes and rate components using an effective rate = mean / predicted minutes. */
export function decomposition(rows: Row[], model = 'M1') {
  const xs = rows.filter(r => r.s[model] && r.mPred > 0);
  const eff = (r: Row) => r.s[model].m / r.mPred;
  const total = mean(xs.map(r => (r.s[model].m - r.y) ** 2)), oracleMinutes = mean(xs.map(r => (eff(r) * r.mAct - r.y) ** 2));
  return {
    n: xs.length, mseTotal: r4(total), mseWithActualMinutes: r4(oracleMinutes), minutesShareOfMSE: r4(1 - oracleMinutes / total),
    meanBias: r4(mean(xs.map(r => r.s[model].m - r.y))), minutesBiasComponent: r4(mean(xs.map(r => eff(r) * (r.mPred - r.mAct)))), rateBiasComponent: r4(mean(xs.map(r => eff(r) * r.mAct - r.y))),
    minutesMAE: r4(mean(xs.map(r => Math.abs(r.mPred - r.mAct)))), minutesBias: r4(mean(xs.map(r => r.mPred - r.mAct))), minutesRMSE: r4(Math.sqrt(mean(xs.map(r => (r.mPred - r.mAct) ** 2)))),
    minutesSDCalibration: r4(Math.sqrt(mean(xs.map(r => (r.mPred - r.mAct) ** 2))) / mean(xs.map(r => r.mSD))),
  };
}

/** Minimum detectable paired CRPS difference (80% power, two-sided 5%) from date-level variation, and dates needed for given relative effects. */
export function power(rows: Row[], a: string, b: string) {
  const xs = rows.filter(r => r.s[a] && r.s[b]); if (xs.length < 30) return null;
  const byDate = new Map<string, number[]>(); for (const r of xs) byDate.set(r.d, [...(byDate.get(r.d) ?? []), r.s[a].crps - r.s[b].crps]);
  const dateMeans = [...byDate.values()].map(mean), k = dateMeans.length, m = mean(dateMeans), sd = Math.sqrt(dateMeans.reduce((s, x) => s + (x - m) ** 2, 0) / (k - 1));
  const z = 1.959964 + 0.841621, base = mean(xs.map(r => r.s[b].crps)), perDate = xs.length / k;
  const datesFor = (pct: number) => Math.ceil((z * sd / (pct / 100 * base)) ** 2);
  return { dates: k, playerGamesPerDate: r4(perDate), sdOfDateMeanDiff: r4(sd), mdeAbsolute: r4(z * sd / Math.sqrt(k)), mdePctOfBaseline: r4(100 * z * sd / Math.sqrt(k) / base),
    datesNeededFor1pct: datesFor(1), datesNeededFor2pct: datesFor(2), datesNeededFor5pct: datesFor(5), assumption: 'Date-level means approximately independent with the observed between-date SD; same players-per-date as this sample.' };
}

const segments: [string, (r: Row) => string][] = [
  ['predictedMinutes', r => r.mPred < 15 ? 'a <15' : r.mPred < 28 ? 'b 15-28' : 'c 28+'],
  ['teammatesOut', r => r.out === 0 ? 'a none' : r.out === 1 ? 'b one' : 'c two+'],
  ['venue', r => r.home ? 'home' : 'away'],
  ['restDays', r => r.rest === null ? 'unknown' : r.rest < 1.6 ? 'a back-to-back' : r.rest < 2.6 ? 'b one day' : 'c two+'],
  ['horizonHours', r => r.h < 2 ? 'a <2h' : r.h < 12 ? 'b 2-12h' : 'c 12h+'],
  ['priorGamesInLogs', r => r.priorGames < 10 ? 'a <10' : r.priorGames < 20 ? 'b 10-19' : 'c 20+'],
  ['week', r => { const t = Date.parse(r.d + 'T00:00:00Z'), w = Math.floor((t - Date.parse('2026-11-23T00:00:00Z')) / (7 * 86400000)); return 'w' + w; }],
  ['ownStatus', r => r.own === 'available' ? 'available' : r.own === 'unknown' ? 'unknown' : 'listed'],
  ['actualMinutesVsPredicted', r => r.mAct < r.mPred - 8 ? 'a 8+ fewer' : r.mAct > r.mPred + 8 ? 'c 8+ more' : 'b within 8'],
];

export function analyse(rows: Row[]) {
  const models = [...new Set(rows.flatMap(r => Object.keys(r.s)))].sort();
  const out: Record<string, unknown> = { at: new Date().toISOString(), rows: rows.length, dates: new Set(rows.map(r => r.d)).size, fixtures: new Set(rows.map(r => r.fx)).size, players: new Set(rows.map(r => r.pl)).size, models };
  const storedCheck = rows.filter(r => r.storedCrps !== null && r.s.M1).map(r => Math.abs(r.storedCrps! - r.s.M1.crps));
  out.storedCrpsMaxAbsDiff = r4(Math.max(...storedCheck));
  const byProp: Record<string, unknown> = {};
  for (const prop of PROPS) {
    const xs = rows.filter(r => r.prop === prop);
    const controls = models.filter(m => !['M1', 'production', 'original'].includes(m));
    const bestControl = controls.map(c => ({ c, crps: mean(xs.filter(r => r.s[c]).map(r => r.s[c].crps)) })).sort((a, b) => a.crps - b.crps)[0]?.c;
    byProp[prop] = {
      models: Object.fromEntries(models.map(m => [m, summarise(xs, m)])),
      bestSimpleControl: bestControl,
      paired: { 'M1-vs-original': paired(xs, 'M1', 'original'), 'M1-vs-production': paired(xs, 'M1', 'production'), [`M1-vs-${bestControl}`]: paired(xs, 'M1', bestControl!),
        'production-vs-season-shrunk': paired(xs, 'production', 'season-shrunk'), 'season-shrunk-vs-M1': paired(xs, 'season-shrunk', 'M1') },
      decomposition: decomposition(xs, 'M1'),
      power: { 'M1-vs-original': power(xs, 'M1', 'original'), [`M1-vs-${bestControl}`]: power(xs, 'M1', bestControl!) },
      segments: Object.fromEntries(segments.map(([name, f]) => {
        const groups = [...new Set(xs.map(f))].sort();
        return [name, Object.fromEntries(groups.map(g => { const gs = xs.filter(r => f(r) === g), s = summarise(gs, 'M1'); return [g, s && { n: s.n, dates: s.dates, bias: s.bias, crps: s.crps, logScore: s.logScore, varianceRatio: s.varianceRatio, cover80: s.cover80, minutesBias: decomposition(gs).minutesBias, minutesMAE: decomposition(gs).minutesMAE, vsBestControlCrpsDiff: paired(gs, 'M1', bestControl!)?.crpsDiff ?? null }]; }))];
      })),
    };
  }
  out.byProp = byProp;
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = analyse(load());
  writeFileSync('.local/forecasting-review/analysis.json', JSON.stringify(result, null, 1));
  console.log(JSON.stringify({ rows: result.rows, dates: result.dates, fixtures: result.fixtures, storedCrpsMaxAbsDiff: result.storedCrpsMaxAbsDiff }));
}
