// Capped daily test (Lab amendment 11, owner request of 27 December 2026; amendment 12 adds the Legacy A line; amendment 14
// runs it for every strategy and parlay, ranking picks from the same check by value). Paper only,
// never placed or delivered. The same picks as each line's strategies, sized as the owner would bet them: the "Aggressive earned" stake rule
// (lab-stake-variants/1), with at most A$500 staked per slate in total. Bets are taken in the order they were registered,
// so a later bet never displaces an earlier one (what a person could actually do); once the day's A$500 is used, the rest
// of that slate's picks are skipped and counted. Derived when the Lab is read (never stored), in time order, no look-ahead.
import { hash, ms } from '../core/domain';
import { LAB_STAKE_VARIANTS, earnedMultiplier, earnedStake, type VariantPick } from './stake-variants';
import type { LabStrategyId } from './policy';

export const LAB_CAPPED = Object.freeze({
  version: 'lab-capped-daily/3',
  startingBalanceAUD: 5000,
  dailyLimitAUD: 500,
  sizing: LAB_STAKE_VARIANTS.version + ' earned',
  // Each line combines one or more strategies' picks (amendment 12: Legacy A, retired 24 Dec, then its successor Legacy A v2;
  // their picks never overlap in time). A pick from the same evaluation in two of a line's strategies is bet once.
  lines: [
    { id: 'agreement', name: 'Agreement', from: ['agreement'] as readonly LabStrategyId[] },
    { id: 'opus-agreement', name: 'Opus · Agreement', from: ['opus-agreement'] as readonly LabStrategyId[] },
    { id: 'legacy-a-line', name: 'Legacy A + Legacy A v2', from: ['legacy-a', 'legacy-a-v2'] as readonly LabStrategyId[] },
  ],
  order: 'registration time; picks registered at the same check are taken best value score first (amendment 14); a bet that would pass the day’s A$500 is cut to what is left (rounded down to $5) or skipped below $10, and once the A$500 is used every later pick that day is skipped',
  valueScore: 'conservative EV: the strategy’s own expected profit per $1 staked after its shrinkage and pessimistic adjustment (for a parlay: claimed win chance × price − 1). Higher is better; a pick with none ranks last.',
  everyStrategy: true,
  day: 'the Lab slate (Melbourne operating date)',
  settlement: LAB_STAKE_VARIANTS.settlement,
  paperOnly: true,
  fittedToOutcomes: false,
});
export const LAB_CAPPED_HASH = hash(LAB_CAPPED);

export interface CappedDay { slate: string; bets: number; skipped: number; stakedAUD: number; won: number; lost: number; pending: number; profitAUD: number; balanceAUD: number }
export interface CappedPick { stakeAUD: number | null; skipped: boolean; rank: number; of: number; score: number | null }
export interface CappedResult { strategy: string; from: readonly string[]; name: string; picks: Record<string, CappedPick>; balanceAUD: number; profitAUD: number; stakedAUD: number; roiPct: number | null; maxDrawdownPct: number; bets: number; skipped: number; averageStakeAUD: number | null; largestDayAUD: number; multiplier: number; days: CappedDay[] }

const SETTLE_FALLBACK_MS = 3 * 3600000;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** One strategy's picks under the earned rule with the daily A$500 limit. */
export const valueScore = (p: VariantPick) => typeof p.conservativeEV === 'number' && Number.isFinite(p.conservativeEV) ? p.conservativeEV : null;
const byValue = (a: VariantPick, b: VariantPick) => (valueScore(b) ?? -Infinity) - (valueScore(a) ?? -Infinity) || a.id.localeCompare(b.id);

export function cappedDaily(strategy: string, name: string, picks: readonly VariantPick[], from: readonly string[] = [strategy]): CappedResult {
  const C = LAB_CAPPED, E = LAB_STAKE_VARIANTS.earned, ordered = [...picks].sort((a, b) => ms(a.at) - ms(b.at) || byValue(a, b));
  // Rank within each check (same slate and registration time): 1 is the best value.
  const out: Record<string, CappedPick> = {}, batches = new Map<string, VariantPick[]>();
  for (const p of ordered) { const k = p.slate + '|' + ms(p.at); (batches.get(k) ?? batches.set(k, []).get(k)!).push(p); }
  for (const b of batches.values()) b.forEach((p, i) => { out[p.id] = { stakeAUD: null, skipped: false, rank: i + 1, of: b.length, score: valueScore(p) }; });
  const rankOf = (p: VariantPick) => out[p.id].rank;
  type Ev = { t: number; kind: 0 | 1; p: VariantPick };
  const events: Ev[] = [];
  for (const p of ordered) { events.push({ t: ms(p.at), kind: 0, p }); if (p.result) events.push({ t: ms(p.settledAt ?? new Date(ms(p.startsAt) + SETTLE_FALLBACK_MS).toISOString()), kind: 1, p }); }
  events.sort((a, b) => a.t - b.t || b.kind - a.kind || rankOf(a.p) - rankOf(b.p) || a.p.id.localeCompare(b.p.id));
  let balance: number = C.startingBalanceAUD, peak = balance, maxDD = 0;
  const stake = new Map<string, number>(), open = new Map<string, number>(), day = new Map<string, CappedDay>();
  const dayOf = (slate: string) => day.get(slate) ?? day.set(slate, { slate, bets: 0, skipped: 0, stakedAUD: 0, won: 0, lost: 0, pending: 0, profitAUD: 0, balanceAUD: balance }).get(slate)!;
  for (const e of events) {
    const d = dayOf(e.p.slate);
    if (e.kind === 0) {
      let s = earnedStake(e.p, { balance, peak, openOnSlate: open.get(e.p.slate) ?? 0 }, earnedMultiplier(ordered, e.t));
      const left = C.dailyLimitAUD - d.stakedAUD;
      if (s > left) s = Math.floor(left / E.roundToAUD) * E.roundToAUD;
      if (s < E.minimumAUD) { d.skipped++; out[e.p.id].skipped = true; continue; }
      stake.set(e.p.id, s); out[e.p.id].stakeAUD = s; open.set(e.p.slate, (open.get(e.p.slate) ?? 0) + s); d.bets++; d.stakedAUD += s;
      if (!e.p.result) d.pending++;
    } else {
      const s = stake.get(e.p.id); if (s === undefined) continue;
      open.set(e.p.slate, (open.get(e.p.slate) ?? 0) - s);
      const pl = round2(s * (e.p.units ?? 0)); balance = round2(balance + pl); peak = Math.max(peak, balance); maxDD = Math.max(maxDD, peak > 0 ? (peak - balance) / peak : 0);
      d.profitAUD = round2(d.profitAUD + pl); d.balanceAUD = balance;
      if ((e.p.units ?? 0) > 0) d.won++; else if ((e.p.units ?? 0) < 0) d.lost++;
    }
  }
  const days = [...day.values()].filter(d => d.bets || d.skipped).sort((a, b) => b.slate.localeCompare(a.slate));
  const staked = days.reduce((n, d) => n + d.stakedAUD, 0), bets = days.reduce((n, d) => n + d.bets, 0);
  const settled = ordered.filter(p => p.result && stake.has(p.id)).reduce((n, p) => n + stake.get(p.id)!, 0), profit = round2(balance - C.startingBalanceAUD);
  return { strategy, from, name, picks: out, balanceAUD: balance, profitAUD: profit, stakedAUD: round2(staked), roiPct: settled > 0 ? round2(profit / settled * 100) : null, maxDrawdownPct: round2(maxDD * 100), bets, skipped: days.reduce((n, d) => n + d.skipped, 0), averageStakeAUD: bets ? round2(staked / bets) : null, largestDayAUD: Math.max(0, ...days.map(d => d.stakedAUD)), multiplier: earnedMultiplier(ordered, Date.now()), days };
}
