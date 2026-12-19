// Market benchmark and selection-effect analysis (aggregates only).
//   node --import tsx scripts/forecasting-review/analyse-market.ts
// Reads the private extracts .local/forecasting-review/{market,scores}.jsonl.gz and writes
// .local/forecasting-review/market-analysis.json. The de-vigged market is a benchmark only; nothing
// here feeds a model.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { rng } from '../../src/research/distributions';
import { clusterInterval, load, type Row } from './analyse';
import { devigMultiplicative, devigPower } from './scoring';

const DIR = '.local/forecasting-review';
const TRIAL_START = '2026-11-25'; // M1 production route for points/rebounds/assists (docs/m1-trial-deployment.md)
const EPS = 1e-4;
const clip = (p: number) => Math.min(1 - EPS, Math.max(EPS, p));
const logit = (p: number) => Math.log(clip(p) / (1 - clip(p)));
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
const r4 = (x: number | null | undefined) => x !== null && x !== undefined && Number.isFinite(x) ? +x.toFixed(4) : null;
const brier = (p: number, y: number) => (p - y) ** 2;
const logLoss = (p: number, y: number) => -Math.log(y ? clip(p) : 1 - clip(p));

export interface Pair { kind: 'pair'; d: string; fx: string; pl: string; prop: string; market: string; book: string; line: number; hoursBefore: number; overOdds: number; underOdds: number; pOver: number; pushOver: number; pUnder: number; y: number; minutes: number }
export interface Issued { kind: 'issued'; strategy: string; version: string | null; d: string; fx: string; pl: string; prop: string; market: string; side: string; line: number; odds: number; oppOdds: number | null; selWin: number | null; selPush: number | null; modelEV: number | null; legacyWin: number | null; result: string | null; value: number | null }

/** Logistic regression by Newton–Raphson; returns coefficients [intercept, ...slopes] or null if it fails. */
export function logistic(xs: number[][], ys: number[], iterations = 50): number[] | null {
  const k = xs[0].length + 1; let b = new Array(k).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array(k).fill(0), h = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < xs.length; i++) {
      const x = [1, ...xs[i]]; let z = 0; for (let j = 0; j < k; j++) z += b[j] * x[j];
      const p = 1 / (1 + Math.exp(-z)), w = Math.max(p * (1 - p), 1e-9);
      for (let j = 0; j < k; j++) { g[j] += (ys[i] - p) * x[j]; for (let l = 0; l < k; l++) h[j][l] += w * x[j] * x[l]; }
    }
    const step = solve(h, g); if (!step) return null;
    b = b.map((v, j) => v + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return b.every(Number.isFinite) ? b : null;
}
function solve(a: number[][], v: number[]): number[] | null {
  const n = v.length, m = a.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null; [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let j = c; j <= n; j++) m[r][j] -= f * m[c][j]; }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** Date-cluster bootstrap interval of a coefficient from a refitted logistic regression. */
function coefInterval<T>(rows: T[], date: (r: T) => string, fit: (rs: T[]) => number | null, draws = 200, seed = 20261219) {
  const by = new Map<string, T[]>(); for (const r of rows) { const k = date(r); (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
  const groups = [...by.values()]; if (groups.length < 5) return null;
  const random = rng(seed), samples: number[] = [];
  for (let i = 0; i < draws; i++) { const rs: T[] = []; for (let g = 0; g < groups.length; g++) rs.push(...groups[Math.floor(random() * groups.length)]); const c = fit(rs); if (c !== null) samples.push(c); }
  samples.sort((a, b) => a - b);
  return samples.length < draws * .9 ? null : [r4(samples[Math.floor(.025 * samples.length)]), r4(samples[Math.floor(.975 * samples.length)])];
}

interface Line { d: string; fx: string; pl: string; prop: string; type: string; line: number; pModel: number; pMkt: number; pPow: number; y: number; books: number; hoursBefore: number }

/** One row per (fixture, player, prop, market type, line): model and de-vigged market averaged across books. Half-point lines only (no push). */
export function collapse(pairs: Pair[]): Line[] {
  const by = new Map<string, Pair[]>();
  for (const p of pairs) {
    if (Number.isInteger(p.line) || !(p.overOdds > 1) || !(p.underOdds > 1) || !(p.pOver >= 0 && p.pOver <= 1)) continue;
    const type = /alternate/.test(p.market) ? 'alternate' : 'standard';
    const k = `${p.fx}|${p.pl}|${p.prop}|${type}|${p.line}`; (by.get(k) ?? by.set(k, []).get(k)!).push(p);
  }
  return [...by.values()].map(ps => ({
    d: ps[0].d, fx: ps[0].fx, pl: ps[0].pl, prop: ps[0].prop, type: /alternate/.test(ps[0].market) ? 'alternate' : 'standard', line: ps[0].line,
    pModel: mean(ps.map(p => p.pOver)), pMkt: mean(ps.map(p => devigMultiplicative(p.overOdds, p.underOdds))), pPow: mean(ps.map(p => devigPower(p.overOdds, p.underOdds))),
    y: ps[0].y > ps[0].line ? 1 : 0, books: ps.length, hoursBefore: Math.min(...ps.map(p => p.hoursBefore)),
  }));
}

function benchmark(lines: Line[]) {
  if (lines.length < 50) return { n: lines.length, note: 'too few lines' };
  const date = (l: Line) => l.d;
  const diffB = clusterInterval(lines, l => brier(l.pModel, l.y) - brier(l.pMkt, l.y), date);
  const diffL = clusterInterval(lines, l => logLoss(l.pModel, l.y) - logLoss(l.pMkt, l.y), date);
  const cal = (p: (l: Line) => number) => { const b = logistic(lines.map(l => [logit(p(l))]), lines.map(l => l.y)); return b ? { intercept: r4(b[0]), slope: r4(b[1]) } : null; };
  const enc = (rs: Line[]) => { const b = logistic(rs.map(l => [logit(l.pMkt), logit(l.pModel)]), rs.map(l => l.y)); return b ? b : null; };
  const e = enc(lines);
  return {
    n: lines.length, dates: new Set(lines.map(date)).size, overRate: r4(mean(lines.map(l => l.y))),
    meanModelOver: r4(mean(lines.map(l => l.pModel))), meanMarketOver: r4(mean(lines.map(l => l.pMkt))),
    brier: { model: r4(mean(lines.map(l => brier(l.pModel, l.y)))), marketMultiplicative: r4(mean(lines.map(l => brier(l.pMkt, l.y)))), marketPower: r4(mean(lines.map(l => brier(l.pPow, l.y)))), modelMinusMarket95: diffB.interval95?.map(r4) ?? null },
    logLoss: { model: r4(mean(lines.map(l => logLoss(l.pModel, l.y)))), marketMultiplicative: r4(mean(lines.map(l => logLoss(l.pMkt, l.y)))), marketPower: r4(mean(lines.map(l => logLoss(l.pPow, l.y)))), modelMinusMarket95: diffL.interval95?.map(r4) ?? null },
    calibrationModel: cal(l => l.pModel), calibrationMarket: cal(l => l.pMkt),
    // y ~ logit(market) + logit(model): a model coefficient of 0 means no information beyond the market.
    encompassing: e ? { market: r4(e[1]), model: r4(e[2]), model95: coefInterval(lines, date, rs => enc(rs)?.[2] ?? null) } : null,
  };
}

/** Realised hit rates of the model-favoured side by size of the model–market disagreement. */
export function gapBins(rows: { d: string; pModel: number; pMkt: number; hit: number }[], edges: number[]) {
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const rs = rows.filter(r => { const g = r.pModel - r.pMkt; return g >= edges[i] && g < edges[i + 1]; });
    if (!rs.length) continue;
    const ci = clusterInterval(rs, r => r.hit, r => r.d);
    out.push({ gap: `[${edges[i]}, ${edges[i + 1]})`, n: rs.length, dates: new Set(rs.map(r => r.d)).size, meanModel: r4(mean(rs.map(r => r.pModel))), meanMarket: r4(mean(rs.map(r => r.pMkt))), hitRate: r4(mean(rs.map(r => r.hit))), hit95: ci.interval95?.map(r4) ?? null });
  }
  return out;
}

const favoured = (l: Line) => l.pModel >= l.pMkt ? { d: l.d, pModel: l.pModel, pMkt: l.pMkt, hit: l.y } : { d: l.d, pModel: 1 - l.pModel, pMkt: 1 - l.pMkt, hit: 1 - l.y };

/** Calibration, bias and interval coverage of the M1 distribution on a subset of graded player-games. */
function distributional(rows: Row[], label: string) {
  if (!rows.length) return { label, n: 0 };
  const s = rows.map(r => r.s.M1), sq = rows.map((r, i) => (s[i].m - r.y) ** 2);
  const lo = (c: number) => r4(mean(s.map(x => x[c === 50 ? 'c50' : c === 80 ? 'c80' : 'c95'])));
  const ewa = rows.filter(r => r.s.ewa);
  return {
    label, n: rows.length, dates: new Set(rows.map(r => r.d)).size,
    bias: r4(mean(s.map((x, i) => x.m - rows[i].y))), varianceRatio: r4(mean(s.map(x => x.v)) / mean(sq)),
    cover50: lo(50), cover80: lo(80), cover95: lo(95),
    pitTailBelow10: r4(mean(s.map(x => Math.max(0, Math.min(x.hi, .1) - x.lo) / Math.max(x.hi - x.lo, 1e-12)))),
    pitTailAbove90: r4(mean(s.map(x => Math.max(0, x.hi - Math.max(x.lo, .9)) / Math.max(x.hi - x.lo, 1e-12)))),
    crpsVsEwa: r4(mean(ewa.map(r => r.s.M1.crps - r.s.ewa.crps))),
  };
}

export function analyseMarket(market: (Pair | Issued)[], scores: Row[]) {
  const pairs = market.filter((r): r is Pair => r.kind === 'pair'), issued = market.filter((r): r is Issued => r.kind === 'issued');
  const lines = collapse(pairs), out: Record<string, unknown> = { at: new Date().toISOString(), pairRows: pairs.length, halfPointLines: lines.length, integerLinePairsExcluded: pairs.filter(p => Number.isInteger(p.line)).length };
  out.marketTypes = Object.fromEntries([...new Set(pairs.map(p => p.market))].map(m => [m, pairs.filter(p => p.market === m).length]));

  // 1. Benchmark: production forecast P(over) against the de-vigged market on identical lines.
  const bench: Record<string, unknown> = {};
  for (const type of ['standard', 'alternate']) for (const period of ['pre-trial', 'trial']) for (const prop of ['points', 'rebounds', 'assists', 'threes', 'all']) {
    const rs = lines.filter(l => l.type === type && (period === 'trial' ? l.d >= TRIAL_START : l.d < TRIAL_START) && (prop === 'all' || l.prop === prop));
    if (rs.length) bench[`${type}|${period}|${prop}`] = benchmark(rs);
  }
  out.benchmark = bench;

  // 2. Disagreement: all lines, model-favoured side, by size of the gap (pre-registered edges).
  const edges = [-1, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 1];
  out.gapAllStandard = gapBins(lines.filter(l => l.type === 'standard').map(favoured), edges);
  out.gapAllAlternate = gapBins(lines.filter(l => l.type === 'alternate').map(favoured), edges);

  // 3. Near-threshold band (documented deviation: production-forecast EV, because projection EV is not stored per quote).
  const sides: { d: string; fx: string; pl: string; prop: string; pModel: number; pMkt: number; hit: number; ev: number; odds: number; type: string }[] = [];
  const seen = new Set<string>();
  for (const p of pairs) {
    if (Number.isInteger(p.line) || !(p.overOdds > 1) || !(p.underOdds > 1)) continue;
    const type = /alternate/.test(p.market) ? 'alternate' : 'standard', mOver = devigMultiplicative(p.overOdds, p.underOdds), over = p.y > p.line ? 1 : 0;
    for (const side of ['over', 'under'] as const) {
      const odds = side === 'over' ? p.overOdds : p.underOdds, pm = side === 'over' ? p.pOver : 1 - p.pOver, k = `${p.fx}|${p.pl}|${p.prop}|${type}|${p.line}|${side}|${p.book}`;
      if (seen.has(k)) continue; seen.add(k);
      sides.push({ d: p.d, fx: p.fx, pl: p.pl, prop: p.prop, type, odds, pModel: pm, pMkt: side === 'over' ? mOver : 1 - mOver, hit: side === 'over' ? over : 1 - over, ev: pm * odds - 1 });
    }
  }
  const band = sides.filter(s => s.odds >= 1.75 && Math.abs(s.ev) <= .05), claimed = sides.filter(s => s.odds >= 1.75 && s.ev > .05);
  const sideSummary = (rs: typeof sides) => ({ n: rs.length, dates: new Set(rs.map(r => r.d)).size, meanModel: r4(mean(rs.map(r => r.pModel))), meanMarket: r4(mean(rs.map(r => r.pMkt))), hitRate: r4(mean(rs.map(r => r.hit))), hit95: rs.length ? clusterInterval(rs, r => r.hit, r => r.d).interval95?.map(r4) ?? null : null, gapBins: gapBins(rs, edges) });
  out.nearThreshold = { definition: 'half-point lines, odds >= 1.75, production-forecast EV = p*odds - 1 within [-0.05, +0.05]; side-level, one row per book', standard: sideSummary(band.filter(s => s.type === 'standard')), alternate: sideSummary(band.filter(s => s.type === 'alternate')) };
  out.claimedValue = { definition: 'odds >= 1.75 and production-forecast EV > +0.05', standard: sideSummary(claimed.filter(s => s.type === 'standard')), alternate: sideSummary(claimed.filter(s => s.type === 'alternate')) };

  // 4. Issued recommendations by strategy family.
  const family = (r: Issued) => r.strategy === 'pre-M2' ? 'pre-M2' : `${r.strategy} ${String(r.version ?? '').split('.').slice(0, 2).join('.')}`;
  out.issuedResults = Object.fromEntries([...new Set(issued.map(r => r.result ?? 'ungraded'))].map(k => [k, issued.filter(r => (r.result ?? 'ungraded') === k).length]));
  const issuedOut: Record<string, unknown> = {};
  for (const fam of [...new Set(issued.map(family))]) {
    const rs = issued.filter(r => family(r) === fam && (r.result === 'won' || r.result === 'lost') && r.selWin !== null);
    const rows = rs.map(r => {
      const cond = r.selWin! / Math.max(1e-9, 1 - (r.selPush ?? 0));
      const mkt = r.oppOdds ? (1 / r.odds) / (1 / r.odds + 1 / r.oppOdds) : null;
      return { d: r.d, hit: r.result === 'won' ? 1 : 0, pModel: cond, legacy: r.legacyWin, pMkt: mkt, implied: 1 / r.odds, odds: r.odds };
    });
    const withMkt = rows.filter(r => r.pMkt !== null) as (typeof rows[number] & { pMkt: number })[];
    issuedOut[fam] = {
      total: issued.filter(r => family(r) === fam).length, decided: rows.length, dates: new Set(rows.map(r => r.d)).size,
      hitRate: r4(mean(rows.map(r => r.hit))), hit95: rows.length >= 5 ? clusterInterval(rows, r => r.hit, r => r.d).interval95?.map(r4) ?? null : null,
      meanSelectionProbability: r4(mean(rows.map(r => r.pModel))),
      meanLegacyM1Probability: r4(mean(rows.filter(r => r.legacy !== null).map(r => r.legacy!))), withLegacy: rows.filter(r => r.legacy !== null).length,
      meanImpliedProbability: r4(mean(rows.map(r => r.implied))),
      withMarket: withMkt.length, meanDevigMarket: r4(mean(withMkt.map(r => r.pMkt))), hitRateWithMarket: r4(mean(withMkt.map(r => r.hit))),
      unitsPerPick: r4(mean(rows.map(r => r.hit ? r.odds - 1 : -1))),
      gapBins: gapBins(withMkt, edges),
    };
  }
  out.issued = issuedOut;

  // 5. Distributional calibration of M1 on all player-games vs the issued and near-threshold player-games.
  const key = (fx: string, pl: string, prop: string) => `${fx}|${pl}|${prop}`;
  const scoreBy = new Map(scores.map(r => [key(r.fx, r.pl, r.prop), r] as const));
  const pick = (ks: Iterable<string>) => [...new Set(ks)].map(k => scoreBy.get(k)).filter((r): r is Row => !!r);
  const issuedM2 = issued.filter(r => r.strategy !== 'pre-M2'), issuedAll = issued;
  const disagree = lines.filter(l => l.type === 'standard' && Math.abs(l.pModel - l.pMkt) >= .1);
  out.selectionEffect = {
    joinRates: { issuedMatched: pick(issuedAll.map(r => key(r.fx, r.pl, r.prop))).length, issuedPlayerGames: new Set(issuedAll.map(r => key(r.fx, r.pl, r.prop))).size },
    all: distributional(scores, 'all graded M1 player-games'),
    issuedAll: distributional(pick(issuedAll.map(r => key(r.fx, r.pl, r.prop))), 'issued (all strategies)'),
    issuedM2: distributional(pick(issuedM2.map(r => key(r.fx, r.pl, r.prop))), 'issued M2'),
    nearThresholdStandard: distributional(pick(band.filter(s => s.type === 'standard').map(s => key(s.fx, s.pl, s.prop))), 'near-threshold standard lines'),
    claimedValueStandard: distributional(pick(claimed.filter(s => s.type === 'standard').map(s => key(s.fx, s.pl, s.prop))), 'claimed value (EV > 5%) standard lines'),
    disagreeWithMarket: distributional(pick(disagree.map(l => key(l.fx, l.pl, l.prop))), 'model–market gap >= 0.10 on a standard line'),
    agreeWithMarket: distributional(pick(lines.filter(l => l.type === 'standard' && Math.abs(l.pModel - l.pMkt) < .03).map(l => key(l.fx, l.pl, l.prop))), 'model–market gap < 0.03 on a standard line'),
  };
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const market = gunzipSync(readFileSync(`${DIR}/market.jsonl.gz`)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const result = analyseMarket(market, load());
  writeFileSync(`${DIR}/market-analysis.json`, JSON.stringify(result, null, 1));
  console.log(JSON.stringify({ pairRows: result.pairRows, halfPointLines: result.halfPointLines }));
}
