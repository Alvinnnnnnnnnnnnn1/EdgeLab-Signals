# M2 v2.2.0 retrospective backtest (20 December 2026)

**Retrospective only.** These are recomputed projection-first forecasts on stored quotes from 22 November to 17 December (21 dates, 231,543 decided quote sides). Nothing was tuned: the weight (0.2), the windows (15 minutes; 14 days with at least 10 values) and the gates are the registered `SHRINKAGE_POLICY` and v2.1.0 values. Aggregates only.

Method (`scripts/forecasting-review/backtest-v220.ts`):

- **v2.1.0 qualifies** when the price, median, history and team gates pass, central EV > 0 and the 25th-percentile scenario EV > 0.
- **v2.2.0** applies E6 shrinkage to the central probability and to each of the 64 draws before the two EV gates.
- **Reference for standard lines:** the two-sided power de-vig.
- **Reference for alternates:** the same-book standard exponent from the same fixture, player and prop within the previous 15 minutes. Otherwise the 14-day book/prop median from earlier days. Otherwise ineligible.
- **Claimed probability** is P(win | no push) as the version used it: unshrunk for v2.1.0, shrunk for v2.2.0.
- **Units** are +odds − 1 for a win, −1 for a loss and 0 for a push. The CI is a 2,000-draw bootstrap clustered by date.

## All qualifying sides

| | v2.1.0 | v2.2.0 |
| --- | --- | --- |
| Picks | 6,736 | 750 |
| Picks per date | 320.8 | 35.7 |
| Mean claimed probability | 63.6% | 53.8% |
| Realised hit rate | 49.7% | 50.8% |
| Claimed − realised | +13.8 pts | +3.0 pts |
| Mean odds | 2.03 | 2.02 |
| Mean claimed EV per unit | +0.280 | +0.053 |
| Units | −38.0 | −16.0 |
| Units per pick | −0.006 | −0.021 |
| 95% CI, units per pick | −0.077 to +0.097 | −0.168 to +0.243 |
| Standard / alternate picks | 4,076 / 2,660 | 578 / 172 |
| Standard / alternate units | −37.4 / −0.6 | +11.0 / −26.9 |

## One pick per player, fixture and prop (highest claimed EV, as production deduplicates)

| | v2.1.0 | v2.2.0 |
| --- | --- | --- |
| Picks | 1,251 | 235 |
| Picks per date | 59.6 | 11.2 |
| Mean claimed probability | 63.7% | 54.3% |
| Realised hit rate | 49.6% | 54.0% |
| Claimed − realised | +14.1 pts | +0.3 pts |
| Units | +9.2 | +10.1 |
| Units per pick | +0.007 | +0.043 |
| 95% CI, units per pick | −0.042 to +0.067 | −0.103 to +0.225 |

## v2.2.0 candidates by fair-price reference

These are the sides that passed the other gates with an unshrunk central EV > 0.

| Item | Sides |
| --- | --- |
| Reference: standard two-sided power | 10,509 |
| Reference: alternate, same-book standard exponent | 3,761 |
| Reference: alternate, 14-day median exponent | 427 |
| Rejected: no reference (`MARKET_FAIR_REFERENCE`) | 1,647 |
| Rejected: central EV after shrinkage | 12,246 |
| Rejected: 25th-percentile scenario EV after shrinkage | 1,701 |

## Reading

- **Calibration** is where the change is clear. v2.1.0's claimed probabilities on the picks it selects are 14 points above the realised hit rate (the winner's curse measured in Phase 1). After shrinkage, the claimed probability is within 3 points of the realised rate overall, and within 0.3 points on deduplicated picks.
- **Profitability is not established either way.** Every units-per-pick CI includes zero. The v2.2.0 point estimate is lower than v2.1.0 on all sides and higher on deduplicated picks.
- **v2.2.0 alternates lost 26.9 units on 172 picks.** This was not tuned away. It is a reason to watch the prospective CLV and calibration triggers closely.
- **Volume drops by about 89%:** 36 picks per date before deduplication, 11 after.

## Standard lines only (added for M2 v2.2.1)

These are the same backtest picks restricted to standard lines, recomputed from the same extract with the same rules. One per family is applied after the restriction. Nothing was tuned. The restriction itself was chosen after seeing the alternate result above, so these figures are partly outcome-informed and are not evidence that v2.2.1 is better.

| | v2.1.0 standard | v2.2.0 standard |
| --- | --- | --- |
| Picks per date | 194.1 | 27.5 |
| Mean claimed probability | 65.9% | 55.7% |
| Realised hit rate | 51.7% | 53.8% |
| Claimed − realised | +14.1 pts | +1.9 pts |
| Units | −37.4 | +11.0 |
| Units per pick | −0.009 | +0.019 |
| 95% CI, units per pick | −0.070 to +0.073 | −0.116 to +0.241 |

One pick per player, fixture and prop:

| | v2.1.0 standard | v2.2.0 standard |
| --- | --- | --- |
| Picks per date | 57.7 | 11.0 |
| Mean claimed probability | 65.4% | 55.2% |
| Realised hit rate | 51.7% | 55.0% |
| Claimed − realised | +13.8 pts | +0.3 pts |
| Units | +14.8 | +13.3 |
| Units per pick | +0.012 | +0.057 |
| 95% CI, units per pick | −0.033 to +0.069 | −0.082 to +0.233 |

Every CI still includes zero.
