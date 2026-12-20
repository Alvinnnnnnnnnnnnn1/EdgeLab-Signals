# EdgeLab Signals

This is the independent NBA/NBL player-prop research project. Work only in this repository. SportsModel is a separate application: never change its files, workers, credentials, quota counters, schedules, or services from a Signals task.

- Node 24, TypeScript, SQLite and Next.js. Run `npm run verify` after material code changes.
- Network acquisition and real delivery default off. No trials, purchases, credential borrowing, bookmaker execution, or automated test sends.
- Preserve all issued recommendations and original inputs. Provider corrections append grading revisions. Unknown values stay null. Exact IDs and original market timestamps are mandatory.
- Synthetic data belongs only in isolated demo/test databases. Never promote synthetic or retrospective-only validation into live use.
- No account balances, deposits, stake controls, owner acceptance flows or wagering simulators. One unit is only an analytical measure per issued recommendation.
  - Owner amendment (20 December 2026, decision 2): each live issued pick may carry a **suggested stake**, an analytical record only, computed by the fixed rule in `src/alternate-policy/stake-policy.ts`. There are still no deposits, execution, bookmaker links or stake controls. Flat 1-unit results stay primary for model evaluation and the rollback trigger.
  - Owner amendment (20 December 2026, decision 3): Shadow A and Shadow B continue as **paper cohorts with their own paper balances** (A$5,000 each per cohort), on M2 v2.2.2 rules and the same stake rule. They are simulated research records only and are never delivered or executed.
- Read `docs/handoff.md`, `docs/source-capabilities.md`, and `docs/operations.md` before enabling a new source or service. Configuration of an existing permitted source and finite allowance authorizes autonomous cycles within that scope; no per-signal approval is required.
- Keep `.local`, `.env*` (except `.env.example`) and `config/local.json` private and out of Git. Do not publish a data directory or private config in a build artifact.
- Default dashboard is loopback-only. Hosting or remote exposure needs authentication and a host-specific storage deployment. Do not deploy the local SQLite dashboard unchanged as a public site.

- Owner storage directive (14 December 2026): do not create full production-database backups, APFS clones, snapshots, persistent historical test copies or data-handoff packages without fresh explicit owner approval specifying size, necessity and deletion plan. This overrides older recovery-retention instructions. Use Git for code history and authoritative databases plus compact references for data. Do not recreate retired recovery generations from old checkpoints. Small necessary isolated test fixtures must be bounded and removed on completion; never duplicate a production database for routine tests. If a mandatory deployment safeguard requires a substantial copy, prepare the exact proposal and stop for approval rather than silently creating it or bypassing the safeguard.
- Current state and the main line of development: `docs/current-state.md`. Do work on short-lived branches from that line and merge them back within days; do not keep parallel long-running copies of a service. A service that must stay pinned to frozen code gets one `release/<service>` branch, and fixes made there are also brought into the main line.
