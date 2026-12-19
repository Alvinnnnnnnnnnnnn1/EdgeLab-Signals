# Forecasting review — Phase 1 report

Status: investigation complete; awaiting owner review. Nothing in production was changed.
Branch: `research/forecasting-review` (from `main` 16d315c). Deployed code checked against the running releases: market `cb0c418` and M1 trial `666b899`. Neither differs from `main` in forecasting mathematics (the only differences are a comparison-plan check in `src/production/supervisor.ts` and a threes freshness check in `src/m1-trial/context.ts`).

This report contains aggregates only, with no player names, identifiers or prices. Row-level evidence stays in the private folder `.local/forecasting-review/`.

**How to read the evidence labels.**
- **Confirmed (code)**: read in the source; cited as file:line.
- **Confirmed (data)**: measured on stored production records with the read-only tooling in `scripts/forecasting-review/`.
- **Hypothesis**: plausible and testable, but not yet shown.
- **Prospective**: the forecast was registered before the game and the model was never refitted on that outcome.
- **Retrospective/seen**: everything else, including any date earlier work has already inspected.

## Summary

**Scope.** 22 game dates (25 Nov – 18 Dec 2026), 10,840 player-games (2,710 per prop), each forecast registered before tip by models frozen beforehand. Plus 7,561 two-sided market lines and 250 graded issued picks. All measured read-only.

1. **The frozen M1 model is not better than simple baselines, prospectively.**
   - Its CRPS is worse than a plain exponentially weighted average by 1.35% on points, 3.8% on assists and 8% on threes (where it is not used), and level on rebounds.
   - Routing assists to M1 made production assists forecasts about 3.5% worse than the pre-trial forecast.
   - The retrospective M1 advantage reversed on untouched dates (§2.1).
2. **M1's distributions are too wide, and its means too compressed towards group averages** (§2.2, W1–W3). Both trace to specific estimation choices in `src/model-engineering/m1.ts`:
   - an unweighted, moment-based prior strength that sits on its hand-set bounds (30 / 600);
   - a single over-dispersion term, estimated around a different rate, which inflates variance for high-minute players (points variance ratio 2.2 at 28+ minutes).
3. **Earlier "80% coverage" figures were inflated** by a discrete-quantile artefact. Correct PIT coverage is about 0.82, not about 0.90 (W6).
4. **Production probabilities lose to the de-vigged market on every prop.** For points, rebounds and assists they add no information beyond the price (§2.3).
5. **Selection amplifies this.** Where the model disagrees most with the market, it is about 19 points overconfident. Issued picks won 45–50% against stated 61–64%. M2 selects with a separate, unshrunk projection model that was more overconfident than M1 on the same picks (W5, W10).
6. **Earlier challengers did not fail on merit.**
   - The shared release gate could not pass by construction.
   - The tests had 2–5 dates when 30+ were needed to detect realistic effects.
   - One challenger's test set contained no case where it differed from its baseline.
   - The V1.5 threes model, the one challenger with consistent seen evidence (−1.5% CRPS), was blocked by a rule that could never be satisfied (§2.5).
7. **Power.**
   - 22 dates detect about 1.2% CRPS changes for points and rebounds, and 2.5–3% for assists and threes.
   - A 1% gain needs about 35 dates for points and rebounds, and 110+ for assists and threes (§2.6).
   - A fixed seven-day trial cannot decide promotion.

**Recommendation for Phase 2/3.**
- Rebuild the rate and dispersion estimation (E1).
- Combine with simple controls (E2).
- Bring in the minutes × attempts threes model (E3).
- Then improve minutes (E4).

All of this is evaluated with a frozen-model registry, pre-registered tests and evidence-size stopping rules. Separately, the selection layer needs to use the calibrated forecast and correct for selecting on estimated edge (E6). That is a production policy change, so it comes to the owner as its own proposal. **Nothing here needs a database copy, new spending or a production change to start.**

## 1. Current forecasting mathematics, per prop

Production forecasting and selection are separate layers. They are also built from **different models**, which matters for everything that follows.

| Layer | Points / rebounds / assists | Threes |
|---|---|---|
| Forecast routed to production | Frozen M1 `pooled-minutes-rate/1.0.1` (`src/m1-trial/router.ts:24-30`) | Original V1.4 "season-shrunk" negative binomial, refreshed with as-of inputs (`src/m1-trial/router.ts:15`, `src/suggestions/incumbent-threes.ts:14-16`) |
| Injury layer (injury-aware-paper/3) | Keeps the forecast, holds it, or replaces it with M1 refitted on matched-absence games (`src/injury-paper/forecast.ts:22-37`) | Keeps or holds it; a role change always holds (`src/injury-paper/forecast.ts:34-35`) |
| **Probabilities used by M2 selection** | **Projection-first model** `projection-first-rate-minutes/1.0.1` (`src/alternate-policy/policy.ts`, `alternateNumerics`; `src/alternate-policy/projection.ts:8-15`), fed M1's expected minutes and minutes SD | Same projection-first model, fed the threes forecast's expected minutes and SD |

The M1 distribution is passed to selection only as `legacyModelWin` / `disagreement` diagnostics (`src/alternate-policy/policy.ts`, `metrics` object). **Confirmed (code):** improving M1's distribution alone changes neither which quotes qualify nor their stated probabilities. It changes them only through expected minutes, the minutes SD and the injury holds.

### 1.1 M1 (points, rebounds, assists; also the minutes engine for threes challengers)

All references are to `src/model-engineering/m1.ts` unless noted. Fitted values come from the deployed artifact `.local/trial-20261124/production-v4/frozen-m1.json` (trained 24 Nov 2026 on 5,903 player-games from 82 dates; training cutoff 23 Nov).

**Minutes.**
- Centre = 0.5 × EWA of the last 20 games (half-life 5 games) + 0.3 × last-5 mean + 0.2 × last-10 mean (`:14-17`). These weights are fixed constants with no recorded derivation.
- The distribution mixes two components (`:73-81`):
  - the player's own last-20 residuals around their mean, scaled by (1 + |last5 − last10| / 15), with weight n/(n+10);
  - 31 pooled residual quantiles for the player's role band, taken from training (`:61-65`) and widened ×1.25 after a lagged team change.
- Support is 1–75 minutes, conditional on playing. There is no participation or DNP probability (`:114`).
- Role band = mean minutes over the last 10 games (`src/research/features.ts:36`), cut at 15 and 28 (`:8`). The pooled residuals are in-sample training residuals of the same centre formula.

**Rate (per minute).** A Gamma–Poisson posterior (`:86-88`):
- α = Σ wᵢ yᵢ + κ · r_role and β = Σ wᵢ minᵢ + κ, with weights wᵢ of half-life 10 games over the last 60 games.
- The prior mean r_role is the role-band rate, itself shrunk to the league rate with a fixed 1,000 pseudo-minutes (`:50`).
- The prior strength κ = clip(rate / between, 30, 600) (`:49`). "between" is an **unweighted** average over training players of (rateᵢ − rate)² − rate / minutesᵢ (`:46`).
- Deployed κ: points **30 (lower bound)**, rebounds 76.5, assists 363, threes **600 (upper bound)**.

**Minutes–rate association.** The rate is multiplied by exp(slope × (m − centre)) (`:99`). The slope is a ridge estimate (penalty 1,000) clipped to ±0.02 (`:55`). Deployed slopes: 0.0117, 0.0021, 0.0055, 0.0141.

**Count distribution.**
- Given minutes m, Y ~ NB with mean μ = rate · m and variance μ + μ²(excess + 1/α) (`:107`). The 1/α term carries rate-parameter uncertainty; "excess" is extra over-dispersion.
- "excess" = clip(mean of ((y − μ̃)² − y) / μ̃², 0, 1) (`:52-57`), where μ̃ uses the **feature rate** `f.rate` (`src/research/features.ts:39`, league-shrunk with 120 minutes). That is not M1's posterior rate. Deployed excess: 0.188 / 0.029 / 0.092 / 0.186.
- The predictive distribution integrates the minutes mixture exactly (`:97-109`). Support runs to 500, with a mass check (`src/core/models.ts:11-25`).

**What M1 does not use** (declared in its own manifest, `:68`):
- injuries, starters, lineups, opponent and pace;
- home/away and rest days. Both are computed as features (`src/research/features.ts:45`) but M1 never reads them; `minuteVector` includes rest (`:15`), but `minuteCenter` uses only elements 0–2 (`:17`).

### 1.2 Threes in production: "season-shrunk" negative binomial

- Mean = (Σ_season y + 5 · leagueRate · minutes + 5 · careerMean) / (n_season + 10) (`src/research/features.ts:37`). It is shrunk with 10 pseudo-games towards a blend of league rate × recent minutes and the player's own mean.
- Count = NB with a method-of-moments dispersion from the player's whole retained history of up to 120 games, floored at 0.5 (`src/research/models.ts:14-20, 26`).
- **No minutes distribution, no attempts model, and no rate-parameter uncertainty.** Projected minutes enter only through the 5 pseudo-games.

### 1.3 Injury-aware layer (paper policy v3)

`src/injury-paper/forecast.ts:22-37`, with constants in `src/injury-paper/context.ts:3`:
- An own non-"Available" status holds the forecast.
- A material teammate absence (Out or late scratch among rotation players) counts as a role change. With a confirmed starter flag and **at least 10** earlier same-season, same-team games under the identical absence signature (`minContextGames: 10`), M1 is re-run on only those games, with their empirical minutes. Otherwise the forecast is held. Threes always hold.
- Explicit minutes caps are applied to the M1 minutes distribution.
- There is no additive usage bonus. `usageCoefficient` and similar are null by design (`:37`).

### 1.4 Selection probabilities: projection-first model (used by M2 CORE)

`src/alternate-policy/projection.ts:8-15`; history from `alternateHistory` in `src/alternate-policy/policy.ts`.
- **History:** current-season, current-team, participating games only.
- **Rate:** weights of half-life 10 games; rate = (Σ w y + 0.5) / Σ w · min. That is a +0.5 count prior with **no pooling** towards a role or league rate.
- **Over-dispersion:** φ estimated per player by moments, from the same weighted history.
- **Rate uncertainty:** posterior shape 1 / (1/α + φ / n_eff), with 64 fixed-seed Gamma draws.
- **Minutes:** M1's (or the threes forecast's) expected minutes plus the player's own residuals, rescaled to max(own SD, forecast SD).
- **Count distribution:** NB(size 1/φ), conditional on playing.

Qualification gates (all must pass; `alternateNumerics`):
- decimal price ≥ 1.75;
- the predictive median lies on the winning side;
- central EV > 0;
- **lower-quartile** EV across the 64 rate draws > 0;
- no unresolved team change, and a last game within 30 days.

Ranking is conservative EV ÷ return SD. The rate-posterior quartile captures parameter uncertainty only for this model; it ignores model misspecification and selection effects.

### 1.5 Constants and how they were chosen

| Constant | Where | How chosen |
|---|---|---|
| Minutes centre weights 0.5 / 0.3 / 0.2; minutes half-life 5; last-20 window | `m1.ts:14-17` | Not documented; fixed |
| Own-residual weight n/(n+10); change scaling /15; team-change ×1.25 | `m1.ts:75-80` | Not documented; fixed |
| Role bands 15 / 28 minutes | `m1.ts:8` | Not documented; fixed |
| Rate half-life 10 games, 60-game window | `m1.ts:86` | Not documented. The same 10 appears in the projection model, features and evidence models |
| κ bounds [30, 600]; role prior 1,000 minutes | `m1.ts:49-50` | "Regularise tiny samples" (`:47-48`). **Two of four props sit on a bound** |
| Slope ridge 1,000; clip ±0.02 | `m1.ts:55` | Not documented |
| excess clip [0, 1] | `m1.ts:57` | Not documented |
| Season-shrunk pseudo-games 5 + 5; NB dispersion floor 0.5 | `features.ts:37`, `models.ts:19` | Not documented |
| Projection prior +0.5 count; 64 draws; lower-quartile EV | `projection.ts:11-13`, `policy.ts` | Declared a priori in the policy text; not fitted |
| Injury minimum 10 matched games | `context.ts:3` | Declared policy constant |
| CDF calibration grid: bias {−.5 … .5}, temperature {.8 … 2}, penalty .02 | `src/strategy/cdf-calibration.ts:14` | Predeclared grid |

## 2. Evidence and confirmed weaknesses

### 2.0 Population and method

**Source.** The frozen-M1 shadow journal (`engineering-shadow.sqlite`) registers M1, the frozen V1.4.7 original artifact, the legacy production forecast and five simple controls on identical pregame inputs for every target. I read it through `scripts/forecasting-review/` with three layers of protection:
- read-only connections, a statement allowlist and an SQLite authorizer;
- production's own idle check (`shadowIdle` / `deploymentSafety`) before every batch;
- short read transactions only, never held across a wait.

The non-interference snapshots before and after each run are in `.local/forecasting-review/`.

**Sample.**
- 10,840 graded targets: **2,710 player-games per prop**, 22 game dates (25 Nov – 18 Dec 2026), 132 fixtures, 410 players.
- For each target I scored the last pregame revision against its final box score. Every target was played (minutes > 0); M1 is conditional on playing.
- Recomputed M1 CRPS matches the stored grades exactly (maximum absolute difference 0).

**Labels.**
- **Prospective** for every model compared. M1 was frozen on 24 Nov, the original artifact on 23 Nov, and the simple controls are fixed recipes. No model was refitted on these outcomes.
- **Seen from now on.** I have now inspected them, so any model fitted on these dates must treat them as seen.
- **Production during the window:** M1 for points, rebounds and assists from 25 Nov (`docs/m1-trial-deployment.md`); the season-shrunk model for threes. "Legacy production" below is the pre-trial V1.4.7 forecast that kept being generated alongside.

**Metrics.**
- CRPS and log score (lower is better).
- Bias = forecast mean − outcome.
- Variance ratio = mean predictive variance ÷ mean squared error of the mean. It should be about 1; above 1 means the forecast is too wide.
- PIT-based central-interval coverage (`scripts/forecasting-review/scoring.ts`). It is exactly nominal for calibrated count forecasts. "Legacy 80%" is the existing inclusive-quantile measure from `src/research/scoring.ts`.
- 95% intervals are date-cluster bootstrap (2,000 draws); fixture-cluster intervals agree in every case.

### 2.1 Forecast quality, per prop (prospective)

| Prop | Model | CRPS | Log score | Bias | Variance ratio | PIT cover 50 / 80 / 95 | Legacy "80%" |
|---|---|---:|---:|---:|---:|---|---:|
| Points | **M1 (production)** | 3.190 | 3.041 | +0.53 | **1.75** | .536 / .817 / .950 | .871 |
| | EWA control | **3.148** | 3.025 | +0.23 | 1.08 | .459 / .758 / .924 | .811 |
| | Season-shrunk | 3.159 | 3.027 | +0.06 | 1.05 | .459 / .755 / .921 | .815 |
| | Original V1.4.7 | 3.173 | **3.020** | +0.60 | 1.33 | .496 / .792 / .938 | .849 |
| Rebounds | **M1 (production)** | 1.290 | **2.154** | +0.08 | 1.15 | .530 / .820 / .958 | .896 |
| | EWA control | **1.290** | 2.162 | +0.04 | 1.04 | .503 / .789 / .941 | .868 |
| | Original V1.4.7 | 1.293 | 2.164 | +0.03 | 1.05 | .507 / .787 / .941 | .866 |
| Assists | **M1 (production)** | 0.961 | 1.799 | +0.08 | 1.13 | .519 / .818 / .959 | .927 |
| | EWA control | 0.926 | 1.784 | +0.04 | 1.05 | .496 / .793 / .944 | .907 |
| | Original V1.4.7 | **0.925** | **1.770** | +0.09 | 1.08 | .505 / .807 / .951 | .922 |
| Threes | M1 (shadow only) | 0.639 | 1.406 | +0.07 | 1.22 | .521 / .818 / .960 | .942 |
| | EWA control | **0.591** | **1.318** | +0.03 | 1.09 | .497 / .797 / .951 | .933 |
| | **Season-shrunk (production)** | 0.594 | 1.331 | +0.00 | 1.06 | .507 / .806 / .953 | .934 |

Paired differences on identical player-games (negative favours the first model), with date-clustered 95% intervals:

| Prop | M1 − EWA (CRPS) | M1 − original V1.4.7 | M1 − legacy production | Season-shrunk − M1 |
|---|---|---|---|---|
| Points | **+1.35%** [+0.021, +0.060] | +0.55% [−0.005, +0.039] | +0.45% [−0.008, +0.039] | **−0.97%** [−0.052, −0.007] |
| Rebounds | +0.03% [−0.013, +0.011] | −0.22% [−0.015, +0.007] | −0.43% [−0.019, +0.006]; log score −0.013 [−0.029, −0.000] | +1.17% [+0.008, +0.023] |
| Assists | **+3.83%** [+0.021, +0.051] | **+3.93%** [+0.023, +0.051] | **+3.46%** [+0.017, +0.049] | **−3.59%** [−0.046, −0.024] |
| Threes | **+8.05%** [+0.034, +0.059] | **+7.54%** [+0.035, +0.054] | **+7.57%** [+0.035, +0.054] | **−7.01%** [−0.054, −0.035] |

**Confirmed (data).**
1. Routing assists to M1 made production forecasts about **3.5% worse in CRPS** than the legacy forecast. The interval excludes zero.
2. For points, M1 is 1.35% worse than a plain EWA. Against the legacy forecast it is +0.45%, which is not significant.
3. Rebounds is the only prop where M1 is at least level: its log score is slightly better than legacy.
4. For threes, production (season-shrunk) is about as good as the best simple control, and M1 would be 7–8% worse. Keeping threes off M1 was correct.

The M1 advantage reported retrospectively (`docs/CONTINUE-MODEL-ENGINEERING.md`: CRPS against EWA −1.3% points, −1.2% rebounds, −1.3% assists, on 16 inspected dates) **reversed prospectively**: +1.35%, +0.03% and +3.83%. That is the expected signature of development on seen dates.

### 2.2 Where the error comes from

M1 decomposition. The effective rate is mean ÷ predicted minutes; the "oracle minutes" column substitutes actual minutes at the same rate.

| Prop | MSE | MSE with actual minutes | Share due to minutes | Mean bias | Minutes part / rate part of bias |
|---|---:|---:|---:|---:|---|
| Points | 33.72 | 23.97 | **29%** | +0.53 | −0.02 / **+0.55** |
| Rebounds | 5.93 | 4.51 | 24% | +0.08 | +0.01 / +0.07 |
| Assists | 3.64 | 3.20 | 12% | +0.08 | +0.01 / +0.08 |
| Threes | 1.67 | 1.47 | 12% | +0.07 | +0.00 / +0.07 |

**Minutes forecast (shared by all props).**
- MAE 4.48 minutes, RMSE 5.83, bias +0.09.
- Its stated SD is about 7% wider than the realised error (RMSE ÷ mean SD = 0.93).
- 15% of player-games miss by more than 8 minutes (9% played 8+ fewer, 6% played 8+ more). They contribute disproportionately: for points, CRPS is 3.39 when the player played 8+ fewer minutes and 4.89 when they played 8+ more, against 3.04 otherwise.

**Mean calibration slopes** (outcome regressed on forecast mean; 1 is ideal, above 1 means the means are too compressed). Date-cluster 95% intervals:

| Prop (M1 κ) | M1 | EWA | Season-shrunk |
|---|---|---|---|
| Points (κ 30) | 1.00 [0.96, 1.04] | 0.99 | 1.08 |
| Rebounds (κ 76) | **1.10** [1.05, 1.16] | 0.99 | 1.10 |
| Assists (κ 363) | **1.21** [1.15, 1.26] | 0.99 | 1.12 |
| Threes (κ 600) | **1.25** [1.18, 1.32] | 0.93 | 1.06 |

**Segments (M1, points unless stated).**

| Segment | Finding |
|---|---|
| Projected 28+ minutes | Variance ratio **2.20**, PIT 80% coverage .909, CRPS +0.157 worse than EWA. The same holds for assists (1.23; +0.077) and threes (1.37). Projected under 15 minutes: variance ratio 1.18, about level with EWA |
| Forecast made 12h+ before tip | Points bias +0.87 and minutes bias +0.50, against +0.39 / −0.10 within 2h. Later information (rest, injuries) matters |
| Player listed on the injury report | Played 1.06 fewer minutes than forecast (n = 135; all props show the same). M1 ignores own status |
| Back-to-back | Minutes bias −1.8 (played more than forecast), points bias −0.93. **Only 7 dates; hypothesis only** |
| Home / away, season week | No material or consistent differences |
| Teammates listed Out | Not usable as a role-change signal: 98% of rows have two or more Out because long-term absences stay listed. A change-of-status feature is needed |

### 2.3 Market benchmark and selection effects

**Data.**
- For each quote (player, prop, line, book) I took the last two-sided pregame snapshot stored in `experimental_candidates`, with the production probability that was attached at the time:
  - the frozen M1 artifact for points, rebounds and assists (model id `46b6bf59…`, as in `frozen-m1.json`);
  - `incumbent-threes-refresh/1` for threes (`src/suggestions/engine.ts:120`, checked on samples across the window).
- All stored pairs are standard markets on half-point lines, so pushes are impossible. The market is de-vigged multiplicatively; power de-vig agrees to within 0.0003 in Brier.
- Books quoting the same line are averaged, giving one row per line.
- Trial-period figures cover 21 dates and 7,002 lines. The 3 pre-trial dates (559 lines) show the same pattern but are too few to report.

**The market is a benchmark only. It is never a model input.**

Production probabilities against the de-vigged market (trial period; date-cluster 95% intervals):

| Prop | Lines | Brier: model / market | Model − market, Brier | Model − market, log loss | Logistic calibration slope: model / market | Model coefficient given market (0 = adds nothing) |
|---|---:|---|---|---|---|---|
| Points (M1) | 2,609 | 0.2553 / 0.2488 | **+0.0065** [+0.002, +0.010] | +0.015 [+0.006, +0.023] | **0.15** / 2.0 | 0.05 [−0.08, +0.21] |
| Rebounds (M1) | 1,728 | 0.2519 / 0.2458 | **+0.0061** [+0.001, +0.010] | +0.013 [+0.003, +0.022] | **0.38** / 1.3 | 0.11 [−0.09, +0.40] |
| Assists (M1) | 1,329 | 0.2673 / 0.2453 | **+0.0220** [+0.013, +0.029] | +0.050 [+0.030, +0.065] | **0.11** / 1.0 | −0.07 [−0.20, +0.14] |
| Threes (season-shrunk) | 1,336 | 0.2420 / 0.2390 | +0.0030 [−0.002, +0.006] | +0.007 [−0.004, +0.014] | **0.73** / 1.1 | **0.27** [+0.03, +0.63] |

**Confirmed (data).**
1. **On every prop, production's P(over) is worse than the de-vigged market** (significant for points, rebounds and assists).
2. **Its departures from the market are mostly noise.** A calibration slope of 0.11–0.38 means the model's deviations from 50% are about three to nine times too large.
3. **Given the market price, M1's probability adds no detectable information** for points, rebounds or assists.
4. **The exception is threes,** the season-shrunk model (coefficient 0.27, interval above 0).

**Selection effect (the winner's curse).** For each standard line, take the side the production model favours over the market and group by how far it disagrees (all 24 dates):

| Gap: model − market | Lines | Mean model P | Mean market P | Realised hit rate [95%] |
|---|---:|---:|---:|---|
| 0 – 0.05 | 3,127 | 0.526 | 0.502 | 0.481 [0.467, 0.495] |
| 0.05 – 0.10 | 2,266 | 0.577 | 0.505 | 0.525 [0.507, 0.550] |
| 0.10 – 0.15 | 1,171 | 0.626 | 0.504 | 0.524 [0.503, 0.551] |
| ≥ 0.15 | 997 | **0.710** | 0.501 | **0.517** [0.491, 0.554] |

The realised hit rate stays near the market's probability regardless of how strongly the model disagrees. Where the model claims a 0.15+ edge, it is about 19 points overconfident.

Selection-relevant groups (side level, one row per book, odds ≥ 1.75, all 24 dates):

| Group | Side-rows | Mean model P | Mean market P | Hit rate [95%] |
|---|---:|---:|---:|---|
| Near threshold: production EV within ±5% | 7,913 | 0.519 | 0.486 | 0.476 [0.453, 0.500] |
| Claimed value: production EV > +5% | 9,189 | 0.602 | 0.481 | 0.495 [0.472, 0.526] |

**Issued recommendations.** Graded won/lost picks. "Selection P" is the probability that drove issuance: the projection-first model under M2, the legacy forecast before M2.

| Policy | Decided | Dates | Mean selection P | M1 P on the same picks | Hit rate |
|---|---:|---:|---:|---:|---|
| Pre-M2 policies | 195 | 18 | 0.619 | 0.629 (n = 44) | **0.446** [0.341, 0.576] |
| M2 2.0.1 | 24 | 4 | 0.609 | 0.531 | 0.500 |
| M2 2.1.0 | 31 | 4 | 0.642 | 0.573 | 0.452; fixture-cluster gap to selection P +0.19 [+0.03, +0.36] (stored diagnostic `strategy:calibration-reliability`; I reproduced the n, the mean and the hit rate exactly) |

**Distributional calibration of M1 on the selected player-games.** I joined each subset to the M1 journal by identical player-game. Props are pooled, so compare columns within a row rather than across rows.

| Population | Player-games | Bias | Variance ratio | PIT cover 50 / 80 / 95 | PIT mass above 90% |
|---|---:|---:|---:|---|---:|
| All graded | 10,840 | +0.19 | 1.60 | .527 / .818 / .957 | .075 |
| Issued (all policies; 164 of 243 matched) | 164 | +0.29 | 1.92 | .576 / .818 / .955 | .085 |
| Issued M2 | 48 | +0.39 | 2.27 | .622 / .823 / .971 | .042 |
| Near threshold (standard lines) | 2,417 | +0.40 | 1.86 | .560 / .842 / .966 | .065 |
| Model–market gap ≥ 0.10 | 1,600 | **−0.39** | 1.38 | .509 / .802 / .953 | **.111** |
| Model–market gap < 0.03 | 1,547 | +0.39 | 1.82 | .554 / .853 / .966 | .057 |

**Interpretation.**
- **Confirmed (data):**
  - The model's probabilities are systematically overconfident exactly where it disagrees with the market. That is the population selection draws from.
  - Issued picks hit 45–50% against stated probabilities of 0.61–0.64.
  - On the same M2 picks, M1's own probabilities (0.53–0.57) were closer to the outcome than the projection-first probabilities used for selection (W5).
- **Hypothesis:** the overconfidence comes from **location error, not width**. M1's distribution is *too wide* in every subset (variance ratio > 1), even the disagreement set. Yet where the gap is large, outcomes fall in the forecast's upper tail 11% of the time (against 7.5% overall), which is consistent with the mean being wrong in the direction that produced the disagreement.

  A fix therefore needs **shrinking the forecast location towards the market-free consensus** (pooled rates, combination with simple controls: E1, E2) **and** a selection-stage correction for selecting on estimated edge (E6), not sharper intervals alone.

**Deviation from pre-registration.** The pre-registered near-threshold band was defined by projection EV (`metrics.modelEV`), but projection EV is not stored on candidate quotes. I used the production-forecast EV instead, as stated before outcomes were read. Recomputing projection EV for all candidates is a follow-up (Phase 2).

### 2.4 Confirmed weaknesses and root causes

| # | Weakness | Evidence | Root cause | Status |
|---|---|---|---|---|
| W1 | M1 is too wide (under-confident), worst for high-minute players | Variance ratios 1.13–1.75; 50% intervals cover 52–54%; points 28+ minutes ratio 2.2 (§2.1–2.2) | The extra-dispersion term `excess` (points 0.188) enters as μ² × excess (`m1.ts:107`), so it dominates for high means. It is an **unweighted** mean of ((y−μ̃)² − y)/μ̃² (`m1.ts:53-57`), dominated by low-mean players, and is computed around a different rate (`f.rate`) than the one M1 predicts with | Mechanism **confirmed (code)**; effect **confirmed (data)**; attribution to `excess` specifically is a **hypothesis** for experiment E1 |
| W2 | M1 over-shrinks assists and threes towards a minutes-band average | Mean-calibration slopes 1.10 / 1.21 / 1.25 rise with κ 76 / 363 / 600, while EWA ≈ 1 (§2.2). The deficit against EWA is concentrated at 15+ projected minutes (assists 28+: +0.077; threes 15–28: +0.066) | κ = clip(rate / between, 30, 600) with an unweighted between-player variance that subtracts rate / mᵢ (`m1.ts:46-49`). Low-exposure players make it collapse, falling back to 600 when it is ≤ 0. The prior mean is a **minutes-band** rate, so a guard and a centre with equal minutes share a prior for assists and threes | **Confirmed (code + data)** |
| W3 | The prior strength sits on its bounds | Deployed κ: points 30, threes 600 (`frozen-m1.json`) | Same as W2; the bounds were set by hand (`m1.ts:47-49`) | **Confirmed (code)** |
| W4 | Points forecasts are too high (+0.53) | Bias is almost entirely the rate component (§2.2) | **Hypothesis:** the role-band rates (high band 0.563 per minute, against a league rate of 0.482) combined with κ = 30 and the minutes–rate slope (0.0117) push stars upward | Hypothesis (E1 ablation) |
| W5 | The selection model has no shrinkage and ignores M1's distribution | +0.5-count prior on current-season, current-team games only (`projection.ts:11`); M1 is used only for minutes (`policy.ts`) | Design. Short histories (10–20 games) give noisy, extreme rates exactly where EV ranking selects | **Confirmed (code)**; consequences in §2.3 |
| W6 | Coverage was measured with a biased metric | The legacy "80%" reads .87–.94 where PIT coverage is .82 (§2.1). Earlier docs reported 89–92% "80% coverage" as reassurance (`docs/model-first-diagnosis.md`) | Inclusive 10%/90% quantiles of a discrete distribution (`src/research/scoring.ts:8`) | **Confirmed (code + data)**; a unit test reproduces it on a calibrated forecast (`tests/forecasting-review-tooling.test.ts`) |
| W7 | The injury layer's replacement path cannot fire | The starter flag is null for all 10,840 targets; replacement requires a confirmed starter and 10 identical-absence games (`forecast.ts:33-34`, `context.ts:3`) | Data availability (projected lineups need a paid tier, `docs/source-capabilities.md:22`); policy minimum | **Confirmed (code + data)**. Every material role change is held, so issued selections exclude these cases by construction |
| W8 | No information beyond the player's own history | M1 manifest (`m1.ts:68`): no opponent, pace, rest, home, own-injury or lineup effects. Listed players play 1.1 fewer minutes | Design | **Confirmed (code)**; effect sizes partly measured (§2.2) |
| W9 | Threes production has no minutes or attempts structure | `features.ts:37`, `models.ts:19-20` | Design | **Confirmed (code)**. Despite this it is near the best control; V1.5's structured model beat it retrospectively by 1.5% (§2.5) |
| W10 | Probabilities are overconfident exactly where selection looks | Hit rate about 0.52 where the model claims 0.63–0.71; issued picks 0.45–0.50 against 0.61–0.64; M1 adds nothing to the market price for points / rebounds / assists (§2.3) | Selecting the largest estimated edges selects estimation error (optimizer's curse, Smith & Winkler 2006); no selection-stage shrinkage. Location error rather than width is a **hypothesis** | **Confirmed (data)** |

### 2.5 Why the earlier challengers failed

| Candidate | What the stored evidence shows | Primary cause | Secondary causes |
|---|---|---|---|
| **Shared release gate** (used by shadow strategies, evidence-pooled, role-joint) | Every call passes `independentCalibration = false` (`src/strategy/evidence-research.ts:72`, `src/strategy/shadow.ts:39`), and the gate blocks unconditionally on that flag (`src/strategy/release-gates.ts:11`) | **Evaluation method: the gate cannot be passed** | It also requires a strictly negative clustered CRPS interval and point-estimate Brier and log-loss improvements, three correlated conditions |
| **V1.5 threes** (minutes × attempts NB × beta-binomial conversion) and boosted minutes | Seen replay, 4 folds, 3,782 player-games, 28 dates: threes −1.46% CRPS [interval below 0], Brier −1.5%, log loss −1.8%; assists −0.07% [below 0]; rebounds −0.20% [includes 0]; points +0.75% worse (`docs/v15-production-upgrade.md:31-40`) | **Evaluation method**: `HISTORICAL_RECEIPT_ASOF_EVIDENCE_MISSING` can never be satisfied for history before 21 Nov; the ≥30-untouched-date rule could not be met with prospective collection starting late November (`src/v15/promotion.ts:3`) | Its prospective shadow journal (`.local/v15/candidates.sqlite`) is no longer on disk, so prospective V1.5 evidence cannot be measured now. Points used M1's minutes engine (`threes.ts:36`) and inherits W1. **The failure is not evidence the method is unsuitable; on threes the evidence favours it** |
| **Prequential rate/minutes** (`src/strategy/adaptive.ts`) | Selects a half-life per player from {3, 5, 10, 20, season} on that player's own earlier games (`:13`) | **Design**: per-player model selection on 5–60 games overfits, and the output is a **Poisson** mixture (`countDistribution(..., null)`, `:16`) with no over-dispersion or rate uncertainty, so it is under-dispersed | Unpassable shared gate |
| **Evidence-pooled** | Identical to its baseline on all 238 replay targets, because every player had ≥10 games and the mixture weight became 1 (`evidence-model.ts:39`); prospective registration began 19 Dec 01:33 UTC with 0 generated (`.local/evidence-role-20261219/`) | **Evaluation design**: the test population contained no case where the method differs | Unpassable gate; its baseline is the selection projection model, not M1 |
| **Role-joint** | Point estimate CRPS −0.011 on the same 238 targets, but only 9 fixtures and 5 dates | **Sample size** (below the gate's own 10-fixture minimum) and the unpassable gate | **Design**: each matched game gets its own Gamma(y + 0.5) rate with no pooling towards the player's usual rate (`evidence-model.ts:47`), making the component very noisy |
| **19 Dec count-CDF calibration** (selected identity) | Fitted on 669 targets from 3 dates (2–4 Dec), validated on 1 date, tested on 1 (`docs/storage-lifecycle-shadow.md:21`) | **Power**: 3 dates can detect only changes of roughly 3–8% CRPS (the 22-date minimum detectable effect × √(22/3); §2.6) | **Family mismatch**: one bias and temperature on the logit CDF (`cdf-calibration.ts:6-14`) cannot fix dispersion that depends on minutes (W1); the grid's sharpest temperature is 0.8, with an identity penalty. Identity being selected says nothing about whether calibration is needed |
| **M1 itself** (promoted to the owner trial) | Retrospective advantage reversed prospectively (§2.1) | **Evaluation method**: development and selection on 16 inspected dates; no prospective gate before routing | W1, W2 |

**"All historical dates are seen."** This is correct for any model developed after inspecting them. But it does not stop us from using the **22 post-freeze dates as genuine prospective evidence for models frozen before them**: M1, the original artifact and the simple controls. A registry of frozen models with their freeze times (Phase 2) turns ongoing collection into untouched evidence automatically, instead of discarding history.

**Was the incumbent comparison fair?** Mostly, but in one direction it wasn't. V1.5 was compared with an M1-architecture refit inside each fold (fair). M1 itself was compared retrospectively with controls on dates its design had seen, which flattered it. The legacy-production comparison in the M1 trial used two operating dates (`docs/m1-trial-deployment.md:11`).

### 2.6 Statistical power

These use the observed between-date SD of paired CRPS differences (M1 against EWA, M1 against original), assuming about 123 player-games per date. All tests are two-sided at 5% with 80% power.

| Prop | Detectable now (22 dates) | Dates needed for 1% | for 2% | for 5% |
|---|---|---:|---:|---:|
| Points | 1.2–1.3% | 33–38 | 9–10 | 2 |
| Rebounds | 1.2–1.4% | 30–41 | 8–11 | 2 |
| Assists | 2.5–2.7% | 136–162 | 34–41 | 6–7 |
| Threes | 2.2–3.0% | 110–200 | 28–50 | 5–8 |

**Implications.**
- A realistic structural improvement (1–3%) is detectable for points and rebounds within one to two months of prospective data.
- For assists and threes it takes most of a season, unless the effect is large (W2 suggests it may be: M1 is 4–8% behind simple controls).
- The earlier challenger tests had **5 dates (role-joint), 3 dates (calibration) or 2 dates (M1 trial)**, which can detect only effects of several percent, far larger than anything plausible. A fixed seven-day trial can't settle these questions; evidence size has to decide (Phase 2).

## 3. Research summary

**How each citation was verified:**
- DOIs: resolved against the Crossref metadata API on 19 Dec 2026, checking title, first author, year and journal.
- arXiv items: their abstract pages were opened.
- Two URLs (the NBER and PMLR pages): opened, with page titles checked.

Author lists for the arXiv, NBER and PMLR items were checked against the pages' citation metadata. No practitioner blog claims are relied on.

| Method | Key sources | What it would fix here | Data needed (available?) |
|---|---|---|---|
| Proper scoring and calibration for counts: CRPS, log score, PIT histograms, non-randomised PIT for discrete forecasts | Gneiting & Raftery 2007, JASA, doi:10.1198/016214506000001437; Gneiting, Balabdaoui & Raftery 2007, JRSS B, doi:10.1111/j.1467-9868.2007.00587.x; Czado, Gneiting & Held 2009, Biometrics, doi:10.1111/j.1541-0420.2009.01191.x; Gneiting & Katzfuss 2014, Annu. Rev. Stat. Appl., doi:10.1146/annurev-statistics-062713-085831 | Replaces the inclusive-quantile "80% coverage", which overstates coverage for counts (§2.1, W6). Gives calibration diagnostics that are valid for discrete outcomes | Stored PMFs and outcomes (available) |
| Empirical-Bayes and hierarchical shrinkage of player rates | Efron & Morris 1975, JASA, doi:10.1080/01621459.1975.10479864; Brown 2008, Ann. Appl. Stat., doi:10.1214/07-AOAS138 (in-season field test: EB/Bayes methods beat naive averages); Franks et al. 2016, JQAS, doi:10.1515/jqas-2016-0098 / arXiv:1609.09830 (metric stability and discrimination; three-point percentage among the least stable) | M1's prior strength κ sits on its bounds; the selection model has **no** shrinkage (§1.4, W3, W5). Properly estimated, exposure-weighted shrinkage stabilises early-season and short-history rates, where selection operates | Per-game counts and minutes (available) |
| Shooting conversion as beta-binomial; attempts and makes modelled separately | Daly-Grafstein & Bornn 2019, JQAS, doi:10.1515/jqas-2018-0064 / arXiv:1808.04871 (Rao-Blackwellised field-goal percentage improves prediction of later shooting percentages) | Threes: the production model has no minutes or attempts structure (§1.2). V1.5's attempts × beta-binomial design is consistent with this literature | Three-point attempts (available in box scores); shot-quality data (missing) |
| Dynamic / state-space player models | Glickman & Stern 1998, JASA, doi:10.1080/01621459.1998.10474084; Koopman & Lit 2013/2015, JRSS A, doi:10.1111/rssa.12042 (dynamic count model) | Replaces fixed half-lives (5 and 10 games, hard-coded in four places) with an estimated level that drifts, and handles the early season coherently | Game sequences (available) |
| Change-point detection for role changes | Adams & MacKay 2007, arXiv:0710.3742 (Bayesian online change-point detection; run-length posterior) | Detects minutes or usage regime shifts from the player's own history instead of a fixed ×1.25 team-change widening, and without requiring 10 identical-absence games (§1.3) | Minutes and count sequences (available); starter flags (mostly missing) |
| Joint minutes × rate models; teammate-absence redistribution | Guan & Zhou 2026, arXiv:2611.34688 (in 2,441 team-games, teammates with a more similar role gain only ~0.63 more minutes per within-case SD; **no detectable reduction in minutes-forecast error**); Krishna, Lychagin & McLean 2026, "Injury, Workload, and the Strategic Response of Coaches in the NBA", NBER w35803, https://www.nber.org/papers/w35803 (uses teammate absence as a mechanical shifter of minutes) | Sets expectations: redistribution signals exist but are small for minutes forecasting. Effort is better spent on dispersion and shrinkage first (§5) | Time-stamped injury reports (available since 21 Nov 2026); historical lineups/starters (missing) |
| Opponent and pace adjustment | Kubatko et al. 2007, JQAS, doi:10.2202/1559-0410.1070 (possession-based framework) | Neither model adjusts for opponent or pace. Expected effect is modest for player counts but cheap to test | Team box scores, possessions estimable from box scores (partly available; needs team totals retained) |
| Distributional regression | Rigby & Stasinopoulos 2005 (GAMLSS), JRSS C, doi:10.1111/j.1467-9876.2005.00510.x; Duan et al. 2019 (NGBoost), arXiv:1910.03225; Friedman 2001, Ann. Stat., doi:10.1214/aos/1013203451 | Models dispersion as a function of minutes and role instead of one global `excess` per prop: the direct fix for W1 | Same features (available). Boosting only if tabular sample sizes allow (§6) |
| Count distributions and over-dispersion weighting | Ver Hoef & Boveng 2007, Ecology, doi:10.1890/07-0043.1 (NB and quasi-Poisson weight observations differently by mean; the choice changes the fit); Lambert 1992, Technometrics, doi:10.2307/1269547 (zero-inflated Poisson) | `excess` is an unweighted average of relative residuals (§1.1), so the low-mean players dominate it. Exposure-aware weighting is the textbook remedy. Zero inflation is relevant for threes and low-minute rebounds/assists | Available |
| Post-hoc calibration | Zadrozny & Elkan 2002, KDD, doi:10.1145/775047.775151 (isotonic); Kull, Silva Filho & Flach 2017, "Beta calibration", PMLR 54, https://proceedings.mlr.press/v54/kull17a.html | Corrects threshold probabilities after a structural fix. The 19 December 2-parameter CDF grid could not represent the needed change (§4 of findings) | Needs many more dates than the 3 used (§2.4) |
| Forecast combination | Bates & Granger 1969, JORS, doi:10.1057/jors.1969.103; Smith & Wallis 2009, Oxf. Bull. Econ. Stat., doi:10.1111/j.1468-0084.2008.00541.x ("forecast combination puzzle": estimated weights are often beaten by equal weights in small samples) | EWA and season-shrunk beat M1 on three props (§2.1), and models have complementary strengths. Fixed simple averages are low-risk; fitted weights need long samples | Stored control PMFs (available) |
| Comparing forecasts and rolling-origin evaluation | Diebold & Mariano 1995, JBES, doi:10.1080/07350015.1995.10524599; Harvey, Leybourne & Newbold 1997, IJF, doi:10.1016/S0169-2070(96)00719-4 (small-sample correction); Tashman 2000, IJF, doi:10.1016/S0169-2070(00)00065-0 | Formal basis for Phase 2: paired, clustered tests on a rolling origin, with sample size chosen by power | — |
| Selection effects ("optimizer's curse") | Smith & Winkler 2006, Management Science, doi:10.1287/mnsc.1050.0451 | Selecting the quotes with the highest estimated EV systematically overstates their EV and win probability, even for an unbiased model. Explains the issued-set gap (§2.3) and motivates shrinking estimates **before** ranking | Issued and near-threshold sets with outcomes (available, small) |
| De-vigging bookmaker prices | Štrumbelj 2014, IJF, doi:10.1016/j.ijforecast.2014.02.008 (compares methods; Shin-type methods outperform basic normalisation); Shin 1992/1993, Economic Journal, doi:10.2307/2234526 (Crossref lists 1992) | Better market benchmark (used here only as a benchmark, never as an input) | Two-sided prices (available for standard lines) |
| Training against the market | Hubáček & Šír 2020, arXiv:2010.12508 (decorrelating models from market prices) | **Not adopted:** it uses market prices as a training input, which AGENTS.md rules out. Noted only because it explains why accuracy and profitability can diverge | — |

**Gaps in the literature.** I found no peer-reviewed study that directly measures the efficiency of sportsbook NBA points/rebounds/assists/threes prop markets. The searches returned only theses and prediction-exchange studies, so no claim here relies on prop-market efficiency results.

## 4. Proposed architecture

One forecasting pipeline, built from separately testable components, serves **both** the stored forecast and M2's selection probabilities. Today they come from two unrelated models (§1, W5). Each component has a fixed interface, a frozen version and its own ablation. Selection policy (thresholds, ranking, exposure) stays a separate layer that consumes the calibrated forecast.

```
history + pregame context ──► [A] minutes ──┐
                                            ├─► [C] count distribution ─► [D] adjustments ─► [E] calibration ─► [F] combination ─► forecast PMF
history ─────────────────────► [B] rate ────┘                                                                                    │
                                                                                                    M2 selection (unchanged policy) ◄┘
```

| Component | Design | Fixes | Per-prop choice |
|---|---|---|---|
| **[A] Minutes** | Dynamic level for minutes (discounted state-space or EWA with an **estimated** discount), plus own-status, rest and horizon effects, each shrunk and kept only if ablation helps. A change-point run-length posterior (Adams & MacKay) widens or shifts the distribution after regime breaks. The minutes SD is calibrated on its realised error (currently 7% too wide). Output stays conditional on playing; a separate participation probability is reported but not mixed in, matching DNP-void settlement | W8; tail misses (15% of games miss by 8+ minutes) | Shared across props |
| **[B] Rate** | Gamma–Poisson per-minute rate with an **exposure-weighted empirical-Bayes prior**. Strength is estimated by marginal likelihood (no hand bounds), and the prior mean comes from a richer reference group than minutes band: the player's own long-run rate, shrunk towards a group defined by the prop's own rate profile (e.g. assists per minute, three-point attempts per minute). A dynamic level replaces the fixed 10-game half-life | W2, W3, W4, W5 | Points / rebounds / assists: one rate each. **Threes: attempts rate × beta-binomial conversion** (V1.5 design) with strong conversion shrinkage, given three-point percentage instability (Franks et al.) |
| **[C] Count distribution** | NB conditional on minutes, with dispersion as a function of the conditional mean (GAMLSS-style log-linear in log μ), fitted by NB likelihood rather than an unweighted moment average. Test zero inflation for threes and low-minute assists | **W1** | Separate dispersion curves per prop |
| **[D] Adjustments** | Small multiplicative factors, each shrunk towards 1 and individually ablated: opponent per-minute allowance by prop, home, rest. Pace only if team possession inputs are retained (§6) | W8 | Rebounds is the likeliest to benefit from opponent context; assists and points from pace |
| **[E] Calibration** | After A–D: per-prop isotonic or beta calibration of threshold probabilities, or a CDF temperature **by minutes band**, refitted on a rolling window with a minimum evidence size | Residual W1, selection-relevant thresholds | Per prop |
| **[F] Combination** | Fixed equal-weight (or pre-registered fixed-weight) mixture of the new model with EWA / season-shrunk. Estimated weights only after many dates (forecast combination puzzle, Smith & Wallis 2009) | Robustness while evidence accumulates | Per prop |
| **Selection interface** | M2 consumes the calibrated [F] PMF in place of the separate projection model. EV uncertainty comes from [B]'s posterior plus a selection-effect correction (optimizer's curse; Smith & Winkler 2006) inside the policy, not the forecast | W5; §2.3 | Policy change: needs separate owner approval |

**Why this order.**
- [B] and [C] are where measured error concentrates (W1, W2) and need only data already stored.
- [A]'s inputs are partly missing historically (no starters) but are being collected now.
- [D] and [E] are smaller and depend on [A]–[C] being right first.

## 5. Prioritised experiments

**Common protocol for every experiment.**
- Pre-register the design before scoring.
- Score paired against the incumbent and the best simple control on identical player-games.
- Use date- and fixture-clustered intervals.
- Evaluate retrospectively on the frozen journal's targets (**labelled seen**), then prospectively on dates after the experiment's freeze.

"Effect" is the expected CRPS change against current M1. The ranges are judgement informed by the gaps in §2.1, not promises.

| # | Hypothesis | Expected effect | Data | Cost | Risk |
|---|---|---|---|---|---|
| **E1** | Refit M1's rate prior with an exposure-weighted, marginal-likelihood κ and a prop-specific reference group, and re-estimate dispersion by NB likelihood as a function of μ (fixes W1–W3). Ablate each part separately, to attribute the effect between W1 and W2 | Assists −3 to −5%, threes −5 to −8% (closing most of the gap to EWA), points −1 to −2% (via dispersion), rebounds about 0 to −1% | Stored box scores and the journal targets (available) | Low: one model module plus a scoring harness | Low. Retrospective first, then shadow |
| **E2** | Fixed-weight combination of M1-refit (E1) with EWA and season-shrunk beats each component | A further −0.5 to −1.5%, mainly via robustness | Stored control PMFs (available) | Very low | Low; equal weights avoid fitting noise |
| **E3** | Threes: an attempts × beta-binomial model (V1.5 design, minutes from the E1-fixed engine) beats season-shrunk | −1 to −2% (V1.5 replay: −1.46%) | Three-point attempts in box scores (available) | Low: existing code in `src/v15/threes.ts` | Low; needs prospective evidence because of earlier seen replays |
| **E4** | Minutes: estimated discount, own injury status (listed −1 minute) and a horizon term reduce minutes RMSE; propagate the effect to the props | Minutes RMSE −3 to −6%; points and rebounds −0.5 to −1% | Injury reports with timestamps since 21 Nov (available); forecast horizon (available) | Medium | Medium: injury-status effects are confounded by playing-time decisions |
| **E5** | Change-point (run-length) minutes model in place of the fixed ×1.25 team-change and 10-identical-game rule | Tail misses (8+ minutes) reduced; average effect small | Minutes sequences (available) | Medium | Medium: role changes are rare per player, so small samples |
| **E6** | Selection-effect correction: shrink the selection model's win probabilities (or use the E1 forecast) and check calibration on issued and near-threshold sets | Better issued-set calibration; effect on profit unknown | Issued, candidate and price records (available, small) | Low to analyse; **production change** to apply | Policy change needs owner approval; the sample of issued results is small |
| **E7** | Opponent per-minute allowance by prop (shrunk) | 0 to −1%, mainly rebounds | Team box totals (partly retained; needs a check) | Medium | Low |
| **E8** | Minutes-band CDF temperature calibration after E1 | 0 to −1% CRPS; better threshold reliability | Rolling window of graded PMFs (available) | Low | Low |
| **E9** | Pace adjustment | Small | Possession inputs (FGA, FTA, OREB, TOV) are **not** in the stored logs (§6) | Needs a source change | — |

**Order:** E1 → E2 → E3 → E4, with E6 analysed in parallel. E5 and E7–E9 come after E1–E4 are settled. Every experiment is a separate small PR (Phase 3).

## 6. Benefits, limitations and data requirements

### Benefits
- **Accuracy where it is measurably lost.**
  - Closing M1's prospective gap to simple controls alone is worth about 1.4% CRPS on points, 3.8% on assists and 8% on threes (if threes were ever routed to M1).
  - E1–E3 aim beyond that. Each step is checked against the best simple control, so the gain can't be an artefact of a weak baseline.
- **Honest uncertainty.**
  - Correcting the dispersion (W1) brings the 50% and 80% intervals to nominal coverage and sharpens high-minute distributions, where most issued selections sit.
  - The PIT coverage metric replaces the legacy metric, which overstated coverage by 5–12 points.
- **One forecast for storing and for selecting.** Selection probabilities become the calibrated forecast, rather than a separate unshrunk projection (W5), and are auditable with the same scores.
- **Evidence that accumulates.** Freezing each candidate with a timestamp makes every later date untouched evidence for it. No promotion depends on seen dates or fixed-length trials.

### Limitations
- **The 22 dates are one part of one season** (25 Nov – 18 Dec). Early-season role and minutes patterns may not hold later; after this review every model must treat these outcomes as seen.
- **Every model here is conditional on playing.** Scratches and DNPs are handled by injury holds and voids, not the distribution. This review does not evaluate participation risk.
- **Market comparisons are limited** (§2.3). There are few issued results, and prices were captured at varying times before tip. The benchmark uses the last two-sided pregame snapshot of each quote, which is not necessarily the closing price. The market is a benchmark, not an oracle, and it is never a model input.
- **Small effects need patience.** For assists and threes, an honest 1% improvement needs more than 100 dates (§2.6). For those props, Phase 2 should prefer pre-registered large-effect hypotheses (E1, E3) and accept that smaller refinements stay unproven within a season.
- **Some segments are thin:** back-to-backs, injury-listed players, role changes. Findings there are hypotheses.

### Data inventory

| Input | Status | Original pregame timestamps? | Needed by |
|---|---|---|---|
| Box scores: minutes, PTS / REB / AST / 3PM, three-point attempts, OT, participation | Stored (BDL); original receipts from 21 Nov 2026, earlier seasons retrospective only | Final results only; as-of history is reconstructible from game dates | A, B, C, E3 |
| Injury reports | Stored with retrieval times since 21 Nov | Yes, from 21 Nov | A, E4 |
| Schedule, home / away, rest | Stored | Yes | A, D |
| Prices (two-sided where captured) | Stored, about 1.2 M quotes with quote times | Yes | Benchmark only, E6 |
| Starters / lineups | **Missing**: the starter flag is null on all 10,840 targets | — | A, injury replacement (W7) |
| FGA, FTA, OREB, TOV (possessions, pace, usage) | **Not in stored logs** | — | D (pace), usage redistribution |
| Opponent per-prop allowances | Derivable from stored box scores by team, to be confirmed | Reconstructible as-of | D, E7 |
| Travel, altitude, shot quality, tracking | Missing | — | Not prioritised |

### New data requirements (each needs owner approval before any source change or spend)
1. **Projected and confirmed starters** (BDL GOAT tier, US$39.99/month per `docs/source-capabilities.md:22`, or an approved free source). This unlocks the injury replacement path and starter-conditional minutes. Without it, W7 cannot be fixed.
2. **Full box-score fields** (FGA, FTA, OREB, TOV) from the existing BDL ALL-STAR stats feed, if the existing subscription returns them: a configuration and parsing change, not new spend. Check this in Phase 2 against stored raw responses before proposing anything.
3. **No new historical price data is needed.** The market benchmark uses stored quotes only.

**No proposal in this report needs a database copy, new spending or a production change to begin.** E1–E3 and E8 run on stored data in read-only analysis and shadow mode. Any production routing change (E1/E3 promotion, E6 selection change) will come back as a separate written proposal after Phase 2's evaluation rules are agreed.

## Appendix: method, non-interference and reproducibility

**Read safety.**
- All production reads went through `scripts/forecasting-review/ro.ts`, which layers three protections: `readOnly: true` connections, a statement allowlist with read-only PRAGMAs only, and an SQLite authorizer that denies every write.
- Every batch was its own short read transaction, committed before any wait, after production's own idle check (`scripts/forecasting-review/guard.ts`, wrapping `shadowIdle` / `deploymentSafety`) reported clear. The extraction waited whenever a market cycle, delivery or source child was active.
- Unit tests (`tests/forecasting-review-tooling.test.ts`) cover the allowlist, the authorizer, transaction handling, every guard block reason, scoring and the de-vig helpers.

**Non-interference.**
- Four snapshots: baseline, before each extraction, and after.
- All six EdgeLab launchd services kept the same PIDs throughout.
- Production WAL sizes stayed constant while their modification times advanced (signals 53.58 MB; engineering shadow 9.58 MB; performance 4.35 → 4.43 MB from the service's own writes). Checkpoints continued, so no read snapshot was pinned.
- No database was copied. No provider, Odds API or Telegram request was made.

**Private files.**
- Row-level scores (`scores.jsonl.gz`, 3.1 MB) and market rows (`market.jsonl.gz`, 0.6 MB) are in `.local/forecasting-review/`, with identifiers one-way hashed. They are not committed, and will be deleted when Phase 2 ends.
- `preregistration.json` records the selection-effect bands, written before those outcomes were read.

**Reproduce.**
- `node --import tsx scripts/forecasting-review/extract-scores.ts`
- `node --import tsx scripts/forecasting-review/extract-market.ts`
- Then `analyse.ts` and `analyse-market.ts`. The extraction scripts wait for production to be idle.
