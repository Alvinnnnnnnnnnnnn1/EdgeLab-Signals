// Calibration of the recomputed projection-first selection model against outcomes (aggregates only).
//   node --import tsx scripts/forecasting-review/analyse-projection.ts
// Reads .local/forecasting-review/projection.jsonl.gz (and scores.jsonl.gz for the M1 join) and writes
// .local/forecasting-review/projection-analysis.json. The market is a benchmark only.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { clusterInterval, load, type Row } from './analyse';
import { gapBins, logistic } from './analyse-market';

const DIR = '.local/forecasting-review', TRIAL_START = '2026-11-25', EPS = 1e-4;
const clip = (p: number) => Math.min(1 - EPS, Math.max(EPS, p));
const logit = (p: number) => Math.log(clip(p) / (1 - clip(p)));
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
const r4 = (x: number | null | undefined) => x !== null && x !== undefined && Number.isFinite(x) ? +x.toFixed(4) : null;
const ci = <T>(rs: T[], v: (r: T) => number, d: (r: T) => string) => rs.length && new Set(rs.map(d)).size >= 5 ? clusterInterval(rs, v, d).interval95?.map(r4) ?? null : null;

export interface QuoteRow { kind: 'quote'; d: string; fx: string; pl: string; prop: string; market: string; book: string; line: number; side: 'over' | 'under'; odds: number; oppOdds: number | null; hoursBefore: number; trial: string | null; projWin: number; projPush: number; projEV: number; projConsEV: number; prodWin: number | null; prodPush: number | null; gates: Record<string, boolean>; result: 'won' | 'lost' | 'push' | null; minutes: number | null }
interface Dist { m: number; v: number; crps: number; ls: number; lo: number; hi: number; c50: number; c80: number; c95: number }
interface Target { kind: 'target'; d: string; at: string; fx: string; pl: string; prop: string; art: string | null; y: number; proj: Dist; prod: Dist }

const cond = (win: number, push: number | null) => win / Math.max(1e-9, 1 - (push ?? 0));
const unit = (r: QuoteRow) => r.result === 'won' ? r.odds - 1 : r.result === 'lost' ? -1 : 0;
const type = (r: QuoteRow) => r.market === 'standard' ? 'standard' : 'alternate';
const nonEvGates = (r: QuoteRow) => r.gates.price && r.gates.median && r.gates.history && r.gates.team;
const allGates = (r: QuoteRow) => nonEvGates(r) && r.gates.ev && r.gates.consEV;
const marketSide = (r: QuoteRow) => r.oppOdds ? (1 / r.odds) / (1 / r.odds + 1 / r.oppOdds) : null;

interface Line { d: string; fx: string; pl: string; prop: string; type: string; proj: number; prod: number | null; implied: number; mkt: number | null; hit: number }
/** One row per (player-game, prop, market type, line, side), decided (won/lost) only, averaged over books. */
export function collapseSides(rows: QuoteRow[]): Line[] {
  const by = new Map<string, QuoteRow[]>();
  for (const r of rows) if (r.result === 'won' || r.result === 'lost') { const k = `${r.fx}|${r.pl}|${r.prop}|${type(r)}|${r.line}|${r.side}`; (by.get(k) ?? by.set(k, []).get(k)!).push(r); }
  return [...by.values()].map(rs => {
    const prods = rs.filter(r => r.prodWin !== null), mk = rs.map(marketSide).filter((x): x is number => x !== null);
    return { d: rs[0].d, fx: rs[0].fx, pl: rs[0].pl, prop: rs[0].prop, type: type(rs[0]), proj: mean(rs.map(r => cond(r.projWin, r.projPush))), prod: prods.length ? mean(prods.map(r => cond(r.prodWin!, r.prodPush))) : null, implied: mean(rs.map(r => 1 / r.odds)), mkt: mk.length ? mean(mk) : null, hit: rs[0].result === 'won' ? 1 : 0 };
  });
}

function reliability(lines: Line[], p: (l: Line) => number | null) {
  const edges = [0, .1, .2, .3, .4, .5, .6, .7, .8, .9, 1.0001], out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const rs = lines.filter(l => { const v = p(l); return v !== null && v >= edges[i] && v < edges[i + 1]; });
    if (rs.length < 20) continue;
    out.push({ bin: `${edges[i].toFixed(1)}–${Math.min(1, edges[i + 1]).toFixed(1)}`, n: rs.length, meanP: r4(mean(rs.map(l => p(l)!))), meanImplied: r4(mean(rs.map(l => l.implied))), hitRate: r4(mean(rs.map(l => l.hit))), hit95: ci(rs, l => l.hit, l => l.d) });
  }
  return out;
}

function calibration(lines: Line[]) {
  if (lines.length < 50) return { n: lines.length };
  const withProd = lines.filter(l => l.prod !== null), withMkt = lines.filter(l => l.mkt !== null);
  const fit = (rs: Line[], p: (l: Line) => number) => { const b = rs.length >= 50 ? logistic(rs.map(l => [logit(p(l))]), rs.map(l => l.hit)) : null; return b ? { intercept: r4(b[0]), slope: r4(b[1]) } : null; };
  const brier = (rs: Line[], p: (l: Line) => number) => r4(mean(rs.map(l => (p(l) - l.hit) ** 2)));
  return {
    n: lines.length, dates: new Set(lines.map(l => l.d)).size, hitRate: r4(mean(lines.map(l => l.hit))),
    meanProjection: r4(mean(lines.map(l => l.proj))), meanProduction: r4(mean(withProd.map(l => l.prod!))), meanImplied: r4(mean(lines.map(l => l.implied))),
    brierProjection: brier(lines, l => l.proj), brierProductionSameRows: brier(withProd, l => l.prod!), brierProjectionSameRows: brier(withProd, l => l.proj),
    projectionMinusProductionBrier95: withProd.length ? ci(withProd, l => (l.proj - l.hit) ** 2 - (l.prod! - l.hit) ** 2, l => l.d) : null,
    marketRows: withMkt.length, brierMarket: withMkt.length ? brier(withMkt, l => l.mkt!) : null, brierProjectionMarketRows: withMkt.length ? brier(withMkt, l => l.proj) : null,
    projectionMinusMarketBrier95: withMkt.length ? ci(withMkt, l => (l.proj - l.hit) ** 2 - (l.mkt! - l.hit) ** 2, l => l.d) : null,
    slopeProjection: fit(lines, l => l.proj), slopeProduction: fit(withProd, l => l.prod!), slopeMarket: fit(withMkt, l => l.mkt!),
    reliabilityProjection: reliability(lines, l => l.proj), reliabilityProduction: reliability(withProd, l => l.prod),
  };
}

function sideSet(rows: QuoteRow[]) {
  const dec = rows.filter(r => r.result === 'won' || r.result === 'lost');
  if (!dec.length) return { n: 0 };
  const paired = dec.filter(r => r.oppOdds);
  return {
    n: dec.length, dates: new Set(dec.map(r => r.d)).size, standard: dec.filter(r => type(r) === 'standard').length,
    meanProjectionConditional: r4(mean(dec.map(r => cond(r.projWin, r.projPush)))), meanProduction: r4(mean(dec.filter(r => r.prodWin !== null).map(r => cond(r.prodWin!, r.prodPush)))), meanImplied: r4(mean(dec.map(r => 1 / r.odds))),
    hitRate: r4(mean(dec.map(r => r.result === 'won' ? 1 : 0))), hit95: ci(dec, r => r.result === 'won' ? 1 : 0, r => r.d),
    meanClaimedEV: r4(mean(dec.map(r => r.projEV))), realisedUnits: r4(mean(dec.map(unit))), realisedUnits95: ci(dec, unit, r => r.d),
    pairedRows: paired.length, meanMarket: r4(mean(paired.map(r => marketSide(r)!))), pairedHitRate: r4(mean(paired.map(r => r.result === 'won' ? 1 : 0))),
    gapBins: gapBins(paired.map(r => ({ d: r.d, pModel: cond(r.projWin, r.projPush), pMkt: marketSide(r)!, hit: r.result === 'won' ? 1 : 0 })), [-1, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 1]),
  };
}

function evBins(rows: QuoteRow[]) {
  const dec = rows.filter(r => r.result === 'won' || r.result === 'lost' || r.result === 'push'), edges = [-1, -0.05, 0, 0.05, 0.1, 0.2, 0.5, 100], out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const rs = dec.filter(r => r.projEV >= edges[i] && r.projEV < edges[i + 1]); if (rs.length < 30) continue;
    out.push({ ev: `[${edges[i]}, ${edges[i + 1]})`, n: rs.length, meanClaimedEV: r4(mean(rs.map(r => r.projEV))), realisedUnits: r4(mean(rs.map(unit))), realised95: ci(rs, unit, r => r.d), meanOdds: r4(mean(rs.map(r => r.odds))) });
  }
  return out;
}

function distributions(targets: Target[]) {
  // Latest forecast per player-game and prop.
  const last = new Map<string, Target>();
  for (const t of targets) { const k = `${t.fx}|${t.pl}|${t.prop}`, p = last.get(k); if (!p || p.at < t.at) last.set(k, t); }
  const out: Record<string, unknown> = {};
  for (const prop of ['points', 'rebounds', 'assists', 'threes']) {
    const rs = [...last.values()].filter(t => t.prop === prop && t.d >= TRIAL_START); if (rs.length < 50) continue;
    const s = (pick: (t: Target) => Dist) => ({ crps: r4(mean(rs.map(t => pick(t).crps))), logScore: r4(mean(rs.map(t => pick(t).ls))), bias: r4(mean(rs.map(t => pick(t).m - t.y))), varianceRatio: r4(mean(rs.map(t => pick(t).v)) / mean(rs.map(t => (pick(t).m - t.y) ** 2))), cover50: r4(mean(rs.map(t => pick(t).c50))), cover80: r4(mean(rs.map(t => pick(t).c80))), cover95: r4(mean(rs.map(t => pick(t).c95))) });
    out[prop] = { n: rs.length, dates: new Set(rs.map(t => t.d)).size, projection: s(t => t.proj), production: s(t => t.prod), projectionMinusProductionCRPS95: ci(rs, t => t.proj.crps - t.prod.crps, t => t.d), artifacts: [...new Set(rs.map(t => t.art))].slice(0, 4) };
  }
  return out;
}

function m1Subset(scores: Row[], keys: Iterable<string>, label: string) {
  const by = new Map<string, Row>(scores.map(r => [`${r.fx}|${r.pl}|${r.prop}`, r])), rows = [...new Set(keys)].map(k => by.get(k)).filter((r): r is Row => !!r);
  if (!rows.length) return { label, n: 0 };
  const s = rows.map(r => r.s.M1);
  return { label, n: rows.length, dates: new Set(rows.map(r => r.d)).size, bias: r4(mean(s.map((x, i) => x.m - rows[i].y))), varianceRatio: r4(mean(s.map(x => x.v)) / mean(s.map((x, i) => (x.m - rows[i].y) ** 2))), cover50: r4(mean(s.map(x => x.c50))), cover80: r4(mean(s.map(x => x.c80))), cover95: r4(mean(s.map(x => x.c95))), pitTailAbove90: r4(mean(s.map(x => Math.max(0, x.hi - Math.max(x.lo, .9)) / Math.max(x.hi - x.lo, 1e-12)))) };
}

export function analyseProjection(rows: any[], scores: Row[]) {
  const quotes = rows.filter((r): r is QuoteRow => r.kind === 'quote'), targets = rows.filter((r): r is Target => r.kind === 'target'), repro = rows.filter(r => r.kind === 'repro');
  const out: Record<string, unknown> = { at: new Date().toISOString(), quoteSides: quotes.length, targets: targets.length };
  out.reproduction = { checked: repro.length, identicalReport: repro.filter(r => r.sameReportId).length, maxWinDifference: r4(Math.max(0, ...repro.filter(r => r.recomputedWin !== null && r.storedWin !== null).map(r => Math.abs(r.recomputedWin - r.storedWin)))), errors: repro.filter(r => r.error).length };
  out.coverage = Object.fromEntries(['standard', 'alternate'].map(t => [t, { sides: quotes.filter(r => type(r) === t).length, decided: quotes.filter(r => type(r) === t && (r.result === 'won' || r.result === 'lost')).length, pushes: quotes.filter(r => type(r) === t && r.result === 'push').length, noOutcome: quotes.filter(r => type(r) === t && r.result === null).length, paired: quotes.filter(r => type(r) === t && r.oppOdds).length }]));

  // Probability calibration (collapsed over books), by market type, period and prop.
  const lines = collapseSides(quotes), cal: Record<string, unknown> = {};
  for (const t of ['standard', 'alternate']) for (const period of ['pre-trial', 'trial']) for (const prop of ['all', 'points', 'rebounds', 'assists', 'threes']) {
    const rs = lines.filter(l => l.type === t && (period === 'trial' ? l.d >= TRIAL_START : l.d < TRIAL_START) && (prop === 'all' || l.prop === prop));
    if (rs.length >= 50) cal[`${t}|${period}|${prop}`] = calibration(rs);
  }
  out.calibration = cal;

  // Pre-registered near-threshold band and the would-qualify set (numeric gates only).
  const odds175 = quotes.filter(r => r.odds >= 1.75);
  const band = odds175.filter(r => nonEvGates(r) && Math.abs(r.projEV) <= .05), qualify = quotes.filter(allGates);
  out.nearThreshold = { definition: 'pre-registered: all numeric gates except the two EV gates pass, odds >= 1.75, projection EV in [-0.05, +0.05]; side-level, one row per book', all: sideSet(band), standard: sideSet(band.filter(r => type(r) === 'standard')), alternate: sideSet(band.filter(r => type(r) === 'alternate')) };
  out.wouldQualify = { definition: 'every reproduced numeric gate passes (price >= 1.75, median, projection EV > 0, lower-quartile EV > 0, history <= 30 days, no team change); other policy gates not reproduced', all: sideSet(qualify), standard: sideSet(qualify.filter(r => type(r) === 'standard')), alternate: sideSet(qualify.filter(r => type(r) === 'alternate')), trialEligibleOnly: sideSet(qualify.filter(r => r.trial === 'ELIGIBLE')) };
  out.evBins = { all: evBins(odds175.filter(nonEvGates)), standard: evBins(odds175.filter(r => nonEvGates(r) && type(r) === 'standard')), alternate: evBins(odds175.filter(r => nonEvGates(r) && type(r) === 'alternate')) };
  out.distributions = distributions(targets);
  const key = (r: QuoteRow) => `${r.fx}|${r.pl}|${r.prop}`;
  out.m1OnSelectedPlayerGames = [m1Subset(scores, scores.map(r => `${r.fx}|${r.pl}|${r.prop}`), 'all graded'), m1Subset(scores, band.map(key), 'near-threshold band'), m1Subset(scores, qualify.map(key), 'would qualify')];
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = gunzipSync(readFileSync(`${DIR}/projection.jsonl.gz`)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const result = analyseProjection(rows, load());
  writeFileSync(`${DIR}/projection-analysis.json`, JSON.stringify(result, null, 1));
  console.log(JSON.stringify({ quoteSides: result.quoteSides, targets: result.targets, reproduction: result.reproduction }));
}
