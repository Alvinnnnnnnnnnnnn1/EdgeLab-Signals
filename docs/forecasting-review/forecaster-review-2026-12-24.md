# Forecaster review: the shared projection engine (24 December 2026)

Diagnostic only. Nothing in the running services, the frozen M1 trial, its configuration or any issued record was changed. All work read the production databases read-only. Bounded working extracts were kept in a private `.local` folder and deleted afterwards.

## 1. What was reviewed

Every M2 and Strategy Lab decision comes from one chain:

1. **M1 minutes** (`src/model-engineering/m1.ts`, `pooled-minutes-rate/1.0.1`): expected minutes and their spread. The centre is a fixed blend of recent averages: 0.5 × a weighted average of the last 20 games (half-life 5 games), 0.3 × the last 5 and 0.2 × the last 10.
2. **Projection engine** (`src/alternate-policy/projection.ts`, `projection-first-rate-minutes/1.0.1`): takes only M1's expected minutes and spread. It rebuilds the per-minute rate from the player's own games this season with his current team (2 games minimum, game-count half-life 10, essentially flat prior), with a per-player negative-binomial dispersion and a minutes distribution built from the player's own minute deviations.
3. **Market shrinkage** (e6) toward a de-vigged same-book price, then the strategy rules.

The engine's raw probability (`rawModelProbability`) is what the shrinkage and every Lab strategy start from.

## 2. Data

| Source | Rows | Use |
|---|---|---|
| `logs` (box scores, latest revision) | 35,078 player-games; 2026 season 20 Oct–24 Dec, plus 2025 (to 6 Dec 2025) and a little 2024 | ground truth and model history |
| `paper_quote_evaluations` | 1,399,514 evaluations → 82,542 distinct quotes (player, game, stat, line, side), 80,276 gradable | live engine probabilities at real offered prices |
| `experimental_forecasts` | 24,404 | M1's live expected minutes and spread |
| quote price series | 403,272 (book, line, side) series | price movement after the engine saw value |

**Training and test split.** Model changes were chosen on games before 1 December and reported on games from 1 December onward. They were never tuned on the test period. Main (standard) lines only appear in the evaluation records from 16 December (5,297 graded), so main-line results use 16–24 December. Alternate lines cover 1–24 December.

**Scores.** Log-loss: lower is better; a coin flip scores 0.693. The full-distribution log score is the mean −log P(actual value) over every player-game and stat.

A fast copy of the engine was checked against the deployed `projectOutput` on 400 real histories. The mean absolute difference in P(over) was 0.0015 (maximum 0.008), and the means were identical.

## 3. Findings, most important first

### F1. At the bookmaker's main line, the engine is worse than a coin flip (live records)
- On main lines, 16–24 Dec, n = 5,297: engine 0.713, coin flip 0.693, de-vigged market 0.684.
- Engine 74% → actual 54.5%; engine 84% → actual 49%.
- Where the engine and the market differ by more than 15 points (n = 759 each way), the result follows the market (49.5%), not the engine (71.4% / 28.6%).
- The best blend weight on the engine is 0, on both the earlier and the later dates.
- **Meaning:** the engine's *centre* is less accurate than the line. Its departures from the market at the main line are noise.

### F2. The engine's spread is fine; the missing information is minutes
- Across all 35,072 player-game-stat cases, 51–52% of results fall in the engine's middle-50% range and 81–82% in its middle-80% range. That's close to ideal, so it isn't simply too narrow.
- **With each game's actual minutes, the engine beats the market at the main lines:** log-loss 0.600 vs 0.687 (n = 561 with live inputs). Its full-distribution test log score improves from 2.059 to 1.930.
- **Meaning:** the per-minute production model is sound. The gap to the market is almost entirely how many minutes each player will play: injury, lineup and rotation news the market already prices.

### F3. Minutes: the average miss is 4.8 minutes, and the spread is understated
- Mean absolute miss: M1 centre 4.84, last 5 4.90, last 10 4.97, season with current team 4.82 (9,586 player-games). No average of past minutes does materially better.
- **M1's stated spread is too narrow:** 5.0 minutes stated, 6.1 actual RMSE, and 60% of games within one spread (should be 68%).
- 18% of games miss by more than 8 minutes: 10% short, 8% long.
- **Weak spots:**

  | Case | Mean miss (min) | Bias (min) |
  |---|---|---|
  | Traded players (n = 153) | 7.0 | −3.9 |
  | Fewer than 5 games with the team (n = 2,153) | 5.6 | −1.3 |
  | Back-to-backs (n = 1,252) | 5.5 | +1.5 |
  | Bench players | 5.2 | |
  | Starters | 4.0 | |

### F4. Stale data: one incident, 17–22 December, now fixed (corrected after the follow-up investigation)
- **Delay from estimated game end (tip + 3 h) to the box score loading:**

  | Game dates (Melbourne) | Average | Range |
  |---|---|---|
  | 23 Nov–16 Dec | on time (≤ 0.2 h most days; 26 Nov 3.5 h, 11 Dec 1.8 h) | |
  | **17–22 Dec** | **7–75 h** | **up to 127 h** |
  | 23–24 Dec | on time | |

  15–21 Nov is the initial history load after the database was rebuilt, not a live delay.
- **Cause:** the finals-collection bug fixed by PR #26 on 22 Dec. One ungraded pick re-checked once a day held back every other game's collection. The whole backlog loaded on 22 Dec between 06:00 and 11:00 UTC. Every game since has loaded on time. The research worker's request limit was not the cause.
- **Effect:** forecasts made in that window lacked each player's most recent 1–4 games. From 15 Dec, 27% of final pre-game forecasts were missing the previous game (73% on back-to-backs). On main lines, stale forecasts scored 0.724 vs 0.707 up to date.
- **Strategy Lab:** only the 22 Dec slate (178 picks, 6 strategies) was evaluated on stale history. The 23 and 24 Dec slates ran after the backfill.
- **Gap that remains:** nothing alerted. No check stops evaluation when a player's previous game hasn't loaded.

### F5. Alternate lines: calibrated, but the margins are too large to bet the engine's edge
- On held-back alternate lines, the engine's probabilities are close to right:

  | Engine band | Predicted | Actual | Price implies |
  |---|---|---|---|
  | 0–10% | 4.9% | 5.8% | 12.6% |
  | 10–20% | 14.6% | 15.1% | 21.0% |

  The books' alternate ladders carry very large margins.
- **Betting every alternate quote where the engine sees edge loses** on 1–24 Dec: −16% ROI at edge > 0 (n = 15,234, 95% range −19% to −13%) and −22% at edge > 10%. The "edges" are the engine's errors selected against a heavy margin.
- A calibration layer combining the engine probability with the price beats the price alone on 15–24 Dec (0.446 vs 0.460), so the engine has information on alternates. Even after calibration, betting it still loses (−12% to −16% at edge > 0).
- **Meaning:** alternate overs at long odds are not a viable target with this model. This is directly relevant to the Lab's Alt lines and any strategy that takes long-odds alternates.

### F6. Prices drift slightly toward the engine
- Where the engine saw more than 10% edge, the same book's price later moved its way 55.8% of the time (n = 39,645), against 52.8% where it saw none.
- On main lines with more than 5% edge it was 60% (n = 6,703).
- **Meaning:** a small real signal, consistent with the small positive CLV in the Lab. Too small to beat the margin on its own.

## 4. Improvements tested

Full-distribution log score on held-back games (1–24 Dec, n = 13,316; lower is better; deployed 2.0594), plus main-line log-loss with live minutes (16–24 Dec, n = 561; deployed 0.724, market 0.687).

| Change | Test log score | Main lines | Verdict |
|---|---|---|---|
| **Teammate-absence minutes** (redistribute absent rotation players' minutes, β = 0.75 fitted on train) + minutes spread ×1.4 | **2.0476** | **0.706** | Keep. Minutes miss 4.61 → 4.42 on test |
| History from all seasons and teams, 365-day half-life (instead of this season with current team only) | **2.0484** | 0.725 | Keep for the distribution; neutral at the main line |
| Minutes spread ×1.2 / ×1.4 / ×1.7 | 2.0558 / 2.0566 / 2.0647 | 0.720 / 0.717 / 0.712 | Keep a moderate widening (main lines), but it fattens tails (see F5) |
| Shrink dispersion toward league (5 / 20 / 60 games) | 2.0562 / 2.0577 / 2.0607 | 0.719 / 0.717 / 0.717 | Small gain; keep at about 20 |
| Context on the rate: usage freed by absent teammates, opponent allowance, home, back-to-back | 2.0469 (vs 2.0476) | 0.705 | Marginal; opponent factor is the only material term |
| Game-count half-life 20 / 40 / 80 (vs 10) | 2.0585–2.0591 | 0.722 | Negligible |
| **Pool the rate toward a role-band average** (60–960 minute prior) | 2.066–2.169 (worse) | 0.725–0.776 (worse) | **Rejected.** Players differ too much for a coarse role prior |
| Actual minutes (oracle, not achievable) | 1.930 | 0.600 | Ceiling: what better minutes information is worth |

**Everything combined:** all-seasons history, absence minutes, spread ×1.4, dispersion shrink 20, on held-back games with live M1 minutes:

| Lines | Deployed | Combined | Market |
|---|---|---|---|
| All lines | 0.4843 | 0.4759 | – |
| Main lines, n = 5,115 | 0.7101 | **0.6941** | 0.6834 |
| Alternate lines with a two-sided market, n = 3,993 | 0.7061 | 0.6905 | 0.6824 |

- On main lines, a 20/80 blend with the market scored 0.6826, level with the market.
- **Betting on held-back games, main lines, flat 1 unit at the offered price:**

  | Edge threshold | Deployed ROI (95% range) | Combined ROI (95% range) |
  |---|---|---|
  | > 0% | −6.3% (−10.3 to −2.2) | −2.0% (−6.0 to +2.1) |
  | > 10% | −3.7% (−9.1 to +1.6) | +2.8% (−3.1 to +8.6), n = 1,004 |
  | > 20% | −0.5% (−8.0 to +7.0) | +3.7% (−5.8 to +13.1), n = 391 |

- The combined model's alternate-line betting is worse than the deployed one: −16% to −22%, because wider tails create more false long-shot edges.

## 5. What this means

1. **The core flaw is minutes, not the production model.** The engine knows how productive a player is per minute about as well as anyone. It doesn't know how long he'll play tonight, and the market does. Every fix that moved the main-line result was a minutes fix.
2. **Fixing minutes closes most of the gap but doesn't flip it.** Combined, the engine goes from clearly worse than the market (0.710) to close behind it (0.694). That's not yet an edge.
3. **The current Lab results are consistent with luck plus market shrinkage.** The raw engine has no main-line edge, and alternate long shots lose at these margins. Recent positive results shouldn't be read as model skill.
4. **The realistic path to an edge is information speed:** using injury and lineup news before the books fully adjust, with up-to-date box scores. F2's ceiling shows minutes information is worth far more than any statistical refinement.

## 6. Recommended actions, in order

1. **Guard against stale history (F4).** The cause was fixed on 22 Dec. Add the missing protection:
   - an alert when a finished game has no box score 6 hours after tip + 3 h;
   - a Lab data gate that holds a player's evaluation when his team's most recent finished game isn't loaded.
2. **Build a challenger engine version** for the Strategy Lab only: teammate-absence minutes, minutes spread ×1.4 for main lines only, all-seasons history with a 365-day half-life, and dispersion shrink 20. Pre-register it like the other Lab strategies and run it alongside on paper. The M1 trial stays frozen.
3. **Use real pre-game injury and lineup data for minutes.** This review used the box score's did-not-play list as a stand-in, so its absence gain is an upper bound for injury news alone. Starters and minutes restrictions are the next information to add.
4. **Restrict alternate lines.** Don't take long-odds alternate overs on engine edge. If kept, require a calibrated model-plus-price probability and a much higher edge, and treat it as its own pre-registered test.
5. **Calibrate main lines once there's enough data.** Main-line records only start on 16 Dec. With a few more weeks, fit a model-plus-price calibration on earlier dates and test on later ones.
6. **Keep the closing-line check.** Prices drifting toward the engine (F6) is the cleanest early signal of real skill. It should improve if the changes above work.

## 7. Limitations

- Main-line results cover 9 slates (16–24 Dec). The betting confidence ranges are wide.
- Absences come from the box score's did-not-play rows, a stand-in for the pre-game injury list (coach's-decision DNPs leak slightly), so the absence gain is optimistic.
- Box-score history is mostly this season (and October–December of last season). There's no full prior season.
- The engine copy uses 32 rate quantiles instead of 64 random draws; checked to within 0.008 in probability.
- Market fair values only exist where both sides were quoted at the same book and time.
