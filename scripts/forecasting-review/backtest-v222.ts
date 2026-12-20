// M2 v2.2.2 retrospective checks (read-only, private extract only; aggregates only).
//
// 1. Multi-book consensus anchor (owner item 1c). Pre-declared before running:
//    - Coverage condition: among v2.2.x standard-line picks (same-book anchor), the share with at
//      least two permitted books quoting the same fixture, player, prop and line two-sided within
//      15 minutes at or before the pick's quote. "Most" means more than half.
//    - Anchor: the median over books (latest quote per book in that window) of each book's
//      power de-vigged probability, replacing the same-book reference. w = 0.2 is unchanged.
//    - Decision set: standard lines, one pick per family (as production issues). Adopt only if
//      |claimed - realised| is smaller AND units per pick is not lower than the same-book anchor.
// 2. Stake rule (owner items 1a, 1b, 1e) on the v2.2.x standard picks, all and one per family:
//    stake ROI vs flat ROI with date-clustered intervals, stake buckets, how often the $150
//    fixture cap binds, and the largest drawdown. Nothing is tuned.
//
// Input: .local/forecasting-review/projection.jsonl.gz. Output: .local/forecasting-review/backtest-v222.json.
import { writeFileSync } from 'node:fs';
import { load, standardExponents, v220, base, triple, units, perFamily, median, type Row, type Pick } from './backtest-v220';
import { powerExponent, powerFair, shrinkProbabilities } from '../../src/alternate-policy/shrinkage';
import { unitReturn } from '../../src/alternate-policy/returns';
import { suggestedStake, applyFixtureCap, STAKE_POLICY } from '../../src/alternate-policy/stake-policy';
import { stakeVsFlat, drawdowns, stakeBucket, type StakedResult } from '../../src/alternate-policy/stake-review';
import { V16_BOOKMAKERS } from '../../src/v16/bookmakers';

const DIR = '.local/forecasting-review', WINDOW = 15 * 60000, ms = (s: string) => Date.parse(s);
const PERMITTED = new Set<string>(V16_BOOKMAKERS as readonly string[]);
interface P extends Pick { cons: number }

function consensusIndex(rows: readonly Row[]) {
  const by = new Map<string, { book: string; t: number; fairOver: number }[]>();
  for (const r of rows) {
    if (r.market !== 'standard' || !(r.oppOdds! > 1) || !(r.odds > 1) || !PERMITTED.has(r.book)) continue;
    const over = r.side === 'over' ? r.odds : r.oppOdds!, under = r.side === 'over' ? r.oppOdds! : r.odds;
    const key = [r.fx, r.pl, r.prop, r.line].join('|');
    (by.get(key) ?? by.set(key, []).get(key)!).push({ book: r.book, t: ms(r.retrievedAt), fairOver: powerFair(over, powerExponent(over, under)) });
  }
  for (const l of by.values()) l.sort((a, b) => a.t - b.t);
  return (r: Row) => {
    const t = ms(r.retrievedAt), latest = new Map<string, number>();
    for (const e of by.get([r.fx, r.pl, r.prop, r.line].join('|')) ?? []) if (e.t <= t && t - e.t <= WINDOW) latest.set(e.book, e.fairOver);
    const books = latest.size; if (!books) return { books, fair: null };
    const m = median([...latest.values()]); return { books, fair: r.side === 'over' ? m : 1 - m };
  };
}

function qualifyWith(r: Row, fair: number): P | null {
  if (!base(r) || !(r.projEV > 0)) return null;
  const p = shrinkProbabilities(triple(r.projWin, r.projPush), fair), ev = unitReturn(r.odds, p).expected;
  const scen = r.drawWin!.map((w, i) => unitReturn(r.odds, shrinkProbabilities(triple(w, r.drawPush?.[i] ?? 0), fair)).expected).sort((a, b) => a - b);
  const cons = scen[Math.floor((scen.length - 1) * .25)];
  return ev > 0 && cons > 0 ? { r, claimed: p.win / (1 - p.push), ev, cons } : null;
}

function calibration(picks: readonly P[]) {
  const decided = picks.filter(p => p.r.result === 'won' || p.r.result === 'lost'), claimed = decided.reduce((n, p) => n + p.claimed, 0) / decided.length, realised = decided.filter(p => p.r.result === 'won').length / decided.length;
  const total = picks.reduce((n, p) => n + units(p.r), 0);
  return { picks: picks.length, decided: decided.length, claimed, realised, gapPoints: (claimed - realised) * 100, units: total, unitsPerPick: total / picks.length, unitsPerPickCI95: stakeVsFlat(picks.map(p => ({ date: p.r.d, at: p.r.retrievedAt, units: units(p.r), stakeAUD: null, decided: true }))).flatCI95 };
}

/** Applies the stake rule and the fixture cap in time order (best EV first within one snapshot). */
function staked(picks: readonly P[]) {
  const used = new Map<string, number>(), out: (StakedResult & { capped: string | null; uncapped: number })[] = [];
  for (const p of [...picks].sort((a, b) => ms(a.r.retrievedAt) - ms(b.r.retrievedAt) || b.ev - a.ev)) {
    const s = suggestedStake(p.cons, p.r.odds), cap = applyFixtureCap(s.stakeAUD, used.get(p.r.fx) ?? 0);
    if (cap.stakeAUD !== null) used.set(p.r.fx, (used.get(p.r.fx) ?? 0) + cap.stakeAUD);
    out.push({ date: p.r.d, at: p.r.retrievedAt, units: units(p.r), stakeAUD: cap.stakeAUD, decided: p.r.result === 'won' || p.r.result === 'lost' || p.r.result === 'push', capped: cap.reason, uncapped: s.stakeAUD });
  }
  const buckets: Record<string, number> = { '$10': 0, '$15-40': 0, '$45-95': 0, '$100': 0, none: 0 };
  for (const x of out) buckets[stakeBucket(x.stakeAUD)]++;
  const uncappedBuckets: Record<string, number> = { '$10': 0, '$15-40': 0, '$45-95': 0, '$100': 0 };
  for (const x of out) uncappedBuckets[stakeBucket(x.uncapped)]++;
  return { picks: out.length, ...stakeVsFlat(out), stakeBuckets: buckets, uncappedStakeBuckets: uncappedBuckets, capReduced: out.filter(x => x.capped === 'FIXTURE_CAP_REDUCED').length, capExhausted: out.filter(x => x.capped === 'FIXTURE_CAP_EXHAUSTED').length, capBindsShare: out.filter(x => x.capped).length / out.length, meanStakeAUD: out.filter(x => x.stakeAUD !== null).reduce((n, x) => n + x.stakeAUD!, 0) / Math.max(1, out.filter(x => x.stakeAUD !== null).length), maxDrawdown: drawdowns(out) };
}

async function main() {
  const rows = (await load()).filter(r => r.result !== null && r.result !== 'void'), ex = standardExponents(rows), consensus = consensusIndex(rows);
  const same: P[] = [], cons: P[] = [];
  let covered = 0, coverageN = 0; const bookCounts: Record<string, number> = {};
  for (const r of rows) {
    if (r.market !== 'standard') continue;
    const v = v220(r, ex), c = consensus(r);
    if (v?.qualifies) { same.push({ r, claimed: v.p!.win / (1 - v.p!.push), ev: v.ev!, cons: v.cons! }); coverageN++; if (c.books >= 2) covered++; bookCounts[String(Math.min(c.books, 5))] = (bookCounts[String(Math.min(c.books, 5))] ?? 0) + 1; }
    if (c.fair !== null) { const q = qualifyWith(r, c.fair); if (q) cons.push(q); }
  }
  const coverageShare = covered / coverageN, conditionMet = coverageShare > 0.5;
  const sameFam = perFamily(same) as P[], consFam = perFamily(cons) as P[];
  const sameCal = calibration(sameFam), consCal = calibration(consFam);
  const adopt = conditionMet && Math.abs(consCal.gapPoints) < Math.abs(sameCal.gapPoints) && consCal.unitsPerPick >= sameCal.unitsPerPick;
  const chosen = adopt ? cons : same, chosenFam = adopt ? consFam : sameFam;
  const out = {
    generatedAt: new Date().toISOString(), scope: 'Retrospective recomputed projection-first forecasts on stored quotes (22 Nov - 17 Dec); decided outcomes only; standard lines (v2.2.1+). Not prospective evidence.',
    stakePolicy: STAKE_POLICY,
    consensus: {
      coverage: { picks: coverageN, withTwoOrMoreBooks: covered, share: coverageShare, booksDistribution: bookCounts, conditionMet },
      decisionSet: 'standard lines, one pick per family',
      sameBook: { perFamily: sameCal, all: calibration(same) }, consensus: { perFamily: consCal, all: calibration(cons) },
      adopted: adopt, reason: !conditionMet ? 'COVERAGE_CONDITION_NOT_MET' : adopt ? 'CALIBRATION_IMPROVED_UNITS_NOT_LOWER' : Math.abs(consCal.gapPoints) >= Math.abs(sameCal.gapPoints) ? 'CALIBRATION_NOT_IMPROVED' : 'UNITS_PER_PICK_LOWER',
    },
    anchorUsedForStakeBacktest: adopt ? 'consensus' : 'same-book',
    stake: { all: staked(chosen), perFamily: staked(chosenFam) },
  };
  writeFileSync(`${DIR}/backtest-v222.json`, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, (k, v) => k === 'stakePolicy' ? undefined : typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v, 1));
}
if (process.argv[1]?.endsWith('backtest-v222.ts')) main();
