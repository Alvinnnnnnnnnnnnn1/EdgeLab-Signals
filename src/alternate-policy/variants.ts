import { hash } from '../core/domain';
import { SHRINKAGE_POLICY } from './shrinkage-policy';
import { STAKE_POLICY_HASH } from './stake-policy';

/** Owner decision of 21 December 2026: two loosened M2 v2.2.2 selection rules, tested in the Shadow
 * cohorts only. Live M2 v2.2.2 is unchanged. Fixed now and never tuned. Promotion to live needs owner
 * approval and is proposed only under the pre-registered rule below. */
export const VARIANT_POLICY = Object.freeze({
  version: 'm2-v222-shadow-variants/1',
  baseStrategy: 'M2/2.2.2',
  variants: Object.freeze({
    'v2.2.2-noCons': Object.freeze({
      shadow: 'A', weight: SHRINKAGE_POLICY.weight, conservativeGate: false,
      difference: 'No conservative-EV gate: shrunk central EV > 0 is still required. The stake still uses max(0, shrunk conservative EV), so the $10 minimum applies when it is <= 0.',
    }),
    'v2.2.2-w0.3': Object.freeze({
      shadow: 'B', weight: 0.3, conservativeGate: true,
      difference: 'Shrinkage weight w = 0.3 instead of 0.2 (edges pulled 70% rather than 80% towards the market price). All gates kept.',
    }),
  }),
  unchanged: 'standard lines only; odds >= 1.75; injury holds; recency; team change; $10-$100 stake rule; $150 fixture cap; Shadow A 9-10am Melbourne windows; Shadow B 10 per day',
  stakePolicyHash: STAKE_POLICY_HASH,
  sameQuote: 'Every live v2.2.2 standard-line evaluation also records, for live and each variant, pass/fail, first failing gate, shrunk central EV, shrunk conservative EV and claimed probability, by reference to the evaluation id. Would-qualify picks: the first passing evaluation per variant and family (game, player, prop), independent of Shadow A/B timing rules. Graded from official finals (flat units) and the same-book closing price (CLV).',
  review: Object.freeze({
    checkpoints: [50, 100],
    populations: ['cohort picks', 'same-quote would-qualify picks'],
    measures: ['picks per slate', 'claimed vs realised', 'flat units with a date-clustered 95% CI', 'mean CLV with a date-clustered 95% CI', 'stake ROI'],
    comparator: 'live M2 v2.2.2 (same-quote live set for the same-quote population; live issued picks for the cohort population)',
    proposePromotionOnlyIf: [
      'mean CLV > 0 and its 95% CI excludes 0',
      '|claimed - realised| <= 5 percentage points',
      'flat units per pick are not worse than live by a 95% CI excluding 0',
    ],
    otherwise: 'report and keep live as is',
    automaticPromotion: false,
  }),
  fittedToOutcomes: false,
  ownerDecision: '2026-12-21',
} as const);
export const VARIANT_POLICY_HASH = hash(VARIANT_POLICY);
export type VariantName = keyof typeof VARIANT_POLICY.variants;
export const VARIANT_NAMES = Object.keys(VARIANT_POLICY.variants) as VariantName[];
/** Same-quote columns: live first, then each variant. */
export const SAME_QUOTE_COLUMNS = ['live', ...VARIANT_NAMES] as const;
export type SameQuoteColumn = typeof SAME_QUOTE_COLUMNS[number];
export const variantFor = (shadow: 'A' | 'B') => VARIANT_NAMES.find(v => VARIANT_POLICY.variants[v].shadow === shadow)!;
export interface VariantVerdict { pass: boolean; firstFailingGate: string | null; shrunkEV: number; conservativeEV: number; claimed: number; }
