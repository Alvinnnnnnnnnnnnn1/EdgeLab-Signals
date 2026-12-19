# Frozen forecast and selection inputs

This inventory describes existing code; it does not change or validate the strategy.

| Factor | Actual role |
|---|---|
| Bookmaker odds/line/minimum/value | Actual quoted line selects a tail probability; odds determine break-even and EV. Price ≥1.25, value and ranking are selection gates, not fitted M1 coefficients. |
| Recent/baseline player history | Raw M1 minutes center uses .5 lagged minutes EWA + .3 last5 + .2 last10; minute EWA uses last20/half-life5. Rate pools last60 weighted observations (half-life10) with frozen prior exposure/rates. No new lookback is introduced here. |
| Injury/teammate availability | Material source/context validity and eligibility checks. Raw M1 has no validated additive absence/injury coefficient. Existing injury-policy v3 may require matched role history/conditional minutes and rate downstream; no invented injury bonus. |
| Opponent defence/matchup | Not a fitted opponent-defence or matchup coefficient in raw M1 or projection-first selection distribution. Fixture/opponent identity is checked. This predictive gap requires a separate chronological, independently evaluated research change, not an operational patch. |
| Minutes/role | Mathematical historical minutes distributions, residual uncertainty and minute/rate association; role bands based on past minutes. Current starters remain unknown; observed injury/role uncertainty is separately protected. |
| Historical uncertainty | Frozen partially pooled count/rate and minutes uncertainty; no DNP mass inferred. Existing projection uncertainty and conservative selection checks remain. |
| Probability versus price | CORE currently records projection-first-rate-minutes/1.0.1, built from retained history and forecast minutes. Its selected probability can differ from the raw pooled-minutes-rate/1.0.1 M1 PMF. Preserve both lineages; do not describe them as interchangeable. |
| Freshness/final validation | Original quote clocks, retained sources, current contexts, settlement/identity, duplicate/exposure gates and final dispatch revalidation remain mandatory. |

The CORE explanation is presentation of recorded projections/averages/selection evidence. Mentioning an average does not establish that the raw M1 probability directly uses that particular average. Neither raw M1 nor its current projection should be called independently calibrated solely because its EV is positive; frozen calibration/methodology remains unchanged.
