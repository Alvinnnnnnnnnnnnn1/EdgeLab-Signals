import test from 'node:test'; import assert from 'node:assert/strict';
import { labStakeAUD, labAssignStakes, LAB_STAKE_POLICY } from '../src/strategy-lab/stake';
test('Strategy Lab stake: $10–$150 per pick, each pick sized on its own, no game or day limit', () => {
  assert.equal(LAB_STAKE_POLICY.maximumAUD, 150); assert.equal(LAB_STAKE_POLICY.perGameCapAUD, null); assert.equal(LAB_STAKE_POLICY.perDayCapAUD, null);
  assert.equal(labStakeAUD(0, 1.9), 10); assert.equal(labStakeAUD(-0.2, 1.9), 10); assert.equal(labStakeAUD(0.08, 1.8), 50);
  assert.equal(labStakeAUD(0.24, 1.8), 150); assert.equal(labStakeAUD(0.9, 1.8), 150); assert.equal(labStakeAUD(null, 1.8), null); assert.equal(labStakeAUD(0.1, 1), null);
  const same = Array.from({ length: 8 }, (_, i) => ({ id: i, fixture: 'one-game', odds: 1.8, conservativeEV: 0.2 }));
  const out = labAssignStakes(same); assert.ok(out.every(p => p.stakeAUD === 125)); assert.equal(out.reduce((n, p) => n + p.stakeAUD!, 0), 1000);
});
