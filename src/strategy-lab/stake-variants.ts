// Strategy Lab stake variants (Lab amendment 8, owner request of 25 December 2026). Paper only, never placed. The same picks
// and results under three ways of sizing, each on its own A$5,000 paper balance, so the owner can see which grows fastest
// without a large drop. Derived when the Lab is read (never stored), in time order with no look-ahead. Flat 1-unit results
// stay primary for the review; nothing here changes which picks are taken.
import { hash, ms } from '../core/domain';

export const LAB_STAKE_VARIANTS = Object.freeze({
  version: 'lab-stake-variants/1',
  startingBalanceAUD: 5000,
  flat: { name: 'Flat $10', rule: '$10 on every pick' },
  current: { name: 'Current', rule: 'the Lab suggested stake (lab-suggested-stake/2): ¼ Kelly on the strategy’s own conservative EV at a fixed $2,000, $10–$150' },
  earned: {
    name: 'Aggressive earned',
    rule: '½ Kelly on the strategy’s own conservative EV at its current balance, times an earned multiplier, capped at 3% of the balance per pick and 10% of the balance per slate, at least $10, rounded to $5; stakes halve while the balance is more than 20% below its peak',
    kellyMultiplier: 0.5,
    minimumAUD: 10,
    roundToAUD: 5,
    perPickMaxShare: 0.03,
    perSlateMaxShare: 0.10,
    drawdownBrake: { below: 0.8, factor: 0.5 },
    // Earned multiplier from the strategy's own record against the closing price, counting only picks whose games had
    // started before this pick was taken: fewer than 30 such picks → 1×.
    evidenceMinimumPicks: 30,
    multipliers: [{ meanVsCloseAtLeast: 0.02, multiplier: 3 }, { meanVsCloseAtLeast: 0, multiplier: 2 }, { meanVsCloseAtLeast: -0.03, multiplier: 1 }, { meanVsCloseAtLeast: -Infinity, multiplier: 0.5 }],
  },
  settlement: 'at the official final (or tip + 3 hours when its time is unknown)',
  paperOnly: true,
  fittedToOutcomes: false,
});
export const LAB_STAKE_VARIANTS_HASH = hash(LAB_STAKE_VARIANTS);

export interface VariantPick { id: string; at: string; slate: string; startsAt: string; odds: number; conservativeEV: number | null; units: number | null; result: string | null; settledAt: string | null; stakeAUD: number | null; marketCLV?: number | null }
export interface VariantResult { name: string; rule: string; balanceAUD: number; profitAUD: number; stakedAUD: number; roiPct: number | null; maxDrawdownPct: number; bets: number; averageStakeAUD: number | null; multiplier?: number }

const SETTLE_FALLBACK_MS = 3 * 3600000;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Runs one sizing rule over the picks in time order: stakes at registration, profit at settlement. */
function simulate(picks: readonly VariantPick[], size: (p: VariantPick, state: { balance: number; peak: number; openOnSlate: number; atMs: number }) => number) {
  type Ev = { t: number; kind: 0 | 1; p: VariantPick };
  const events: Ev[] = [];
  for (const p of picks) { events.push({ t: ms(p.at), kind: 0, p }); if (p.result) events.push({ t: ms(p.settledAt ?? new Date(ms(p.startsAt) + SETTLE_FALLBACK_MS).toISOString()), kind: 1, p }); }
  events.sort((a, b) => a.t - b.t || b.kind - a.kind || a.p.id.localeCompare(b.p.id));
  let balance: number = LAB_STAKE_VARIANTS.startingBalanceAUD, peak = balance, staked = 0, bets = 0, maxDD = 0;
  const stake = new Map<string, number>(), open = new Map<string, number>();
  for (const e of events) {
    if (e.kind === 0) {
      const s = Math.max(0, size(e.p, { balance, peak, openOnSlate: open.get(e.p.slate) ?? 0, atMs: e.t }));
      stake.set(e.p.id, s); open.set(e.p.slate, (open.get(e.p.slate) ?? 0) + s); if (s > 0) { staked += s; bets++; }
    } else {
      const s = stake.get(e.p.id) ?? 0; open.set(e.p.slate, (open.get(e.p.slate) ?? 0) - s);
      balance = round2(balance + s * (e.p.units ?? 0)); peak = Math.max(peak, balance); maxDD = Math.max(maxDD, peak > 0 ? (peak - balance) / peak : 0);
    }
  }
  const profit = round2(balance - LAB_STAKE_VARIANTS.startingBalanceAUD), settledStake = picks.filter(p => p.result).reduce((n, p) => n + (stake.get(p.id) ?? 0), 0);
  return { balanceAUD: balance, profitAUD: profit, stakedAUD: round2(staked), roiPct: settledStake > 0 ? round2(profit / settledStake * 100) : null, maxDrawdownPct: round2(maxDD * 100), bets, averageStakeAUD: bets ? round2(staked / bets) : null };
}

/** The earned multiplier for a pick taken at `atMs`, from the strategy's earlier picks against the close. */
export function earnedMultiplier(picks: readonly VariantPick[], atMs: number) {
  const E = LAB_STAKE_VARIANTS.earned, known = picks.filter(p => ms(p.startsAt) < atMs && typeof p.marketCLV === 'number' && Number.isFinite(p.marketCLV));
  if (known.length < E.evidenceMinimumPicks) return 1;
  const mean = known.reduce((n, p) => n + p.marketCLV!, 0) / known.length;
  return E.multipliers.find(m => mean >= m.meanVsCloseAtLeast)!.multiplier;
}

/** Earned stake for one pick given the running state. */
export function earnedStake(p: VariantPick, st: { balance: number; peak: number; openOnSlate: number }, multiplier: number) {
  const E = LAB_STAKE_VARIANTS.earned;
  if (!(p.odds > 1) || st.balance <= 0) return 0;
  const f = Math.max(0, p.conservativeEV ?? 0) / (p.odds - 1);
  let s = E.kellyMultiplier * f * st.balance * multiplier;
  if (st.balance < E.drawdownBrake.below * st.peak) s *= E.drawdownBrake.factor;
  s = Math.min(s, E.perPickMaxShare * st.balance);
  s = Math.max(E.minimumAUD, Math.round(s / E.roundToAUD) * E.roundToAUD);
  const room = E.perSlateMaxShare * st.balance - st.openOnSlate;
  if (s > room) s = Math.floor(room / E.roundToAUD) * E.roundToAUD;
  return s >= E.minimumAUD ? s : 0;
}

/** All three variants for one strategy's picks. */
export function stakeVariants(picks: readonly VariantPick[]): { flat: VariantResult; current: VariantResult; earned: VariantResult } {
  const V = LAB_STAKE_VARIANTS, ordered = [...picks].sort((a, b) => ms(a.at) - ms(b.at));
  let lastMultiplier = 1;
  const earned = simulate(ordered, (p, st) => { lastMultiplier = earnedMultiplier(ordered, st.atMs); return earnedStake(p, st, lastMultiplier); });
  return {
    flat: { name: V.flat.name, rule: V.flat.rule, ...simulate(ordered, () => 10) },
    current: { name: V.current.name, rule: V.current.rule, ...simulate(ordered, p => p.stakeAUD ?? 0) },
    earned: { name: V.earned.name, rule: V.earned.rule, ...earned, multiplier: earnedMultiplier(ordered, Date.now()) },
  };
}
