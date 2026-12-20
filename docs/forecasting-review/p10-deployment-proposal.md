# P10: forecast-shadow worker deployment proposal (for owner approval)

Status: **approved by the owner on 20 December 2026 and installed** as written (release `64aa96f`). The owner chose the two-component quick E2 threes mix (EWA and season-shrunk), recorded as a choice informed by Phase 1 data; see `preregistrations/quick-e2.md`. The original proposal text follows. It follows D1 = B (separate pinned worker), D2 (2 GB hard cap, deleted at season end) and D3 (controls registered prospectively, including projection-first).

## 1. What would run

| Item | Value |
| --- | --- |
| launchd label | `com.edgelab.signals.forecast-shadow` (LaunchAgent, current user) |
| Entry | `node --max-old-space-size=768 --import tsx <release>/src/forecast-shadow/service.ts <plan>` |
| Release folder | `.local/forecast-shadow/releases/<commit>/`, sealed like the other releases: `git archive` of the merged commit, read-only `src`/`scripts`, `node_modules` symlink, no build needed |
| Frozen M1 code | Imported read-only from the existing pinned release `.local/m2-unified-20261215/releases/m1/666b899…`. At startup the worker refuses to run unless that code's statistical hash equals the frozen artifact's `sourceHash`. |
| Frozen artifact | `.local/trial-20261124/production-v4/frozen-m1.json` (read-only) |
| Plan | `.local/forecast-shadow/plan.json`, mode 0600, `forecast-shadow-plan/1` |
| Journal | `.local/forecast-shadow/journal.sqlite` (the only file it writes). Append-only, immutable triggers. |
| Cap | `capBytes = 2147483648` (2 GiB hard cap; the schema rejects anything larger). Writing stops at the cap. |
| Source | `.local/signals.sqlite`, opened read-only (SQLite read-only flag plus a read-only authorizer) |
| Environment | `PATH`, `HOME` only. No `.env.local`, no provider or Telegram credentials. `fetch` is replaced by a function that throws. |
| launchd options | `ProcessType = Background`, `LowPriorityIO = true`, `Nice = 10`, `KeepAlive = { SuccessfulExit = false }`, `ThrottleInterval = 60` |

### Models registered on day one

| Model | Kind | Role |
| --- | --- | --- |
| `m1-pooled-minutes-rate-1.0.1` | frozen M1 | incumbent |
| `ewa-control` | EWA | control |
| `season-shrunk-control` | season-shrunk | control |
| `projection-first-control` | projection-first's count distribution, with M1 minutes | control |

All four cover all four props. Quick E2 (P6a) is added by the P6a PR the same day the worker is approved. Its threes composition is a separate owner choice:

- including M1 (three components); or
- EWA and season-shrunk only (two components). Excluding M1 here would be a selection on seen dates, and is recorded as such.

## 2. Behaviour per cycle

- **Schedule:** every 300 s.
- **Guard:** each cycle first evaluates production's own `shadowIdle` (which wraps `deploymentSafety`). It yields while a market cycle, delivery, source child or market request is active, or a market or source deadline is within 10 minutes.
- **Registration window:** a target is registered once per model, when tip is between 120 and 5 minutes away. Nothing is ever registered at or after tip; the journal refuses such records.
- **Grading:** 3 hours after tip, from the latest official final revision. A provider correction appends a new grade revision.
- **Budget:** 2,000 ms of inference and at most 60 new targets per cycle. Measured read-only on 20 Dec, inference costs 22 ms per target for M1, EWA and season-shrunk together.
- **Log reload:** the full log load takes 17 s and about 270 MB of memory for 32,140 logs, and it runs inside one read transaction. It happens only when new logs arrive (a few times a day, after games), the same pattern as the M1 trial worker. Each cycle's remaining reads are one short transaction. The process stays around 370 MB resident.
- **Records:** each is compact, at most 2 KB (typically 300–500 bytes): a quantised PMF in units of 1e-5, the input hash and the registry identity.
- **Storage estimate:** about 600 player-props per date × 5 models × about 0.5 KB, so roughly 1.5 MB per date and under 0.3 GB to mid-April. That is well inside the 2 GB cap.

## 3. Evidence already gathered (read-only, guarded)

- **M1 fidelity:** the worker's frozen engine reproduced **204 of 204** stored M1 trial PMFs exactly (maximum absolute difference 0), across 12 dates from 8 to 19 December. Script: `scripts/forecasting-review/check-shadow-fidelity.ts`.
- **Projection-first fidelity:** the same `alternateHistory` and `projectOutput` functions reproduce stored projections in 100 of 100 cases (Phase 1 recomputation, rerun on 20 December).
- **Market-free check:**
  - projection-first's distribution path imports only `hash`, `countDistribution` (no line), distribution helpers and a type;
  - `alternateHistory` reads logs only;
  - the worker imports no provider, messaging or market module.
  - These are covered by a test until P2 generalises it.
- **Non-interference:** before and after the fidelity run, all service PIDs and all WAL sizes were unchanged.
- **Tests** (synthetic databases only): disabled by default, plan validation, read-only source handle, no network with `fetch` stubbed to throw, pregame only, immutability, once per model and target, the 2 KB record limit, the cap, grading, and refusal of frozen-code drift.

## 4. Installation steps (only after approval)

1. Run the before-checks: `noninterference.ts before-forecast-shadow` (PIDs of the six services and all production WAL sizes) and free disk space (at least 5 GB above the startup capacity floor).
2. Seal the release folder from the merged commit; run `npm run verify` there.
3. Write the plan (0600) with the four models above and `enabled: true`.
4. Write the LaunchAgent plist and `launchctl bootstrap gui/<uid>` it.
5. Observe 165 s awake:
   - the heartbeat in `shadow_meta` advances;
   - no sockets are open (`lsof -i -a -p <pid>` is empty);
   - the source database is untouched by the worker;
   - the other six services keep their PIDs.
6. Run the after-checks: `noninterference.ts after-forecast-shadow`, then compare the PIDs and WAL sizes with step 1.

No production service is restarted. No production database, plist, grant or schedule changes. SportsModel is not touched. No database copy is made.

## 5. Stopping, rollback and deletion

- **Stop:** `launchctl bootout gui/<uid>/com.edgelab.signals.forecast-shadow` (it exits at the next 1 s tick on SIGTERM), then `launchctl disable` the label.
- **Rollback:** stop, then remove the plist. There is nothing to restore: the worker never writes outside its own journal.
- **Cap reached:** writing stops automatically; the heartbeat reports `CAPPED`. Decide then whether to stop the worker or delete it early.
- **Season end (D2):** after the final grades, commit aggregate results (no player identities) under `docs/forecasting-review/`. Then stop the worker and delete `.local/forecast-shadow/` (journal, plan and release). No copy is kept.

## 6. Decisions requested

1. Approve installation as described above (yes or no).
2. Choose the quick E2 threes composition: three components including M1, or EWA and season-shrunk only.
