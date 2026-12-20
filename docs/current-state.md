# Current state — 20 December 2026

This page replaces the chain of release pointers at the top of `handoff.md` as the place to start. The per-release documents (`v11-…` to `v16-…`, `m2-…`, storage and evidence documents) remain as the detailed, dated record. Actual running releases, coverage and credentials live in the private deployment record on the owner's Mac, not in this repository.

## Development line

All current work is on one line. It contains every `codex/*` branch up to 19 December, either directly or in later rewritten form. The dashboard, M1 worker and source worker branches were developed separately and are folded in. Their code was already present in later versions; their missing tests, docs and the comparator contention fix were added.

`main` should point at this line. Short-lived branches are merged and deleted after use (see AGENTS.md).

## What the system does today

| Area | State |
| --- | --- |
| Statistics | BALLDONTLIE NBA ALL-STAR player statistics. No NBL data source. |
| Prices | The Odds API, NBA standard and alternate OVER/UNDER for PTS/REB/AST/3PM, up to ten bookmakers, inside a finite monthly Signals credit ceiling. See `v148-four-bookmaker.md`, `v16-alternate-research.md`. |
| Production policy | M2 v2.2.1 UNIFIED_PAPER (`m2-v220.md`): v2.2.0 with alternate lines suspended (`ALT_LINES_SUSPENDED`; alternates are still scored as unissued observations). v2.2.0: M2 v2.1.0 (`m2-unified.md`: injury-v3 projection, positive central/lower-quartile EV, minimum price 1.75, permanent one-per-family deduplication) with the edge shrunk towards the de-vigged same-book price (E6, fixed weight 0.2) before both EV gates. Threes stay on projection-first. Pre-registered rollback (to the previous release; for v2.2.1 that is v2.2.0): after 10 game dates, mean CLV < 0, or claimed minus realised hit rate > 10 points with n ≥ 50. |
| Forecast model | The frozen M1 statistical artifact remains the production baseline. The M1 trial worker is deliberately pinned to frozen code. |
| Challengers | Prequential rate/minutes, evidence-pooled and role-joint mixtures run in shadow only. The V1.5 three-point/minutes shadow was retired on 9–10 December; its 44,797 prospective forecasts are kept in `.local/historical-evidence/retired-models.sqlite` and are scored in the Phase 2 document. None has passed its release gate; there is no automatic promotion. The 19 December calibration check selected identity (no change). |
| Delivery | Telegram, with Melbourne quiet hours from 23:00 to 07:00. Delivery confirmations are separate from issue records. |
| Grading | Every issued recommendation is graded from official finals. Corrections append revisions. 25/50/100/200-result checkpoints are immutable. The Bet Log counts delivered recommendations only; all-issued evaluation is separate. |
| Shadow strategies | Shadow A and B run independent paper cohorts (`storage-lifecycle-shadow.md`). |
| Storage | Authoritative SQLite databases with compact lossless storage, disk-space guards. Owner rule of 14 December: no automatic full-database copies, clones or snapshots (AGENTS.md). |
| Dashboard | Loopback Next.js dashboard, read-only. Remote viewing through the Google-only ngrok gateway (`dashboard-ngrok.md`). |
| Services (macOS launchd) | Separate market, research/source, M1 trial, comparison and dashboard-gateway services. Each can be stopped independently. |

## Owner decisions on record

- **19 December 2026: market prices in selection only.** Market prices may be used in the selection stage, and only to shrink each estimated edge towards the de-vigged market price in proportion to its estimation noise (experiment E6). Forecast models must stay market-free: no price, line or market-derived probability may be a forecast input, feature, prior or calibration target. Forecast-accuracy evaluation must use the unshrunk forecast. The design is in `docs/forecasting-review/phase2-evaluation-methodology.md`.

- **20 December 2026: selection-system change.** Blanket approval to change and deploy the selection system where most likely to be profitable, within AGENTS.md and the storage directive. Used for M2 v2.2.0 (`m2-v220.md`) with the pre-registered rollback above. Note the tension with "never promote retrospective-only validation into live use": the v2.2.0 backtest is retrospective; the owner approval and the prospective rollback trigger are what authorise the release.

- **20 December 2026: alternate lines suspended (M2 v2.2.1).** Reason: the known 4–6 point alternate bookmaker margin, plus the retrospective v2.2.0 backtest (−26.9 units on 172 alternate picks). This is a partly outcome-informed risk cut, not a validated improvement. Alternates are still computed, recorded and scored as unissued observations. The rollback point is the v2.2.0 release, and the 10-date CLV and calibration trigger carries over.

## Forecasting review

Phase 1 (measurement and diagnosis) is in `docs/forecasting-review/phase1-report.md`. Phase 2 (evaluation methodology, design only) is in `docs/forecasting-review/phase2-evaluation-methodology.md`. Production forecasts and selection are unchanged until a candidate passes the Phase 2 gates and the owner approves. The 20 December shadow sizing review (`docs/forecasting-review/shadow-sizing-review.md`) found the shadow variable-versus-flat gap to be noise; weighted units were not adopted. The M2 v2.2.0 retrospective backtest is in `docs/forecasting-review/m2-v220-backtest.md`. The P9 forecast-shadow worker (`src/forecast-shadow/`) was installed on 20 December 2026 under owner approval of `docs/forecasting-review/p10-deployment-proposal.md`. It runs as `com.edgelab.signals.forecast-shadow` from the sealed release `.local/forecast-shadow/releases/64aa96f…`, is network-free, reads `.local/signals.sqlite` read-only and writes only its own journal (2 GiB cap, deleted at season end). It registers prospective forecasts from frozen M1 (incumbent), the EWA, season-shrunk and projection-first controls, and the P6a quick E2 challenger. Quick E2 is a set of fixed equal-weight mixtures: M1, EWA and season-shrunk for points, rebounds and assists; EWA and season-shrunk only for threes. The threes composition was an owner choice informed by Phase 1 data. Its pre-registration is `docs/forecasting-review/preregistrations/quick-e2.md`. Production forecasts and selection are unaffected.

## Open decisions for the owner

1. **Shadow paper capital.** Shadow A/B start each cohort with A$5,000 of simulated capital and size positions with a capped Kelly fraction. AGENTS.md forbids "account balances … stake controls … or wagering simulators" and says one unit is only an analytical measure. Either record this as an approved exception in AGENTS.md or retire the feature.
2. **NBL.** Still no licensed NBL game-log/roster source. NBL remains visible as missing.
3. **`/watch`.** Retired. Its journal is too large to query safely. Re-enabling needs a separate guarded read-path change.

## Verification

`npm run verify` on Node 24: typecheck, full test suite and production build. CI runs the same on every push.
