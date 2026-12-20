// Proper scores now live in the evaluation library (src/forecast-eval/scoring.ts).
// The de-vig helpers stay here: they are market benchmarks for the review scripts,
// and the evaluation library is kept free of market code (owner decision, 19 Dec 2026).
export { cdfAt, pitShare, scoreCount, pitHistogram, overProbability, type CountScore } from '../../src/forecast-eval/scoring';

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
