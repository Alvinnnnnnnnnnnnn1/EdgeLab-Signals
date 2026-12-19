// E6 feasibility (retrospective, SEEN dates; design input only).
//   node --import tsx scripts/forecasting-review/analyse-e6-feasibility.ts
// Uses the private recomputed selection-model rows (.local/forecasting-review/projection.jsonl.gz):
//  1. One-sided alternate fair price: does the same book's power-method exponent on the same player-game's
//     standard line give a calibrated fair probability for its alternate lines?
//  2. Average optimal shrinkage weight: logistic regression of outcomes on logit(market) and
//     logit(projection) - logit(market); the second coefficient is the average weight E6 would apply.
// Writes .local/forecasting-review/e6-feasibility.json (aggregates only).
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { clusterInterval } from './analyse';
import { logistic } from './analyse-market';
import { logit, oneSidedFair, powerExponent } from './shrinkage';
import type { QuoteRow } from './analyse-projection';

const DIR = '.local/forecasting-review';
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
const r4 = (x: number) => Number.isFinite(x) ? +x.toFixed(4) : null;

export function feasibility(quotes: QuoteRow[]) {
  const decided = quotes.filter(q => q.result === 'won' || q.result === 'lost');
  // Power exponent per (player-game, prop, book) from its standard two-sided line(s).
  const kBy = new Map<string, number[]>();
  for (const q of decided) if (q.market === 'standard' && q.side === 'over' && q.oppOdds) { const key = `${q.fx}|${q.pl}|${q.prop}|${q.book}`; (kBy.get(key) ?? kBy.set(key, []).get(key)!).push(powerExponent(q.odds, q.oppOdds)); }
  const alt = decided.filter(q => q.market !== 'standard').map(q => { const ks = kBy.get(`${q.fx}|${q.pl}|${q.prop}|${q.book}`); return ks ? { q, fair: oneSidedFair(q.odds, mean(ks)), implied: 1 / q.odds } : null; }).filter((x): x is NonNullable<typeof x> => !!x && x.fair > 0 && x.fair < 1);
  const bins = [0, .1, .2, .3, .4, .5, .6, .7, .8, .9, 1.0001].slice(0, -1).map((lo, i, a) => { const hi = i + 1 < a.length ? a[i + 1] : 1.0001, rs = alt.filter(x => x.fair >= lo && x.fair < hi); return rs.length < 30 ? null : { bin: `${lo.toFixed(1)}–${Math.min(1, hi).toFixed(1)}`, n: rs.length, meanFair: r4(mean(rs.map(x => x.fair))), meanImplied: r4(mean(rs.map(x => x.implied))), hitRate: r4(mean(rs.map(x => x.q.result === 'won' ? 1 : 0))) }; }).filter(Boolean);
  const weight = (rows: { hit: number; k: number; m: number; d: string }[]) => {
    const fit = (rs: typeof rows) => logistic(rs.map(r => [r.k, r.m - r.k]), rs.map(r => r.hit));
    const b = fit(rows); if (!b) return null;
    // Date-cluster bootstrap of the weight (200 draws).
    const by = new Map<string, typeof rows>(); for (const r of rows) (by.get(r.d) ?? by.set(r.d, []).get(r.d)!).push(r);
    const groups = [...by.values()], ws: number[] = []; let seed = 20261219; const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 200; i++) { const rs: typeof rows = []; for (let g = 0; g < groups.length; g++) rs.push(...groups[Math.floor(rand() * groups.length)]); const c = fit(rs); if (c) ws.push(c[2]); }
    ws.sort((a, c) => a - c);
    return { n: rows.length, dates: groups.length, marketCoefficient: r4(b[1]), weight: r4(b[2]), weight95: ws.length > 150 ? [r4(ws[Math.floor(.025 * ws.length)]), r4(ws[Math.floor(.975 * ws.length)])] : null };
  };
  const cond = (q: QuoteRow) => q.projWin / Math.max(1e-9, 1 - (q.projPush ?? 0));
  const std = decided.filter(q => q.market === 'standard' && q.oppOdds).map(q => ({ hit: q.result === 'won' ? 1 : 0, k: logit((1 / q.odds) / (1 / q.odds + 1 / q.oppOdds!)), m: logit(cond(q)), d: q.d }));
  const altRows = alt.map(x => ({ hit: x.q.result === 'won' ? 1 : 0, k: logit(x.fair), m: logit(cond(x.q)), d: x.q.d }));
  const selectedStd = decided.filter(q => q.market === 'standard' && q.oppOdds && q.odds >= 1.75 && q.projEV > 0 && q.projConsEV > 0 && q.gates.median).map(q => ({ hit: q.result === 'won' ? 1 : 0, k: logit((1 / q.odds) / (1 / q.odds + 1 / q.oppOdds!)), m: logit(cond(q)), d: q.d }));
  return {
    alternateFairPrice: { matched: alt.length, alternatesDecided: decided.filter(q => q.market !== 'standard').length, meanFair: r4(mean(alt.map(x => x.fair))), meanImplied: r4(mean(alt.map(x => x.implied))), hitRate: r4(mean(alt.map(x => x.q.result === 'won' ? 1 : 0))), hit95: clusterInterval(alt, x => x.q.result === 'won' ? 1 : 0, x => x.q.d).interval95?.map(r4) ?? null, bins },
    shrinkageWeight: { standardAll: weight(std), standardWouldQualify: weight(selectedStd), alternateAll: weight(altRows) },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = gunzipSync(readFileSync(`${DIR}/projection.jsonl.gz`)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.kind === 'quote');
  const out = feasibility(rows);
  writeFileSync(`${DIR}/e6-feasibility.json`, JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
}
