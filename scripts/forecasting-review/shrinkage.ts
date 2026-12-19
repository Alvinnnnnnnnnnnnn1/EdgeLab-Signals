// Reference implementation (design, Phase 2, E6): selection-stage shrinkage of estimated edges towards
// the de-vigged market price, in proportion to estimation noise. Pure functions, no I/O.
//
// Owner decision, 19 Dec 2026: market prices may be used in the SELECTION stage for this shrinkage only.
// Forecast models stay market-free, and forecast-accuracy evaluation uses the unshrunk forecast. Nothing
// here may feed a forecast model or a forecast score.
//
// Model (logit scale): the forecast's logit m = logit(p) is a noisy estimate of the true logit; the market's
// logit k = logit(q) is the prior centre. With noise variance s2 = lambda * v + s0 (v: variance of the
// forecast's own parameter draws on the logit scale; s0: misspecification floor) and signal variance tau2
// (how far truth departs from the market), the posterior centre is k + w (m - k) with w = tau2 / (tau2 + s2).
// lambda, s0 and tau2 are fitted by log loss on training dates only and frozen before held-out evaluation.

const EPS = 1e-6;
export const logit = (p: number) => { const x = Math.min(1 - EPS, Math.max(EPS, p)); return Math.log(x / (1 - x)); };
export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

export interface ShrinkParams { lambda: number; s0: number; tau2: number }
export interface ShrinkInput { p: number; draws: readonly number[]; q: number }

/** Variance of the forecast's conditional win probability draws, on the logit scale. */
export function drawVariance(draws: readonly number[]) {
  if (draws.length < 2) return 0;
  const z = draws.map(logit), m = z.reduce((a, b) => a + b, 0) / z.length;
  return z.reduce((a, b) => a + (b - m) ** 2, 0) / (z.length - 1);
}

export function shrink(x: ShrinkInput, k: ShrinkParams) {
  const s2 = k.lambda * drawVariance(x.draws) + k.s0, w = k.tau2 / (k.tau2 + s2), centre = logit(x.q);
  return { p: sigmoid(centre + w * (logit(x.p) - centre)), weight: w, noise: s2 };
}

/** Expected return per unit at decimal odds, conditional probability of winning given no push. */
export const shrunkEV = (pWinGivenNoPush: number, push: number, odds: number) => (1 - push) * (pWinGivenNoPush * odds - 1);

/** Grid fit by mean log loss on training rows (outcome 1 = selected side won; pushes excluded). */
export function fitShrinkage(rows: readonly (ShrinkInput & { hit: 0 | 1 })[], grid = {
  lambda: [0, 0.5, 1, 2, 4, 8], s0: [0, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6], tau2: [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1],
}) {
  let best: { params: ShrinkParams; logLoss: number } | null = null;
  for (const lambda of grid.lambda) for (const s0 of grid.s0) for (const tau2 of grid.tau2) {
    if (lambda === 0 && s0 === 0) continue;
    const params = { lambda, s0, tau2 }; let ll = 0;
    for (const r of rows) { const p = Math.min(1 - EPS, Math.max(EPS, shrink(r, params).p)); ll -= r.hit ? Math.log(p) : Math.log(1 - p); }
    ll /= rows.length;
    if (!best || ll < best.logLoss - 1e-12) best = { params, logLoss: ll };
  }
  return best!;
}

/** Fair over probability of a one-sided quote from the same book's power-method exponent on a
 *  two-sided line (a design approximation to be validated; alternate margins can differ). */
export function powerExponent(overOdds: number, underOdds: number) {
  const a = 1 / overOdds, b = 1 / underOdds; if (a + b <= 1) return 1;
  let lo = 1, hi = 50; for (let i = 0; i < 100; i++) { const k = (lo + hi) / 2; if (a ** k + b ** k > 1) lo = k; else hi = k; }
  return (lo + hi) / 2;
}
export const oneSidedFair = (odds: number, k: number) => (1 / odds) ** k;
