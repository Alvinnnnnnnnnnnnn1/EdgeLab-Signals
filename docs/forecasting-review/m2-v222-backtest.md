# M2 v2.2.2 pre-deployment backtest: suggested stakes and the consensus anchor

Run 20 December 2026 with `scripts/forecasting-review/backtest-v222.ts`. It read the private quote and forecast extract (`.local/forecasting-review/projection.jsonl.gz`, read-only) and wrote the private result `.local/forecasting-review/backtest-v222.json`. This page holds aggregates only.

**Scope.** These are retrospective, recomputed projection-first forecasts on stored quotes from 22 November to 17 December, standard lines only (the v2.2.1 rule), decided outcomes only, using the v2.2.x selection with the E6 shrinkage (w = 0.2, not tuned). This is not prospective evidence. Two sets are reported:

- **All:** every qualifying standard pick (578).
- **Per family:** one pick per player/prop family, as live issuance does (231). This is the realistic set.

Confidence intervals are 95% bootstraps resampled by game date (21 dates, seed 20261220).

## 1. Multi-book consensus anchor (decision 1c)

The test applied only if stored quotes showed at least two permitted books for the same player, prop and line on most v2.2.x picks. They did: 419 of 578 picks (72.5%) had at least two such books.

| Books pricing the pick | 1 | 2 | 3 | 4 | 5+ |
| --- | --- | --- | --- | --- | --- |
| Picks | 159 | 43 | 80 | 89 | 207 |

The candidate anchor was the median of the books' margin-free prices, used instead of the same book's price. The rule was declared before the run: adopt the consensus anchor only if it narrows the gap between claimed and realised win rate on the per-family set **and** its date-clustered units-per-pick estimate is no lower.

| Anchor | Set | Picks | Claimed | Realised | Gap (pts) | Units/pick (95% CI) |
| --- | --- | --- | --- | --- | --- | --- |
| Same book | per family | 231 | 55.2% | 55.0% | 0.26 | +0.057 (−0.092, +0.247) |
| Consensus | per family | 453 | 54.0% | 52.3% | 1.69 | +0.031 (−0.100, +0.175) |
| Same book | all | 578 | 55.7% | 53.8% | 1.90 | +0.019 (−0.127, +0.248) |
| Consensus | all | 843 | 54.9% | 53.5% | 1.35 | +0.031 (−0.095, +0.206) |

**Result: not adopted (CALIBRATION_NOT_IMPROVED).** On the per-family decision set, the consensus anchor widened the calibration gap from 0.26 to 1.69 points and lowered the units-per-pick estimate. It also lets more picks through (453 against 231): the consensus price is often less sharp than the issuing book's own, so more edges survive the shrinkage. v2.2.2 keeps the same-book anchor with w = 0.2.

## 2. Suggested-stake rule (decisions 1a, 1b, 1e)

Rule (`src/alternate-policy/stake-policy.ts`, fixed and never fitted to outcomes):

- f = max(0, shrunk conservative EV) / (odds − 1)
- stake = clamp(round to $5(0.25 × f × $2,000), $10, $100)
- fixture cap: $150 per fixture. A pick is reduced to the room left (minimum $10); with less than $10 left it is flat units only, with a null stake.

The backtest issues picks in time order and applies the cap within each fixture.

| | All (578) | Per family (231) |
| --- | --- | --- |
| Flat ROI | +1.9% (−12.7%, +24.8%) | +5.7% (−9.2%, +24.7%) |
| Stake-weighted ROI | +8.7% (−5.2%, +26.9%) | +3.5% (−9.8%, +21.7%) |
| Stake minus flat | +6.8 pts (−7.8, +18.0) | −2.3 pts (−16.8, +10.1) |
| Flat units | +10.96 | +13.25 |
| Stake P/L on turnover | +$483 on $5,545 | +$130 on $3,735 |
| Mean stake | $16.31 | $18.86 |
| Stakes as issued: $10 / $15–40 / $45–95 / $100 / flat only | 212 / 107 / 20 / 1 / 238 | 109 / 72 / 16 / 1 / 33 |
| Stakes before the cap: $10 / $15–40 / $45–95 / $100 | 360 / 191 / 25 / 2 | 130 / 83 / 16 / 2 |
| Fixture cap binds | 42.7% of picks (9 reduced, 238 flat only) | 15.6% (3 reduced, 33 flat only) |
| Largest drawdown, flat | 36.0 units | 13.0 units |
| Largest drawdown, stake | $270 | $243 |

### Reading the results

- Both intervals for the stake-minus-flat difference include zero, and the sign flips between the two sets. The stake rule is neither shown to help nor shown to hurt. As decided, flat 1-unit results stay primary for model evaluation and for the rollback trigger.
- Most stakes are small: 62% of per-family picks get the $10 minimum before the cap. The conservative EV after shrinkage is usually only a few percent.
- On the per-family set, the cap binds on 1 pick in 6, mostly as flat-only picks once a busy fixture is already at $150. On the undeduplicated set it binds much more often, because many picks fall on the same fixture.
- The rule was not changed after this run.

## 3. Pre-registered prospective reviews (decision 1f)

The reviews run separately for live, Shadow A and Shadow B, at 100 and 250 decided picks. Each reports stake-weighted ROI minus flat ROI with a date-clustered 95% CI (`src/alternate-policy/stake-review.ts`) on that tab of the dashboard. If the CI at 250 lies entirely below zero, the tab shows an owner flag. Nothing changes automatically.
