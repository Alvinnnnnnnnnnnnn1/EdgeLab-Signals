# Forecasting review — Phase 3: implementation roadmap

Status: roadmap for owner review. No code or service has changed. Phase 2 (`docs/forecasting-review/phase2-evaluation-methodology.md`, PR #5) was approved on 20 Dec 2026. As agreed, the private Phase 1–2 row-level files in `.local/forecasting-review/` (10 MB) were deleted on approval.

The roadmap breaks the approved plan into small PRs, one component or experiment each. Every PR states acceptance criteria and tests and runs `npm run verify` on Node 24.

Standing rules, unchanged:
- Challengers run in shadow or research paths only.
- Nothing changes production forecasts or selection until a candidate passes the Phase 2 gates and the owner approves.
- No database copies, paid requests or messages.
- Forecast models stay market-free (owner decision, 19 Dec 2026).

## 1. What constrains the plan

1. **Untouched evidence only starts at a freeze.** For E1 on assists, 15–18 untouched dates are needed for a 3% effect; for E3 on threes, 28–50 dates for 2% (Phase 2 §7). About 115 regular-season dates remain (to mid-April 2027). So the critical path is to **freeze E1, E2 and E3 together as early as possible and start prospective shadow collection**. Everything else is arranged around that.
2. **There is no host for a new prospective challenger today.**
   - The engineering shadow journal is written by the M1 trial worker, which is deliberately pinned to frozen code (`release/m1-trial`).
   - The current challengers (model shadow and evidence research) run inside the **markets service's** network-disabled cached child, with a 200–250 ms budget per tick (`src/suggestions/cached-market-child.ts`).
   - Adding a challenger to either means redeploying a production service. Decision D1 (§4) chooses the host.
3. **Storage.**
   - The existing engineering journal stores about 110 KB per forecast (19.6 GB for about 177k forecasts), and the disk has about 42 GB free.
   - New shadow records must hold only a compact distribution (quantised PMF), an input-manifest hash and the registry identity: target ≤ 2 KB per forecast.
   - At roughly 600 player-props per date × 6 models, that is ≤ 7 MB per date and ≤ 1 GB for the rest of the season, with a hard cap (D2).
4. **The old release gate's callers are production code.** `candidateReleaseGate` is called from the markets service's cached child. The Phase 2 gate does not need those callers changed: promotion decisions use the new gate in the shadow host (§3, P11). The old gate is left as it is, a diagnostic that never activates anything, until a markets release is approved for other reasons.

## 2. Sequence

```
P0 data check ─┐
P1 eval library ─► P2 market-free boundary ─► P3 retrospective harness ─► P4 E1a κ ─┐
                                                                         P5 E1b dispersion ─┤
                                                                         P7 E3 threes ──────┼─► P6 freeze + pre-register (E1, E2, E3)
                                                                         P8 E2 combination ─┘            │
P9 shadow host (code, disabled) ─► P10 deployment proposal ══ owner approval ══► activation ─────────────┤
                                                                                                         ▼
P12 E6 retrospective fit ─► P13 E6 shadow selection ─► (owner approval to activate)              P11 grading + gate looks
                                                                                                         │
                                                                         ELIGIBLE ═► promotion proposal ═ owner sign-off ═► production release
```

P1–P8 and P12 are pure code and read-only analysis: no service path, nothing deployed. P9 and P13 add code that is disabled by default. Activation (after P10) and every promotion are separate owner approvals, never a PR merge.

## 3. Pull requests

Each PR is one branch from `main`, merged within days.

### P0 — Possession fields in stored raw responses (read-only check)
- **What.** Phase 1 left one check open: whether the existing BDL ALL-STAR stats responses already contain FGA, FTA, OREB and TOV. The parser does not read them today (no reference in `src/providers` or `src/research/import.ts`).
- **How.** A guarded, bounded, read-only count of field presence in stored raw payloads, reported as aggregates.
- **Acceptance.** A table of field presence by season and date range in the PR description. No parser change: if the fields exist, a parsing proposal follows separately (it is a prerequisite for E9 pace and usage work).
- **Tests.** None beyond verify; the script reuses the Phase 1 read-only wrapper and guard.

### P1 — Evaluation library in `src/forecast-eval/`
- **What.** Move the Phase 2 reference modules (`registry.ts`, `gate.ts`) and the scoring and clustering helpers from `scripts/forecasting-review/` into a pure library. This covers CRPS, log score and PIT coverage (not the legacy inclusive-quantile coverage), the cluster ratio mean and the date-cluster bootstrap. Scripts then import from `src/forecast-eval/`.
- **Acceptance.**
  - Identical numerical outputs to the scripts on fixed fixtures.
  - No imports from providers, the store, strategy or any service module; the library has no I/O.
- **Tests.** The Phase 2 test cases move with the code. Add a property test that `scoreCount` matches `src/research-advanced/evaluate.ts` on random PMFs.

### P2 — Market-free boundary test
- **What.** A static test that walks the import graph of every forecast-model module and fails if it imports a market symbol. Modules covered: `src/model-engineering/m1.ts`, `src/research/models.ts`, `src/research/features.ts`, `src/v15/threes.ts`, `src/research/distributions.ts`, and the new `src/forecast/*` from P4 on.
  - Market symbols are quote schemas, odds, no-vig or de-vig functions, `market*` modules and opportunity journals.
  - The check is symbol-level because `core/domain` mixes shared types with quote schemas.
- **Acceptance.**
  - Passes on the current forecast modules. A quick check of their direct imports found only `core/domain`, `core/models`, `research/*` and `model-engineering/data`.
  - Fails on a planted fixture.
  - Artifacts gain an `inputs` manifest, and the registry (P1) rejects any manifest that names a market source.
- **Tests.** Planted-import fixture, manifest rejection.

### P3 — Retrospective rolling-origin harness
- **What.** A guarded, read-only runner, built on the Phase 1 wrapper and guard, with short read transactions and WAL sizes recorded.
  - It rebuilds as-of training sets from stored box scores, fits a candidate inside each expanding window and forecasts the next date.
  - It scores the candidate paired against the incumbent and the controls with the P1 library.
  - Every output is labelled `RETROSPECTIVE_SEEN`.
  - Private outputs go to a new `.local/forecasting-review/` folder, capped at 100 MB and deleted when Phase 3 ends.
- **Acceptance.**
  - **Fidelity:** the harness reproduces the frozen M1 artifact's stored PMFs exactly (identical hashes) for a bounded sample of 200 engineering-journal forecasts across at least 10 dates. Without that, no comparison is trusted.
  - The controls (EWA, season-shrunk) reproduce their Phase 1 scores.
  - Non-interference snapshots are taken before and after.
- **Tests.** Synthetic as-of leakage test: a game after the cutoff must never enter a fit. Window boundary tests.

### P4 — E1a: prior strength (κ) estimated properly
- **What.** A new module `src/forecast/rate-prior.ts` with three parts:
  - an exposure-weighted Gamma–Poisson empirical-Bayes prior;
  - κ estimated by marginal likelihood, with no hand-set bounds;
  - a prop-specific reference group (the player's own long-run rate, shrunk towards a group defined by the prop's own rate profile rather than minutes band).
- **Ablation flags.** κ estimation alone, reference group alone, both.
- **Acceptance.**
  - Unit tests: on synthetic data with known κ, the estimate is within 10% for realistic exposure, and stable (within 25%) across training windows shifted by three weeks. That is the instability V1.5 exposed: 51 against 363 for assists.
  - P3 retrospective report per prop and ablation, labelled seen.
  - No gate decision is taken from this report.
- **Tests.** Synthetic recovery, window stability, no bound hit on realistic data.

### P5 — E1b: dispersion by NB likelihood as a function of the mean
- **What.** `src/forecast/dispersion.ts`: NB dispersion log-linear in log μ, fitted by likelihood per prop. This replaces the unweighted moment `excess` term (W1).
- **Acceptance.**
  - Synthetic recovery of a known dispersion curve.
  - On the P3 retrospective run, variance ratio within 0.9–1.1 and PIT cover50 within ±0.03 per prop, including the 28+ minute band (points' variance ratio there was 2.2).
- **Tests.** Synthetic recovery; monotonicity guard; NB limit to Poisson.

### P6 — Freeze and pre-register E1, E2 and E3 together
- **What.**
  - Build the candidate artifacts with deterministic content hashes: E1 is M1-refit for points, rebounds and assists; E3 is threes; E2 is the combination.
  - Write their registry entries and their pre-registered plans (Phase 2 §5) under `docs/forecasting-review/preregistrations/`. Each plan sets the claimed props, planned dates, looks and the analysis-code hash.
  - Record the selection event for any variant chosen on seen dates.
- **Acceptance.**
  - Artifacts rebuild bit-identically.
  - Registry validation passes: freeze ≤ registration, training cutoff ≤ freeze.
  - Each plan hash is committed before the shadow host's first untouched date.
- **Tests.** Rebuild determinism; plan schema validation.

### P7 — E3: threes attempts × conversion on the E1 minutes engine
- **What.** Reuse `src/v15/threes.ts` (minutes × three-point-attempt NB × beta-binomial conversion) with minutes from the E1-fixed engine and strong conversion shrinkage. V1.5 is retired, so this is a fresh registration, not a resumption.
- **Acceptance.**
  - Retrospective P3 report against season-shrunk, labelled seen.
  - The archived V1.5 threes result (−0.44%, not significant, Phase 2 §14) is quoted as prior evidence only. It does not count towards the new plan.
- **Tests.** Existing V1.5 threes tests still pass; a new test pins the minutes-engine interface.

### P8 — E2: fixed-weight combination
- **What.** `src/forecast/combination.ts`: an equal-weight PMF mixture of E1-refit, EWA and season-shrunk per prop. The weights are fixed in the plan, not estimated (Smith & Wallis 2009).
- **Acceptance.** The mixture is a valid PMF. A retrospective P3 report is produced.
- **Tests.** Mixture validity; weights read from the frozen plan only.

### P9 — Prospective shadow host (code only, disabled by default)
- **What.** The default design is D1 option B (§4): a separate, pinned, network-disabled forecast-shadow worker, modelled on the M1 trial worker's safety pattern. It has:
  - read-only access to the source database;
  - a guard on every cycle (`shadowIdle`, `deploymentSafety`, protected acquisition windows);
  - its own small journal containing a registry table, compact forecast records and grades;
  - pregame-only registration;
  - a hard size cap that stops writing at the cap.
- **It registers** E1, E2 and E3, plus the pre-registered controls (EWA, season-shrunk), so every comparison is on the same player-games with forecasts registered before tip.
- **The incumbent M1** comes from its existing journal, read-only.
- **Acceptance.**
  - With `fetch` stubbed to throw, no network call is attempted.
  - It never opens a production database writable (the test asserts a read-only handle).
  - No forecast is registered at or after tip.
  - Forecast records stay ≤ 2 KB.
  - Writing stops at the size cap.
  - It is disabled by default and does nothing without an explicit plan file.
- **Tests.** Synthetic source database and journal only; no production paths in tests.

### P10 — Deployment proposal → stop for approval
- **What.** A written proposal giving:
  - the exact launchd label, release folder, journal path and size cap;
  - the schedule, CPU and wall-time budget per cycle, and the protected windows it yields to;
  - how to stop it, the rollback procedure, and the deletion plan at season end;
  - the before/after non-interference checks.
- **Nothing is installed by the PR.** Activation is a separate owner approval. After approval, the owner (or I, if explicitly instructed) installs it.

### P11 — Grading and gate looks
- **What.** A report command that:
  - grades shadow forecasts against official finals;
  - computes registry labels;
  - runs `forecastGate` per candidate at each pre-registered look, using the Phase 2 boundary, calibration, subgroup and no-regression checks;
  - writes a dated report: aggregates in the repo, rows private.
- A read-only dashboard page is optional and later.
- **Acceptance.**
  - On synthetic journals, it reproduces each Phase 2 gate test.
  - It refuses to evaluate a candidate without a committed plan hash.
  - It never writes to production, never promotes, and always requires owner sign-off.
- **Tests.** Synthetic end-to-end: register, grade, look, decision.

### P12 — E6: retrospective fit of the edge shrinkage (selection layer)
- **What.** `src/selection/shrinkage.ts` (from the Phase 2 reference module). Its parameters (λ, s₀, τ² and the alternate-margin correction) are fitted by rolling origin on stored recomputed quotes, read-only and guarded. Market prices enter only here, as the owner decision allows.
- **Acceptance.**
  - The P2 boundary test confirms no forecast module imports it.
  - Rolling-origin report on standard lines and alternates, labelled seen: calibration of shrunk probabilities on would-qualify quotes, and qualifying volume before and after shrinkage.
  - Frozen parameters registered as a selection policy version with a pre-registered profitability plan (Phase 2 §11.2).
- **Tests.** Phase 2 shrinkage tests; the alternate fair-price fallback chain (same-book exponent, then 14-day book-and-prop median, then ineligible).

### P13 — E6 shadow selection (code only, disabled by default)
- **What.** The shadow host records would-qualify picks under both the current policy and the E6 policy, one per family, on untouched dates. It uses the stored market-free forecast, and P11 gains `selectionGate`.
- **Not touched:** production selection and delivery.
- **Acceptance.**
  - Shadow picks are never delivered or issued.
  - Shrunk and unshrunk picks come from identical quotes.
  - Activation is covered by the P10 approval, or by a short addendum to it.
- **Tests.** Synthetic quotes; deduplication per family; no delivery capability in the process.

### Later (after E1–E3 settle)
In order: E4 minutes (status, horizon, estimated discount), E8 minutes-band CDF calibration, E5 change-point minutes, E7 opponent allowance. E9 pace depends on P0. Each is one PR with the same pattern: retrospective report, then freeze, then shadow, then gate.

## 4. Decisions needed from the owner

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Where prospective challengers run | **A.** Inside the markets service's cached child (existing path; needs a markets release and restart; 200–250 ms per tick shared with other research). **B.** A separate pinned forecast-shadow worker with its own journal and launchd service (new service; isolated from production; needs approval under AGENTS.md). **C.** Manual guarded runs before each slate (no service; easily misses dates) | **B.** It keeps production code and the markets service untouched, and its failure modes are contained |
| D2 | Shadow journal storage | Size cap and deletion plan | Hard cap of 2 GB (expected ≤ 1 GB to mid-April). Compact records only. At season end, aggregates are written to the repo and the journal is retired under the storage directive, with no copy |
| D3 | Register the controls prospectively too | Yes or no | **Yes.** Small cost, and every comparison is then on forecasts registered before tip |
| D4 | Old release-gate callers | Leave or migrate now | **Leave** until a markets release is approved for another reason; promotion decisions use the new gate |

D1 and D2 are needed before P10. P0–P8 and P12 can proceed without them.

## 5. Expected timeline

These are estimates, not commitments:
- P0–P5: about one week of work, with retrospective results inside the PRs.
- P6 freeze: as soon as P4, P5, P7 and P8 are reviewed. Target: first week of January.
- P9 and P10 in parallel with P4–P8, so activation can follow the freeze directly if D1 and D2 are approved.
- First gate looks: at 25% of each plan. That is roughly 4–5 untouched dates for an assists plan at 3%, so mid-January at the earliest. Final looks by about February to March, depending on the prop.

## 6. What does not change

- Production forecasts (M1, season-shrunk threes).
- M2 2.1.0 selection and delivery.
- The M1 trial worker.
- The markets service.
- All production databases and schedules.

These change only after a specific promotion proposal is signed off by the owner.
