# Pre-registration: Shadow selection variants (M2 v2.2.2-noCons and v2.2.2-w0.3)

Written and fixed on 21 December 2026, before the first variant cohort position or same-quote verdict existed. The variants are fixed now and are never tuned. Live M2 v2.2.2 is unchanged.

Code identity: `src/alternate-policy/variants.ts`, policy `m2-v222-shadow-variants/1`, hash `132a2ea9538c674b1ccf8ce62c94cc19669599b30a87986759407ba7a42214c2`. Shadow policy `shadow-strategies/3`, hash `13da7b880f7f90a4a55855d51f8c528df2c61e2ab9fd9dc11e4fcda848f6462d` (previous policy `shadow-strategies/2`, `652fda01…`).

## 1. Why

On the first M2 v2.2.2 slate (20–21 December), 2,545 unique standard quote sides were evaluated and none passed (`docs/m2-v220.md`, first-slate diagnosis). The two binding numeric gates were the shrunk central EV and the shrunk conservative (25th-percentile scenario) EV. The owner chose to test two loosened selection rules prospectively, in paper cohorts only, rather than change live selection on one slate.

## 2. Variants

| Cohort | Variant | Single difference from live M2 v2.2.2 |
|---|---|---|
| Shadow A | `v2.2.2-noCons` | The `PROJECTION_CONSERVATIVE_EV` gate is removed. Shrunk central EV > 0 is still required. The stake still uses max(0, shrunk conservative EV), so the $10 minimum applies when it is ≤ 0. |
| Shadow B | `v2.2.2-w0.3` | Shrinkage weight w = 0.3 instead of 0.2 (edges pulled 70% rather than 80% towards the same-book de-vigged price). All gates are kept. |

Everything else is unchanged: standard lines only, odds ≥ 1.75, injury and context holds, recency, team change, the $10–$100 stake rule, the $150 fixture cap, Shadow A's 9–10am Melbourne windows and Shadow B's 10-per-day cap. Shadow B makes its own selection with w = 0.3 on the same frozen quotes, forecasts and terms as the live decision. Each cohort starts with an A$5,000 paper balance. Paper only: nothing is delivered or executed.

## 3. Same-quote comparison

On every live v2.2.2 standard-line evaluation, the paper study appends one compact row per column (live, `v2.2.2-noCons`, `v2.2.2-w0.3`) to `paper_variant_evaluations` in the v16 journal: evaluation id, variant, pass/fail, first failing gate, shrunk central EV, shrunk conservative EV and claimed probability. Rows are immutable and hold no copy of the quote; the quote is resolved by evaluation id. A data or freshness hold fails every column alike.

Would-qualify picks are the first passing pre-tip evaluation per column and family (game, player, prop), independent of the Shadow A/B timing rules. They are graded at read time from official finals (flat units) and the last same-book pre-tip price (CLV = issued odds / closing odds − 1). Stakes use the same rule and the $150 fixture cap in time order.

## 4. Review

Checkpoints are at **50 and 100 decided picks** per variant, separately for the cohort picks and for the same-quote would-qualify set. Each is compared with live over the same period: live issued picks for the cohort population, the live same-quote column for the same-quote population.

Measures:
- picks per slate;
- claimed vs realised hit rate;
- flat units per pick, with a date-clustered 95% bootstrap CI;
- mean CLV, with a date-clustered 95% bootstrap CI;
- stake ROI.

Intervals need at least 5 game dates; with fewer, they are reported as unavailable.

**A promotion to live is only proposed (to the owner) if all three hold:**
1. the variant's mean CLV is above 0 and its 95% CI excludes 0;
2. |claimed − realised| ≤ 5 percentage points;
3. flat units per pick are not worse than live by a 95% CI excluding 0 (paired date-cluster bootstrap of the difference).

Otherwise the result is reported and live stays as it is. Promotion always needs owner approval and is never automatic. Results on retrospective or same-slate reconstructions are information only and are not evidence for promotion.

## 5. What this does not change

Live selection, live stakes, the rollback trigger, delivery, forecasts and the forecast-shadow worker. The earlier Shadow cohorts (`shadow-strategies/1` and `/2`) are closed to new registrations; every record is kept and open positions still settle under their own frozen policy.
