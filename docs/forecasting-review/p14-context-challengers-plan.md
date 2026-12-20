# P14 plan: context challengers for the forecast-shadow worker

Status: plan only, 20 December 2026. Nothing here is built, frozen or registered yet. Forecasts stay market-free (owner decision of 19 December 2026): no price, line or market-derived probability enters any challenger below.

## Purpose

M1 and the current controls use only each player's own history (Phase 1, W8). Phase 1 measured three gaps that context could close:

- injury-listed players played about 1.1 fewer minutes than forecast;
- forecasts made 12 hours or more before tip were biased high;
- back-to-backs showed −1.8 minutes of bias, but over only 7 dates, so that one is a hypothesis.

Three challengers would test whether context improves PTS/REB/AST/3PM forecasts. Each is scored against M1 in the forecast-shadow worker, on untouched dates, before any live use.

## Challengers

| ID | Change to the forecast | Inputs (all stored, with as-of timestamps) | Expected effect (prior) |
| --- | --- | --- | --- |
| **C1 Teammate-injury redistribution** | When teammates are listed out at forecast time, move their recent minutes, and their usage share (FGA + 0.44·FTA + TOV), to remaining players in proportion to each player's recent share at the same position group. Shrink the transfer towards zero with a fixed weight. | Injury reports with retrieval times (since 21 Nov); FGA, FTA, OREB and TOV from stored raw BDL responses (P0: about 80% of history) | Small. The literature finds real but small redistribution, with no clear gain in minutes error (Guan & Zhou 2026). Points and assists are the most likely to move |
| **C2 Opponent and pace** | Multiply the per-minute rate by shrunk factors: (a) the opponent's per-minute allowance for that prop relative to league average; (b) expected game pace, from both teams' possessions per 48 minutes, relative to league average. Each factor is shrunk towards 1 with a fixed prior weight. | Team box totals and possessions derived from stored logs and raw pages, as of each forecast | 0 to −1% CRPS. Rebounds likeliest from (a), points and assists from (b) |
| **C3 Rest days** | Multiply expected minutes by a fixed-shrinkage factor by rest band: back-to-back, 1 day, 2+ days. The second night of a back-to-back also widens the minutes SD. | Schedule and game dates (stored) | Small. Rests on 7 back-to-back dates so far; a hypothesis only |

Each challenger changes one thing on top of the same base: the M1 minutes and projection-first rate, as used by quick E2's members. That way a gain is attributable. A combined challenger is considered only after each has passed alone.

## Data preparation (read-only)

1. **Possession fields.** Derive FGA, FTA, OREB and TOV per player-game, read-only, from kept raw BDL pages, with hash-verified expansion as in `check-bdl-fields.ts`. The derived table lives in the forecast-shadow worker's own journal or a bounded private file, never in production. Games without a kept page stay null and fall back to the base forecast; they are never imputed. Parsing future responses is a parser change and needs its own approval.
2. **As-of discipline.** Every input uses only records retrieved before the forecast's registration time. Injury reports use retrieval time, not report time.
3. **Coverage report.** Before freezing anything, report the share of targets with each input available. A challenger whose inputs cover under 70% of targets is not registered.

## Freeze, pre-register, score

For each challenger:

1. Fix every constant (shrinkage weights, position groups, rest bands) from Phase 1 data labelled *seen*, or from the literature. Write them into the pre-registration before any untouched date.
2. Commit a pre-registration under `docs/forecasting-review/preregistrations/`. It follows the quick E2 template: hypothesis, primary metric (paired CRPS against M1 per prop on identical targets), date-clustered analysis, the gate (Phase 2 §8, 25/50/75/100% looks with the O'Brien-Fleming-type boundary) and the stopping rule.
3. Add the challenger to the forecast-shadow plan through the P10 process. This is an owner-approved addendum, with only the forecast-shadow worker restarted.
4. Score prospectively in the worker on untouched dates. The dashboard's Other models tab shows the paired scoreboard against M1 and checkpoint progress.
5. Live use needs a passed gate **and** a separate owner approval. Nothing is promoted automatically, and selection (M2) is unaffected until then.

## Order and cost

Order: C3 first (inputs complete today), then C2, then C1, because C1 depends on the possession table and on injury-report coverage. All three are pure code plus read-only analysis. None needs new spending or a new source.

Risks:

- the injury and rest effects are confounded with coaching decisions;
- possession history covers about 80%;
- each challenger adds a comparison, so the gate keeps its family-wise error control across all registered challengers.
