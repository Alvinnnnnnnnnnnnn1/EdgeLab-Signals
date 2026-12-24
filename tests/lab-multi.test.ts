import test from 'node:test'; import assert from 'node:assert/strict';
import { labMulti, chooseMulti, gradeMulti, multiStake, legPool, MULTI_POLICY, type LegInput } from '../src/strategy-lab/multi';

// TEST-ONLY synthetic legs.
let n = 0;
const leg = (o: Partial<LegInput>): LegInput => ({ id: 'TEST-' + (++n), strategy: 'legacy-a', at: '2026-12-25T22:00:00.000Z', slate: '2026-12-26', fixture: 'G1', startsAt: '2026-12-26T01:00:00.000Z', odds: 1.9, claimed: 0.58, shrunkEV: 0.05, result: null, settledAt: null, player: 'P' + n, prop: 'points', line: 20.5, side: 'over', bookmaker: 'sportsbet', ...o });

test('multi: three games at one book, best leg per game, chosen at the first moment possible', () => {
  const pool = [leg({ fixture: 'G1', shrunkEV: 0.02 }), leg({ fixture: 'G1', shrunkEV: 0.09 }), leg({ fixture: 'G2' }), leg({ fixture: 'G3', at: '2026-12-25T23:00:00.000Z' }), leg({ fixture: 'G4', at: '2026-12-25T23:30:00.000Z', shrunkEV: 0.5 })];
  const c = chooseMulti(pool); assert.ok(!('reason' in c));
  assert.equal(c.placedAt, '2026-12-25T23:00:00.000Z', 'no waiting for the later G4 leg');
  assert.deepEqual(c.legs.map(l => l.fixture).sort(), ['G1', 'G2', 'G3']); assert.equal(c.legs.find(l => l.fixture === 'G1')!.shrunkEV, 0.09);
});

test('multi: different bookmakers, started games and too few games give no multi', () => {
  assert.match((chooseMulti([leg({ fixture: 'G1' }), leg({ fixture: 'G2', bookmaker: 'neds' }), leg({ fixture: 'G3' })]) as any).reason, /three different games/);
  assert.match((chooseMulti([leg({ fixture: 'G1' }), leg({ fixture: 'G2' })]) as any).reason, /only 2 games/);
  // G3's game starts 2 minutes after its leg was taken: inside the 5-minute buffer.
  assert.ok('reason' in chooseMulti([leg({ fixture: 'G1' }), leg({ fixture: 'G2' }), leg({ fixture: 'G3', at: '2026-12-26T00:58:00.000Z' })]));
});

test('multi grading: any loss loses, pending waits, Sportsbet void legs recalculate, other books stay unverified', () => {
  const w = (o = 1.9) => leg({ result: 'won', odds: o, settledAt: '2026-12-26T04:00:00.000Z' });
  assert.equal(gradeMulti([w(), leg({ result: 'lost', settledAt: '2026-12-26T03:00:00.000Z' }), leg({})], 'sportsbet').result, 'lost');
  assert.equal(gradeMulti([w(), w(), leg({})], 'sportsbet').result, 'pending');
  assert.deepEqual(gradeMulti([w(2), w(1.5), leg({ result: 'void', settledAt: '2026-12-26T04:00:00.000Z' })], 'sportsbet'), { result: 'won', settledOdds: 3, settledAt: '2026-12-26T04:00:00.000Z' });
  assert.equal(gradeMulti([w(), w(), leg({ result: 'push' })], 'neds').result, 'unverified');
  assert.equal(gradeMulti([leg({ result: 'void' }), leg({ result: 'void' }), leg({ result: 'push' })], 'sportsbet').result, 'void');
});

test('multi stake: quarter Kelly capped at 1% of balance, $10–$50, none without an edge', () => {
  assert.equal(multiStake(5000, 0.25, 6.86), 50); assert.equal(multiStake(5000, 0.15, 6.86), 10);
  assert.equal(multiStake(5000, 0.17, 6.86), 35); assert.equal(multiStake(5000, 0.1, 6.86), null); assert.equal(multiStake(5000, null, 6.86), null);
});

test('labMulti: one per slate from the first slate, P/L per day, running balance and the singles comparison', () => {
  const won = { result: 'won' as const, settledAt: '2026-12-26T05:00:00.000Z' };
  const picks = [
    leg({ fixture: 'G1', ...won, odds: 2, player: 'Dup' }), leg({ fixture: 'G2', ...won, odds: 2, strategy: 'legacy-b' }), leg({ fixture: 'G3', ...won, odds: 2 }),
    leg({ fixture: 'G1', strategy: 'legacy-b', player: 'Dup', at: '2026-12-25T22:30:00.000Z' }),
    leg({ slate: '2026-12-24', fixture: 'X1' }), leg({ slate: '2026-12-24', fixture: 'X2' }), leg({ slate: '2026-12-24', fixture: 'X3' }),
    leg({ strategy: 'agreement', fixture: 'G9' }),
  ];
  assert.equal(legPool(picks).length, picks.length - 1, 'same game, player and prop from A and B is one leg');
  const m = labMulti(picks, ['2026-12-24', '2026-12-25', '2026-12-26']);
  assert.deepEqual(m.days.map(d => d.slate), ['2026-12-26', '2026-12-25'], 'nothing before the first slate; empty slates listed');
  const d = m.days[0].multi!; assert.equal(d.odds, 8); assert.equal(d.result, 'won'); assert.equal(d.stakeAUD, 50); assert.equal(d.profitAUD, 350); assert.equal(d.balanceAfterAUD, 5350);
  assert.equal(d.singles.units, 3); assert.equal(m.days[1].reason, 'No Legacy A or B legs');
  assert.equal(m.summary.won, 1); assert.equal(m.summary.balanceAUD, 5350); assert.equal(m.summary.singles.profitAUD, 50);
  assert.equal(MULTI_POLICY.firstSlate, '2026-12-25');
});
test('multi rules are recorded in the pre-registration', async () => {
  const { readFileSync } = await import('node:fs'); const { MULTI_POLICY_HASH } = await import('../src/strategy-lab/multi');
  assert.ok(readFileSync('docs/forecasting-review/preregistrations/strategy-lab.md', 'utf8').includes(MULTI_POLICY_HASH));
});
