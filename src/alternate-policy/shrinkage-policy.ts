import { hash } from '../core/domain';
/** M2 v2.2.0 selection-stage shrinkage (E6), owner decision of 20 Dec 2026.
 * Market prices are used here only, as the owner decision of 19 Dec 2026 allows:
 * forecasts stay market-free and forecast evaluation uses unshrunk distributions.
 * The weight is fixed by the owner and is never fitted to outcomes. */
export const SHRINKAGE_POLICY = Object.freeze({
  version: 'e6-fixed-weight-logit-shrinkage/1',
  weight: 0.2,
  formula: 'p* = sigmoid(k + w * (logit(m) - k)), k = logit(de-vigged same-book probability), applied to P(win | no push)',
  appliesTo: 'central probability and each of the 64 rate-posterior scenarios, before ALT_MODEL_EV and PROJECTION_CONSERVATIVE_EV',
  standardReference: 'two-sided power de-vig of the paired same-line quote',
  alternateReference: 'same-book standard-line power exponent quoted at or before the alternate (within 15 minutes); else the 14-day book/prop median exponent (days before the quote date, at least 10 values); else ineligible',
  sameBookWindowMinutes: 15,
  medianWindowDays: 14,
  medianMinimumValues: 10,
  fittedToOutcomes: false,
} as const);
export const SHRINKAGE_POLICY_HASH = hash(SHRINKAGE_POLICY);
export const SHRUNK_STRATEGY_VERSION = 'M2/2.2.0';
/** M2 v2.2.1 (owner approval of 20 Dec 2026): v2.2.0 with alternate lines suspended from qualification.
 * A partly outcome-informed risk cut, not a validated improvement: it rests on the known 4–6 point
 * alternate margin and the retrospective v2.2.0 backtest (−26.9 units on 172 alternate picks).
 * Alternates are still computed, recorded and scored as unissued observations. */
export const ALT_SUSPENSION_POLICY = Object.freeze({
  version: 'alt-lines-suspended/1',
  gate: 'ALT_LINES_SUSPENDED',
  rule: 'only standard lines (no alternate marketKey) can qualify; alternate assessments are kept as unissued observations',
  reason: 'known 4-6 point alternate bookmaker margin; retrospective v2.2.0 backtest -26.9 units on 172 alternate picks',
  outcomeInformed: true,
  validatedImprovement: false,
} as const);
export const ALT_SUSPENSION_POLICY_HASH = hash(ALT_SUSPENSION_POLICY);
export const ALT_SUSPENDED_STRATEGY_VERSION = 'M2/2.2.1';
/** Versions that apply E6 shrinkage. */
export const SHRUNK_STRATEGY_VERSIONS: readonly string[] = [SHRUNK_STRATEGY_VERSION, ALT_SUSPENDED_STRATEGY_VERSION];
