import { hash } from '../core/domain';
/** M2 v2.2.2 suggested stake (owner decision of 20 Dec 2026). An analytical record attached to
 * each issued pick: no deposits, execution, balances or bookmaker links. Flat 1-unit results stay
 * primary for model evaluation and the rollback trigger. Fixed now and never tuned. */
export const STAKE_POLICY = Object.freeze({
  version: 'm2-suggested-stake/1',
  formula: 'f = max(0, shrunkConservativeEV) / (odds - 1); stake = clamp(roundToNearest5(0.25 * f * 2000), 10, 100)',
  evInput: 'shrunk conservative EV: the 25th-percentile rate-posterior scenario EV after the E6 shrinkage (alternatePolicy.metrics.robustEV)',
  kellyMultiplier: 0.25,
  notionalAUD: 2000,
  compounding: false,
  roundToAUD: 5,
  minimumAUD: 10,
  maximumAUD: 100,
  fixtureCapAUD: 150,
  fixtureCapRule: 'total suggested stake per fixture at most 150 (live, Shadow A and Shadow B separately); a pick that would exceed it is reduced to the room left (minimum 10); with less than 10 left it is issued with flat units only and a null stake',
  analyticalOnly: true,
  primaryEvaluation: 'flat 1-unit results',
  fittedToOutcomes: false,
} as const);
export const STAKE_POLICY_HASH = hash(STAKE_POLICY);

const round5 = (x: number) => Math.round(x / STAKE_POLICY.roundToAUD + 1e-9) * STAKE_POLICY.roundToAUD;

/** The uncapped suggested stake and its inputs. */
export function suggestedStake(shrunkConservativeEV: number, odds: number) {
  if (!Number.isFinite(shrunkConservativeEV) || !Number.isFinite(odds) || odds <= 1) throw Error('INVALID_STAKE_INPUT');
  const f = Math.max(0, shrunkConservativeEV) / (odds - 1), kellyAUD = STAKE_POLICY.kellyMultiplier * f * STAKE_POLICY.notionalAUD;
  const stakeAUD = Math.min(STAKE_POLICY.maximumAUD, Math.max(STAKE_POLICY.minimumAUD, round5(kellyAUD)));
  return { f, kellyAUD, stakeAUD, inputs: { shrunkConservativeEV, odds, kellyMultiplier: STAKE_POLICY.kellyMultiplier, notionalAUD: STAKE_POLICY.notionalAUD } };
}

export type FixtureCapReason = 'FIXTURE_CAP_REDUCED' | 'FIXTURE_CAP_EXHAUSTED' | null;
/** Applies the per-fixture cap given the suggested stake already issued for that fixture (same cohort). */
export function applyFixtureCap(stakeAUD: number, usedAUD: number): { stakeAUD: number | null; roomAUD: number; reason: FixtureCapReason } {
  if (!Number.isFinite(usedAUD) || usedAUD < 0) throw Error('INVALID_FIXTURE_USAGE');
  const roomAUD = Math.max(0, STAKE_POLICY.fixtureCapAUD - usedAUD);
  if (stakeAUD <= roomAUD) return { stakeAUD, roomAUD, reason: null };
  const reduced = Math.floor(roomAUD / STAKE_POLICY.roundToAUD) * STAKE_POLICY.roundToAUD;
  return reduced >= STAKE_POLICY.minimumAUD ? { stakeAUD: reduced, roomAUD, reason: 'FIXTURE_CAP_REDUCED' } : { stakeAUD: null, roomAUD, reason: 'FIXTURE_CAP_EXHAUSTED' };
}

/** The full record stored on an issued pick (append-only; picks issued before v2.2.2 keep null). */
export function stakeRecord(shrunkConservativeEV: number, odds: number, usedAUD: number) {
  const s = suggestedStake(shrunkConservativeEV, odds), cap = applyFixtureCap(s.stakeAUD, usedAUD);
  return { policy: STAKE_POLICY.version, policyHash: STAKE_POLICY_HASH, f: s.f, inputs: s.inputs, kellyAUD: s.kellyAUD, uncappedStakeAUD: s.stakeAUD, fixtureUsedBeforeAUD: usedAUD, fixtureCapAUD: STAKE_POLICY.fixtureCapAUD, stakeAUD: cap.stakeAUD, reason: cap.reason };
}
export type StakeRecord = ReturnType<typeof stakeRecord>;

/** Stake profit for a graded result: stake × flat units; null without a stake or a result. */
export function stakeProfitAUD(stakeAUD: number | null | undefined, units: number | null | undefined) {
  return typeof stakeAUD === 'number' && typeof units === 'number' && Number.isFinite(units) ? Math.round(stakeAUD * units * 100) / 100 : null;
}
