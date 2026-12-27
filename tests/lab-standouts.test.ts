import assert from 'node:assert/strict';
import test from 'node:test';
import { LAB_STANDOUTS, LAB_STANDOUTS_HASH, standouts, standoutScore } from '../src/strategy-lab/standouts';

const row = (id: string, won: number, lost: number, flatUnits: number, picksPerSlate: number, extra: Record<string, unknown> = {}) =>
  ({ id, name: id, group: 'current', control: false, retired: null, flatUnits, record: { won, lost }, picksPerSlate, stakeProfitAUD: flatUnits * 10, ...extra });

test('standouts: top three by shrunk profit per bet times capped volume; controls, retired, parlays, small and losing samples excluded', () => {
  const rows = [
    row('steady', 30, 18, 9.95, 8.7), row('volume', 168, 138, 14.22, 61.7), row('unders', 22, 12, 8.49, 6),
    row('thin', 10, 3, 6, 9), row('loser', 40, 45, -3, 9), row('coin', 30, 20, 20, 9, { control: true }),
    row('old', 30, 20, 20, 9, { retired: { at: '2026-12-24' } }), row('legs', 30, 20, 20, 9, { group: 'parlay' }), row('small', 20, 15, 1, 5),
  ];
  const top = standouts(rows);
  assert.deepEqual(top.map(s => [s.rank, s.id]), [[1, 'steady'], [2, 'unders'], [3, 'volume']]);
  assert.ok(Math.abs(standoutScore(rows[1]) - 14.22 / 356 * 15) < 1e-12, 'volume counts at most 15 bets a day');
  assert.equal(LAB_STANDOUTS.top, 3); assert.equal(LAB_STANDOUTS.paperOnly, true); assert.match(LAB_STANDOUTS_HASH, /^[0-9a-f]{64}$/);
});
