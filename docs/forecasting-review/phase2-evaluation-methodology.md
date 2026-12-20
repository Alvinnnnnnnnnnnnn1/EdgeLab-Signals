# Forecasting review — Phase 2: evaluation methodology

Status: design for owner review. Nothing in production was changed: no service, schedule, release, configuration or database was modified or copied, and no paid request or message was sent.
Branch: `research/evaluation-methodology` (from `main` 21c49b0, after Phase 1 was merged in PR #4).

This document designs the research process that replaces fixed-length trials. It also reports the first E3 step: the archived V1.5 forecasts, scored read-only.

Reference implementations of the registry, the gates and the E6 shrinkage are in `scripts/forecasting-review/` (`registry.ts`, `gate.ts`, `shrinkage.ts`), with tests in `tests/forecasting-review-phase2.test.ts`. They are design artefacts: pure functions, not imported by any service. Phase 3 decides where each piece lives.

*Update, 20 Dec 2026 (Phase 3, P1):* the registry, the gates and the scoring and clustering helpers now live in the evaluation library `src/forecast-eval/`. The selection (profitability) gate is in its own module, `selection-gate.ts`. `shrinkage.ts` stays in `scripts/forecasting-review/` until P12 moves it to the selection layer.

Committed figures are aggregates only. Row-level evidence stays in `.local/forecasting-review/`.

## Summary

1. **Two stages, two questions, two success criteria.**
   - The **forecast stage** produces market-free count distributions. It succeeds on accuracy: CRPS and log score against the incumbent and pre-registered simple controls.
   - The **selection stage** turns forecasts and prices into picks. It succeeds on profitability: would-qualify picks beat the de-vigged market on untouched dates.
   - Neither criterion substitutes for the other (§2, §11).
2. **Owner decision, 19 Dec 2026** (§1). Market prices may be used in selection, only to shrink estimated edges (E6). Forecast models stay market-free, and forecast accuracy is always scored on the unshrunk forecast.
3. **A frozen-model registry decides what counts as evidence** (§3).
   - A player-game is untouched evidence for a model when the game starts after the model's freeze, the forecast was registered before tip by the registered artifact, and the date was not used to select that model.
   - Looking at outcomes after a freeze does not taint a frozen model. Choosing among models on those outcomes does.
4. **Evidence size, not calendar days, ends an evaluation** (§7). Plans fix the number of untouched dates from the measured variance, with O'Brien–Fleming-type looks at 25/50/75/100% of the plan.
5. **The release gate gets a real path to a pass** (§12). The hard-coded `independentCalibration = false` is replaced by a calibration verdict computed from the candidate's own untouched evidence. The tests show the new gate passing a calibrated, better candidate and failing miscalibrated, unproven or seen-date ones. It never promotes automatically.
6. **E6 design** (§10). Each estimated edge is shrunk on the logit scale towards the de-vigged price, with weight τ² / (τ² + noise). The noise comes from the forecast's own parameter draws plus a fitted floor.

   A feasibility check on stored quotes puts the average optimal weight at only **0.14** on standard lines and **0.21** on alternates. Expect far fewer qualifying picks. One-sided alternates need an alternate-specific margin correction: the same book's standard-line exponent leaves about 2 points of margin.
7. **First E3 step: archived V1.5 forecasts** (§14). These are 5,811 prospective player-games scored from the retired journal, from four models frozen on 26 Nov.
   - **Assists:** V1.5 beat production M1 by **3.9%** CRPS (interval excludes zero). V1.5 assists is the same M1 code fitted on an older window, with prior strength κ = 51 against the deployed 363. That directly supports the over-shrinkage finding (W2).
   - **Rebounds:** better than M1 by 0.7%.
   - **Points:** better than M1 by 0.7%, but worse than EWA.
   - **Threes:** the structured V1.5 model was −0.44% against production, not significant (12 dates).

## 1. Owner decision, 19 December 2026

> "Market prices may be used in the selection stage for this shrinkage only. Forecast models must stay market-free, and forecast-accuracy evaluation must use the unshrunk forecast."

This decision is also recorded in `docs/current-state.md`. How it is applied:

| Rule | Meaning in practice | How it is enforced (Phase 3) |
|---|---|---|
| Forecast models are market-free | No price, line, de-vigged probability or market-derived quantity is a forecast input, feature, prior, calibration target, model-selection criterion or stopping rule | Forecast modules may not import price or market modules (a static import test). Forecast artifacts list their inputs, and the registry rejects artifacts whose manifest includes a market source |
| Market prices in selection, for shrinkage only | Prices already enter selection through EV. The new use is the shrinkage centre and its fitted weight | Shrinkage lives in the selection layer. Its parameters are fitted on training dates only and frozen with the selection policy version |
| Forecast accuracy on the unshrunk forecast | CRPS, log score, PIT and coverage are always computed from the stored market-free distribution | Forecasts are stored before selection runs. Scoring reads only the stored forecast |
| The market is a benchmark for forecasts | De-vigged market comparisons can be reported for forecasts, as in Phase 1 §2.3, but are never a gate or a fitting target for them | The release gate for forecasts has no market term |

## 2. Two stages and two success criteria

| | Forecast stage | Selection stage |
|---|---|---|
| Output | Conditional-on-playing count distribution per player-game and prop | Which quotes qualify, and their ranking |
| Inputs | As-of box scores, minutes, injuries, schedule; no market data | Stored forecast; quote prices; de-vigged market (shrinkage centre) |
| Models today | M1 (points, rebounds, assists), season-shrunk NB (threes); challengers in shadow | Projection-first 1.0.1 plus the M2 2.1.0 gates |
| Success criterion | **Forecast accuracy**: paired CRPS improvement over the incumbent, log score not worse, non-inferior to the pre-registered simple control, calibrated, no regression in any prop or subgroup (§11.1) | **Profitability**: on untouched dates, would-qualify picks hit more often than the de-vigged market implies, and realised units are positive (§11.2) |
| Gate | `forecastGate` (§12) | `selectionGate` (§12) |
| Evidence unit | Player-game, clustered by date | Pick, clustered by date |

A better forecast does not imply profit: Phase 1 found the selection model calibrated overall but overconfident on the quotes it selects. A profitable-looking selection on few dates does not imply a better forecast either. Each stage therefore has its own registry entries, plans and gate.

## 3. Frozen-model registry (a)

### 3.1 Entries

Each model version that produces forecasts or selections is registered once and never edited:
- **Identity:** `id`, `artifactHash` (content hash of the exact artifact and code), `role` (incumbent, control, challenger or selection) and `props`.
- **`trainingCutoff`:** the last outcome time the fit could see.
- **`freezeAt`:** the time after which the artifact can no longer change.
- **`registeredAt`**, which must be at or after `freezeAt`.
- **`preRegistration`:** the hash of the evaluation plan, written before the first untouched date.
- **`retiredAt`.**

Validation rejects entries registered before their freeze, or with a training cutoff after it (`validateModel`).

**Selection events.** A separate append-only log records every time a model is chosen among candidates: `at`, `candidates`, `chosen`, `datesUsed`, `reason`.

### 3.2 Evidence labels

`evidenceLabel` assigns each registered forecast one label:

| Label | Condition | Counts as evidence for the model? |
|---|---|---|
| `UNTOUCHED` | Registered artifact; forecast registered before tip; game starts after `freezeAt`; date not in a selection event that chose this model | **Yes** |
| `SELECTION_SEEN` | As above, but the date was used to choose this model | No (allowed as a comparator; see below) |
| `BEFORE_FREEZE` | Game started, or forecast was registered, before the freeze | No: retrospective |
| `NOT_PREGAME` / `ARTIFACT_MISMATCH` / `UNREGISTERED` / `RETIRED` | Integrity failures | No |

**Why inspection does not taint a frozen model.** After freezing, an artifact cannot respond to what anyone learns. Dates after the freeze therefore stay untouched for it even after the outcomes have been analysed, as in this review.

What does taint is **selection**: choosing the best of several frozen candidates on post-freeze dates biases the winner's estimate on those dates. That was the "best of five controls" problem in Phase 1. Those dates become `SELECTION_SEEN` for the chosen model, and only later dates count.

**Paired comparisons** use a player-game when the challenger's forecast is `UNTOUCHED` and the comparator was also frozen before the game (`pairedEligible`). A comparator that was itself selected on those dates is allowed: that bias favours the comparator, so it is conservative for the challenger.

### 3.3 Current models and their freeze times

| Model | Role | Freeze evidence | Untouched for it from |
|---|---|---|---|
| M1 `pooled-minutes-rate/1.0.1` (artifact `46b6bf59…`) | Incumbent: points, rebounds, assists | Training cutoff 23 Nov 00:00 UTC; trained 24 Nov 11:23 UTC; registered in the shadow journal 24 Nov 19:42 UTC | Games after 24 Nov 19:42 UTC |
| Original V1.4.7 artifact | Pre-trial production, control | Frozen 23 Nov (Phase 1 §2.0) | Games after its freeze |
| Season-shrunk NB, `incumbent-threes-refresh/1` | Incumbent: threes | Recipe; refresh code introduced in commit `6f15e64` (30 Nov 2026) | Games after its code freeze, per artifact hash |
| V1.5 ×4 (`d00176a2` points, `dc212bd9` rebounds, `af057b0a` assists, `3541b231` threes) | Challengers (retired) | All 36 V1.5 artifacts trained and frozen 26 Nov 07:37:49 UTC. The four were selected at that moment on seen replay dates only (selection event with every date before the freeze) | Games after 26 Nov 07:37 UTC: all 5,811 scored player-games (§14) |
| Projection-first 1.0.1 | Selection model | Code frozen in commit `65c09b9`, 1 Dec 2026 11:53 UTC. M2 2.1.0 gates activated 15 Dec 03:06 UTC | Selection probabilities: quotes after 1 Dec 11:53 UTC. The M2 2.1.0 policy as a whole: after 15 Dec 03:06 UTC |
| Simple controls (EWA, season-shrunk, hierarchical NB, last-10, last-5) | Controls | Fixed recipes at their code commits | Games after the code freeze. **Selection event 19 Dec 2026:** EWA chosen as "best simple control" on 25 Nov – 18 Dec, so those dates are `SELECTION_SEEN` for any claim that EWA is best |

**Pre-registered control from now on.** EWA is the single primary simple control for all four props, and all five are reported. Fixing it now, after Phase 1, is itself a selection on seen dates. But that selection favours the control, so it is conservative for every challenger.

### 3.4 Where the registry lives (Phase 3 decision)

It is a small append-only private table: one row per model version and per selection event, a few kilobytes in total. Forecast rows already carry model ids and artifact hashes in the shadow journals. No database copy is needed; labels are computed at read time.

## 4. Rolling-origin validation for development

Retrospective work stays useful for building and ablating models, but it is always labelled as such and never counted as untouched evidence.

- **Expanding window.** For each origin date *t* over the seen history, fit on games before *t* with as-of inputs only, forecast date *t*, then advance one date (Tashman 2000). Hyperparameters are chosen inside each window, never on the forecast date.
- **As-of discipline.** Features come only from records whose original retrieval time is before the forecast cutoff:
  - Box-score history before 21 Nov 2026 has no original receipts, so it is retrospective by construction.
  - Injury and starter context before 21 Nov is not reconstructible and is treated as missing, not imputed.
- **Labels.** Every rolling-origin result is `BEFORE_FREEZE` for the model being developed. Reports show it in a separate section from untouched evidence.
- **Freeze.** Development ends by freezing the artifact, registering it and writing the pre-registered plan. Only then does prospective collection start.

## 5. Pre-registration

Each plan is written and hashed into the registry before the candidate's first untouched date. A plan contains:

1. **Hypothesis**, mechanism and expected effect size per prop (from Phase 1 §5).
2. **Identities:** candidate id and artifact hash; incumbent; pre-registered control (EWA).
3. **Claimed props:** where superiority is tested. Every other prop is a non-regression check only.
4. **Metrics:**
   - CRPS is primary;
   - log score is non-inferiority (margin 0.005 nats);
   - calibration tolerances: PIT coverage within ±0.04 / ±0.03 / ±0.02 of 50/80/95%, variance ratio 0.85–1.15, relative bias within ±3%;
   - subgroups: predicted-minutes band, forecast horizon and own injury status, with a 2% no-regression margin for any subgroup with at least 200 player-games.
5. **Planned evidence size** in untouched dates (§7), the looks, and the boundary constant.
6. **Hash of the analysis code** that will compute the gate.
7. **Stopping rules:** stop at the first look whose boundary is crossed with all checks passing (eligible for owner review), or at 100% of the plan (not established). The futility guidance is non-binding.

## 6. Paired comparisons and inference

- **Identical player-games.** The intersection of forecasts that both models registered before tip, conditional on the player playing. DNPs are excluded identically for both (forecasts are conditional on playing).
- **Clustering.** Dates are the primary cluster and fixtures a sensitivity check.
  - Means are ratio means over player-games.
  - Gate standard errors are date-cluster robust (sandwich form, `clusterMean`), so the gate is deterministic and testable.
  - Reports add date-cluster bootstrap intervals, as in Phase 1.
- **Per prop, never pooled** for claims. When a plan claims several props, Holm's adjustment applies across them.
- **Timing.** Forecasts are compared at matched registration points. The default is the last forecast registered before tip for both models; for a challenger whose generation time differs, the comparator's same-time forecast (the V1.5 "same-input control" pattern, §14).
- **Coverage** is PIT-based (Phase 1, W6). The legacy inclusive-quantile coverage is not used.

## 7. Power and evidence-size stopping

**Planned size.** Untouched dates needed for 80% power at a one-sided 2.5% level, from the observed between-date SD of paired CRPS differences (Phase 1 §2.6; about 123 player-games per date):

| Prop | 1% effect | 2% effect | 3% effect | 5% effect |
|---|---:|---:|---:|---:|
| Points | 33–38 | 9–10 | 4–5 | 2 |
| Rebounds | 30–41 | 8–11 | 4–5 | 2 |
| Assists | 136–162 | 34–41 | 15–18 | 6–7 |
| Threes | 110–200 | 28–50 | 13–22 | 5–8 |

These counts assume a similar population per date. They are recomputed from the accumulating untouched evidence at each look, using variance only, never the effect estimate.

**Sequential looks.**
- Plans use looks at 25/50/75/100% of planned dates.
- The superiority boundary is *c* / √*t*, with *c* = 2.024 for four equally spaced looks (O'Brien & Fleming 1979). The test suite checks by Monte Carlo that this gives about 2.5% one-sided error across the four looks (`tests/forecasting-review-phase2.test.ts`).
- Unequal looks use Lan–DeMets alpha spending (Lan & DeMets 1983).
- About 3% more dates than a fixed-size test buys the option to stop early.

**What this replaces.** A seven-day trial, or 2–5 dates, can only detect effects of several percent. Evaluations end when the planned evidence is reached, not on a calendar date.

## 8. Diagnostics, decomposition and ablations

Every evaluation report includes, per prop:
- the Phase 1 metrics (bias, variance ratio, PIT histogram, coverage);
- the minutes-versus-rate error decomposition;
- the subgroup table.

Ablations change one component at a time against the same untouched player-games, for example κ estimation alone or dispersion alone for E1. They are reported but do not gate, except that a regression in any prop or subgroup blocks. Outcome-based segments, such as actual versus predicted minutes, are diagnostic only.

## 9. Evaluating the selection model, including one-sided alternates (c)

**Population.** Every stored quote's last pregame snapshot:
- standard two-sided lines;
- one-sided alternate lines.

Selection probabilities are recomputed exactly with production code. Phase 1 §2.3a validated this: 99 of 99 stored projections reproduced with identical hashes.

**Measures**, at the registered selection-policy version:

| Measure | All quotes | Would-qualify quotes | Notes |
|---|---|---|---|
| Probability calibration (reliability bins, logistic slope) | Yes | Yes | Alternates against realised hit rates; standard lines also against the de-vigged market |
| Claimed vs realised EV by EV bin | Yes | Yes | Phase 1: claimed EV from −0.07 to +0.70 with realised returns of −0.15 to 0 |
| Hit rate minus de-vigged market probability | Standard lines | Yes (profitability criterion) | Alternates use the fair-price estimate of §10.3 |
| Realised units per pick | — | Yes | Reported with intervals; a point estimate above 0 is required by the profitability criterion |
| Distributional scores of the selection model (CRPS, PIT) | Per quoted player-game | — | Phase 1: better than M1 on points and assists |

Picks are deduplicated one per family (player-game and prop), as production does, before profitability is measured. The whole would-qualify paper population is evaluated, not only delivered picks. That is about 60 families a date before shrinkage, against about 7 issued picks a date. This keeps the evaluation feasible (§11.2).

## 10. E6: shrinking edges towards the de-vigged market (f)

### 10.1 The rule

On the logit scale, *m* = logit(forecast conditional win probability) and *k* = logit(de-vigged market probability for the same side and line). Then:

- noise *s*² = λ · Var(logit of the forecast's parameter draws) + *s*₀, using the projection's 64 rate-posterior draws (which also define the lower-quartile EV today);
- weight *w* = τ² / (τ² + *s*²);
- shrunk probability *p*\* = sigmoid(*k* + *w* (*m* − *k*)).

Shrunk EV = (1 − push) · (*p*\* · odds − 1). The lower-quartile EV is computed the same way from the shrunk draws. Ranking and the existing gates (price ≥ 1.75, EV > 0, lower-quartile EV > 0, median gate) then use the shrunk values. Threshold changes are out of scope: they would be separate, registered policy versions.

**Parameters.**
- λ (scale of the parameter noise), *s*₀ (misspecification floor) and τ² (how far the truth departs from the market) are fitted by log loss on training dates only, inside rolling origins (`fitShrinkage`).
- They are then frozen with the selection policy version and registered like any model.
- In the tests, the fitted weight is small when the forecast carries only noise and large when it carries signal (`tests/forecasting-review-phase2.test.ts`).

### 10.2 Feasibility on stored quotes (retrospective; seen dates; design input only)

The average optimal weight is the logistic coefficient on (logit projection − logit market) given logit market, over the recomputed quotes of Phase 1 §2.3a (`scripts/forecasting-review/analyse-e6-feasibility.ts`):

| Population | Quotes | Dates | Average weight [95% date-cluster] |
|---|---:|---:|---|
| Standard lines, all | 41,734 | 21 | **0.14** [−0.02, +0.42] |
| Standard lines, would-qualify | 4,115 | 21 | 0.01 [−0.36, +0.47] |
| Alternate lines, all (fair price from §10.3) | 129,491 | 18 | **0.21** [+0.06, +0.46] |

Only about 15–20% of the model's departure from the market is supported by outcomes on average, and almost none on the quotes the current gates select. Two expectations follow:
- after shrinkage, most claimed edges fall below the vig, and **far fewer picks qualify**;
- per-quote weights, which vary with each quote's noise, should do better than one average weight.

These are design inputs from seen dates. The frozen E6 parameters must be fitted on training windows and judged only on untouched dates.

### 10.3 Market reference for one-sided alternates

Alternate quotes have no captured opposite side, so they cannot be de-vigged directly. The design uses three steps.
1. **Same-book exponent.** Take the power-method exponent of the same book's two-sided standard line on the same player-game and prop (`powerExponent`), and apply it to the alternate price (`oneSidedFair`).

   Feasibility (side-level, 129,491 matched alternate rows): mean fair probability 0.455 against a hit rate of 0.436 [0.423, 0.443], and mean raw implied probability 0.482. The standard-line exponent removes most but not all of the alternate margin; about 2 points remain across the probability range.
2. **Alternate margin correction.** A single multiplier on the exponent (or an isotonic map from fair price to hit rate), fitted per prop on training dates only and frozen with the policy. This uses market prices and outcomes in the selection stage only, as the owner decision allows.
3. **Fallbacks.** Without a same-player-game standard line from that book, use the book-and-prop median exponent over the previous 14 days. Without either, the quote has no market reference and is **not eligible**, rather than unshrunk.

### 10.4 How E6 is evaluated

1. Retrospective rolling-origin fit and check on the recomputed quotes, 22 Nov – 17 Dec (seen; design only).
2. Freeze λ, *s*₀, τ² and the alternate correction; register the E6 selection policy; pre-register its profitability plan (§11.2).
3. Prospective shadow selection on untouched dates. Shadow selections are recorded but not delivered, and production selection is unchanged.
4. `selectionGate`, then owner sign-off before any production change.

## 11. The two success criteria (d)

### 11.1 Forecast accuracy

A forecast candidate succeeds for a prop when, on untouched evidence at a pre-registered look, all of these hold:
1. paired CRPS against the incumbent crosses the superiority boundary;
2. log score is not worse: the upper 95% bound of the difference is below 0.005 nats;
3. CRPS is non-inferior to the pre-registered control (EWA): the upper bound is below +0.5%;
4. it is calibrated within the plan's tolerances on its own untouched evidence;
5. no subgroup (≥200 player-games) regresses by more than 2%;
6. no unclaimed prop regresses (upper bound below +0.5%).

Everything is scored on the unshrunk, market-free forecast.

### 11.2 Profitability

A selection policy succeeds when, on untouched dates at a pre-registered look:
1. the would-qualify picks (one per family) hit more often than the de-vigged market implies, with mean (hit − *q*) crossing the boundary;
2. realised units per pick are above zero.

Pushes are excluded; alternates use the fair price of §10.3. Closing-price movement after the pick is reported as a diagnostic where later snapshots exist.

**Picks needed** to detect an edge δ in hit rate (80% power, one-sided 2.5%, *p* ≈ 0.5, date design effect about 1.3):

| Edge δ | Picks | At ~60 would-qualify families a date (before shrinkage) | At ~7 issued picks a date |
|---|---:|---:|---:|
| 5 points | ~1,000 | ~17 dates | ~145 dates |
| 3 points | ~2,800 | ~47 dates | ~400 dates |
| 2 points | ~6,400 | ~107 dates | ~900 dates |

Profitability therefore has to be judged on the full would-qualify paper population. After E6 shrinkage, volumes will be lower and the plan sized accordingly. The feasibility weights suggest any true edge is small, so a "not established" result after the planned evidence is a likely and acceptable outcome.

## 12. Release gate with a real path to a pass (e)

**Today.** `candidateReleaseGate` blocks whenever `independentCalibration` is false (`src/strategy/release-gates.ts:11`). All three callers pass a literal `false` (`src/strategy/evidence-research.ts:72`; the shadow and adaptive gates at `src/strategy/shadow.ts:39`), so no evidence can make it pass.

**Proposed** (`scripts/forecasting-review/gate.ts`):

| Check | Old gate | New gate (`forecastGate`) |
|---|---|---|
| Evidence | Prospective protocol flag; ≥200 player-games, ≥10 fixtures, ≥5 dates | Only `UNTOUCHED` rows from the registry; size set by the power plan, judged at pre-registered looks; ≥10 fixtures and ≥5 dates at any look |
| Accuracy | 95% interval of the CRPS difference entirely below zero, plus point-estimate Brier and log-loss improvements | Superiority on paired CRPS at the look's boundary; log score non-inferior; non-inferior to the pre-registered control |
| **Calibration** | **`independentCalibration` argument, always `false`** | **Computed from the candidate's untouched evidence:** PIT coverage at 50/80/95 within tolerance, variance ratio 0.85–1.15, relative bias within ±3% |
| Regressions | — | Every unclaimed prop non-inferior; no subgroup with ≥200 player-games worse by more than 2% |
| Outcome | Pass or block | `ELIGIBLE_FOR_OWNER_REVIEW`, `CONTINUE_COLLECTING` or `NOT_ESTABLISHED`; never promotes; owner sign-off required |

`selectionGate` applies §11.2 in the same way for selection policies.

**Testable path to a pass** (`tests/forecasting-review-phase2.test.ts`), using synthetic evidence:
- a calibrated candidate 3% better on 20 untouched dates **passes**;
- the same candidate with 62% coverage at the 50% level fails only the calibration check;
- the same evidence labelled before-freeze is not counted;
- 6 of 20 planned dates gives "continue collecting";
- a candidate with no effect is "not established".

The selection gate passes a pick stream with a real edge and rejects one without.

**Migration (Phase 3).** Shadow, adaptive, evidence-pooled and role-joint callers switch to the new gate with registry labels. The old gate stays only as a historical record of what was decided.

## 13. Promotion process

1. **Develop** with rolling-origin validation (retrospective; labelled).
2. **Freeze and register** the artifact; write the plan; record any selection event.
3. **Collect** prospective shadow forecasts or selections on untouched dates. Production is untouched.
4. **Gate** at each pre-registered look: forecast candidates through `forecastGate`, selection policies through `selectionGate`.
5. **Owner sign-off** on a written promotion proposal containing the gate output, diagnostics, ablations and the subgroup table.
6. **Deploy** through the existing reviewed process: release branch, rollback point, no regression in any prop.

A forecast promotion and a selection promotion are separate decisions, even when proposed together.

## 14. First E3 step: the archived V1.5 forecasts (b)

**Data.**
- **Source:** `.local/historical-evidence/retired-models.sqlite`, source 12 (the retired `.local/v15/candidates.sqlite`). It was read in short guarded batches with node-level hash verification (`scripts/forecasting-review/archive.ts`, `extract-v15.ts`).
- **Forecasts:** 44,797 read. Every one was registered after the freeze and before tip, and the archive's verification raised no errors.
- **Collapsing:** keeping the last pregame forecast per model and player-game leaves 8,406 keys. 5,811 have a played final (about 1,450 per prop), on 12–13 dates from 28 Nov to 9–11 Dec. The median forecast was made 10.6 hours before tip.
- **Models:** only the four pre-selected models produced forecasts, so there is no post-hoc choice among the 36.

**Label.** UNTOUCHED for V1.5: frozen 26 Nov 07:37 UTC, before every scored game. The comparators were frozen earlier. EWA was chosen post hoc (§3.3), which is conservative for V1.5.

**Primary comparison:** the same-input control stored with each forecast, which has the same inputs, cutoff and time. That is M1 for points, rebounds and assists, and the production season-shrunk model for threes. Date-clustered 95% intervals:

| Prop (V1.5 model) | Player-games / dates | CRPS: V1.5 / control | V1.5 − control, CRPS | Log score diff | V1.5 − EWA | V1.5 − original V1.4.7 |
|---|---|---|---|---|---|---|
| Assists (M1 code, cutoff 31 Oct, κ = 51) | 1,452 / 12 | 0.926 / 0.964 | **−3.9%** [−0.050, −0.023] | **−0.033** [−0.042, −0.021] | **−1.1%** [−0.017, −0.004] | **−0.8%** [−0.015, −0.002] |
| Rebounds (M1 code, κ = 39) | 1,453 / 12 | 1.301 / 1.311 | **−0.7%** [−0.016, −0.004] | **−0.006** [−0.011, −0.002] | −0.5% [−0.025, +0.010] | **−1.2%** [−0.030, −0.003] |
| Points (M1 code + Platt calibration) | 1,455 / 13 | 3.190 / 3.212 | **−0.7%** [−0.031, −0.013] | −0.001 [−0.007, +0.007] | **+1.1%** [+0.012, +0.054] | +0.0% [−0.027, +0.031] |
| Threes (minutes × attempts × beta-binomial) | 1,451 / 12 | 0.580 / 0.583 (production) | −0.44% [−0.010, +0.005] | −0.003 [−0.013, +0.008] | −0.2% [−0.012, +0.011] | −0.44% (same as production) |

**What this shows.**
- **Confirmed (data):**
  1. **On assists, the over-shrinkage finding (W2) passes a natural experiment.** V1.5 assists uses the same M1 code as production, fitted on a window ending 31 Oct instead of 23 Nov. Its estimated prior strength κ was 51, against 363 in production, and it was 3.9% better on identical inputs. Rebounds showed the same pattern (κ 39 against 76; 0.7% better).

     The minutes–rate slope also differs (assists 0.0018 against 0.0055), so the effect is attributable to the κ/slope estimation step, and E1's ablation must separate the two. The instability itself is confirmed: the same estimator moved κ sevenfold between two training windows three weeks apart.
  2. **V1.5 assists also beat every simple control and the original artifact.** It is the first candidate in this review to do so on untouched evidence. It is still below this design's evidence size for assists (§7: 15–18 dates for 3%), and it is retired.
  3. **Threes:** the structured model is directionally better than production (−0.44%), but 12 dates cannot detect effects under about 3%. The earlier replay estimate (−1.46%) lies inside the plausible range.
- **Implications for Phase 3:**
  - E1 (κ estimation and dispersion) is strengthened and stays first.
  - E3 should re-register the V1.5 threes model (or its E1-fixed successor) as a frozen shadow challenger and collect towards its threes plan (28–50 dates for 2%).
  - The archived evidence cannot be extended: V1.5 stopped producing forecasts on 9–11 Dec.

## 15. Data handling

The private files are listed below. All have hashed identities, are not committed, and are regenerable with the scripts:

| File | Size |
|---|---:|
| `scores.jsonl.gz` | 3.1 MB |
| `market.jsonl.gz` | 0.6 MB |
| `projection.jsonl.gz` | 5.8 MB |
| `v15-scores.jsonl.gz` | 0.6 MB |
| Aggregate JSON outputs | small |

As agreed, they are deleted when Phase 2 ends, that is, when the owner approves this design, unless the owner asks to keep them for Phase 3.

**Non-interference.** Eight snapshots were taken across both phases' extractions. All six EdgeLab launchd services kept the same PIDs, and production WAL sizes stayed flat while their modification times advanced (the services' own writes and checkpoints). The archive WAL stayed empty.

## 16. Citations added in this phase

Both were verified through Crossref:
- O'Brien, P. C. & Fleming, T. R. (1979). A multiple testing procedure for clinical trials. *Biometrics* 35(3), 549. doi:10.2307/2530245
- Lan, K. K. G. & DeMets, D. L. (1983). Discrete sequential boundaries for clinical trials. *Biometrika* 70(3), 659–663. doi:10.1093/biomet/70.3.659

Earlier citations (Gneiting & Raftery 2007; Czado, Gneiting & Held 2009; Diebold & Mariano 1995; Tashman 2000; Smith & Winkler 2006; Smith & Wallis 2009) are listed with their DOIs in Phase 1 §3.

## 17. Reproduce

All of these are read-only and wait for production to be idle:
- `node --max-old-space-size=4096 --import tsx scripts/forecasting-review/extract-v15.ts` (about 12 minutes), then `node --import tsx scripts/forecasting-review/analyse-v15.ts`.
- `node --import tsx scripts/forecasting-review/analyse-e6-feasibility.ts`, which reads the private Phase 1 projection extract.
- `node --import tsx --test tests/forecasting-review-phase2.test.ts` runs the design tests on synthetic data.
