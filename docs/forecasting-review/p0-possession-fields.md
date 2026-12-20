# Phase 3, P0: possession fields in stored BDL responses

Status: read-only check, 20 Dec 2026. No parser, source or service change was made.

**Question.** Do the stored BALLDONTLIE ALL-STAR `/nba/v1/stats` responses already contain the fields that pace, possession and usage work needs (FGA, FTA, OREB, TOV)? The parser keeps only minutes, PTS, REB, AST, 3PM and 3PA (`src/providers/balldontlie.ts:11`).

**Method.** `scripts/forecasting-review/check-bdl-fields.ts` reads every stored BDL stats page in `signals.sqlite` `receipts`.
- It runs in short guarded read transactions, and compact-storage objects are hash-verified on expansion.
- It counts, per game season, how many stat rows carry each field as a key and as a non-null value.
- Aggregates only.

## Result

**499 stored pages, 32,703 stat rows (25,879 unique).**

| BDL season | Rows (unique) | FGA, FGM, FTA, FTM, OREB, DREB, TOV, PF, STL, BLK, 3PA | `fg_pct` non-null | `plus_minus` non-null |
|---|---:|---|---:|---:|
| 2024 | 1,982 (1,979) | present and non-null in 100% | 95% | 66% |
| 2025 | 11,664 (11,664) | present and non-null in 100% | ~100% | 63% |
| 2026 (current) | 19,057 (12,236) | present and non-null in 100% | 100% | 100% |

**Coverage.** `logs` holds 32,105 stored game logs. Raw pages survive for about 25,900 unique stat rows, roughly 80% of them. The rest were ingested from pages no longer kept in `receipts`.

## What it means
- **No new spending is needed.** The existing subscription already returns the possession fields. Possessions (FGA + 0.44·FTA − OREB + TOV), pace and usage can be derived for about 80% of stored history straight from kept responses.
- **Two options to cover the rest:**
  - parse future responses going forward, which is a parser change (a production change needing approval);
  - re-fetch the missing pages within the existing allowance, which is network acquisition and also needs approval.

  Neither is proposed now. E9 (pace) and usage work come after E1–E4 (roadmap §3, Later). A parsing proposal will be written when they are scheduled.

**Non-interference.** Snapshots were taken before and after both runs: all six EdgeLab service PIDs were unchanged, production WAL sizes were unchanged, and the guard never blocked.
