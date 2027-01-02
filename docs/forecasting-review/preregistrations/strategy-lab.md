# Pre-registration: Strategy Lab

Owner decision: 21 December 2026. Frozen before the first Lab evaluation. Policy `strategy-lab/1`.

Live issuance is paused. The markets service keeps acquiring prices on its existing schedule and allowance, and keeps evaluating every quote. Fourteen fixed paper strategies decide on those same evaluations. They are paper only: nothing is issued, delivered or executed. This document fixes the rules, the measures and the only route to a live proposal before any result is seen. Any change needs a dated amendment below, made before the next look.

## 1. Population and grading

- **Evaluations.** Every standard-line quote the markets service evaluates under M2. Alternates count only for strategy 13. Each strategy decides from the evaluation's own intermediates: the raw projection-first probability, the same-book fair price, the 64 rate-posterior scenario draws, the M1 probability, the holds, the odds and the side. No extra forecast or history work is done. Each evaluation is counted once.
- **One pick per family.** A family is a game, player and prop. Each strategy takes at most one pick per family: the first qualifying evaluation before tip, unless its rule says otherwise.
- **Slate.** The Melbourne date of the game start.
- **Grading.** From the official final box score:
  - flat units: won = odds − 1, lost = −1, push or void = 0;
  - CLV = the pick's odds ÷ the same book's last pre-tip price for the same line − 1.
  - "Decided" means won or lost.
- **Balances.** Each strategy has an A$5,000 paper balance with an equity curve.
  - Suggested stake: the `m2-suggested-stake/1` rule. That is ¼ Kelly on the strategy's own conservative EV, floored at 0, on a fixed $2,000 notional; rounded to $5; between $10 and $100; at most $150 per game per strategy. For the M2 v2.1.0 rules the conservative EV is unshrunk; for the coin flip it is the w = 0.2 value.
  - Legacy A and B also keep their original `bounded-paper-allocation/1` sizing on their own balance, and that is their labelled paper balance.
  - Flat units stay primary.

## 2. Strategies

Each strategy has one frozen policy hash. Shared definitions have hash `91ef32570a668e92a9e67c0d0d26af38debc25b236371446726be59be2e07a4b`; the whole policy has hash `4ec99d2cf789ebcbf53273140ac571b1f4904a56828bfbdb4e3c3a1ae9923268`. "Strict gates" means the live M2 v2.2.2 gates: minimum odds 1.75, current history, team continuity, a real price, median support, central EV > 0, conservative EV > 0, a same-book fair price, standard lines only, and injury and context holds.

| # | Strategy | Rule | Policy hash |
|---|---|---|---|
| 1 | Legacy A | M2 v2.1.0 rules: no shrinkage and no fair-price gate. First qualifying evaluation in the 09:00–11:00 Melbourne window. Original allocation. | `bc28d23d68e2dd15acf0da775198b0ba874d09be1779382bdafbc7076dd50725` |
| 2 | Legacy B | M2 v2.1.0 rules. Up to 10 picks per Melbourne day (of the evaluation), in time order. Original allocation. | `8bbd9fc1ee9a1adf2520fc2c5bc2c0f4e3a6f800335fd48c1c34451aeb4e22d6` |
| 3 | Strict | M2 v2.2.2 exactly (w = 0.2, all gates). | `37ce2ad6a70dc7fced6a5de334f54a45a76bd8da37e8128a3e7fbac7c0e634e5` |
| 4 | No pessimistic check | #3 without PROJECTION_CONSERVATIVE_EV. Shrunk central EV > 0 is still required. Continues Shadow A (v2.2.2-noCons). | `3618d8b12fa1c507e337a75b3e87fcfe983551c30b61ef87aa2bed6aa934d909` |
| 5 | Model 30% | #3 with w = 0.3. Continues Shadow B (v2.2.2-w0.3). | `e0231a4e5c4bcc12fa444636a5f6df84e7cb180a6b3771895b51899b80806b66` |
| 6 | Volume | w = 0.5, no conservative gate, other gates kept. | `1cf216fd27cd4618eebd0545964179b6000e2cfd825b28e0933c3d51b7be3eca` |
| 7 | Best 3 | #6's picks. At the slate's cut-off (its earliest evaluated tip minus 15 minutes), keep the 3 with the largest shrunk EV whose first qualifying evaluation came at or before the cut-off. Each is taken at the odds of that first evaluation. | `05e161819d93ba29a723214597697af014a9f09050ab9d941d93bac9e9d2ed76` |
| 8 | Big edge | w = 0.3, all gates, and shrunk EV ≥ 0.05. | `b41fa184f8a2a42f015add599e8c1949b6cebe5bc40948a6bcfce0dbd5bc652b` |
| 9 | No injury holds | #4, with injury and context holds ignored. Every data-freshness and identity check is kept, as are context-change checks. | `c8d534b287049463febb2adc86bc8e593228194c76f5912d03163f389a912c28` |
| 10 | Unders only | #4, under sides only. | `0e331842596ecff58788eb8c1c5a789878996baa5fe14c5442b06957b0601a58` |
| 11 | Agreement | Both the projection-first probability and the M1 probability are above break-even (1/odds, given no push) on the same side. Their average, scenario by scenario, is the raw probability; w = 0.3; all gates. | `33777e41b08ece2eafb13934890993bfcfe341e5fe0b8e570a2b1281f2041c20` |
| 12 | Late price | #4, counting only evaluations within 45 minutes before tip. | `65dbbbd7a1ffb3abc621406080c658244da28e985338b7a40324142389ce42f9` |
| 13 | Alt lines | #5 with alternates allowed. An alternate needs a fair price from the same-book standard exponent or the 14-day median; otherwise it is ineligible. | `da188491ec21dd9c3c6a367acfcfe32a54e3ad1d7b5b297fc013022a58adcc89` |
| 14 | Coin flip (control) | Context-ready standard quotes with a fair price and odds ≥ 1.75. The side is chosen by `hash(slate, family)`. Among a slate's eligible families, the 5 with the lowest hash rank are kept, each at its first eligible evaluation. Flat units. | `eccb0a9ad21030dacbc997a412db8066861fbd8db11386c3a873b8e6f38ef443` |

The rules and review maths are pinned by content: `src/strategy-lab/verdicts.ts` and `src/strategy-lab/review.ts`, sha256 `eb4053cef88fc3eda4869bd7cd383bfa709161b97fd267b6395ee778d53ebc87`.

## 3. Review

Checkpoints are at 50, 100 and 250 decided picks per strategy: the first n decided picks in time order, and every pick taken up to the n-th. At each checkpoint the measures are:

- picks per slate;
- claimed vs realised hit rate, with their gap in points;
- flat units per decided pick, with a date-clustered 95% bootstrap interval (2,000 draws; none below 5 dates);
- mean CLV, with a date-clustered 95% interval;
- stake ROI vs flat ROI;
- maximum drawdown, flat and staked.

Each strategy is reported against Strict and against the coin-flip control over the same period: the difference in flat units per pick and in mean CLV, with paired date-clustered intervals.

- **Primary measure:** mean CLV.
- **Test:** one-sided, mean CLV > 0. It uses a date-cluster-robust (CR1) standard error with G − 1 degrees of freedom; with fewer than 2 dates the p-value counts as 1.
- **Multiple comparisons:** a Holm step-down correction across the 13 non-control strategies (1–13). Each strategy enters with its p-value at its 250 checkpoint once reached, otherwise over all its graded picks so far.

## 4. The only route to live

A strategy is **proposed** to the owner, and shown as "flagged", only if all three hold at 250 decided picks:

1. its Holm-adjusted CLV p-value is below 0.05, with mean CLV above 0;
2. |claimed − realised| ≤ 5 percentage points;
3. its flat units per decided pick are above the coin-flip control's over the same period (point estimate; the paired interval is reported).

The owner's approval is required in every case; nothing is promoted automatically. Otherwise the result is reported and live stays paused.

## 5. Storage

The Lab writes a pick row only when a strategy passes and has no pick yet for the family, plus one gate-count aggregate per strategy per slate. It never writes one row per strategy per evaluation. The measured bytes per day are reported after the first slate, and the dashboard alerts if a day exceeds 50 MB.

## 6. Amendments

**Amendment 1 (22 December 2026, owner decision): suggested stake.** From the Lab's start, the suggested stake follows `lab-suggested-stake/2` (`src/strategy-lab/stake.ts`) instead of `m2-suggested-stake/1`. It uses the same ¼ Kelly formula on the strategy's own conservative EV at a fixed $2,000 notional, rounded to $5. Each pick is sized on its own between **$10 and $150**, with **no per-game or per-day limit**. The $150-per-game cap in §1 no longer applies. Strategies may take as many picks as their rules allow.

- What this changes: suggested stakes, stake P/L, stake ROI and the A$5,000 paper balances of strategies 3–14. These are recomputed from the start, because stakes are derived when the record is read and are never stored.
- What it does not change: the strategy rules and their policy hashes, the picks taken, flat units, CLV, the review checkpoints, the Holm family and the route to a live proposal. Flat units stay primary.
- Legacy A and B keep their original `bounded-paper-allocation/1` balances.
- Made after the first slate's picks were taken and before any of them were settled.

**Amendment 2 (22 December 2026, owner decision): two price-based strategies; Volume and Best 3 retired.** Asked for the strategies most likely to be profitable, after a retrospective replay (`scripts/strategy-lab/replay.ts`) found no strategy with a demonstrated edge, model probabilities above realised hit rates, and Volume at −20.3 units over 111 graded picks (90% interval wholly below zero). The rules below were committed (b495204) before any replay result for them existed; nothing was tuned on outcomes.

- **Consensus price** (`lab-consensus/1`, `src/alternate-policy/shrinkage.ts`): for a standard quote, the median over the *other* bookmakers of each one's latest two-sided power de-vigged probability for the quote's side, at the same line, quoted at or up to 15 minutes before the quote. At least two other books are required; otherwise there is no consensus. The markets writer now also records each pair's de-vigged P(over) next to its exponent (additive; older entries have none).
- **15 Price edge** (`5fdddf978fa4bc5c51c9865943028f2e691612f5e5968d78c3f45658095f5b55`): consensus × odds − 1 ≥ 0.03 at the offered price (P(win | no push)). The model only vetoes: every non-EV M2 gate is kept (including the achievable threshold, so the model's median is on the bet's side, injury and context holds, data checks, odds ≥ 1.75, standard lines), and the projection's P(win | no push) must be no more than 0.05 below the consensus. Stake input and claimed probability: the consensus EV and the consensus.
- **16 Price + model** (`0d0f0153ad7ea73af1a0e620b2eef79341d285853e6c1b41d89cfad5499f765c`), in Volume's place: the projection shrunk towards the consensus at w = 0.2 must have EV > 0, and the consensus EV must be ≥ 0.01. No pessimistic check; other non-EV gates kept. Stake input: the smaller of the two EVs.
- **Retired** (`LAB_RETIRED` in `src/strategy-lab/policy.ts`): Volume and Best 3 (which selects from Volume's candidates) take no new picks from this amendment's deployment. Their recorded picks, rules and hashes are unchanged and stay visible, marked Retired. They leave the Holm family and the promotion test; the two new strategies join it, so the family is 13.
- Both new strategies are paper only, with their own A$5,000 paper balance and the Lab stake rule ($10–$150 per pick). Their 50/150/250-pick checkpoints count from their own start. Promotion to live still needs §4 and the owner's approval; live issuance stays paused.
- The Lab policy hash becomes `36295cf707a58b8c46036f176a8ab65e3e55ae9da31483354034a6a19cb53bc6`; the rules and review code (`verdicts.ts`, `review.ts`) become sha256 `9b8aed6229a372e2e4723ffaac59f443951d4b5da576ce54beb2b71a7b2c17ab`.

**Amendment 3 (24 December 2026, owner decision): 3-leg multi, a separate paper model.** Asked for a model that combines picks into three-leg parlays, aiming for profit with reasonable risk. Same-game multis cannot be tested honestly: the price source has no same-game multi prices and bookmakers do not price them as the product of the legs, so any result would use an invented price. A normal multi across separate games is priced as the product of the legs at Australian bookmakers, so it is tested instead. The rules were written before any multi result existed and count only from the first slate below.

- **3-leg multi** (`lab-multi/1`, `src/strategy-lab/multi.ts`, policy hash `cd0a18e8eccacdf131d3f6d00b14aff86467185046992152faee00502f3cda09`): the legs are the picks Legacy A and Legacy B already take (one leg per game, player and prop, the earliest). On each Melbourne slate from **25 December 2026**, at the first moment three legs are available (each taken by then, its game starting at least 5 minutes later) at one bookmaker in three different games, it takes the best leg per game by shrunk EV, then the three best games. At most one multi per slate; no look-ahead.
- **Price:** the product of the three legs' quoted decimal odds, rounded to 2 decimals.
- **Stake:** the smaller of 1% of its own paper balance and ¼ Kelly on the product of the legs' claimed probabilities at the multi price, rounded down to $1, between $10 and $50. No multi when that Kelly is not positive. Its own A$5,000 paper balance plus settled multi P/L.
- **Grading:** from the legs' official grades. Any lost leg loses the multi. A void or pushed leg follows Sportsbet's retained multi rule (the leg is removed and the odds recalculated; all legs void refunds the stake). At other bookmakers that rule is not verified, so such a multi stays ungraded (null), never guessed.
- **Reporting:** per-day P/L and running balance, hit rate against the claimed probability, and the same three legs as singles (flat units, and dollars at one third of the stake each) to show whether combining beats betting singly.
- It is derived when the Lab is read; the markets service, the 16 strategies, their hashes, the Holm family and the review code are unchanged. It is not a strategy for §4 promotion. Paper only; live issuance stays paused.

**Amendment 4 (24 December 2026, owner decision): Legacy A v2 with full-slate checks at 09:00 and 11:00; Legacy A retired; multi legs follow.** The owner intended Legacy A to check the whole slate at 09:00 and at 11:00 Melbourne and bet everything that qualifies at those two moments. As implemented it took the first qualifying quote between 09:00 and 11:00, and because prices are fetched only 120, 60, 30 and 15 minutes before each tip, it only ever reached the earliest games. Nothing here was chosen on outcomes.

- **Full-slate checks** (`lab-slate-checkpoints/1`, `LAB_CHECKPOINTS` in `src/au-intelligence/policy.ts`, hash `27ab6f6c2e27ed979c9b52dada4e0e02e221146d8e5c0abbf30d4adff9d97de6`): one price snapshot of every M2 game still at least 10 minutes from tip, at 09:00 and at 11:00 Melbourne on the game's slate date. Each has a 20-minute window ending no later than 2 minutes before tip. They run only when the owner-approved grant lists the stage keys `C-0900` and `C-1100`, go through the same budget, fixture-proof and scope checks as the regular stages, and are marked research-only. A checkpoint price can never be issued or delivered (`M2_LAB_CHECKPOINT_PAPER_ONLY`). The M2 acquisition policy and its hash (`57a633387325e07428a1dd42b51eee6dd86459f98d5e92bd96068740fe1981f0`) are unchanged; the regular four stages keep priority for credits.
- **17 Legacy A v2** (`9ebd84b9aa6311896d19ba4c63f7c53038d4ce1a91234f581a3a1710fd18507f`): Legacy A's M2 v2.1.0 rules and bounded paper allocation, taking every qualifying quote evaluated from 09:00 to 09:20 or from 11:00 to 11:20 Melbourne (one per game, player and prop; a family taken at 09:00 is not taken again at 11:00). It joins the Holm family in Legacy A's place and its checkpoints count from its own start.
- **Retired:** Legacy A takes no new picks from this amendment's deployment. Its picks, rules and hash are unchanged and stay visible under Other models.
- **3-leg multi** becomes `lab-multi/2` (hash `f237419235761a9f8b1646bb7dde70c00866b4fe46b499197f3e341051b3bdc1`) before its first slate: its legs come from Legacy A, Legacy A v2 and Legacy B. Nothing else in it changes.
- The Lab policy hash becomes `3df4f7fe2272ae0aa6b86d5634b5403fd4db2c83b3456c598383bc7331ecc667`. The rules and review code (`verdicts.ts`, `review.ts`) are unchanged. Paper only; live issuance stays paused.

**Amendment 5 (24 December 2026, owner decision): stale-history data gate.** The forecaster review (`docs/forecasting-review/forecaster-review-2026-12-24.md`, finding F4) found that from 17 to 22 December box scores loaded 7 to 127 hours late, so evaluations ran without players' most recent games (on main lines the engine scored 0.724 log-loss on such rows against 0.707 when up to date). The cause was fixed on 22 December; this gate stops a repeat from reaching the Lab. Nothing here was chosen on outcomes.

- **Gate** (`lab-previous-game/1`, `LAB_HISTORY_GATE` in `src/strategy-lab/policy.ts`, hash `fe1cf9277d0bdafd5dbc07e0a2b8b620cb33c47531e0bbd73b3963a908757684`; code `src/research/reliability/stale-history.ts`): an evaluation fails with `LAB_PREVIOUS_GAME_NOT_LOADED` when the player's team's most recent NBA game that started before this game, at least 3 hours before the evaluation and within the last 7 days, has no box score loaded. Fixtures marked postponed or cancelled are skipped. It applies to every strategy, including No injury holds, and is counted with the other data gates.
- **Alert:** finished games still without a box score 6 hours after the estimated finish (tip + 3 hours) are shown on the Strategy Lab page, in the reader feed (`overdueFinals`) and in the reliability health check.
- The strategy rules, their policy hashes, the Lab policy hash (`3df4f7fe2272ae0aa6b86d5634b5403fd4db2c83b3456c598383bc7331ecc667`), the review code, the Holm family and the multi are unchanged. It applies from its deployment; earlier picks, including the 22 December slate, are kept as recorded. Paper only; live issuance stays paused.

**Amendment 6 (24 December 2026, owner request): Opus v2 challenger, five mirrored strategies and its own 3-leg multi.** The owner asked for an audit of the forecaster, a challenger engine, and the best five current strategies run on it under a separate tab, each tab with one 3-leg multi. The audit is `docs/forecasting-review/audit-2026-12-24.md`. The engine is built only from changes that helped on held-back games in the forecaster review (§4 of `forecaster-review-2026-12-24.md`). The five strategies were chosen by flat units on 24 December, before this amendment. Each one repeats its current rule exactly, so a difference between a pair measures the forecaster alone.

- **Engine** (`opus-forecaster/2.0.0`, `src/opus-v2/engine.ts`, constants `src/opus-v2/engine-policy.ts`, hash `a1fdf0fad142433bde02dad89bc81561bcf5412e3078362c2e99b1fe18f713c6`):
  - History: every final, participating NBA game of the player, any season or team, with its box score observed before the evaluation. Weighted 2^(−age in days / 365). At least 5 games, otherwise no projection.
  - Minutes: M1 expected minutes × a teammate-absence factor of (Σ M1 minutes of the team's forecast players ÷ Σ of those not listed Out)^0.75. The factor is bounded to 1–1.25, is 1 when nobody is out or fewer than 8 players are forecast, and minutes are capped at 44.
  - Minutes spread: the larger of M1's and the player's own spread, × 1.4.
  - Per-player dispersion shrunk towards a league value per stat over 20 games.
  - Gamma rate uncertainty in 32 quantiles. Negative-binomial counts. No random draws.
- **Strategies 18–22** (group `opus`, standard lines only, from **25 December 2026**). Each takes its mirror's rules, gates, weights, stake and sizing. Only three things differ: the projection probability, the achievable-threshold median, and the pessimistic check, which use the v2 engine. A quote with no v2 projection fails `OPUS_PROJECTION_UNAVAILABLE`, and an alternate line fails `LAB_STANDARD_ONLY`.
  - 18 Opus · No injury holds (`c3eafc2395847b498c43cb3a71ae9d30e43b6c4f714c1d3dbff565f6cf6130bb`)
  - 19 Opus · Unders only (`58d7e025bad9f30536d5a23f7ecd17e018b8b367c1ad7c4fdfd84692d3597fe7`)
  - 20 Opus · Legacy A v2 (`8240adc6e3706fb6dbeb8b28e658d9ee4985243fb33a1c184c8dbbe9a54f16a8`)
  - 21 Opus · No pessimistic check (`07032b5120492f8fa8cd9dd9e1a5498910bddcdde849443698948af6035c5a55`)
  - 22 Opus · Model 30% (`aefdca75167f33cfe4fe665a92f07a5fd8c7973827aa5489b8630ad5462d8375`)
- **Holm family:** the five form their own family (`OPUS_HOLM_FAMILY`). The current family is unchanged. Each has its own A$5,000 paper balance and the Lab stake rule. Checkpoints count from its own start.
- **Opus 3-leg multi** (`opus-multi/1`, hash `afa9f9fd14e0f6b6f7419dfcf96f98fb2b12b2149bb3965aa9976450ff27ed38`): the `lab-multi/2` rules exactly, with legs from strategies 18–22 and a first slate of 25 December 2026. The current multi (`lab-multi/2`) is unchanged.
- **Evidence, stated plainly:**
  - On the review's held-back games the combined changes improved log-loss against the current engine.
  - A read-only replay on 35,876 graded main-line quotes from 16 to 24 December (no injury statuses, so no absence adjustment) gave these log-losses:

    | Model | Log-loss |
    |---|---|
    | Market | 0.6855 |
    | Current engine | 0.8657 |
    | v2 | 0.7035 |
    | Current, shrunk at w 0.2 | 0.6937 |
    | v2, shrunk at w 0.2 | 0.6860 |

  - Betting every positive-EV quote lost money on both engines: current −8.5% over 14,557 quotes, v2 −8.3% over 11,798.
  - So v2 is a better forecaster than the current engine but has shown no edge over the market. It is a challenger to be measured, not a predicted winner.
- **Tabs:** "Current forecaster" (`/`), "Opus v2 challenger" (`/opus`), "Other models", "Status".
- **Hashes:**
  - The Lab policy hash becomes `ac10e68d53c756d565ec9d2f4d909334f3808c36118b3de7dc6777185d8bb51a`.
  - The rules and review code (`verdicts.ts`, `review.ts`) become sha256 `dded56d34fa1d3f4e3741ecda6a3438e144bfe38d49369231c2f43a7c698bb4a`.
  - The hashes of strategies 1–17 are unchanged.
- Paper only; live issuance stays paused. Promotion of any strategy still needs §4 and the owner's approval.

**Amendment 7 (25 December 2026, owner request): best price, Sharp consensus, closing price, daily performance.** The owner asked for the changes most likely to raise profit. All three use data the markets service already stores (`au_prices`, the prices of every tracked bookmaker). No new source, request or credit is added. Nothing here was chosen on outcomes.

- **Price evidence** (`lab-price-evidence/1`, `src/strategy-lab/prices.ts`, hash `02073b9838ee901b87dc102c5616a7fc3d3d5c24bab5d2c18e65e11a53a6d890`). It is derived when the Lab is read and is never stored, like stakes. It applies to every pick from the start, past picks included, because the prices were stored at the time.
  - **Valid prices:** odds above 1, and observed no more than 180 seconds after being quoted. Betfair is excluded.
  - **Best price:** the highest price among each tracked book's latest valid price for the same side and line, quoted at or up to 15 minutes before the moment the pick was taken. The pick's own quote counts. The result is unchanged; only the payout is recomputed ("flat units at best price").
  - **Closing price:** for each book, its latest valid over/under pair at the line observed together before tip, power de-vigged. The closing fair price is the median of P(side) over books, and needs at least 2 books.
  - **Vs close:** taken odds × closing fair − 1. A pick beats the close when this is above 0.
  - **What it leaves alone:** the existing CLV (against the same book's last pre-tip price) stays the review measure, and the checkpoints, Holm tests and promotion criteria are unchanged.
- **23 Sharp consensus** (`7f1fb81e5441d7a9ea5d88ccb34f4a880b4add0236e39bfa745c7d02fa85a095`). Price edge made stricter:
  - At least 3 other books in the consensus (`LAB_CONSENSUS_BOOKS`).
  - An EV of at least 4% at this price (`LAB_CONSENSUS_EDGE`).
  - This quote must be the best price under the rule above at the evaluation (`LAB_BEST_PRICE`). If the quote has no price key, it is not proven best and fails.
  - The model only vetoes: its probability may be no more than 5 points below the consensus, and its median must be on the bet's side.
  - Injury holds, data checks, standard lines and odds of at least 1.75 are kept.
  - Paper only, with its own A$5,000 balance and the Lab stake rule.
  - It joins the current Holm family, which becomes 14. Its checkpoints count from its own start.
- **Daily performance:** both tabs show each strategy's flat units per Melbourne slate, with the record and pending picks, and each strategy's own daily table. Reporting only.
- **Hashes:**
  - The Lab policy hash becomes `e0b6a45bb0705fb0195e1f7aba05c4cfcd746d675ee8a174fedb97ad2853ff12`.
  - The rules and review code (`verdicts.ts`, `review.ts`) become sha256 `2f6f36144f809906ce88f7f817c739635bcb819c27c7cbe2cf46d53712af697d`.
  - The hashes of strategies 1–22 are unchanged.
- Paper only; live issuance stays paused.

**Amendment 8 (25 December 2026, owner request): stake sizes compared, two Opus strategies, earlier full-slate price checks, plain-English page guide.** The owner asked for stake versions that take more risk while protecting the balance, an Opus strategy built for frequent wins and steady profit, and full use of the Odds API allowance.

- **Stake sizes compared** (`lab-stake-variants/1`, `src/strategy-lab/stake-variants.ts`, hash `a338b40d8a6ff1e9b753efb3653b9faa51fcf610ede0a6988f2c021052e213e1`).
  - Derived when the Lab is read and never stored. Picks and results are unchanged; only the stake sizes differ.
  - Each strategy is shown under three sizes, each from its own A$5,000, run in time order (stake at registration, profit at the official final, or tip + 3 hours when its time is unknown):
    - **Flat $10.**
    - **Current:** the Lab suggested stake (`lab-suggested-stake/2`).
    - **Aggressive earned:** ½ Kelly on the strategy's own conservative EV at its current balance, times an earned multiplier.
  - **Earned multiplier:** taken from the strategy's own mean result against the closing fair price (Amendment 7), counting only picks whose games had started before the pick. With fewer than 30 such picks it is 1×. Otherwise it is 3× when the mean is at least +2%, 2× at 0% or more, 1× at −3% or more, and 0.5× below that.
  - **Limits:** at most 3% of the balance on one pick and 10% on one slate (a pick that does not fit is cut to the room left, or skipped below $10). At least $10, rounded to $5. Stakes halve while the balance is more than 20% below its peak.
  - Reporting only. Flat 1-unit results stay the review measure, and the checkpoints, Holm tests and promotion criteria are unchanged.
- **24 Opus · Price + model** (`5a2cab5f104d84252e50269e7dcd4abeaab480553b6f3652ba4ade68d29c7791`). Price + model (16) on the Opus v2 forecaster:
  - The Opus probability is pulled 80% towards the other books' consensus (w = 0.2) and must still show EV above 0.
  - The price must beat the consensus by at least 1%.
  - Injury holds, data checks, standard lines and odds of at least 1.75 are kept.
- **25 Opus · Steady winner** (`7fd51308dc95019e503a2fcd12434f974834da1bcb684dfcae195fb50c2bf2d6`). Built for a high hit rate:
  - The consensus of at least 3 other books gives the side at least 53% (`LAB_LIKELY_WINNER`).
  - The price is no worse than that consensus (EV ≥ 0, `LAB_CONSENSUS_EDGE`) and is the best on offer (`LAB_BEST_PRICE`).
  - The Opus probability is no more than 5 points below the consensus (`LAB_OPUS_AGREES`), and the Opus median is on the bet's side.
  - Injury holds, data checks, standard lines and odds of at least 1.75 are kept.
  - **Disclosure:** the thresholds were set after a retrospective replay of 1–24 December prices (35,876 graded main-line quotes, 19,690 with a 3-book consensus). A first design (consensus ≥ 55% and Opus ≥ consensus + 3 points) would have made only 10 bets in 9 days, so Opus became a veto rather than a requirement. In that replay the chosen rule made 81 bets with a 60.5% hit rate and +12.1% flat ROI. That is in-sample, retrospective evidence only, and is never used for review or promotion. The strategy's checkpoints count from its own start.
- **Both new strategies:**
  - They join the Opus Holm family, which becomes 7.
  - Each has its own A$5,000 paper balance and the Lab stake rule.
  - They also supply legs to the Opus 3-leg multi, which becomes `opus-multi/2`; it had no graded slate before this change.
- **Earlier full-slate price checks** (`lab-slate-checkpoints/2`). In addition to 09:00 and 11:00 Melbourne on the slate date, each M2 fixture gets checks at 19:00 and 23:00 Melbourne the evening before and at 05:00 on the slate date.
  - **Why:** among 266,386 stored standard prices since 1 December, the share at least 3% better than the closing fair price was:

    | When the price was quoted | Share ≥ 3% better than the close |
    |---|---|
    | 8+ hours before tip | 1.8% |
    | 4–8 hours before | 1.1% |
    | 2–4 hours before | 1.05% |
    | 15–60 minutes before | 0.4–0.55% |

  - **Same rules as the existing checks:** a 20-minute window, at least 10 minutes before tip, paper only, never issued, and the same per-fixture strategy and fixture-proof refresh.
  - **Grant:** a check runs only when the owner's grant lists its key, so a grant reissue listing `C-1900`, `C-2300` and `C-0500` is an owner-approved scope change.
  - **Unchanged:** the Odds API limits (600 credits and 120 requests a day, 18,000 credits and 3,000 requests a month, a 2,000-credit reserve) and the M2 policy hash.
- **Page guide:** both Lab tabs open with "How to read this page", which explains every measure in plain English. Column names were made plain. Reporting only.
- **Hashes:**
  - The Lab policy hash becomes `8c88dece909cf0d8cc8581101b8d6b9c37253ad101b9d79d5ec77ffc91869f68`.
  - The rules and review code (`verdicts.ts`, `review.ts`) become sha256 `e5476a31bbad7444e2a9e4ab7ccdde08726c3d7aafbb285ee26cafd479264b3e`.
  - The hashes of strategies 1–23 are unchanged.
- Paper only; live issuance stays paused. Promotion of any strategy still needs §4 and the owner's approval.

**Amendment 9 (25 December 2026, owner request): Parlays tab and the Steady parlays.** The owner asked for a Steady parlay of 3 or more legs and for every multi to move to a Parlays tab. The owner chose these settings when asked: legs at odds 1.50–2.20, a 3-leg and a 4-leg version, up to 3 parlays per slate, and storylines as a research report only.

- **26 Steady parlay legs** (`d9ee3e41e520b6e047cc26e351674f8316c5adf87189c12c87348c766d0ec7bc`). The leg pool for the Steady parlays:
  - Odds 1.50–2.20 (`LAB_ODDS_RANGE`). This replaces the 1.75 core minimum for this strategy only.
  - At least 3 other books in the consensus, and a price no worse than it (EV ≥ 0).
  - This quote is the best price on offer.
  - The Opus probability is no more than 5 points below the consensus, and the Opus median is on the bet's side.
  - Injury holds, data checks and standard lines are kept.
  - Its claimed probability is the consensus.
  - Shown as singles on the Parlays tab, with its own A$5,000 and the Lab stake rule. It is outside both Holm families and is never a candidate for live singles.
- **Steady 3-leg parlay** (`steady-multi/1`, `6619d1708b4d345b9a349e0ed8d3278d9581576c15c98c5d62606f94b3f961a9`) and **Steady 4-leg parlay** (`steady4-multi/1`, `a9b8a26cda37d1e68e8a25c100951f08f3e71e3811b5dca27ae7f22ae0454e76`). Derived when the Lab is read, like the other multis.
  - **Lock-in:** 09:20 Melbourne on the slate date (09:00 check + 20 minutes). Nothing forms before it.
  - **Leg pool:** legs taken by then whose games start at least 5 minutes later.
  - **Choosing legs:** at each bookmaker, the leg per game with the highest consensus chance, then that bookmaker's games with the highest chance. The bookmaker with the highest product of chances wins.
  - **Up to 3 per slate,** each in games none of the others uses.
  - **Price:** the product of the legs' quoted odds. Legs are always from different games; same-game multis are excluded because bookmakers price them with correlation adjustments that single-bet prices cannot reproduce.
  - **Stake:** ¼ Kelly on the product of the consensus chances, capped at 1% of the balance, $10–$50. No parlay when that Kelly is not positive.
  - **Grading and balance:** the void and push rule is the same as the other multis. Each version has its own A$5,000. The first slate is 27 December 2026.
- **Existing multis:** the 3-leg multi (`lab-multi/2`) and the Opus 3-leg multi (`opus-multi/2`) move to the Parlays tab unchanged.
- **Storylines** (research only, nothing selects on it). The study covered 17,784 NBA player-games in 870 games, comparing each player to his own average:
  - **Minutes drive most of it:** points and rebounds correlate at 0.33 overall, but only 0.07 per minute.
  - **Points and threes stay linked** even per minute (0.61).
  - **Teammates' minutes move together** (0.34), for example in blowouts and overtime. Teammates' points barely do (0.02).
  - **Players beat their own average only 37–45% of the time,** because the stats are skewed by big games.
  - Details are in `docs/forecasting-review/findings-2026-12-25.md`.
- **Hashes:**
  - The Lab policy hash becomes `f5846ff3be3ccef5eb6771d06e5662d064188834465e984789d5fff32e3043bf`.
  - The rules and review code (`verdicts.ts`, `review.ts`) become sha256 `60a7f4fb09c36cb9acd324a468f982fe5964edab56bc79af94c9008882a780f1`.
  - The hashes of strategies 1–25 are unchanged.
- Paper only; live issuance stays paused.

**Amendment 10 (26 December 2026, owner request): blowout guard.** On the 26 December slate a 46-point game (85–131) cost more than the whole slate. In that game the ten players with the most minutes averaged 25 minutes instead of about 32, and overs went 18–33 across the slate while unders went 18–12. The storyline study (Amendment 9) had already shown that minutes drive every stat. The owner asked for a blowout guard.

- **Game spreads** (acquisition): the existing event price request also asks for the `spreads` market, at one more credit a request.
  - The grant's market keys add `spreads`, an owner-approved scope change recorded at deploy. The id, expiry, bookmakers, stages and the monthly caps (18,000 credits, 3,000 requests) are unchanged, as are the daily limits and the reserve.
  - When the planner's budget is short, it falls back to the four standard player markets without spreads, as before.
  - Spreads are stored append-only in `au_game_lines`, under the same validity rules as player prices. They never become quotes, picks or recommendations.
- **The guard** (`lab-blowout-guard/1`, `src/strategy-lab/blowout.ts`, hash `e95a27afcd2e44317d90b652cfd34e7c2f4c39dc02184ad7cf3ccc2ed61f1fee`):
  - **Expected margin:** the median over bookmakers of the favourite's spread. Each book's latest valid two-sided spread counts: quoted at or before the evaluation and within 12 hours, observed within 180 seconds of its quote, Betfair excluded. At least 2 books are needed.
  - **Rule:** when the expected margin is 10 points or more, every "over" bet in that game is held, with gate `LAB_BLOWOUT_RISK`.
  - **Scope:** every strategy, including the coin-flip control and the Steady parlay legs, so the multis never use such a leg. Unders are not affected. With fewer than 2 books the guard does not act.
  - **Threshold:** 10 was set before any outcome with stored spreads existed (none were stored before this amendment), so it is not fitted.
  - **Timing:** it applies only to evaluations after deployment. Earlier picks are unchanged.
- **Review:** the checkpoints, Holm tests and promotion criteria are unchanged. Held counts appear in each strategy's gate counts. After 100 guarded slates the owner can compare the held overs' results, which are still graded in the evaluation journal, with the rest.
- **Hashes:** the Lab policy hash and the rules and review code hash are unchanged (no strategy's rules change). Paper only; live issuance stays paused.

**Amendment 11 (27 December 2026, owner request): Opus · Agreement and the capped $500-a-day test.** The owner wants a candidate for live that bets at most A$500 a day, with the bigger "Aggressive earned" stakes, on both forecasters. After 6 slates Agreement was +9.95 flat units on 48 picks at about 8 a slate, the best low-volume result.

- **Strategy 27, Opus · Agreement** (`opus-agreement`, hash `02ce4b5432a580e34794758414a4ac3714131288a652a8db5575bb8fb37217a9`):
  - **Rule:** Agreement (strategy 11) with the Opus v2 probability in place of the current projection. Both the Opus model and the M1 model must be above break-even on the same side. Their average, and the average of each Opus scenario with M1, is shrunk 30% of the way from the fair price (w = 0.3). All gates apply, with the Opus median for the achievable-threshold check, standard lines only.
  - **Scope:** paper only, with its own A$5,000 balance and the Lab stake rule. It joins the Opus Holm family, which becomes 9, and its 50/150/250 checkpoints count from its own start.
- **Capped daily test** (`lab-capped-daily/1`, `src/strategy-lab/capped.ts`, hash `78eabc4598492ff2366a3fc6353a4d3635198d077b2669eda110798ae78f3b0d`):
  - **Picks:** for Agreement and Opus · Agreement, the same picks and results.
  - **Stakes:** the Aggressive earned rule (`lab-stake-variants/1`) on its own A$5,000, plus at most A$500 staked per slate in total.
  - **Order:** bets are taken in registration order. A bet that would pass the day's A$500 is cut to what is left (rounded down to $5) or skipped below $10. Skipped picks are counted, and no later bet displaces an earlier one.
  - **Computation:** derived when the Lab is read, never stored, in time order with no look-ahead. Pending stakes count against their day.
  - **Status:** reporting only. It is not a strategy for §4 and changes no pick.
- **Unchanged:** every other strategy's rules and hash, the checkpoints, the promotion criteria and LAB_COMMON. The Lab policy hash becomes `0fedc5aeab18f308edd41f29500ebb43f6e8fbec5b431bc9194431213e0afac2`. The rules and review code hash becomes `69ec4d6beb359dbed151acfd938bff7c84adf71efcc3e0d1770ef5a4248d4a5e`, because the verdict code gains the Opus · Agreement rule.
- **Disclosure:** the choice of Agreement was made after seeing 6 slates of its results, so its first 6 slates are not evidence for it. Opus · Agreement has no earlier results. Paper only; live issuance stays paused.

**Amendment 12 (27 December 2026, owner request): Legacy A line in the capped test.** The owner asked to see Legacy A and its successor Legacy A v2 as one record, under the same capped $500-a-day test.

- **Capped test** (`lab-capped-daily/2`, hash `88783a050d4e1973060ed7441fab19ec1ef748d55b510af1914a12c9ffe8f9f6`):
  - **Lines:** each line combines one or more strategies' picks. A pick from the same evaluation in two of a line's strategies is bet once. The new line, **Legacy A + Legacy A v2**, is Legacy A's picks until it was retired on 24 December (amendment 4), then Legacy A v2's picks from its 09:00 and 11:00 checks. Their picks never overlap in time.
  - **Unchanged rules:** the stake rule (Aggressive earned on its own A$5,000), the A$500 daily limit, first come first served, skipped picks counted, no look-ahead.
  - **Status:** reporting only. It is not a strategy for §4 and changes no pick, hash, checkpoint or promotion criterion.
- **Disclosure:** the Legacy A line was chosen after seeing its first 4 slates (38 bets, 23–15, +6.79 flat units), so those slates are not evidence for it. Paper only; live issuance stays paused.

**Amendment 13 (27 December 2026, owner request): Standouts tab.** The owner asked for a tab showing only the three strategies with the best profit, taking volume and hit rate into account, as prospects for live betting.

- **Ranking** (`lab-standouts/1`, hash `d36d8fb24baeb53983e72bd8e403ae66d998775ab2fe2cdb2e71d5a978fe0553`): expected flat units per slate = flat units ÷ (decided bets + 50) × min(bets per slate, 15). The 50 pretend break-even bets pull small samples towards zero. The 15-bet limit stops a strategy ranking on volume nobody would bet (about A$500 a day at A$30–35 a bet). Ties go to suggested-stake profit.
- **Eligible:** active strategies with at least 30 decided bets and positive flat units. Not the coin-flip control, the parlay leg pool, or retired strategies.
- **Status:** reporting only, derived when the Lab is read. It is not the §4 route to live and changes no pick, hash, checkpoint or promotion criterion. Going live still needs the 250-bet review and owner approval.
- **Disclosure:** the formula was written after seeing 5 slates. At the time it ranked Agreement, Unders only and No injury holds first to third. Paper only; live issuance stays paused.

**Amendment 14 (27 December 2026, owner request): Aggressive stake with the A$500 daily limit for every strategy and parlay.** The owner asked to see, for every model and parlay model, the Aggressive stake each pick would get under the A$500 daily limit, with nothing more added once the limit is reached and a ranking to choose between picks.

- **Capped test** (`lab-capped-daily/3`, hash `13e198206232513f5f6d0c83cef3753049a033b7c338c9c4bf794d8c0b12b9c2`):
  - **Scope:** it now runs for every strategy, and for each parlay model with one multi as one bet. Each strategy has its own A$5,000 and its own A$500 a day. The three combined lines of amendments 11 and 12 stay.
  - **Value score:** conservative EV, the strategy's own expected profit per $1 after its shrinkage and pessimistic adjustment. For a parlay it is the claimed win chance × price − 1.
  - **Order:** picks registered at the same check are taken best value score first and shown with their rank at that check ("#1 of 4"). A later check never displaces an earlier bet, so there is no look-ahead. Once the day's A$500 is used, every later pick that day is skipped and shown as skipped.
  - **Unchanged rules:** the Aggressive earned stake rule (lab-stake-variants/1) and the limit.
- **Status:** reporting only. No pick, strategy hash, checkpoint or promotion criterion changes, and flat units stay primary for the review.
- **Disclosure:** the rule was written after seeing 5 slates. Paper only; live issuance stays paused.

**Amendment 15 (28 December 2026, owner request): the 05:00 check moves to 07:30.** The owner said they will often be asleep at 05:00 Melbourne, so bets found then could not be placed live. The Lab should test what can actually be bet.

- **Checks** (`lab-slate-checkpoints/3`, window widened to 60 minutes by Amendment 17 as `lab-slate-checkpoints/4`): 19:00 and 23:00 Melbourne the evening before, then **07:30**, 09:00 and 11:00 on the slate date. Same rules as before: a 20-minute window, at least 10 minutes before tip, paper only, never issued.
- **Retired 05:00 check:** `C-0500` stays defined only so that jobs queued before the change still validate. No new 05:00 checks are seeded, even under a grant that still lists it. A queued 05:00 job under a grant without `C-0500` is closed without a request.
- **Grant:** the market grant is reissued with `C-0730` in place of `C-0500`, as an owner-approved scope change. The number of checks, the Odds API limits and the M2 policy hash are unchanged.
- **Unchanged:** every strategy and its hash, the stake rules, the capped test and the §4 criteria. Each strategy still takes a bet at the first check where it qualifies. All bets already registered at 05:00 stay on record and count.
- **Expected effect, stated before any 07:30 result:**
  - **Results by check so far** (all strategies, 1–28 December):

    | Check | Bets | Hit rate | Flat units | Mean CLV |
    |---|---|---|---|---|
    | 05:00 | 213 | 62.4% | +42.48 | +1.83% |
    | 09:00 | 204 | 61.8% | +39.00 | +0.57% |

  - **Expectation:** the price advantage shrinks as tip-off nears, so 07:30 bets should beat the closing price by roughly +1.2%. That is about half a point less per bet than at 05:00. Some bets will move to 07:30 or 09:00 at a different price, and a few will no longer qualify.
  - **Review:** results by check will be compared after 100 bets at 07:30.
- **Disclosure:** the change was made after seeing results by check. It was requested so that every bet can be placed, not because of those results. Paper only; live issuance stays paused.

**Amendment 16 (29 December 2026, owner decision): Agreement goes live from the 31 December slate.** The owner chose to bet Agreement live before its §4 review, at their own accepted risk, while the Lab keeps running. At the time Agreement had 70 graded paper bets: 45–25 and +16.53 flat units.

- **What goes live** (`edgelab-live-alerts/2`): Agreement's new picks from the 31 December 2026 slate on, each alerted once to Telegram. An alert is sent only within 30 minutes of the pick being registered and more than 5 minutes before tip. The alert shows the bet, the player's team, the bookmaker and price, the stake and a one-line reason.
- **Stake:** the Aggressive earned rule (lab-stake-variants/1) on a separate live bankroll of A$5,000, with the multiplier earned from the live record itself (1× until 30 live bets). The A$500 daily limit applies, best value first within a check. A bet the limit cannot fit is recorded as skipped and never alerted. The stake is fixed when the bet is queued and stored with it, and the live record is never recomputed.
- **Stop-loss:** at a settled live balance of A$4,250 or below (15%), alerting stops, one notice is sent, and only a new owner approval resumes it.
- **Quiet hours:** live alerts are quiet only 00:00–07:00 Melbourne, so the 23:00 check alerts. Other messages keep 23:00–07:00.
- **Not changed:** the paper Lab and every strategy, stake rule and hash, including Agreement's paper record. Agreement's §4 review at 250 paper bets still decides whether it is proven; the live record is reported separately on the Live tab. M2 issuance stays paused.
- **Disclosure:** the decision was made after seeing Agreement's paper results. It is a deviation from §4, which required the 250-bet review before going live.

**Amendment 17 (31 December 2026, owner request): a slate check stays open for 60 minutes.** On the 31 December slate (first tips 11:00 and 11:30 Melbourne), the 11:00 check reached only 2 of its 5 games: the 2-hour, 1-hour, 30- and 15-minute refreshes of the early games fell in the same 20-minute window and, being due sooner, ran first, so 3 checks expired unrun. The owner asked for a fix.

- **Change** (`lab-slate-checkpoints/4`): a full-slate check (19:00, 23:00, 07:30, 09:00, 11:00) may run until 60 minutes after its time, never later than 2 minutes before tip (was 20 minutes). Jobs are still run earliest deadline first, so the pre-game refreshes of imminent games keep priority, and a check that waited now runs afterwards instead of expiring.
- **Applies to** checks seeded after deployment; checks already queued keep their 20-minute window.
- **Not changed:** the check times, the pre-game refreshes, the grant's stages and caps, every strategy, stake rule and hash, and the live alert rule (an alert within 30 minutes of the pick and more than 5 minutes before tip). A pick from a late-running check is registered and stamped at the time it actually ran.
- **Disclosure:** decided after one slate lost checks; it changes when picks can be found, not how they are chosen.

**Amendment 18 (1 January 2027, owner request): Agreement · Clear unders.** Asked to show projections as whole numbers, the owner then asked which rounding performs better. Used as a filter, rounding the projection up removed only unders whose projection sits within about a point of the line. Over Agreement's 101 bets to the 1 January slate, the unders kept went 43–34 (+4.4 flat units) and the 18 removed went 8–10 (−1.4). Over all strategies' 1,925 unique bets, unders with that margin went 296–235 (+4.8% ROI) and those without it went 99–115 (−5.1%).

- **Strategy 28, Agreement · Clear unders** (`agreement-clear-unders`, hash `6650bd1261afa48ccb1b0b4ae77e80be6bed6351b94695d6a17547982e5edf08`):
  - **Rule:** Agreement (strategy 11), under sides only, and the projection's mean rounded up to a whole number must still be below the line. An under 2.5 needs a projection of 2.0 or less, and an under 9.5 one of 9.0 or less. Both models above break-even on the same side, their average weighted 30% (w = 0.3), all gates, standard lines.
  - **Scope:** paper only, with its own A$5,000 balance and the Lab stake rule. It joins the current Holm family, which becomes 15, and its 50/150/250 checkpoints count from its own start.
- **Unchanged:** every other strategy's rules and hash, Agreement's live alerts, the checkpoints, the promotion criteria and LAB_COMMON. The Lab policy hash becomes `e3b5fd2cce8e4f70ad944a1c2fbd397c3ef568ccba0507889d804f0388b366bf`. The rules and review code hash becomes `8a291e666a3392a3e3c02530f9d3b7322d3bcca435268b16d09a3ed55b624f54`, because the verdict code gains the margin check.
- **Display only, not a Lab rule:** bet alerts now show the projection and the recent average as whole numbers, rounded to the nearest. Lines are half points, so a projection rounded to the nearest whole number stays on the bet's side of the line. Decisions keep the exact numbers.
- **Disclosure:** the rule was chosen after seeing these results, so they are not evidence for it. It counts only picks from its deployment on. Paper only.

**Amendment 19 (2 January 2027, owner decision): Agreement · Capped at 2.00, and the same cap on Agreement's live alerts.** Reviewing results by price, the owner asked whether an upper limit would have done better, and then decided "apply the cap to both". Across every strategy, higher prices did worse: 1,362 bets at 1.60–2.00 returned −0.9%, 300 at 2.00–2.10 returned −1.7%, and 243 at 2.10–2.50 returned −9.8%. For Agreement alone, a 2.00 limit would have turned +6.52 units over 101 bets into +8.07 over 76. Agreement's own sample above 2.00 is small: 12 bets at 2.00–2.10 lost 3.75 units, and 13 above 2.10 won 2.20.

- **Strategy 29, Agreement · Capped at 2.00** (`agreement-capped`, hash `e1c09e59bc2e6dcae797fef09e841a9e72617c08132a90ff6e96f8aceb4b8102`):
  - **Rule:** Agreement (strategy 11) with the best price no higher than 2.00, on top of every gate (the 1.75 minimum price included). Both models above break-even on the same side, their average weighted 30% (w = 0.3), standard lines. Check code `LAB_MAX_ODDS`.
  - **Scope:** paper, with its own A$5,000 balance and the Lab stake rule. It joins the current Holm family, which becomes 16, and its 50/150/250 checkpoints count from its own start.
- **Live alerts:** the owner's live approval gains an amendment with an upper price limit of 2.00, from its recorded time on. Agreement's picks above 2.00 are recorded as skipped (`ODDS_ABOVE_LIVE_CAP:2`) and not alerted. The live record continues: the approval's identity, bankroll, daily limit, stop-loss, earned stake and every alert already recorded are unchanged. Agreement (strategy 11) itself is unchanged in the Lab.
- **Unchanged:** every other strategy's rules and hash, the checkpoints, the promotion criteria and LAB_COMMON. The Lab policy hash becomes `47480f2b97f88a47c1d959189f3ec7123f37ee7f02f943d8e4063747ee72c647`. The rules and review code hash becomes `2694a6729a814a106f0686a7dd1c63a88442387dcb990da756310de386d2736f`.
- **Disclosure:** the limit was chosen after seeing these results, so they are not evidence for it. The paper strategy counts only picks from its deployment on. The live cap is the owner's decision, at the owner's accepted risk.

**Amendment 20 (2 January 2027, owner decision): trade holds.** Asked whether the model accounts for trades, the review found that it only holds a traded player's first game for his new team. From his second game on, the projection uses his few games with the new team and the M1 model mixes in his old-team games. Neither knows about his new role or his new teammates. The owner decided: "hold traded players 5 games for all, teammates in paper".

- **Trade hold, every strategy** (`lab-trade-hold/1`, hash `82d67371776d54ec28df3d6f4f6514070c05065ef4ce43261d5c5c68452b789e`, gate `LAB_TRADE_SETTLING`):
  - **Rule:** a player with a final box score for another team in the same league and season is held until he has played 5 games for his current team.
  - **Applies to:** every Lab strategy, including the coin-flip control and the parlay legs. It is applied where the history gate and the blowout guard are, so no strategy's rule or hash changes.
  - **Live:** because Agreement's live alerts come from its Lab picks, the hold applies to them too.
- **Strategy 30, Agreement · Trade teammates held** (`agreement-trade-teammates`, hash `17427a0b7e666fb71c39d09a0c11c9502484ea45189a2cc4c98bcb71b0204f1f`; teammate rule `lab-teammate-trade/1`, hash `fb173f57cf6a433c635d7bbaf542eca0ea45c7b60e4fb33e37d0cfcb4752592d`, gate `LAB_TEAMMATE_TRADE`):
  - **Rule:** Agreement, also holding every player whose team gained or lost a rotation player by trade within the team's last 3 games. A rotation player averages 15+ minutes over his last 10 games. Both the team he joined and the team he left count.
  - **Limits:** a player who has not yet played for his new team cannot be seen.
  - **Scope:** paper, with its own A$5,000 balance and the Lab stake rule. It joins the current Holm family, which becomes 17.
- **Both holds** read only stored box scores: final, played games before the game, observed before the evaluation. A lone game for another team between two games for the same team is read as a data error, not a trade (Amen Thompson had one such box score on 17 Dec 2026). On a read failure they do not act.
- **Check on stored data (2 Jan 2027, read only):** across 439 players from recent games, the reader took 0.9 s. It found three traded players still under 5 games with their new team, and one team with a rotation trade within its last 3 games.
- **Unchanged:** every existing strategy's rule and hash, the core policy and grant, the checkpoints, the promotion criteria and LAB_COMMON. The Lab policy hash becomes `54e5e19f3d0927d12d11f4d71e664e6aa9f335a3f75a9c133015e681276ce793`. The rules and review code hash stays `2694a6729a814a106f0686a7dd1c63a88442387dcb990da756310de386d2736f`.
- **Disclosure:** the 5-game and 3-game lengths are judgement, not fitted to outcomes. Strategy 30 counts only picks from its deployment on.

**Amendment 21 (2 January 2027, owner decision): 1.50+ copies of the three best strategies.** The owner asked whether, with variable staking, the 1.75 minimum price should come down. The review's answer was no for live use. The only Lab picks below 1.75 are 6 Steady-leg picks, 2 won, −2.6 units. Variable staking does not make a short price profitable. The review proposed a paper test instead, and the owner chose "build those three":

- **Strategies** (paper only, each with its own A$5,000 balance and the Lab's variable stake, `lab-suggested-stake/2`, $10–$150 by EV). Each is a copy of one of the three best strategies by flat units on 2 Jan 2027 (Opus · Price + model +9.4u, Unders only +7.1u, Price edge +6.3u):
  - **31, Unders only · 1.50+** (`unders-only-150`, hash `304b8c2ef58308a56327639a46b47a8ce27ff60ccf08dddee388a0809352d316`);
  - **32, Price edge · 1.50+** (`price-edge-150`, hash `7ab221cd7a0374f16991cf58ed0733b438b7b5a984a2d13113171c85bf709209`);
  - **33, Opus · Price + model · 1.50+** (`opus-price-model-150`, hash `869ef66cb6178b08f17d4eded32ef747583e804ad231dc034a8bb67148dddb08`).
- **Rule:** each copy is the original's rule with a minimum price of 1.50 (check `LAB_ODDS_RANGE`) in place of the 1.75 core minimum (`CORE_MINIMUM_PRICE`). Every other gate is kept. From 1.75 up, a copy and its original give the same verdict.
- **Groups and families:** 31 and 32 join the current Holm family, which becomes 19. Strategy 33 joins the Opus family.
- **Comparison:** each copy is compared with its original on the same slates at about 50 decided picks, flat units first and variable-stake profit second. Only picks from deployment on count.
- **Unchanged:** every existing strategy's rule and hash, LAB_COMMON (its 1.75 `minimumOdds` still describes the core population), the live Agreement alerts, the stake rule and the promotion criteria.
- **Hashes:** the Lab policy hash becomes `eaea48810468fde8cdb707e7900767ba1255935a43986b578f29bfc75be4084d`. The rules and review code hash becomes `9a6aeeec306de49d88a6ea5dffaef2317b79dc1c65a6f70afe5ba5a30271ad27`.
- **Disclosure:** the 1.50 floor matches the Steady parlay legs' floor and is not fitted to outcomes.
