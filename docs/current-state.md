# Current state — 21 December 2026 (M2 v2.2.2; Shadow variants)

This page replaces the chain of release pointers at the top of `handoff.md` as the place to start. The per-release documents (`v11-…` to `v16-…`, `m2-…`, storage and evidence documents) remain as the detailed, dated record. Actual running releases, coverage and credentials live in the private deployment record on the owner's Mac, not in this repository.

## Development line

All current work is on one line. It contains every `codex/*` branch up to 19 December, either directly or in later rewritten form. The dashboard, M1 worker and source worker branches were developed separately and are folded in. Their code was already present in later versions; their missing tests, docs and the comparator contention fix were added.

`main` should point at this line. Short-lived branches are merged and deleted after use (see AGENTS.md).

## What the system does today

| Area | State |
| --- | --- |
| Statistics | BALLDONTLIE NBA ALL-STAR player statistics. No NBL data source. |
| Prices | The Odds API, NBA standard and alternate OVER/UNDER for PTS/REB/AST/3PM, up to ten bookmakers, inside a finite monthly Signals credit ceiling. See `v148-four-bookmaker.md`, `v16-alternate-research.md`. |
| Production policy | M2 v2.2.2 UNIFIED_PAPER (`m2-v220.md`): v2.2.1 selection unchanged (E6 shrinkage towards the same-book de-vigged price, w = 0.2; standard lines only; alternates scored as unissued observations), plus an analytical **suggested stake** on each issued pick: f = max(0, shrunk conservative EV)/(odds − 1), stake = clamp(round to $5(0.25 × f × $2,000), $10, $100), with at most $150 per fixture. Flat 1-unit results stay primary. Pre-registered rollback to v2.2.1, applied to flat results: after 10 game dates, mean CLV < 0, or claimed minus realised > 10 points with n ≥ 50 decided. |
| Forecast model | The frozen M1 statistical artifact remains the production baseline. The M1 trial worker is deliberately pinned to frozen code. |
| Challengers | Prequential rate/minutes, evidence-pooled and role-joint mixtures run in shadow only. The V1.5 three-point/minutes shadow was retired on 9–10 December; its 44,797 prospective forecasts are kept in `.local/historical-evidence/retired-models.sqlite` and are scored in the Phase 2 document. None has passed its release gate; there is no automatic promotion. The 19 December calibration check selected identity (no change). |
| Delivery | Telegram, with Melbourne quiet hours from 23:00 to 07:00. Delivery confirmations are separate from issue records. |
| Grading | Every issued recommendation is graded from official finals. Corrections append revisions. 25/50/100/200-result checkpoints are immutable. The Bet Log counts delivered recommendations only; all-issued evaluation is separate. |
| Shadow strategies | Shadow A (9–10am Melbourne windows) and Shadow B (10 per day) run paper cohorts on one loosened M2 v2.2.2 selection variant each, with the same stake rule and fixture cap and their own A$5,000 paper balance (allocation `fixed-notional-quarter-kelly/2`, policy `shadow-strategies/3`). Shadow A = `v2.2.2-noCons` (no conservative-EV gate); Shadow B = `v2.2.2-w0.3` (shrinkage weight 0.3). Every live evaluation also records a compact same-quote verdict for live and both variants. Pre-registration: `docs/forecasting-review/preregistrations/shadow-variants.md`. The v2.1.0 and v2.2.2 cohorts are closed to new registrations; every position, grade and checkpoint is kept, and open positions still settle. |
| Storage | Authoritative SQLite databases with compact lossless storage, disk-space guards. Owner rule of 14 December: no automatic full-database copies, clones or snapshots (AGENTS.md). |
| Dashboard | Loopback Next.js dashboard, read-only, with five tabs: Live, Shadow A, Shadow B, Other models, Status. Remote viewing goes through the Google-only ngrok gateway (`dashboard-ngrok.md`). A read-only machine feed under `/api/reader/` is open to one reader token (GET only, 300 requests a day). |
| Services (macOS launchd) | Separate market, research/source, M1 trial, comparison and dashboard-gateway services. Each can be stopped independently. |

## Owner decisions on record

- **19 December 2026: market prices in selection only.** Market prices may be used in the selection stage, and only to shrink each estimated edge towards the de-vigged market price in proportion to its estimation noise (experiment E6). Forecast models must stay market-free: no price, line or market-derived probability may be a forecast input, feature, prior or calibration target. Forecast-accuracy evaluation must use the unshrunk forecast. The design is in `docs/forecasting-review/phase2-evaluation-methodology.md`.

- **20 December 2026: selection-system change.** Blanket approval to change and deploy the selection system where most likely to be profitable, within AGENTS.md and the storage directive. Used for M2 v2.2.0 (`m2-v220.md`) with the pre-registered rollback above. Note the tension with "never promote retrospective-only validation into live use": the v2.2.0 backtest is retrospective; the owner approval and the prospective rollback trigger are what authorise the release.

- **20 December 2026: alternate lines suspended (M2 v2.2.1).** Reason: the known 4–6 point alternate bookmaker margin, plus the retrospective v2.2.0 backtest (−26.9 units on 172 alternate picks). This is a partly outcome-informed risk cut, not a validated improvement. Alternates are still computed, recorded and scored as unissued observations. The rollback point is the v2.2.0 release, and the 10-date CLV and calibration trigger carries over.

- **20 December 2026: M2 v2.2.2 owner decisions.**
  1. The cloud Claude session gets read-only machine access to the dashboard. This is an authenticated second route: the `/api/reader/*` feed with its own 256-bit token checked in the ngrok policy and again in the gateway. It is not a public bypass; everything else stays owner-only Google OAuth.
  2. Each live issued pick gets a suggested stake, an analytical record only: no deposits, execution or bookmaker links. Flat 1-unit results stay primary for model evaluation and the rollback trigger. (AGENTS.md amendment.)
  3. Shadow A and Shadow B continue as paper cohorts with their own paper balances, now on M2 v2.2.2 rules and the same stake rule. (AGENTS.md amendment; this resolves the earlier open decision on shadow paper capital.)
  4. The dashboard is simplified to five tabs: Live, Shadow A, Shadow B, Other models, Status. Opportunities, research history, WATCH, the standalone v16 page and the separate ledger/performance pages are removed from navigation and routing. Every stored record is kept.
  5. Market data may be used in the selection stage only, consistent with the 19 December decision; forecasts stay market-free. The multi-book consensus anchor was tested under this decision and not adopted (`docs/forecasting-review/m2-v222-backtest.md`).

- **21 December 2026: Shadow selection variants (Shadow cohorts only; live M2 v2.2.2 unchanged).**
  1. Two loosened rules, fixed now and never tuned. Shadow A `v2.2.2-noCons`: live v2.2.2 without the `PROJECTION_CONSERVATIVE_EV` gate (shrunk central EV > 0 still required; the stake still uses max(0, shrunk conservative EV), so the $10 minimum applies when it is ≤ 0). Shadow B `v2.2.2-w0.3`: live v2.2.2 with shrinkage weight 0.3 instead of 0.2, all gates kept. Everything else unchanged.
  2. The v2.2.2 Shadow A and B cohorts are closed (0 positions; records kept). New cohorts open under `shadow-strategies/3` with A$5,000 paper balances. Earlier frozen allocations and cohorts are not altered.
  3. Same-quote comparison: every live v2.2.2 evaluation appends, by reference, whether each variant would have qualified the quote (pass/fail, first failing gate, shrunk EV), independent of A/B timing. Would-qualify sides are graded on flat units and CLV.
  4. Pre-registered review at 50 and 100 decided picks per variant (cohort and same-quote populations separately) against live. Promotion is only proposed, and needs owner approval, if mean CLV > 0 with its CI excluding 0, claimed minus realised is within 5 points, and flat units are not worse than live by a CI excluding 0. Otherwise report and keep live as is.
  5. Dashboard: Shadow A/B tabs show the variant and its one-line difference; the Live tab, `/api/reader/shadow` and `/api/reader/diagnostics` show the same-quote comparison.

## Forecasting review

Phase 1 (measurement and diagnosis) is in `docs/forecasting-review/phase1-report.md`. Phase 2 (evaluation methodology, design only) is in `docs/forecasting-review/phase2-evaluation-methodology.md`. Production forecasts and selection are unchanged until a candidate passes the Phase 2 gates and the owner approves. The 20 December shadow sizing review (`docs/forecasting-review/shadow-sizing-review.md`) found the shadow variable-versus-flat gap to be noise; weighted units were not adopted. The M2 v2.2.0 retrospective backtest is in `docs/forecasting-review/m2-v220-backtest.md`, and the v2.2.2 stake and consensus-anchor backtest in `docs/forecasting-review/m2-v222-backtest.md`. The next forecast-shadow challengers (teammate-injury redistribution, opponent and pace, rest days) are planned in `docs/forecasting-review/p14-context-challengers-plan.md`. The P9 forecast-shadow worker (`src/forecast-shadow/`) was installed on 20 December 2026 under owner approval of `docs/forecasting-review/p10-deployment-proposal.md`. It runs as `com.edgelab.signals.forecast-shadow` from the sealed release `.local/forecast-shadow/releases/64aa96f…`, is network-free, reads `.local/signals.sqlite` read-only and writes only its own journal (2 GiB cap, deleted at season end). It registers prospective forecasts from frozen M1 (incumbent), the EWA, season-shrunk and projection-first controls, and the P6a quick E2 challenger. Quick E2 is a set of fixed equal-weight mixtures: M1, EWA and season-shrunk for points, rebounds and assists; EWA and season-shrunk only for threes. The threes composition was an owner choice informed by Phase 1 data. Its pre-registration is `docs/forecasting-review/preregistrations/quick-e2.md`. Production forecasts and selection are unaffected.

## Open decisions for the owner

1. **NBL.** Still no licensed NBL game-log/roster source. NBL remains visible as missing.
2. **`/watch`.** Retired and removed from routing (decision 4). Its journal is too large to query safely. Re-enabling it needs a separate guarded read-path change.

## Verification

`npm run verify` on Node 24: typecheck, full test suite and production build. CI runs the same on every push.
