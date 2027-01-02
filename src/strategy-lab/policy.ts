import { STALE_HISTORY } from '../research/reliability/stale-history-policy';
import { hash } from '../core/domain';
import { SHRINKAGE_POLICY, SHRINKAGE_POLICY_HASH } from '../alternate-policy/shrinkage-policy';
import { STAKE_POLICY, STAKE_POLICY_HASH } from '../alternate-policy/stake-policy';
import { SHADOW_ALLOCATION, SHADOW_ALLOCATION_HASH } from '../shadow-models/allocation';
import { OPUS_ENGINE_HASH } from '../opus-v2/engine-policy';
import { LAB_PRICE_EVIDENCE_HASH } from './prices';

/** Strategy Lab (owner decision of 21 December 2026). Live issuance is paused; the markets service keeps
 * evaluating every quote, and fourteen fixed paper strategies decide on those same evaluations.
 * Paper only: nothing here is issued, delivered or executed. Rules are fixed now and never tuned:
 * each strategy carries one frozen policy hash. Promotion to live needs the owner's approval and is
 * only proposed under the pre-registered review (docs/forecasting-review/preregistrations/strategy-lab.md). */
export const LAB_VERSION = 'strategy-lab/1';
export const LAB_START = '2026-12-21T00:00:00.000Z';
export const LAB_STARTING_BALANCE_AUD = 5000;
export const LAB_STORAGE_ALERT_BYTES_PER_DAY = 50 * 1024 * 1024;
export const MORNING_WINDOW = Object.freeze({ timezone: 'Australia/Melbourne', fromMinutes: 9 * 60, toMinutes: 11 * 60 });

export type LabStrategyId =
  | 'legacy-a' | 'legacy-b' | 'strict' | 'no-pessimistic' | 'model-30' | 'volume' | 'best-3'
  | 'big-edge' | 'no-injury-holds' | 'unders-only' | 'agreement' | 'late-price' | 'alt-lines' | 'coin-flip'
  | 'price-edge' | 'price-model' | 'legacy-a-v2'
  | 'opus-no-injury-holds' | 'opus-unders-only' | 'opus-legacy-a-v2' | 'opus-no-pessimistic' | 'opus-model-30'
  | 'sharp-consensus' | 'opus-price-model' | 'opus-steady' | 'steady-leg' | 'opus-agreement' | 'agreement-clear-unders' | 'agreement-capped' | 'agreement-trade-teammates' | 'unders-only-150' | 'price-edge-150' | 'opus-price-model-150';

export interface LabStrategy {
  readonly id: LabStrategyId;
  readonly n: number;
  readonly name: string;
  readonly rule: string;
  readonly tests: string;
  /** Shrinkage weight on the model; null = no market shrinkage (M2 v2.1.0). */
  readonly weight: number | null;
  readonly conservativeGate: boolean;
  /** 'consensus': the other bookmakers' median fair price decides (Lab amendment 2); 'consensus-model': the model shrunk towards it. */
  readonly probability: 'projection' | 'agreement' | 'consensus' | 'consensus-model' | 'opus' | 'consensus-sharp' | 'opus-consensus' | 'opus-agreement';
  readonly minShrunkEV: number | null;
  readonly side: 'under' | null;
  readonly ignoreInjuryHolds: boolean;
  readonly alternates: boolean;
  readonly lateMinutes: number | null;
  readonly morningWindow: boolean;
  /** Lab amendment 4: picks only from evaluations inside these Melbourne windows (minutes of the day). */
  readonly checkpointWindows?: readonly { readonly fromMinutes: number; readonly toMinutes: number }[];
  readonly dailyCap: number | null;
  readonly topNFrom: LabStrategyId | null;
  readonly topN: number | null;
  readonly control: boolean;
  readonly perSlate: number | null;
  readonly sizing: 'suggested-stake' | 'bounded-paper-allocation/1';
  readonly formerly: string | null;
  /** Amendment 2 strategies only (absent on the original fourteen, so their frozen hashes are unchanged). */
  readonly minConsensusEV?: number;
  readonly modelVeto?: number;
  /** Amendment 6 only: the Opus v2 challenger tab, the current strategy whose rule it repeats, and the engine it uses. */
  readonly group?: 'opus' | 'parlay';
  readonly mirrors?: LabStrategyId;
  readonly engine?: string;
  /** Amendment 7 only: at least this many other books in the consensus, and the best-price rule it uses. */
  readonly minConsensusBooks?: number;
  readonly bestPrice?: string;
  /** Amendment 8 only (Opus consensus rules): the consensus must give the side at least this probability, and the Opus
   * probability must be at least the consensus plus this margin (negative: Opus may sit this far below, a veto only). */
  readonly minConsensusProb?: number;
  readonly opusMargin?: number;
  /** Amendment 9 (parlay legs): the odds range that replaces the 1.75 core minimum. Amendment 19 (Agreement · Capped at
   *  2.00): maxOdds only, an upper limit on top of every gate, the 1.75 core minimum included. Amendment 21 (1.50+ copies):
   *  minOdds 1.50 in place of the 1.75 core minimum, every other gate kept. */
  readonly minOdds?: number;
  readonly maxOdds?: number;
  /** Amendment 18 only: the projection, rounded up to a whole number, must still be below the under line. */
  readonly clearUnderMargin?: 'rounded-up-below-line';
  /** Amendment 20 only: hold players whose team gained or lost a rotation player by trade within its last 3 games (lab-teammate-trade/1). */
  readonly teammateTradeHold?: true;
}

const base = {
  weight: SHRINKAGE_POLICY.weight, conservativeGate: true, probability: 'projection', minShrunkEV: null, side: null, ignoreInjuryHolds: false,
  alternates: false, lateMinutes: null, morningWindow: false, dailyCap: null, topNFrom: null, topN: null, control: false, perSlate: null,
  sizing: 'suggested-stake', formerly: null,
} as const;

export const LAB_STRATEGIES: readonly LabStrategy[] = Object.freeze([
  { ...base, id: 'legacy-a', n: 1, name: 'Legacy A', weight: null, morningWindow: true, sizing: 'bounded-paper-allocation/1', formerly: 'Shadow A policy 1',
    rule: 'M2 v2.1.0 rules (no market shrinkage). The first qualifying quote in the 09:00–11:00 Melbourne morning window. Sized by the original bounded paper allocation on its own balance.',
    tests: 'Whether the pre-shrinkage rules find value when picks are taken early in the day.' },
  { ...base, id: 'legacy-b', n: 2, name: 'Legacy B', weight: null, dailyCap: 10, sizing: 'bounded-paper-allocation/1', formerly: 'Shadow B policy 1',
    rule: 'M2 v2.1.0 rules (no market shrinkage). Up to 10 picks per Melbourne day, in time order. Sized by the original bounded paper allocation on its own balance.',
    tests: 'The pre-shrinkage rules at higher volume.' },
  { ...base, id: 'strict', n: 3, name: 'Strict',
    rule: 'Live M2 v2.2.2 exactly: the model edge is pulled 80% towards the bookmaker’s fair price (w = 0.2), the pessimistic-scenario check, injury holds, standard lines, odds of at least 1.75.',
    tests: 'The paused live strategy, kept as the baseline.' },
  { ...base, id: 'no-pessimistic', n: 4, name: 'No pessimistic check', conservativeGate: false, formerly: 'Shadow A policy 3 (v2.2.2-noCons)',
    rule: 'Strict without the pessimistic-scenario check (PROJECTION_CONSERVATIVE_EV). The shrunk central EV must still be above 0.',
    tests: 'Whether the pessimistic check removes good picks.' },
  { ...base, id: 'model-30', n: 5, name: 'Model 30%', weight: 0.3, formerly: 'Shadow B policy 3 (v2.2.2-w0.3)',
    rule: 'Strict with the model weighted 30% instead of 20% (w = 0.3). All gates kept.',
    tests: 'Whether trusting the model a little more helps.' },
  { ...base, id: 'volume', n: 6, name: 'Volume', weight: 0.5, conservativeGate: false,
    rule: 'Model weighted 50% (w = 0.5), no pessimistic check. All other gates kept.',
    tests: 'Whether there is value in many smaller edges.' },
  { ...base, id: 'best-3', n: 7, name: 'Best 3', weight: 0.5, conservativeGate: false, topNFrom: 'volume', topN: 3,
    rule: 'Volume’s candidates; at the slate’s cut-off (its earliest tip minus 15 minutes) keep the 3 with the largest shrunk EV, at the odds of their first qualifying quote.',
    tests: 'Whether ranking by size of edge picks the better ones.' },
  { ...base, id: 'big-edge', n: 8, name: 'Big edge', weight: 0.3, minShrunkEV: 0.05,
    rule: 'Model weighted 30% (w = 0.3), all gates, and a shrunk EV of at least 5%.',
    tests: 'Whether only large edges pay.' },
  { ...base, id: 'no-injury-holds', n: 9, name: 'No injury holds', conservativeGate: false, ignoreInjuryHolds: true,
    rule: 'No pessimistic check, and injury and context holds are ignored. Data freshness and identity checks are kept.',
    tests: 'Whether the injury holds cost value.' },
  { ...base, id: 'unders-only', n: 10, name: 'Unders only', conservativeGate: false, side: 'under',
    rule: 'No pessimistic check, under sides only.',
    tests: 'Whether unders are systematically better priced.' },
  { ...base, id: 'agreement', n: 11, name: 'Agreement', weight: 0.3, probability: 'agreement',
    rule: 'Both the projection model and the M1 model are above break-even on the same side; their average is used, weighted 30% (w = 0.3); all gates.',
    tests: 'Whether agreement between the two models is a useful filter.' },
  { ...base, id: 'late-price', n: 12, name: 'Late price', conservativeGate: false, lateMinutes: 45,
    rule: 'No pessimistic check, and only quotes in the last 45 minutes before tip count.',
    tests: 'Whether late prices, with more team news, are better.' },
  { ...base, id: 'alt-lines', n: 13, name: 'Alt lines', weight: 0.3, alternates: true,
    rule: 'Model 30% with alternate lines allowed. An alternate needs a fair price from the same book’s standard-line exponent or its 14-day median; otherwise it is ineligible.',
    tests: 'Whether alternate lines can be priced well enough to beat their margin.' },
  { ...base, id: 'coin-flip', n: 14, name: 'Coin flip (control)', weight: null, conservativeGate: false, control: true, perSlate: 5,
    rule: 'Control: up to 5 context-ready quotes per slate with a fair price and odds of at least 1.75, chosen and sided by a fixed hash of the slate and the game, player and prop. Flat units.',
    tests: 'What no skill looks like, for comparison.' },
  { ...base, id: 'price-edge', n: 15, name: 'Price edge', weight: null, conservativeGate: false, probability: 'consensus', minConsensusEV: 0.03, modelVeto: 0.05,
    rule: 'Bet when one bookmaker’s price beats the consensus of the other bookmakers: the median of their de-vigged two-sided prices at the same line (at least two other books, quoted within 15 minutes) gives an EV of at least 3% at this price. The model only vetoes: its median must be on the bet’s side and its probability no more than 5 points below the consensus. Injury holds, data checks, standard lines and odds of at least 1.75 are kept.',
    tests: 'Whether out-of-line prices at one bookmaker are profitable without relying on the model’s own forecast.' },
  { ...base, id: 'price-model', n: 16, name: 'Price + model', weight: 0.2, conservativeGate: false, probability: 'consensus-model', minConsensusEV: 0.01,
    rule: 'Replaces Volume. The model pulled 80% towards the other bookmakers’ consensus (w = 0.2) must still show EV above 0, and the price must beat that consensus by at least 1%. Injury holds, data checks, standard lines and odds of at least 1.75 are kept.',
    tests: 'Whether a price edge the model agrees with does better than either alone.' },
  { ...base, id: 'legacy-a-v2', n: 17, name: 'Legacy A v2', weight: null, sizing: 'bounded-paper-allocation/1', formerly: 'Legacy A (Shadow A policy 1)',
    checkpointWindows: [{ fromMinutes: 9 * 60, toMinutes: 9 * 60 + 20 }, { fromMinutes: 11 * 60, toMinutes: 11 * 60 + 20 }],
    rule: 'Replaces Legacy A. M2 v2.1.0 rules (no market shrinkage). Two full-slate checks a day, at 09:00 and 11:00 Melbourne: every game at least 10 minutes from tip is priced, and every qualifying quote evaluated from 09:00 to 09:20 or 11:00 to 11:20 is taken (one per game, player and prop). Sized by the original bounded paper allocation on its own balance.',
    tests: 'Whether the pre-shrinkage rules find value across the whole slate at two fixed morning checks.' },
  // Amendment 6 (owner request of 24 Dec 2026): the five best current strategies by flat units at the time, repeated on the
  // Opus v2 forecaster. Same rule, gates and sizing as the strategy each mirrors; only the model probability differs.
  { ...base, id: 'opus-no-injury-holds', n: 18, name: 'Opus · No injury holds', group: 'opus', mirrors: 'no-injury-holds', probability: 'opus', engine: OPUS_ENGINE_HASH, conservativeGate: false, ignoreInjuryHolds: true,
    rule: 'No injury holds (strategy 9) on the Opus v2 forecaster: no pessimistic check, injury and context holds ignored, data checks kept, model weighted 20% (w = 0.2), standard lines.',
    tests: 'Whether the v2 forecaster improves No injury holds.' },
  { ...base, id: 'opus-unders-only', n: 19, name: 'Opus · Unders only', group: 'opus', mirrors: 'unders-only', probability: 'opus', engine: OPUS_ENGINE_HASH, conservativeGate: false, side: 'under',
    rule: 'Unders only (strategy 10) on the Opus v2 forecaster: no pessimistic check, under sides only, model weighted 20% (w = 0.2), standard lines.',
    tests: 'Whether the v2 forecaster improves Unders only.' },
  { ...base, id: 'opus-legacy-a-v2', n: 20, name: 'Opus · Legacy A v2', group: 'opus', mirrors: 'legacy-a-v2', probability: 'opus', engine: OPUS_ENGINE_HASH, weight: null, sizing: 'bounded-paper-allocation/1',
    checkpointWindows: [{ fromMinutes: 9 * 60, toMinutes: 9 * 60 + 20 }, { fromMinutes: 11 * 60, toMinutes: 11 * 60 + 20 }],
    rule: 'Legacy A v2 (strategy 17) on the Opus v2 forecaster: M2 v2.1.0 rules (no market shrinkage), every qualifying quote evaluated in the 09:00 and 11:00 full-slate checks, bounded paper allocation on its own balance.',
    tests: 'Whether the v2 forecaster improves Legacy A v2 (successor of Legacy A, the third-best strategy).' },
  { ...base, id: 'opus-no-pessimistic', n: 21, name: 'Opus · No pessimistic check', group: 'opus', mirrors: 'no-pessimistic', probability: 'opus', engine: OPUS_ENGINE_HASH, conservativeGate: false,
    rule: 'No pessimistic check (strategy 4) on the Opus v2 forecaster: model weighted 20% (w = 0.2), shrunk EV above 0, all other gates, standard lines.',
    tests: 'Whether the v2 forecaster improves No pessimistic check.' },
  { ...base, id: 'opus-model-30', n: 22, name: 'Opus · Model 30%', group: 'opus', mirrors: 'model-30', probability: 'opus', engine: OPUS_ENGINE_HASH, weight: 0.3,
    rule: 'Model 30% (strategy 5) on the Opus v2 forecaster: model weighted 30% (w = 0.3), the pessimistic-scenario check and all gates, standard lines.',
    tests: 'Whether the v2 forecaster improves Model 30%.' },
  // Amendment 7 (owner request of 25 Dec 2026): a stricter price-led strategy that only takes the best price on offer.
  { ...base, id: 'sharp-consensus', n: 23, name: 'Sharp consensus', weight: null, conservativeGate: false, probability: 'consensus-sharp', minConsensusEV: 0.04, modelVeto: 0.05, minConsensusBooks: 3, bestPrice: LAB_PRICE_EVIDENCE_HASH,
    rule: 'Price edge made stricter: at least three other bookmakers in the consensus (their median de-vigged two-sided price at the same line, quoted within 15 minutes), an EV of at least 4% at this price, and this price must be the best any tracked bookmaker offers for the side and line at that moment. The model only vetoes (median on the bet’s side, probability no more than 5 points below the consensus). Injury holds, data checks, standard lines and odds of at least 1.75 are kept.',
    tests: 'Whether taking only the best price against a broad consensus is profitable, and beats the closing price.' },
  // Amendment 8 (owner request of 25 Dec 2026): two more Opus strategies built on the market consensus.
  { ...base, id: 'opus-price-model', n: 24, name: 'Opus · Price + model', group: 'opus', mirrors: 'price-model', probability: 'opus-consensus', engine: OPUS_ENGINE_HASH, weight: 0.2, conservativeGate: false, minConsensusEV: 0.01,
    rule: 'Price + model (strategy 16) on the Opus v2 forecaster: the Opus probability pulled 80% towards the other bookmakers’ consensus (w = 0.2) must still show EV above 0, and the price must beat that consensus by at least 1%. Injury holds, data checks, standard lines and odds of at least 1.75 are kept.',
    tests: 'Whether the v2 forecaster improves Price + model, the only strategy at or above the closing price so far.' },
  { ...base, id: 'opus-steady', n: 25, name: 'Opus · Steady winner', group: 'opus', probability: 'opus-consensus', engine: OPUS_ENGINE_HASH, weight: null, conservativeGate: false, minConsensusEV: 0, minConsensusBooks: 3, minConsensusProb: 0.53, opusMargin: -0.05, bestPrice: LAB_PRICE_EVIDENCE_HASH,
    rule: 'Built to win often: only sides the market itself makes the likelier result (the consensus of at least three other books gives at least 53%), at a price no worse than that consensus (EV ≥ 0) and the best on offer, where the Opus forecaster does not disagree (its probability no more than 5 points below the consensus, its median on the bet’s side). Injury holds, data checks, standard lines and odds of at least 1.75 are kept.',
    tests: 'Whether picking only likely winners that both the market and the v2 forecaster back gives a high hit rate with steady profit.' },
  // Amendment 9 (owner request of 25 Dec 2026): the leg pool for the Steady parlays, on the Parlays tab, outside both Holm families.
  { ...base, id: 'steady-leg', n: 26, name: 'Steady parlay legs', group: 'parlay', probability: 'opus-consensus', engine: OPUS_ENGINE_HASH, weight: null, conservativeGate: false, minConsensusEV: 0, minConsensusBooks: 3, opusMargin: -0.05, minOdds: 1.5, maxOdds: 2.2, bestPrice: LAB_PRICE_EVIDENCE_HASH,
    rule: 'Legs for the Steady parlays: odds between 1.50 and 2.20 (instead of the usual 1.75 minimum), a price no worse than the consensus of at least three other books (EV ≥ 0) and the best on offer, where the Opus forecaster does not disagree (no more than 5 points below the consensus, its median on the bet’s side). Injury holds, data checks and standard lines are kept. Shown here as singles too.',
    tests: 'Whether market-backed favourites priced at fair or better, combined into multis across games, give frequent wins and steady profit.' },
  // Amendment 11 (owner request of 27 Dec 2026): Agreement (strategy 11) on the Opus v2 forecaster, for the capped $500-a-day test.
  { ...base, id: 'opus-agreement', n: 27, name: 'Opus · Agreement', group: 'opus', mirrors: 'agreement', probability: 'opus-agreement', engine: OPUS_ENGINE_HASH, weight: 0.3,
    rule: 'Agreement (strategy 11) on the Opus v2 forecaster: both the Opus model and the M1 model are above break-even on the same side; their average is used, weighted 30% (w = 0.3); all gates, standard lines.',
    tests: 'Whether the v2 forecaster improves Agreement.' },
  // Amendment 18 (owner request of 1 Jan 2027): Agreement, unders only, with a clear margin between the projection and the line.
  { ...base, id: 'agreement-clear-unders', n: 28, name: 'Agreement · Clear unders', weight: 0.3, probability: 'agreement', side: 'under', clearUnderMargin: 'rounded-up-below-line',
    rule: 'Agreement (strategy 11), under sides only, and the projection rounded up to a whole number must still be below the line: an under 2.5 needs a projection of 2.0 or less, an under 9.5 one of 9.0 or less. Both models above break-even on the same side, their average weighted 30% (w = 0.3), all gates, standard lines.',
    tests: 'Whether Agreement unders with a clear margin below the line are profitable and beat the closing price.' },
  // Amendment 19 (owner decision of 2 Jan 2027): Agreement with an upper price limit of 2.00, also applied to its live alerts.
  { ...base, id: 'agreement-capped', n: 29, name: 'Agreement · Capped at 2.00', weight: 0.3, probability: 'agreement', maxOdds: 2.0,
    rule: 'Agreement (strategy 11) at odds of 2.00 or less: both models above break-even on the same side, their average weighted 30% (w = 0.3), all gates (the 1.75 minimum price included), standard lines, and the best price no higher than 2.00.',
    tests: 'Whether capping Agreement at 2.00 improves its profit and closing-line value.' },
  // Amendment 20 (owner decision of 2 Jan 2027): Agreement, also holding the teammates of a recent trade, on both teams.
  { ...base, id: 'agreement-trade-teammates', n: 30, name: 'Agreement · Trade teammates held', weight: 0.3, probability: 'agreement', teammateTradeHold: true,
    rule: 'Agreement (strategy 11), also holding every player whose team gained or lost a rotation player (15+ minutes over his last 10 games) by trade within the team’s last 3 games, on both the team he joined and the team he left. Both models above break-even on the same side, their average weighted 30% (w = 0.3), all gates, standard lines.',
    tests: 'Whether holding the teammates of a recent trade improves Agreement’s profit and closing-line value.' },
  // Amendment 21 (owner decision of 2 Jan 2027): the three best strategies by flat units, with a 1.50 price floor in place of
  // the 1.75 minimum and the Lab's variable stake ($10–$150 by EV). Every other rule is the original's.
  { ...base, id: 'unders-only-150', n: 31, name: 'Unders only · 1.50+', conservativeGate: false, side: 'under', minOdds: 1.5,
    rule: 'Unders only (strategy 10) at odds of 1.50 or more instead of 1.75: no pessimistic check, under sides only, every other gate kept.',
    tests: 'Whether prices between 1.50 and 1.75 add value to Unders only under the variable stake.' },
  { ...base, id: 'price-edge-150', n: 32, name: 'Price edge · 1.50+', weight: null, conservativeGate: false, probability: 'consensus', minConsensusEV: 0.03, modelVeto: 0.05, minOdds: 1.5,
    rule: 'Price edge (strategy 15) at odds of 1.50 or more instead of 1.75: a price at least 3% better than the consensus of the other bookmakers, the model only vetoing, every other gate kept.',
    tests: 'Whether prices between 1.50 and 1.75 add value to Price edge under the variable stake.' },
  { ...base, id: 'opus-price-model-150', n: 33, name: 'Opus · Price + model · 1.50+', group: 'opus', probability: 'opus-consensus', engine: OPUS_ENGINE_HASH, weight: 0.2, conservativeGate: false, minConsensusEV: 0.01, minOdds: 1.5,
    rule: 'Opus · Price + model (strategy 24) at odds of 1.50 or more instead of 1.75: the Opus probability pulled 80% towards the consensus must show EV above 0 and the price must beat the consensus by at least 1%, every other gate kept.',
    tests: 'Whether prices between 1.50 and 1.75 add value to Opus · Price + model under the variable stake.' },
] satisfies LabStrategy[]);

/** Strategies retired from new picks (Lab amendment 2, owner decision of 22 Dec 2026). Their records stay; their rules and hashes are unchanged. */
export const LAB_RETIRED: Readonly<Partial<Record<LabStrategyId, { at: string; reason: string }>>> = Object.freeze({
  volume: { at: '2026-12-22', reason: 'Replaced by Price + model: −20.3 units over 111 graded picks in the retrospective replay, the only strategy whose whole interval was below zero.' },
  'best-3': { at: '2026-12-22', reason: 'Selected from Volume’s candidates, which are no longer produced.' },
  'legacy-a': { at: '2026-12-24', reason: 'Replaced by Legacy A v2 (owner decision, Lab amendment 4): full-slate checks at 09:00 and 11:00 instead of the first qualifying quote between 09:00 and 11:00, which only ever reached the earliest games.' },
});
export const labRetired = (id: LabStrategyId) => LAB_RETIRED[id] ?? null;

export const LAB_IDS = LAB_STRATEGIES.map(s => s.id);
export const labStrategy = (id: string) => LAB_STRATEGIES.find(s => s.id === id) ?? null;
/** Strategies whose qualification is decided per evaluation (Best 3 is selected from Volume's picks at read time). */
export const PER_EVALUATION_IDS = LAB_STRATEGIES.filter(s => !s.topNFrom && !LAB_RETIRED[s.id]).map(s => s.id);
/** The thirteen non-control strategies of the Holm family. */
export const HOLM_FAMILY = LAB_STRATEGIES.filter(s => !s.control && !LAB_RETIRED[s.id] && !s.group).map(s => s.id);
/** Amendment 6: the Opus v2 challengers form their own Holm family, so they neither dilute nor borrow from the current one. */
export const OPUS_HOLM_FAMILY = LAB_STRATEGIES.filter(s => s.group === 'opus' && !LAB_RETIRED[s.id]).map(s => s.id);
export const OPUS_START = '2026-12-25T00:00:00.000Z';

export const LAB_COMMON = Object.freeze({
  version: LAB_VERSION,
  ownerDecision: '2026-12-21',
  paperOnly: true,
  executed: false,
  population: 'every standard-line quote the markets service evaluates under M2 (alternates only for Alt lines), from the evaluation’s own intermediates: raw model probability, same-book fair price, the 64 rate-posterior scenario draws, the M1 probability, holds, odds and side; no extra forecast or history work',
  family: 'game, player, prop: at most one pick per strategy, the first qualifying pre-tip evaluation unless the rule says otherwise',
  slate: 'Melbourne date of the game start',
  grading: 'official final box score (flat units: won = odds − 1, lost = −1, push and void = 0); CLV = issued odds ÷ the same book’s last pre-tip price − 1',
  startingBalanceAUD: LAB_STARTING_BALANCE_AUD,
  suggestedStake: { policy: STAKE_POLICY.version, policyHash: STAKE_POLICY_HASH, input: 'the strategy’s own conservative EV (shrunk at its weight; unshrunk for M2 v2.1.0 rules), floored at 0', fixtureCapAUD: STAKE_POLICY.fixtureCapAUD },
  legacyAllocation: { policy: SHADOW_ALLOCATION.version, policyHash: SHADOW_ALLOCATION_HASH, input: 'unshrunk conservative EV on the strategy’s own paper balance' },
  minimumOdds: 1.75,
  /** Bound by version (a test checks it against ALTERNATE_POLICY.version); importing the hash here would be circular. */
  alternatePolicy: 'alternate-paper-odds-aware/6',
  shrinkagePolicyHash: SHRINKAGE_POLICY_HASH,
  storage: 'one row per strategy and family when the strategy passes (strategy, evaluation id, times, odds, side, shrunk EV, conservative EV, claimed probability), plus one gate-count aggregate per strategy per slate',
  fittedToOutcomes: false,
  automaticPromotion: false,
});
export const LAB_COMMON_HASH = hash(LAB_COMMON);

/** One frozen policy hash per strategy: its own rule plus the shared definitions it depends on. */
export const LAB_POLICY_HASHES = Object.freeze(Object.fromEntries(LAB_STRATEGIES.map(s => [s.id, hash({ strategy: s, common: LAB_COMMON })])) as Record<LabStrategyId, string>);
export const LAB_POLICY = Object.freeze({ common: LAB_COMMON, strategies: LAB_STRATEGIES, hashes: LAB_POLICY_HASHES });
export const LAB_POLICY_HASH = hash(LAB_POLICY);
/** Amendment 5 (24 Dec 2026): a player's evaluation is held from every strategy (gate LAB_PREVIOUS_GAME_NOT_LOADED) while
 * his team's most recent finished game has no box score. A shared data gate, versioned on its own so the strategy hashes
 * are unchanged; see src/research/reliability/stale-history.ts. */
export const LAB_HISTORY_GATE = Object.freeze({ ...STALE_HISTORY, gate: 'LAB_PREVIOUS_GAME_NOT_LOADED', appliesTo: 'every strategy, including those that ignore injury holds', effectiveFrom: 'deployment of Amendment 5' });
export const LAB_HISTORY_GATE_HASH = hash(LAB_HISTORY_GATE);

/** Pre-registration (sha256 of the document's bytes) and the code that computes the rules and the review, pinned by content
 * (sha256 over the files in this order). A change to either needs a recorded amendment before the next look. */
export const LAB_PREREGISTRATION_PATH = 'docs/forecasting-review/preregistrations/strategy-lab.md';
export const LAB_PREREGISTRATION_HASH = '0647611cada1c8b89feb61dc611b9c3cf77a74d5f980f4ce010781671c45c515';
export const LAB_ANALYSIS_CODE = ['src/strategy-lab/verdicts.ts', 'src/strategy-lab/review.ts'] as const;
export const LAB_ANALYSIS_CODE_HASH = '9a6aeeec306de49d88a6ea5dffaef2317b79dc1c65a6f70afe5ba5a30271ad27';
