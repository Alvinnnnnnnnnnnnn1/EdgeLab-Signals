# Pre-registration: quick E2 (P6a)

Written and frozen on 20 December 2026, before quick E2's first untouched date. The sha256 of this file is the `preRegistration` field of both registry entries. It is pinned in `src/forecast-shadow/quick-e2.ts`, and a test fails if this file changes. Method: Phase 2, §5, §7 and §11.1.

## 1. Hypothesis and expected effect

An equal-weight mixture of existing frozen forecasts has a lower CRPS than the frozen incumbent M1.

- **Mechanism:** forecast combination. Equal weights average out each component's location and dispersion errors without fitting any weights (Smith & Wallis 2009).
- **Phase 1 evidence (seen dates):** M1's CRPS was worse than EWA by 1.35% on points and 3.8% on assists, and level on rebounds.
- **Expected effect** (Phase 1, §5, E2): CRPS 0.5–1.5% lower than M1 on points, rebounds and assists, mainly through robustness.

There is no new modelling. The recipe is fixed, and its weights are not estimated.

## 2. Identities

| Registry id | Props | Components (equal fixed weights) | Artifact hash |
|---|---|---|---|
| `quick-e2-pts-reb-ast` | points, rebounds, assists | `m1-pooled-minutes-rate-1.0.1`, `ewa-control`, `season-shrunk-control` (1/3 each) | `fc15d1d09d31d55557a387cb7fc652b79d9d94f33045b22617c7985bfd2a7b9e` |
| `quick-e2-threes` | threes | `ewa-control`, `season-shrunk-control` (1/2 each) | `d912586e066103798a45ad52374a36cecc2f84124e64474f636f27cc093f952e` |

- **Role:** challenger. Freeze time `2026-12-20T13:45:00.000Z`. Registration time: the moment the recipe is added to the worker's plan, after the freeze.
- **Training cutoff:** 23 Nov 2026 for `quick-e2-pts-reb-ast`, inherited from the M1 component. None for `quick-e2-threes`, whose components fit nothing.
- **Incumbent:** frozen M1 `pooled-minutes-rate/1.0.1`, artifact `46b6bf59…`, registry id `m1-pooled-minutes-rate-1.0.1`.
- **Pre-registered control:** EWA (`ewa-control`).
- **Reported alongside:** `season-shrunk-control` and `projection-first-control`.
- **Same-input comparison:** all components and comparators are produced by the same worker, in the same cycle, from the same input snapshot. A mixture record shares its components' `inputHash`.

### Threes composition: an owner selection on seen dates

On 20 December 2026 the owner chose EWA and season-shrunk only, with equal weights. The alternative was the three-component mix including M1.

- **What informed it:** Phase 1 data, 25 Nov – 19 Dec 2026. M1 threes is not used in production and scored about 8% worse in CRPS than EWA.
- **Why that matters:** this is a selection on seen dates, and it is recorded as `QUICK_E2_THREES_SELECTION` in the recipe.
- **Effect on later dates:** every date it used precedes the freeze, so later dates remain untouched for the model (Phase 2, §3.2).
- **No claim for threes:** this plan makes no superiority claim for threes (§3).

## 3. Claimed props

- **`quick-e2-pts-reb-ast`:** superiority over M1 is tested on **points, rebounds and assists**, with Holm's adjustment across the three.
- **`quick-e2-threes`:** no claim. It is reported descriptively against M1, EWA and season-shrunk.
  - Its only check is non-regression against the EWA control: the upper bound of the paired CRPS difference must be below +0.5%.
  - Any claim for threes needs a new pre-registration.

Gate plans: `QUICK_E2_GATE_PLAN` and `QUICK_E2_THREES_GATE_PLAN` in `src/forecast-shadow/quick-e2.ts`.

## 4. Metrics (Phase 2, §11.1; `DEFAULT_PLAN`)

| Check | Rule |
|---|---|
| Primary | Paired CRPS against M1 crosses the superiority boundary at a look |
| Log score | Non-inferior: upper 95% bound of the difference below 0.005 nats |
| Control | CRPS non-inferior to EWA: upper bound below +0.5% |
| Calibration (own untouched evidence) | PIT coverage within ±0.04 / ±0.03 / ±0.02 of 50/80/95%; variance ratio 0.85–1.15; relative bias within ±3% |
| Subgroups | Predicted-minutes band, forecast horizon and own injury status: no regression above 2% in any subgroup with at least 200 player-games |

Scoring and inference:
- Pairs are identical player-games, conditional on playing. DNPs are excluded identically for both models.
- Standard errors are date-cluster robust.
- Analysis is per prop and never pooled.
- Only `UNTOUCHED` forecasts count as evidence.

## 5. Planned evidence and looks

| Item | Value |
|---|---|
| Planned untouched dates | **40** |
| Looks | 25/50/75/100%, at 10, 20, 30 and 40 untouched dates. Each look needs at least 10 fixtures and 5 dates. |
| Boundary | *c* / √*t*, with *c* = 2.024 (O'Brien–Fleming, four looks, about 2.5% one-sided) |
| Power (Phase 2, §7) | 40 dates gives about 80% power for a 1% CRPS effect on points (33–38 dates needed) and rebounds (30–41). On assists it covers 2% (34–41 dates needed), not 1% (136–162). Recomputed from variance only at each look. |
| First untouched date | The first games tipping after quick E2's registration in the worker's plan |

## 6. Analysis code

sha256 over `src/forecast-eval/gate.ts`, `cluster.ts`, `scoring.ts` and `registry.ts`, in that order:

`7524a5cafd13e6ec1643a38eefbfd6f9d60752f1b6ea3ab14e7ec87ff9aeaecd`

A test fails if this code changes. Any later change must either keep using the pinned version for this plan or be recorded as an amendment, before the next look.

## 7. Stopping rules

- **Stop and send for owner review:** at the first look whose boundary is crossed on a claimed prop (after Holm), with every other check passing.
- **Not established:** reaching 100% of the plan (40 dates) without crossing.
- **Futility guidance:** non-binding.
- **Selection model:** unaffected. A pass makes quick E2 eligible for owner review only; it changes nothing in production by itself.

## 8. Data handling

- Forecasts and grades live only in the worker's private journal (`.local/forecast-shadow/journal.sqlite`, 2 GiB cap).
- Committed results are aggregates only: no player names, IDs or prices.
- At season end the journal is deleted, as the P10 proposal states.
