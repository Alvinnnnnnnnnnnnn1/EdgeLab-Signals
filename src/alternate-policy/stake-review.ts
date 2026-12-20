// Stake-weighted versus flat results, date-clustered. Used by the v2.2.2 backtest, the
// dashboard and the pre-registered reviews at 100 and 250 decided picks (live, Shadow A
// and Shadow B separately). Flat results stay primary; this is a comparison only.
import { rng } from '../research/distributions';

export interface StakedResult { date: string; at: string; units: number; stakeAUD: number | null; decided: boolean }

const roi = (g: { units: number; n: number; stakeUnits: number; stake: number }) => ({ flat: g.n ? g.units / g.n : NaN, stake: g.stake ? g.stakeUnits / g.stake : NaN });

/** Flat ROI (units per decided pick), stake ROI (stake P/L over staked turnover) and their difference,
 * each with a date-cluster bootstrap 95% interval (null with fewer than 5 dates). */
export function stakeVsFlat(rows: readonly StakedResult[], draws = 2000, seed = 20261220) {
  const decided = rows.filter(r => r.decided), groups = new Map<string, { units: number; n: number; stakeUnits: number; stake: number }>();
  for (const r of decided) {
    const g = groups.get(r.date) ?? { units: 0, n: 0, stakeUnits: 0, stake: 0 };
    g.units += r.units; g.n++; if (typeof r.stakeAUD === 'number') { g.stakeUnits += r.stakeAUD * r.units; g.stake += r.stakeAUD; }
    groups.set(r.date, g);
  }
  const a = [...groups.values()], total = a.reduce((t, g) => ({ units: t.units + g.units, n: t.n + g.n, stakeUnits: t.stakeUnits + g.stakeUnits, stake: t.stake + g.stake }), { units: 0, n: 0, stakeUnits: 0, stake: 0 });
  const point = roi(total), out = { decided: decided.length, staked: decided.filter(r => typeof r.stakeAUD === 'number').length, clusters: a.length, flatROI: point.flat, stakeROI: point.stake, difference: point.stake - point.flat, flatUnits: total.units, stakeProfitAUD: total.stakeUnits, stakeTurnoverAUD: total.stake, flatCI95: null as [number, number] | null, stakeCI95: null as [number, number] | null, differenceCI95: null as [number, number] | null };
  if (a.length < 5) return out;
  const random = rng(seed), f: number[] = [], s: number[] = [], d: number[] = [];
  for (let i = 0; i < draws; i++) {
    const t = { units: 0, n: 0, stakeUnits: 0, stake: 0 };
    for (let k = 0; k < a.length; k++) { const g = a[Math.floor(random() * a.length)]; t.units += g.units; t.n += g.n; t.stakeUnits += g.stakeUnits; t.stake += g.stake; }
    const r = roi(t); f.push(r.flat); s.push(r.stake); d.push(r.stake - r.flat);
  }
  const ci = (x: number[]) => { const y = x.filter(Number.isFinite).sort((p, q) => p - q); return y.length ? [y[Math.floor(.025 * y.length)], y[Math.floor(.975 * y.length)]] as [number, number] : null; };
  return { ...out, flatCI95: ci(f), stakeCI95: ci(s), differenceCI95: ci(d) };
}

/** Largest peak-to-trough drop of cumulative results in time order: flat in units, stake in dollars. */
export function drawdowns(rows: readonly StakedResult[]) {
  let flat = 0, flatPeak = 0, flatDD = 0, stake = 0, stakePeak = 0, stakeDD = 0;
  for (const r of [...rows].filter(r => r.decided).sort((a, b) => a.at.localeCompare(b.at))) {
    flat += r.units; flatPeak = Math.max(flatPeak, flat); flatDD = Math.max(flatDD, flatPeak - flat);
    if (typeof r.stakeAUD === 'number') { stake += r.stakeAUD * r.units; stakePeak = Math.max(stakePeak, stake); stakeDD = Math.max(stakeDD, stakePeak - stake); }
  }
  return { flatUnits: flatDD, stakeAUD: stakeDD };
}

export const REVIEW_POINTS = [100, 250] as const;
/** Pre-registered reviews: the first n decided picks in time order. At 250, a difference interval entirely
 * below zero is flagged for the owner; nothing changes automatically. */
export function stakeReviews(rows: readonly StakedResult[]) {
  const decided = [...rows].filter(r => r.decided).sort((a, b) => a.at.localeCompare(b.at));
  return REVIEW_POINTS.map(n => {
    if (decided.length < n) return { n, reached: false as const, progress: decided.length };
    const r = stakeVsFlat(decided.slice(0, n));
    return { n, reached: true as const, progress: decided.length, ...r, ownerFlag: n === 250 && !!r.differenceCI95 && r.differenceCI95[1] < 0 };
  });
}

export function stakeBucket(stakeAUD: number | null) { return stakeAUD === null ? 'none' : stakeAUD === 10 ? '$10' : stakeAUD <= 40 ? '$15-40' : stakeAUD <= 95 ? '$45-95' : '$100'; }
