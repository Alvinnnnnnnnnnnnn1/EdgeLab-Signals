// Proper scores and calibration quantities for count predictive distributions.
//
// For a discrete forecast the PIT is not a single number. Following the
// non-randomised PIT of Czado, Gneiting & Held (2009, Biometrics 65:1254),
// each outcome y contributes the uniform distribution on [F(y-1), F(y)].
// Interval coverage is measured on the same basis: the share of that uniform
// mass inside [(1-c)/2, (1+c)/2]. This is exactly nominal for a calibrated
// count forecast, unlike "low <= y <= high" with inclusive quantiles, which is
// biased upward for discrete distributions (src/research/scoring.ts `covered80`).

export interface CountScore {
  mean: number; variance: number; crps: number; logScore: number;
  pitLow: number; pitHigh: number;
  cover50: number; cover80: number; cover95: number;
  /** Legacy inclusive 10%-90% quantile coverage, for comparison with stored reports. */
  legacyCover80: number;
}

export function cdfAt(pmf: readonly number[], k: number) { let c = 0; for (let i = 0; i <= Math.min(k, pmf.length - 1); i++) c += pmf[i]; return Math.min(1, c); }

/** Share of the PIT interval [lo, hi] lying inside [a, b] (point mass if lo === hi). */
export function pitShare(lo: number, hi: number, a: number, b: number) {
  if (hi - lo < 1e-12) return lo >= a && lo <= b ? 1 : 0;
  return Math.max(0, Math.min(hi, b) - Math.max(lo, a)) / (hi - lo);
}

export function scoreCount(pmf: readonly number[], y: number): CountScore {
  if (!Number.isInteger(y) || y < 0) throw Error('SCORE_OUTCOME_INVALID');
  const total = pmf.reduce((a, b) => a + b, 0);
  if (!pmf.length || pmf.some(p => !Number.isFinite(p) || p < 0) || Math.abs(total - 1) > 1e-6) throw Error('SCORE_PMF_INVALID');
  let cdf = 0, crps = 0, mean = 0, second = 0, low = -1, high = -1;
  for (let k = 0; k < pmf.length; k++) {
    cdf += pmf[k]; crps += (cdf - Number(y <= k)) ** 2; mean += k * pmf[k]; second += k * k * pmf[k];
    if (low < 0 && cdf >= .1) low = k; if (high < 0 && cdf >= .9) high = k;
  }
  // Outcomes beyond the stored support add (1 - 0)^2 per missing step only if F < 1 there; F reaches 1 at the end of support.
  if (y >= pmf.length) crps += (y - pmf.length + 1) * (1 - Math.min(1, cdf)) ** 2;
  const pitHigh = cdfAt(pmf, y), pitLow = y > 0 ? cdfAt(pmf, y - 1) : 0;
  const cover = (c: number) => pitShare(pitLow, pitHigh, (1 - c) / 2, (1 + c) / 2);
  return { mean, variance: Math.max(0, second - mean * mean), crps, logScore: -Math.log(Math.max(1e-12, pmf[y] ?? 0)), pitLow, pitHigh,
    cover50: cover(.5), cover80: cover(.8), cover95: cover(.95), legacyCover80: Number(y >= (low < 0 ? pmf.length - 1 : low) && y <= (high < 0 ? pmf.length - 1 : high)) };
}

/** Non-randomised PIT histogram over `bins` equal bins: expected mass per bin. */
export function pitHistogram(rows: readonly { pitLow: number; pitHigh: number }[], bins = 10) {
  const h = new Array<number>(bins).fill(0);
  for (const r of rows) for (let b = 0; b < bins; b++) h[b] += pitShare(r.pitLow, r.pitHigh, b / bins, (b + 1) / bins);
  return h.map(v => rows.length ? v / rows.length : 0);
}

/** P(Y > line) and P(Y = line) from a count PMF. */
export function overProbability(pmf: readonly number[], line: number) {
  let over = 0, push = 0;
  pmf.forEach((p, k) => { if (k > line) over += p; else if (k === line) push += p; });
  return { over, push };
}

/** Multiplicative de-vig of a two-way price pair; returns the over probability. */
export function devigMultiplicative(overOdds: number, underOdds: number) {
  const a = 1 / overOdds, b = 1 / underOdds; return a / (a + b);
}

/** Power de-vig: find k with (1/o)^k + (1/u)^k = 1; returns the over probability. */
export function devigPower(overOdds: number, underOdds: number) {
  const a = 1 / overOdds, b = 1 / underOdds;
  if (a + b <= 1) return a / (a + b);
  let lo = 1, hi = 50;
  for (let i = 0; i < 100; i++) { const k = (lo + hi) / 2; if (a ** k + b ** k > 1) lo = k; else hi = k; }
  return a ** ((lo + hi) / 2);
}
