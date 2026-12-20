# Shadow sizing review: weighted versus flat units (20 December 2026)

Read-only. Production data was read through `scripts/forecasting-review/ro.ts` behind the guard in `guard.ts`. Aggregates only.

## Decision rule (fixed before the results)

Adopt "weighted units" only if both of these hold:

1. the retrospective date-clustered 95% CI of weighted-minus-flat ROI excludes zero;
2. the shadow result points the same way.

If adopted, weighted units would have been an analytical weight per issued recommendation, normalised to a mean of 1 unit and capped at 0.5–2 units, with no balance and no stake controls.

**Verdict: not adopted.** The retrospective CI includes zero. The shadow gap is noise: six settled positions per cohort over two game dates, with permutation p-values of 0.49 and 0.75.

## 1. Shadow cohorts (`account()` in `src/shadow-models/ledger.ts`)

Amounts are in cents.

| Measure | A | B |
| --- | --- | --- |
| Settled (W–L) | 6 (3–3) | 6 (3–3) |
| Variable profit | 2,479 | 1,196 |
| Flat profit (500 per position) | 235 | 210 |
| Variable ROI | 33.9% | 14.1% |
| Flat ROI | 7.8% | 7.0% |
| Turnover | 7,320 | 8,456 |
| Drawdown | 1,397 | 2,514 |
| US game dates | 2 | 2 |

## 2. Why variable beat flat

This compares weighted-minus-flat ROI on the same positions. "Variable" here is the allocation rule min($25, $250 × cEV / (odds − 1)) at $5,000. The date-clustered bootstrap needs at least 5 dates; with 2, the CI is not available. The permutation test shuffles stakes within each date (4,000 draws).

| Version | A diff | A perm p | B diff | B perm p |
| --- | --- | --- | --- | --- |
| Actual stakes | +0.260 | 0.49 | +0.071 | 0.75 |
| (a) Balance fixed at $5,000 (no compounding) | +0.260 | 0.49 | +0.071 | 0.75 |
| (b) Conservative-EV term only (odds fixed at the median) | +0.308 | 0.31 | +0.167 | 0.83 |
| (c) Odds term only (cEV fixed at the median) | −0.024 | 0.87 | −0.000 | 1.00 |

What this shows:

- Compounding contributes nothing.
- The odds term contributes nothing.
- The whole gap sits on the cEV term: in six bets, the larger cEV stakes happened to land on winners.

This is noise, not a selection effect. Both arms hold the identical set of positions and only the weights differ, so nothing is selected differently.

## 3. Retrospective replication (Phase 1 recomputed quote sides)

This uses the 251,836 recomputed quote sides. Of these, 6,736 would have qualified (all gates true) and were settled, across 21 dates from 22 November to 17 December. Allocation is the same rule using the projection-first conservative EV; flat is 1 unit.

| Population | Weighted ROI | Flat ROI | Diff | 95% CI (date-clustered) | Perm p |
| --- | --- | --- | --- | --- | --- |
| All would-qualify sides (n = 6,736) | −0.60% | −0.56% | −0.04 pts | −3.1 to +4.7 pts | 0.95 |
| (b) cEV term only | −0.51% | −0.56% | +0.05 pts | −2.7 to +4.8 pts | 0.94 |
| (c) odds term only | −0.53% | −0.56% | +0.03 pts | −1.2 to +0.7 pts | 0.86 |
| One per player-fixture, highest cEV (n = 872) | 1.16% | 3.16% | −2.0 pts | −4.2 to +0.8 pts | 0.14 |

Weighting by conservative EV does not concentrate returns retrospectively. If anything, the point estimate on one-per-fixture picks is negative.

## Reproduce

    node --import tsx scripts/forecasting-review/analyse-shadow-sizing.ts          # shadow cohorts
    node --import tsx scripts/forecasting-review/analyse-shadow-sizing.ts --retro  # retrospective
