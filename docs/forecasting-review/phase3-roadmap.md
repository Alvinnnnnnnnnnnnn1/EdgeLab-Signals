# Forecasting review — Phase 3: implementation roadmap

**Status: approved by the owner on 20 Dec 2026**, with the changes recorded in §0. No production code or service has changed.

Phase 2 (`docs/forecasting-review/phase2-evaluation-methodology.md`, PR #5) was approved and merged on 20 Dec 2026. As agreed, the private Phase 1–2 row-level files in `.local/forecasting-review/` (10 MB) were deleted on approval.

The roadmap breaks the approved plan into small PRs, one component or experiment each. Every PR states acceptance criteria and tests and runs `npm run verify` on Node 24.

Standing rules:
- Challengers run in shadow or research paths only.
- Nothing changes production forecasts or selection until a candidate passes the Phase 2 gates and the owner approves.
- No database copies, paid requests or messages.
- Forecast models stay market-free (owner decision, 19 Dec 2026).

## 0. Owner decisions, 20 December 2026

| # | Decision | Recorded choice |
|---|---|---|
| Order | Sequence of work | **P0 and P1 first, then P9 (shadow worker) and P10 (deployment proposal), then P2–P8.** As soon as the worker is approved, freeze and register a **quick E2** (an equal mix of existing models, P6a), so untouched evidence starts accumulating while E1 and E3 are built |
| Controls | Pre-registered controls in the shadow worker | EWA, season-shrunk **and projection-first's count distribution** (the selection model's own distribution, scored as a forecast) |
| D1 | Where prospective challengers run | **B: a separate pinned forecast-shadow worker** with its own journal and launchd service, isolated from production. Installation still needs approval of the P10 proposal |
| D2 | Shadow journal storage | **2 GB hard cap; the journal is deleted at season end.** Aggregates are committed first; no copy is made |
| D3 | Register controls prospectively | **Yes, including projection-first** |
| D4 | Old release-gate callers | **Leave them.** Promotion decisions use the new gate (P11) |

## 1. What constrains the plan

1. **Untouched evidence only starts at a freeze.**
   - For E1 on assists, 15–18 untouched dates are needed for a 3% effect; for E3 on threes, 28–50 dates for 2% (Phase 2 §7).
   - About 115 regular-season dates remain (to mid-April 2027).
   - Hence the quick E2: it needs no new modelling, so its clock can start the day the worker is approved. The incumbent and the controls accumulate untouched evidence from the same day, which later E1 and E3 comparisons will pair against.
2. **There is no host for a new prospective challenger today.**
   - The engineering shadow journal is written by the M1 trial worker, which is deliberately pinned to frozen code (`release/m1-trial`).
   - The current challengers run inside the markets service's network-disabled cached child, with a 200–250 ms budget per tick (`src/suggestions/cached-market-child.ts`).
   - D1 = B resolves this with a separate worker (P9, P10).
3. **Storage.**
   - The existing engineering journal stores about 110 KB per forecast (19.6 GB for about 177k forecasts), and the disk has about 42 GB free.
   - Shadow records hold only a compact distribution (quantised PMF), an input-manifest hash and the registry identity: ≤ 2 KB per forecast.
   - At roughly 600 player-props per date × up to 7 models, that is ≤ 8.4 MB per date and about 1 GB to mid-April, under the 2 GB hard cap (D2).
4. **The old release gate's callers are production code** inside the markets service. They stay as they are (D4): a diagnostic that never activates anything.

## 2. Sequence

```
P0 data check ──┐
P1 eval library ┴─► P9 shadow worker (code, disabled) ─► P10 deployment proposal ══ owner approval ══► install
                                                                                                        │
                                       P6a freeze + register quick E2 (equal mix of existing models) ◄──┘
                                                                                                        │  untouched evidence accrues
P2 market-free boundary ─► P3 retrospective harness ─► P4 E1a κ ─┐                                      │  (incumbent, controls, quick E2)
                                                      P5 E1b dispersion ─┤                              │
                                                      P7 E3 threes ──────┼─► P6 freeze + register E1, E2-full, E3
                                                      P8 E2-full ────────┘                              │
                                                                                                        ▼
P12 E6 retrospective fit ─► P13 E6 shadow selection ─► (owner approval to activate)            P11 grading + gate looks
                                                                                                        │
                                                                 ELIGIBLE ═► promotion proposal ═ owner sign-off ═► production release
```

P0–P8 and P12 are pure code and read-only analysis. P9 and P13 add code that is disabled by default. Installation (after P10) and every promotion are separate owner approvals, never a PR merge.

## 3. Pull requests, in order

Each PR is one branch from `main`, merged within days.

### P0 — Possession fields in stored raw responses (read-only check)
- **What.** Phase 1 left one check open: whether the existing BDL ALL-STAR stats responses already contain FGA, FTA, OREB and TOV. The parser does not read them today.
- **How.** A guarded, bounded, read-only count of field presence in stored raw payloads, reported as aggregates.
- **Acceptance.** A field-presence table in the PR. No parser change; if the fields exist, a parsing proposal follows separately (it is a prerequisite for E9 pace and usage work).
- **Tests.** Unit tests for the field-presence counter on synthetic payloads; the script reuses the Phase 1 read-only wrapper and guard.

### P1 — Evaluation library in `src/forecast-eval/`
- **What.** Move the Phase 2 reference modules (`registry.ts`, `gate.ts`) and the scoring and clustering helpers from `scripts/forecasting-review/` into a pure library: CRPS, log score, PIT coverage, the cluster ratio mean and the date-cluster interval. The scripts then import from it.
- **Acceptance.**
  - Identical numerical outputs on fixed fixtures.
  - No imports from providers, the store, strategy or service modules; no I/O.
- **Tests.** The Phase 1–2 test cases keep passing through the library. Add a property test that `scoreCount` matches `src/research-advanced/evaluate.ts` on random PMFs.

### P9 — Prospective forecast-shadow worker (code only, disabled by default)
- **Design (D1 = B).** A separate, pinned, network-disabled worker, modelled on the M1 trial worker's safety pattern. It has:
  - read-only access to the source database;
  - a guard on every cycle (`shadowIdle`, `deploymentSafety`, protected acquisition windows);
  - its own small journal containing a registry table, compact forecast records and grades;
  - pregame-only registration;
  - a hard 2 GB cap that stops writing at the cap.
- **Models it registers:**
  - **incumbent reference:** M1 computed from the frozen artifact with the frozen code;
  - **pre-registered controls:** EWA, season-shrunk and **projection-first's count distribution** (`src/alternate-policy/projection.ts`, with M1 minutes as in production);
  - **challengers listed in committed plans:** quick E2 first.
- **Acceptance.**
  - **Fidelity:** M1 PMFs computed by the worker match the M1 trial journal's stored PMFs exactly for a bounded sample of 200 forecasts across at least 10 dates. Projection-first matches the Phase 1 recomputation, which reproduced stored projections exactly (99 of 99).
  - **Market-free check:** projection-first's distribution path takes no price, line or market-derived input. A targeted import test covers this until P2 generalises it. If it fails, projection-first is registered as a control only after the owner reviews the dependency.
  - With `fetch` stubbed to throw, no network call is attempted.
  - It never opens a production database writable (the test asserts a read-only handle).
  - No forecast is registered at or after tip.
  - Forecast records stay ≤ 2 KB.
  - Writing stops at the cap.
  - It is disabled by default and does nothing without an explicit plan file.
- **Tests.** Synthetic source database and journal only; no production paths in tests.

### P10 — Deployment proposal → stop for approval
- **What.** A written proposal giving:
  - the exact launchd label, release folder, journal path and 2 GB cap;
  - the schedule, CPU and wall-time budget per cycle, and the protected windows it yields to;
  - how to stop it, the rollback procedure, and deletion at season end (D2);
  - the before/after non-interference checks.
- **Nothing is installed by the PR.** Installation is a separate owner approval.

### P6a — Quick E2: freeze and register an equal mix of existing models
- **What.** A frozen recipe with no new modelling: the equal-weight PMF mixture of existing frozen forecasts per prop.
  - Proposed components: **M1, EWA and season-shrunk** for points, rebounds and assists.
  - For threes, the PR asks the owner to choose between including M1 (three components) and the two-component mix of EWA and season-shrunk. M1 threes is not in production and was 8% worse in Phase 1, and excluding it on that basis is a selection on seen dates, which is recorded as such.
  - The weights are fixed in the plan, not estimated (Smith & Wallis 2009). Projection-first stays a control, not a component, so the two remain separable.
- **Pre-registration** (Phase 2 §5): claimed props, planned dates, looks and the analysis-code hash, committed under `docs/forecasting-review/preregistrations/` before its first untouched date.
- **Timing.** Merged and activated in the worker the day the worker is approved.
- **Acceptance.**
  - The mixture is a valid PMF.
  - The recipe rebuilds bit-identically.
  - Registry validation passes: freeze ≤ registration, training cutoff ≤ freeze.
- **Tests.** Mixture validity; weights read only from the frozen plan.

### P2 — Market-free boundary test
- **What.** A static, symbol-level test that walks the import graph of every forecast module and fails on any market symbol. Modules covered: M1, research models and features, V1.5 threes, distributions, projection-first's distribution path, and `src/forecast/*`.
  - Market symbols are quote schemas, odds, no-vig or de-vig functions, `market*` modules and opportunity journals.
  - Artifacts gain an `inputs` manifest that the registry checks.
- **Acceptance.** Passes on the current forecast modules and fails on a planted fixture. The registry rejects a manifest that names a market source.
- **Tests.** Planted-import fixture; manifest rejection.

### P3 — Retrospective rolling-origin harness
- **What.** A guarded, read-only runner with short read transactions and WAL sizes recorded.
  - It rebuilds as-of training sets from stored box scores, fits a candidate inside each expanding window and forecasts the next date.
  - It scores the candidate paired against the incumbent and the controls with the P1 library.
  - Every output is labelled `RETROSPECTIVE_SEEN`.
  - Private outputs go to a new `.local/forecasting-review/` folder, capped at 100 MB and deleted when Phase 3 ends.
- **Acceptance.**
  - It reproduces the frozen M1 PMFs (reusing P9's fidelity fixture) and the Phase 1 control scores.
  - Non-interference snapshots are taken before and after.
- **Tests.** Synthetic as-of leakage test; window boundary tests.

### P4 — E1a: prior strength (κ) estimated properly
- **What.** `src/forecast/rate-prior.ts`:
  - an exposure-weighted Gamma–Poisson empirical-Bayes prior;
  - κ estimated by marginal likelihood, with no hand-set bounds;
  - a prop-specific reference group.
- **Ablation flags.** κ alone, reference group alone, both.
- **Acceptance.**
  - On synthetic data, κ is recovered within 10%.
  - κ is stable (within 25%) across training windows shifted by three weeks. That is the instability V1.5 exposed: 51 against 363 for assists.
  - P3 retrospective report, labelled seen.
- **Tests.** Synthetic recovery; window stability; no bound hit.

### P5 — E1b: dispersion by NB likelihood as a function of the mean
- **What.** `src/forecast/dispersion.ts`: NB dispersion log-linear in log μ, fitted by likelihood per prop. This replaces the unweighted moment `excess` term (W1).
- **Acceptance.**
  - Synthetic recovery.
  - On P3, variance ratio within 0.9–1.1 and PIT cover50 within ±0.03 per prop, including the 28+ minute band.
- **Tests.** Synthetic recovery; monotonicity; Poisson limit.

### P7 — E3: threes attempts × conversion on the E1 minutes engine
- **What.** Reuse `src/v15/threes.ts` with minutes from the E1-fixed engine and strong conversion shrinkage. This is a fresh registration.
- **Acceptance.** P3 report against season-shrunk, labelled seen. The archived V1.5 result (Phase 2 §14) is prior evidence only.
- **Tests.** Existing V1.5 threes tests still pass; a minutes-engine interface test is added.

### P8 — E2-full: combination including E1-refit
- **What.** Equal-weight mixture of E1-refit, EWA and season-shrunk, frozen and registered with P6.
- **Acceptance and tests.** As P6a.

### P6 — Freeze and pre-register E1, E2-full and E3
- **What.** Deterministic artifacts, registry entries, plans and any selection event, all committed before the first untouched date.
- **Acceptance.** Bit-identical rebuild; registry validation; plan hashes committed.
- **Tests.** Rebuild determinism; plan schema validation.

### P11 — Grading and gate looks
- **What.** A report command that:
  - grades shadow forecasts against official finals;
  - computes registry labels;
  - runs `forecastGate` per candidate at each pre-registered look;
  - writes a dated report: aggregates in the repo, rows private.
- **Needed by** the first look of quick E2, so it is built in parallel with P2–P5.
- **Acceptance.**
  - It reproduces the Phase 2 gate tests on synthetic journals.
  - It refuses a candidate without a committed plan hash.
  - It never writes to production, never promotes, and always requires owner sign-off.
- **Tests.** Synthetic end-to-end: register, grade, look, decision.

### P12 — E6: retrospective fit of the edge shrinkage (selection layer)
- **What.** `src/selection/shrinkage.ts`. Its parameters (λ, s₀, τ² and the alternate-margin correction) are fitted by rolling origin on stored recomputed quotes, read-only. Market prices enter only here, as the owner decision allows.
- **Acceptance.**
  - The P2 test confirms no forecast module imports it.
  - Rolling-origin report labelled seen.
  - Frozen parameters registered with a profitability plan (Phase 2 §11.2).
- **Tests.** Phase 2 shrinkage tests; the alternate fair-price fallback chain.

### P13 — E6 shadow selection (code only, disabled by default)
- **What.** The worker records would-qualify picks under both the current policy and the E6 policy, one per family, on untouched dates. P11 gains `selectionGate`. Production selection and delivery are not touched.
- **Acceptance.**
  - Shadow picks are never delivered or issued.
  - Shrunk and unshrunk picks come from identical quotes.
  - Activation needs a short addendum to the P10 approval.
- **Tests.** Synthetic quotes; deduplication; no delivery capability.

### Later (after E1–E3 settle)
In order: E4 minutes, E8 minutes-band CDF calibration, E5 change-point minutes, E7 opponent allowance. E9 pace depends on P0.

## 4. Expected timeline

These are estimates, not commitments:
- P0 and P1: in progress from 20 Dec.
- P9 and P10: next, aiming for the deployment proposal before the end of December.
- Quick E2 (P6a) and the controls start accruing untouched evidence the day the worker is installed.
- P2–P8 follow, with E1, E2-full and E3 frozen around early-to-mid January.
- First gate looks at 25% of each plan. For quick E2, that is a few weeks after installation.

## 5. What does not change

- Production forecasts (M1, season-shrunk threes).
- M2 2.1.0 selection and delivery.
- The M1 trial worker.
- The markets service.
- All production databases and schedules.

These change only after a specific promotion proposal is signed off by the owner.
