import { hash } from '../core/domain';
import { STAKE_POLICY } from '../alternate-policy/stake-policy';
/** Strategy Lab suggested stake (owner decision of 22 Dec 2026, Lab amendment 1). Paper only, never placed.
 * Same ¼ Kelly formula as m2-suggested-stake/1, but each pick is sized on its own between $10 and $150,
 * with no per-game or per-day limit. Selection rules are unchanged. Flat units stay primary. */
export const LAB_STAKE_POLICY = Object.freeze({
  version: 'lab-suggested-stake/2',
  ownerDecision: '2026-12-22',
  replaces: STAKE_POLICY.version,
  formula: 'f = max(0, conservativeEV) / (odds - 1); stake = clamp(roundToNearest5(0.25 * f * 2000), 10, 150)',
  kellyMultiplier: STAKE_POLICY.kellyMultiplier,
  notionalAUD: STAKE_POLICY.notionalAUD,
  roundToAUD: STAKE_POLICY.roundToAUD,
  minimumAUD: 10,
  maximumAUD: 150,
  perGameCapAUD: null,
  perDayCapAUD: null,
  paperOnly: true,
  primaryEvaluation: 'flat 1-unit results',
  fittedToOutcomes: false,
} as const);
export const LAB_STAKE_POLICY_HASH = hash(LAB_STAKE_POLICY);

/** One pick's suggested stake, independent of every other pick; null without a usable EV or price. */
export function labStakeAUD(conservativeEV: number | null, odds: number): number | null {
  if (conservativeEV === null || !Number.isFinite(conservativeEV) || !Number.isFinite(odds) || odds <= 1) return null;
  const p = LAB_STAKE_POLICY, f = Math.max(0, conservativeEV) / (odds - 1), kelly = p.kellyMultiplier * f * p.notionalAUD;
  return Math.min(p.maximumAUD, Math.max(p.minimumAUD, Math.round(kelly / p.roundToAUD + 1e-9) * p.roundToAUD));
}

export const labAssignStakes = <T extends { odds: number; conservativeEV: number | null }>(picks: readonly T[]) =>
  picks.map(p => ({ ...p, stakeAUD: labStakeAUD(p.conservativeEV, p.odds) }));
