// Compact forecast records: a quantised PMF (integer units of 1e-5, trimmed of
// zero tails, summing exactly to 100000), the input-manifest hash and the
// registry identity. Each record must stay at or below 2 KB.
export const RECORD_LIMIT_BYTES = 2048;
const UNIT = 100000;

export interface CompactPMF { o: number; q: number[] }

export function quantisePMF(pmf: readonly number[]): CompactPMF {
  const total = pmf.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
  if (!(total > 0)) throw Error('PMF_EMPTY');
  // Largest-remainder rounding: every bin is within one unit (1e-5) of its exact share.
  const exact = pmf.map(p => (Number.isFinite(p) && p > 0 ? p : 0) / total * UNIT), q = exact.map(Math.floor);
  let left = UNIT - q.reduce((a, b) => a + b, 0);
  for (const i of exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(x => x[1])) { if (left <= 0) break; q[i]++; left--; }
  const first = q.findIndex(x => x > 0), last = q.length - 1 - [...q].reverse().findIndex(x => x > 0);
  return { o: first, q: q.slice(first, last + 1) };
}

export function expandPMF(c: CompactPMF): number[] {
  if (!Number.isInteger(c.o) || c.o < 0 || !c.q.length || c.q.some(x => !Number.isInteger(x) || x < 0) || c.q.reduce((a, b) => a + b, 0) !== UNIT) throw Error('COMPACT_PMF_INVALID');
  return [...Array(c.o).fill(0), ...c.q.map(x => x / UNIT)];
}

export interface ShadowRecord {
  v: 1;
  model: string; artifact: string;
  event: string; player: string; team: string; prop: string;
  startsAt: string; registeredAt: string; cutoff: string;
  inputHash: string;
  pmf: CompactPMF;
  minutesMean: number | null;
}

export function encodeRecord(r: ShadowRecord) {
  const text = JSON.stringify(r), bytes = Buffer.byteLength(text);
  if (bytes > RECORD_LIMIT_BYTES) throw Error('FORECAST_RECORD_OVER_2KB:' + bytes);
  return text;
}
