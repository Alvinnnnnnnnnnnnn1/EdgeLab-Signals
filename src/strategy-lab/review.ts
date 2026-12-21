// Pre-registered Strategy Lab review maths (docs/forecasting-review/preregistrations/strategy-lab.md).
// Pure functions: date-clustered intervals, a cluster-robust one-sided test of mean CLV, the Holm
// correction across the thirteen non-control strategies, checkpoints at 50, 100 and 250 decided picks,
// and the fixed promotion test. Nothing here changes live: a promotion is only ever proposed to the owner.
import { clusteredMean, pairedFlatDifference, comparisonMetrics, type ComparisonPick } from '../dashboard/same-quote';
import { drawdowns, type StakedResult } from '../alternate-policy/stake-review';
import { rng } from '../research/distributions';

export const LAB_CHECKPOINTS = [50, 100, 250] as const;
export const PROMOTION_CHECKPOINT = 250;
export const ALPHA = 0.05;
export const MAX_CLAIMED_GAP_POINTS = 5;

const isDecided = (p: ComparisonPick) => p.result === 'won' || p.result === 'lost';
const flat = (p: ComparisonPick) => p.result === 'won' ? p.odds - 1 : p.result === 'lost' ? -1 : 0;

/** Continued fraction of the regularised incomplete beta function (Lentz). */
function betacf(a: number, b: number, x: number) {
  const tiny = 1e-300; let c = 1, d = 1 - (a + b) * x / (a + 1); d = 1 / (Math.abs(d) < tiny ? tiny : d); let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < tiny ? tiny : d); c = 1 + aa / c; c = Math.abs(c) < tiny ? tiny : c; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < tiny ? tiny : d); c = 1 + aa / c; c = Math.abs(c) < tiny ? tiny : c; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 3e-14) break;
  }
  return h;
}
function lgamma(z: number): number {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1; let x = c[0]; for (let i = 1; i < g + 2; i++) x += c[i] / (z + i); const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
/** Regularised incomplete beta I_x(a, b). */
export function incompleteBeta(x: number, a: number, b: number) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? front * betacf(a, b, x) / a : 1 - front * betacf(b, a, 1 - x) / b;
}
/** Upper tail P(T > t) of Student's t with df degrees of freedom. */
export function studentUpper(t: number, df: number) {
  if (!Number.isFinite(t)) return t > 0 ? 0 : 1;
  const tail = 0.5 * incompleteBeta(df / (df + t * t), df / 2, 0.5);
  return t >= 0 ? tail : 1 - tail;
}

/** One-sided test that the mean is above 0, with a date-cluster-robust standard error (CR1) and G − 1 degrees of freedom.
 * Null p-value with fewer than 2 dates or no variation. */
export function clusteredOneSided(rows: readonly { date: string; value: number }[]) {
  const n = rows.length, groups = new Map<string, number[]>();
  for (const r of rows) (groups.get(r.date) ?? groups.set(r.date, []).get(r.date)!).push(r.value);
  const G = groups.size, mean = n ? rows.reduce((s, r) => s + r.value, 0) / n : null;
  if (mean === null || G < 2) return { n, clusters: G, mean, se: null as number | null, t: null as number | null, df: G ? G - 1 : 0, p: null as number | null };
  let s = 0; for (const g of groups.values()) { const e = g.reduce((a, v) => a + v - mean, 0); s += e * e; }
  const se = Math.sqrt(G / (G - 1) * s) / n;
  if (!(se > 0)) return { n, clusters: G, mean, se, t: null, df: G - 1, p: null };
  const t = mean / se; return { n, clusters: G, mean, se, t, df: G - 1, p: studentUpper(t, G - 1) };
}

/** Holm step-down adjustment. Missing p-values count as 1 (no evidence) and stay in the family. */
export function holm(pValues: Readonly<Record<string, number | null>>) {
  const entries = Object.entries(pValues).map(([k, p]) => [k, p ?? 1] as const).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])), m = entries.length, out: Record<string, number> = {};
  let running = 0; entries.forEach(([k, p], i) => { running = Math.max(running, Math.min(1, (m - i) * p)); out[k] = running; });
  return out;
}

/** Paired date-cluster bootstrap of a difference in means (a minus b) over the union of dates. */
export function pairedMeanDifference(a: readonly { date: string; value: number }[], b: readonly { date: string; value: number }[], draws = 2000, seed = 20261223) {
  const groups = new Map<string, { a: number; an: number; b: number; bn: number }>();
  for (const [rows, side] of [[a, 'a'], [b, 'b']] as const) for (const r of rows) { const g = groups.get(r.date) ?? { a: 0, an: 0, b: 0, bn: 0 }; if (side === 'a') { g.a += r.value; g.an++; } else { g.b += r.value; g.bn++; } groups.set(r.date, g); }
  const gs = [...groups.values()], t = gs.reduce((s, g) => ({ a: s.a + g.a, an: s.an + g.an, b: s.b + g.b, bn: s.bn + g.bn }), { a: 0, an: 0, b: 0, bn: 0 });
  const difference = t.an && t.bn ? t.a / t.an - t.b / t.bn : null;
  if (gs.length < 5 || difference === null) return { difference, clusters: gs.length, ci95: null as [number, number] | null };
  const random = rng(seed), out: number[] = [];
  for (let i = 0; i < draws; i++) { const s = { a: 0, an: 0, b: 0, bn: 0 }; for (let j = 0; j < gs.length; j++) { const g = gs[Math.floor(random() * gs.length)]; s.a += g.a; s.an += g.an; s.b += g.b; s.bn += g.bn; } if (s.an && s.bn) out.push(s.a / s.an - s.b / s.bn); }
  out.sort((x, y) => x - y); return { difference, clusters: gs.length, ci95: out.length ? [out[Math.floor(.025 * out.length)], out[Math.floor(.975 * out.length)]] as [number, number] : null };
}

const clvRows = (picks: readonly ComparisonPick[]) => picks.filter(p => p.clv !== null && p.result !== null).map(p => ({ date: p.date, value: p.clv! }));
/** The pre-registered measures for one population of picks. */
export function labMetrics(picks: readonly ComparisonPick[], slates?: number) {
  const m = comparisonMetrics(picks, slates), results: StakedResult[] = picks.map(p => ({ date: p.date, at: p.at, units: isDecided(p) ? flat(p) : 0, stakeAUD: p.stakeAUD, decided: isDecided(p) }));
  const pushes = picks.filter(p => p.result === 'push').length, voids = picks.filter(p => p.result === 'void').length, test = clusteredOneSided(clvRows(picks));
  return { ...m, pushes, voids, flatROI: m.flatPerPick, maxDrawdown: drawdowns(results), clvTest: test };
}

/** Checkpoints of one strategy against Strict and the coin-flip control over the same period. */
export function labCheckpoints(picks: readonly ComparisonPick[], strict: readonly ComparisonPick[], control: readonly ComparisonPick[]) {
  const ordered = [...picks].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)), decided = ordered.filter(isDecided);
  return LAB_CHECKPOINTS.map(n => {
    if (decided.length < n) return { n, reached: false as const, decided: decided.length };
    const through = decided[n - 1].at, from = ordered[0].at, within = (p: ComparisonPick) => p.at >= from && p.at <= through;
    const v = ordered.filter(p => p.at <= through), s = strict.filter(within), c = control.filter(within), mv = labMetrics(v);
    return {
      n, reached: true as const, decided: decided.length, from, through, metrics: mv,
      vsStrict: { flatPerPick: pairedFlatDifference(v, s), meanCLV: pairedMeanDifference(clvRows(v), clvRows(s)) },
      vsControl: { flatPerPick: pairedFlatDifference(v, c), meanCLV: pairedMeanDifference(clvRows(v), clvRows(c)), controlFlatPerPick: labMetrics(c).flatPerPick },
    };
  });
}
export type LabCheckpoint = ReturnType<typeof labCheckpoints>[number];

/** The fixed promotion test at 250 decided picks. All three must hold; the result is a proposal to the owner only. */
export function promotionTest(checkpoint: LabCheckpoint, holmAdjustedP: number | null) {
  if (!checkpoint.reached || checkpoint.n !== PROMOTION_CHECKPOINT) return null;
  const m = checkpoint.metrics, control = checkpoint.vsControl.controlFlatPerPick;
  const criteria = {
    holmAdjustedCLVAboveZero: holmAdjustedP === null || m.meanCLV === null ? null : m.meanCLV > 0 && holmAdjustedP < ALPHA,
    claimedWithin5Points: m.claimedMinusRealisedPts === null ? null : Math.abs(m.claimedMinusRealisedPts) <= MAX_CLAIMED_GAP_POINTS,
    flatBeatsCoinFlip: m.flatPerPick === null || control === null ? null : m.flatPerPick > control,
  };
  return { criteria, holmAdjustedP, proposeForLive: Object.values(criteria).every(c => c === true), ownerApprovalRequired: true as const, automaticPromotion: false as const };
}

/** Review status shown in the table. */
export function reviewStatus(checkpoints: readonly LabCheckpoint[], promotion: ReturnType<typeof promotionTest>) {
  if (promotion?.proposeForLive) return 'flagged' as const;
  const reached = checkpoints.filter(c => c.reached).map(c => c.n);
  return reached.length ? `${Math.max(...reached)} reached` as const : 'collecting' as const;
}

export { clusteredMean };
