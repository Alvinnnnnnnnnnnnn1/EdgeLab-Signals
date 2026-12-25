import test from 'node:test'; import assert from 'node:assert/strict';
import { labSteadyMulti, chooseSteady, steadyLockAt, STEADY_MULTI_POLICY, STEADY4_MULTI_POLICY, type LegInput } from '../src/strategy-lab/multi';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { HOLM_FAMILY, OPUS_HOLM_FAMILY, LAB_STRATEGIES } from '../src/strategy-lab/policy';

// TEST-ONLY synthetic legs on the 27 Dec 2026 slate (09:20 Melbourne = 22:20Z on 26 Dec).
const leg = (i: number, o: Partial<LegInput> = {}): LegInput => ({ id: 'TEST-L' + i, strategy: 'steady-leg', at: '2026-12-26T08:05:00.000Z', slate: '2026-12-27', fixture: 'TEST-G' + i, startsAt: '2026-12-27T00:00:00.000Z', odds: 1.7, claimed: 0.6, shrunkEV: 0.02, result: null, settledAt: null, player: 'TEST-P' + i, prop: 'points', line: 10.5, side: 'under', bookmaker: 'sportsbet', ...o });

test('Steady parlay locks at 09:20 Melbourne on the slate date; nothing forms before', () => {
  assert.equal(steadyLockAt('2026-12-27T00:00:00.000Z', STEADY_MULTI_POLICY), '2026-12-26T22:20:00.000Z');
  const legs = [1, 2, 3].map(i => leg(i));
  const before = labSteadyMulti(legs, [], STEADY_MULTI_POLICY, '2026-12-26T22:00:00.000Z');
  assert.equal(before.summary.multis, 0); assert.match(before.days[0].reason!, /Locks in at 09:20/);
  const after = labSteadyMulti(legs, [], STEADY_MULTI_POLICY, '2026-12-26T23:00:00.000Z');
  assert.equal(after.summary.multis, 1); assert.equal(after.days[0].multi!.odds, 4.91); assert.equal(after.days[0].multi!.placedAt, '2026-12-26T22:20:00.000Z');
});

test('Steady parlay: highest consensus chance per game, up to three per slate in separate games, legs taken by the lock and tipping 5+ minutes later', () => {
  const legs = [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => leg(i, { claimed: 0.5 + i / 100 })), leg(10, { fixture: 'TEST-G9', player: 'TEST-X', claimed: 0.9 }), leg(11, { at: '2026-12-26T22:30:00.000Z', claimed: 0.95 }), leg(12, { startsAt: '2026-12-26T22:22:00.000Z', claimed: 0.95 })];
  const out = chooseSteady(legs, '2026-12-26T22:20:00.000Z', STEADY_MULTI_POLICY);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0].legs.map(l => l.id), ['TEST-L10', 'TEST-L8', 'TEST-L7'], 'best leg in game 9 is the 0.9 one; late and near-tip legs excluded');
  assert.equal(new Set(out.flatMap(o => o.legs.map(l => l.fixture))).size, 9, 'no game shared');
  assert.equal(chooseSteady(legs, '2026-12-26T22:20:00.000Z', STEADY4_MULTI_POLICY).length, 2, 'nine games: two 4-leg parlays');
});

test('Steady parlay: one bookmaker per parlay; stake ¼ Kelly on the consensus chances; settles from the legs', () => {
  const legs = [leg(1, { bookmaker: 'neds' }), leg(2), leg(3), leg(4, { bookmaker: 'neds' })];
  assert.equal(chooseSteady(legs, '2026-12-26T22:20:00.000Z', STEADY_MULTI_POLICY).length, 0, 'two books with two games each');
  const won = [1, 2, 3].map(i => leg(i, { result: 'won', settledAt: '2026-12-27T03:00:00.000Z' }));
  const m = labSteadyMulti(won, [], STEADY_MULTI_POLICY, '2026-12-27T05:00:00.000Z');
  // 0.216 × 4.913 − 1 = 0.061; ÷ 3.913 = 0.0156; ¼ = 0.0039 × 5000 = $19.
  assert.equal(m.days[0].multi!.stakeAUD, 19); assert.equal(m.summary.won, 1); assert.equal(m.summary.balanceAUD, 5000 + Math.round(19 * 3.91 * 100) / 100);
  const none = labSteadyMulti([1, 2, 3].map(i => leg(i, { claimed: 0.5 })), [], STEADY_MULTI_POLICY, '2026-12-27T05:00:00.000Z');
  assert.equal(none.days[0].reason, 'No edge on the combined price');
});

const pr = (win: number): P => ({ win, push: 0, loss: 1 - win });
const gates = ['CORE_MINIMUM_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: !['PROJECTION_ACHIEVABLE_THRESHOLD', 'CORE_MINIMUM_PRICE'].includes(code) }));
const opus = (win: number, achievable = true) => ({ raw: pr(win), scenarios: Array(32).fill(pr(win)), achievable });
const inputs = (x: Partial<LabInputs> = {}): LabInputs => ({ odds: 1.6, side: 'under', alternate: false, gates, raw: pr(0.6), rawScenarios: Array(64).fill(pr(0.6)), legacy: pr(0.6), applyWith: v => v, consensus: 0.64, consensusBooks: 3, bestOdds: 1.6, opus: opus(0.62), ...x });

test('Steady parlay legs: 1.50–2.20 replaces the 1.75 minimum; fair-or-better best price; Opus veto; claims the consensus', () => {
  const v = labVerdicts(inputs())['steady-leg']!; assert.equal(v.pass, true, JSON.stringify(v)); assert.equal(v.claimed, 0.64);
  assert.equal(labVerdicts(inputs({ odds: 1.45, bestOdds: 1.45, consensus: 0.7 }))['steady-leg']!.gate, 'LAB_ODDS_RANGE');
  assert.equal(labVerdicts(inputs({ odds: 2.3, bestOdds: 2.3, consensus: 0.45 }))['steady-leg']!.gate, 'LAB_ODDS_RANGE');
  assert.equal(labVerdicts(inputs({ consensus: 0.6 }))['steady-leg']!.gate, 'LAB_CONSENSUS_EDGE');
  assert.equal(labVerdicts(inputs({ opus: opus(0.55) }))['steady-leg']!.gate, 'LAB_OPUS_AGREES');
  assert.equal(labVerdicts(inputs({ bestOdds: 1.65 }))['steady-leg']!.gate, 'LAB_BEST_PRICE');
  assert.ok(!HOLM_FAMILY.includes('steady-leg') && !OPUS_HOLM_FAMILY.includes('steady-leg') && LAB_STRATEGIES.find(s => s.id === 'steady-leg')!.group === 'parlay');
});
