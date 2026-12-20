// Date-clustered summaries of per-row statistics. Correlated player-games on one
// date never multiply the effective sample.
import { rng } from '../research/distributions';

/** Ratio mean and date-cluster robust standard error of a per-row statistic. */
export function clusterMean<T>(rows: readonly T[], value: (r: T) => number, cluster: (r: T) => string) {
  const g = new Map<string, { n: number; s: number }>();
  for (const r of rows) { const k = cluster(r), x = g.get(k) ?? { n: 0, s: 0 }; x.n++; x.s += value(r); g.set(k, x); }
  const groups = [...g.values()], N = rows.length, D = groups.length, mean = N ? groups.reduce((a, x) => a + x.s, 0) / N : NaN;
  const se = D > 1 ? Math.sqrt(groups.reduce((a, x) => a + (x.s - mean * x.n) ** 2, 0) * D / (D - 1)) / N : Infinity;
  return { mean, se, n: N, clusters: D };
}

/** Cluster bootstrap of the mean of a per-row statistic; returns [2.5%, 97.5%] and the cluster count. */
export function clusterInterval<T>(rows: readonly T[], value: (r: T) => number, cluster: (r: T) => string, draws = 2000, seed = 20261219) {
  const groups = new Map<string, { n: number; sum: number }>();
  for (const r of rows) { const k = cluster(r), g = groups.get(k) ?? { n: 0, sum: 0 }; g.n++; g.sum += value(r); groups.set(k, g); }
  const a = [...groups.values()], random = rng(seed), samples: number[] = [];
  if (a.length < 5) return { clusters: a.length, interval95: null as [number, number] | null };
  for (let i = 0; i < draws; i++) { let n = 0, sum = 0; for (let k = 0; k < a.length; k++) { const g = a[Math.floor(random() * a.length)]; n += g.n; sum += g.sum; } samples.push(sum / n); }
  samples.sort((x, y) => x - y);
  return { clusters: a.length, interval95: [samples[Math.floor(.025 * draws)], samples[Math.floor(.975 * draws)]] as [number, number] };
}
