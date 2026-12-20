// Part A (20 Dec 2026): why does the variable shadow allocation beat flat staking?
//   node --import tsx scripts/forecasting-review/analyse-shadow-sizing.ts            shadow cohorts (guarded, read-only)
//   node --import tsx scripts/forecasting-review/analyse-shadow-sizing.ts --retro    would-qualify recomputed quotes
//
// Decision rule (fixed before results): adopt weighted units only if the retrospective date-clustered CI
// of weighted-minus-flat ROI excludes zero AND the shadow result points the same way.
// Aggregates only; nothing is written outside .local/forecasting-review/.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { rng } from '../../src/research/distributions';
import { account, type Position, type Revision } from '../../src/shadow-models/ledger';
import { SHADOW_ALLOCATION } from '../../src/shadow-models/allocation';
import { openReadOnly } from './ro';
import { openGuard, waitForClear } from './guard';

export interface Bet { date: string; odds: number; cev: number; units: number; stake: number }

const FIXED_BALANCE = 500000; // cents; removes compounding
const cap = (b: number) => Math.min(SHADOW_ALLOCATION.maximumStakeCents, b * SHADOW_ALLOCATION.maximumCapitalFraction);
/** The frozen paper allocation at a fixed balance, with optional fixed odds or fixed conservative EV. */
export function allocation(odds: number, cev: number, balance = FIXED_BALANCE) {
  return Math.floor(Math.min(cap(balance), balance * SHADOW_ALLOCATION.fractionalKelly * Math.max(0, cev) / (odds - 1)));
}
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : NaN; };

/** Weighted ROI (sum stake*units / sum stake) minus flat ROI (mean units). Zero-stake bets drop out of the weighted ROI. */
export function weightedMinusFlat(bets: readonly Bet[], stake: (b: Bet) => number) {
  let su = 0, s = 0, u = 0;
  for (const b of bets) { const w = stake(b); su += w * b.units; s += w; u += b.units; }
  return { weighted: s ? su / s : NaN, flat: bets.length ? u / bets.length : NaN, diff: s && bets.length ? su / s - u / bets.length : NaN };
}

/** Date-cluster bootstrap CI of the difference, and a permutation p-value shuffling stakes within each date. */
export function inference(bets: readonly Bet[], stake: (b: Bet) => number, draws = 4000, seed = 20261220) {
  const point = weightedMinusFlat(bets, stake), byDate = new Map<string, Bet[]>();
  for (const b of bets) (byDate.get(b.date) ?? byDate.set(b.date, []).get(b.date)!).push(b);
  const dates = [...byDate.values()], random = rng(seed), boot: number[] = [];
  for (let i = 0; i < draws && dates.length >= 5; i++) { // fewer than five date clusters cannot support an interval
    const sample: Bet[] = []; for (let k = 0; k < dates.length; k++) sample.push(...dates[Math.floor(random() * dates.length)]);
    const d = weightedMinusFlat(sample, stake).diff; if (Number.isFinite(d)) boot.push(d);
  }
  boot.sort((a, b) => a - b);
  const stakes = new Map(bets.map(b => [b, stake(b)]));
  let extreme = 0, perms = 0;
  for (let i = 0; i < draws; i++) {
    const shuffled = new Map<Bet, number>();
    for (const group of dates) { const w = group.map(b => stakes.get(b)!); for (let k = w.length - 1; k > 0; k--) { const j = Math.floor(random() * (k + 1)); [w[k], w[j]] = [w[j], w[k]]; } group.forEach((b, k) => shuffled.set(b, w[k])); }
    const d = weightedMinusFlat(bets, b => shuffled.get(b)!).diff; if (!Number.isFinite(d)) continue;
    perms++; if (Math.abs(d) >= Math.abs(point.diff) - 1e-12) extreme++;
  }
  const ci = boot.length >= 100 ? [boot[Math.floor(.025 * boot.length)], boot[Math.floor(.975 * boot.length)]] as [number, number] : null;
  return { n: bets.length, dates: dates.length, ...point, ci95: ci, excludesZero: ci ? ci[0] > 0 || ci[1] < 0 : false, permutationP: perms ? (extreme + 1) / (perms + 1) : null };
}

export function decompose(bets: readonly Bet[]) {
  const medOdds = median(bets.map(b => b.odds)), medCev = median(bets.map(b => b.cev));
  return {
    actual: inference(bets, b => b.stake),
    fixedBalance: inference(bets, b => allocation(b.odds, b.cev)),
    evOnly: { fixedOdds: medOdds, ...inference(bets, b => allocation(medOdds, b.cev)) },
    oddsOnly: { fixedCev: medCev, ...inference(bets, b => allocation(b.odds, medCev)) },
  };
}

const OUT_DIR = '.local/forecasting-review';
/** US game date: tip-off minus 8 hours, so a 23:00 UTC and a 00:30 UTC tip on the same night share a date. */
export const usGameDate = (startsAt: string) => new Date(Date.parse(startsAt) - 8 * 3600_000).toISOString().slice(0, 10);
const units = (result: string, odds: number) => result === 'won' ? odds - 1 : result === 'lost' ? -1 : 0;

async function shadow() {
  const guard = openGuard(), db = openReadOnly('.local/high-volume-20261128/opportunities.sqlite');
  try {
    await waitForClear(guard, { others: [db] });
    const data = db.batch(() => db.all<{ id: string; strategy: string }>('SELECT id, strategy FROM shadow_cohorts ORDER BY at').map(c => ({
      strategy: c.strategy,
      positions: db.all<{ body: string }>('SELECT body FROM shadow_positions WHERE cohort_id=? ORDER BY at,id LIMIT 2000', c.id).map(r => JSON.parse(r.body)),
      revisions: db.all<{ body: string }>('SELECT g.body FROM shadow_grades g JOIN shadow_positions p ON p.id=g.position_id WHERE p.cohort_id=? ORDER BY g.at,g.rowid LIMIT 2000', c.id).map(r => JSON.parse(r.body) as Revision),
    })));
    const out: Record<string, unknown> = {};
    for (const c of data) {
      const a = account(c.positions as Position[], c.revisions), latest = new Map<string, Revision>();
      for (const r of c.revisions) { const o = latest.get(r.positionId); if (!o || o.at < r.at) latest.set(r.positionId, r); }
      const bets: Bet[] = c.positions.flatMap((p: any) => { const r = latest.get(p.id); return r && r.result !== 'void' ? [{ date: usGameDate(p.startsAt), odds: p.odds, cev: p.allocation.conservativeEV, units: units(r.result, p.odds), stake: p.stakeCents }] : []; });
      const settled = a.won + a.lost + a.push + a.voided;
      out[c.strategy] = {
        account: { settled, won: a.won, lost: a.lost, push: a.push, voided: a.voided, pending: a.pending, profitCents: a.profitCents, flatProfitCents: a.flatProfitCents, turnoverCents: a.turnoverCents, drawdownCents: a.drawdownCents,
          variableROI: a.roi, flatROI: settled - a.voided ? a.flatProfitCents / (500 * (settled - a.voided)) : null },
        decomposition: decompose(bets),
      };
    }
    return out;
  } finally { db.close(); guard.close(); }
}

function retro() {
  const rows = gunzipSync(readFileSync(`${OUT_DIR}/projection.jsonl.gz`)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter((r: any) => r.kind === 'quote');
  const wq = rows.filter((r: any) => Object.values(r.gates).every(Boolean) && (r.result === 'won' || r.result === 'lost' || r.result === 'push'));
  const bets: Bet[] = wq.map((r: any) => ({ date: r.d, odds: r.odds, cev: r.projConsEV, units: units(r.result, r.odds), stake: allocation(r.odds, r.projConsEV) }));
  // Sensitivity: one bet per player-fixture (the shadow rule), keeping the highest conservative EV.
  const best = new Map<string, any>(); for (const r of wq) { const k = r.fx + '|' + r.pl, o = best.get(k); if (!o || r.projConsEV > o.projConsEV) best.set(k, r); }
  const dedup: Bet[] = [...best.values()].map((r: any) => ({ date: r.d, odds: r.odds, cev: r.projConsEV, units: units(r.result, r.odds), stake: allocation(r.odds, r.projConsEV) }));
  return { quoteSides: rows.length, wouldQualifySettled: wq.length, primary: decompose(bets), onePerPlayerFixture: { n: dedup.length, ...decompose(dedup) } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const run = process.argv.includes('--retro') ? Promise.resolve(retro()) : shadow();
  run.then(r => { mkdirSync(OUT_DIR, { recursive: true }); const f = `${OUT_DIR}/shadow-sizing${process.argv.includes('--retro') ? '-retro' : ''}.json`; writeFileSync(f, JSON.stringify(r, null, 1)); console.log(JSON.stringify(r, null, 1)); })
    .catch(e => { console.error(e); process.exit(1); });
}
