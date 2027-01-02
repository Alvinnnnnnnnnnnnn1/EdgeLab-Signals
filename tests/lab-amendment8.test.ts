import test from 'node:test'; import assert from 'node:assert/strict';
import { stakeVariants, earnedMultiplier, earnedStake, LAB_STAKE_VARIANTS, type VariantPick } from '../src/strategy-lab/stake-variants';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { OPUS_MULTI_POLICY } from '../src/strategy-lab/multi';
import { LAB_CHECKPOINTS } from '../src/au-intelligence/policy';
import { v16GrantSchema } from '../src/v16/authority';

// TEST-ONLY synthetic picks.
const pick = (i: number, result: 'won' | 'lost' | null, o: Partial<VariantPick> = {}): VariantPick => {
  const start = Date.parse('2026-12-01T01:00:00.000Z') + i * 864e5;
  return { id: 'TEST-' + i, at: new Date(start - 3600e3).toISOString(), slate: new Date(start).toISOString().slice(0, 10), startsAt: new Date(start).toISOString(), odds: 2, conservativeEV: 0.1, units: result === 'won' ? 1 : result === 'lost' ? -1 : null, result, settledAt: result ? new Date(start + 3 * 3600e3).toISOString() : null, stakeAUD: 20, marketCLV: 0.03, ...o };
};

test('stake variants: flat, current and earned each run from their own $5,000 in time order', () => {
  const picks = [pick(0, 'won'), pick(1, 'lost'), pick(2, 'won'), pick(3, null)];
  const v = stakeVariants(picks);
  assert.equal(v.flat.balanceAUD, 5010); assert.equal(v.flat.bets, 4); assert.equal(v.current.balanceAUD, 5020);
  // Earned before 30 picks of close evidence: 1×; ½ Kelly of f = 0.1 on $5,000 = $250, capped at 3% = $150.
  assert.equal(earnedStake(picks[0], { balance: 5000, peak: 5000, openOnSlate: 0 }, 1), 150);
  assert.equal(v.earned.averageStakeAUD !== null && v.earned.averageStakeAUD > 100, true); assert.equal(v.earned.multiplier, 1);
});

test('earned multiplier: needs 30 earlier picks with a closing price; 3× / 2× / 1× / 0.5× by mean result against the close', () => {
  const many = (clv: number) => Array.from({ length: 30 }, (_, i) => pick(i, 'won', { marketCLV: clv })), after = Date.parse('2027-02-01T00:00:00.000Z');
  assert.equal(earnedMultiplier(many(0.03).slice(0, 29), after), 1);
  assert.equal(earnedMultiplier(many(0.03), after), 3); assert.equal(earnedMultiplier(many(0.01), after), 2);
  assert.equal(earnedMultiplier(many(-0.01), after), 1); assert.equal(earnedMultiplier(many(-0.05), after), 0.5);
  assert.equal(earnedMultiplier(many(0.03), Date.parse('2026-12-05T00:00:00.000Z')), 1, 'only games started before the pick count');
});

test('earned stake limits: 3% per pick, 10% per slate, at least $10 or nothing, halved in a drawdown', () => {
  const p = pick(0, 'won');
  assert.equal(earnedStake(p, { balance: 5000, peak: 5000, openOnSlate: 450 }, 3), 50, 'slate room $500 − $450');
  assert.equal(earnedStake(p, { balance: 5000, peak: 5000, openOnSlate: 495 }, 3), 0, 'less than $10 of room: skipped');
  assert.equal(earnedStake({ ...p, conservativeEV: 0 }, { balance: 5000, peak: 5000, openOnSlate: 0 }, 1), 10, 'no edge: the $10 minimum');
  assert.equal(earnedStake({ ...p, conservativeEV: 0.01 }, { balance: 3900, peak: 5000, openOnSlate: 0 }, 1), 10, 'drawdown brake halves $19.50 to $9.75, floored at $10');
  assert.equal(LAB_STAKE_VARIANTS.earned.perPickMaxShare, 0.03);
});

const pr = (win: number): P => ({ win, push: 0, loss: 1 - win });
const gates = ['CORE_MINIMUM_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: code !== 'PROJECTION_ACHIEVABLE_THRESHOLD' }));
const opus = (win: number, achievable = true) => ({ raw: pr(win), scenarios: Array(32).fill(pr(win)), achievable });
const inputs = (x: Partial<LabInputs> = {}): LabInputs => ({ odds: 1.85, side: 'under', alternate: false, gates, raw: pr(0.4), rawScenarios: Array(64).fill(pr(0.4)), legacy: pr(0.4), applyWith: v => v, consensus: 0.56, consensusBooks: 3, bestOdds: 1.85, opus: opus(0.62), ...x });

test('Opus · Steady winner: market favourite (≥ 53%), Opus not 5+ points below with its median on the side, fair-or-better best price', () => {
  const v = labVerdicts(inputs())['opus-steady']!; assert.equal(v.pass, true, JSON.stringify(v)); assert.equal(v.claimed, 0.56, 'claims only the consensus');
  assert.equal(labVerdicts(inputs({ consensus: 0.52, odds: 1.95, bestOdds: 1.95 }))['opus-steady']!.gate, 'LAB_LIKELY_WINNER');
  assert.equal(labVerdicts(inputs({ opus: opus(0.5) }))['opus-steady']!.gate, 'LAB_OPUS_AGREES'); assert.equal(labVerdicts(inputs({ opus: opus(0.52) }))['opus-steady']!.pass, true, 'a veto only');
  assert.equal(labVerdicts(inputs({ opus: opus(0.62, false) }))['opus-steady']!.gate, 'PROJECTION_ACHIEVABLE_THRESHOLD');
  assert.equal(labVerdicts(inputs({ odds: 1.75, bestOdds: 1.75 }))['opus-steady']!.gate, 'LAB_CONSENSUS_EDGE', '0.56 × 1.75 < 1');
  assert.equal(labVerdicts(inputs({ bestOdds: 1.9 }))['opus-steady']!.gate, 'LAB_BEST_PRICE');
  assert.equal(labVerdicts(inputs({ consensusBooks: 2 }))['opus-steady']!.gate, 'LAB_CONSENSUS_BOOKS');
  assert.equal(labVerdicts(inputs({ opus: null }))['opus-steady']!.gate, 'OPUS_PROJECTION_UNAVAILABLE');
});

test('Opus · Price + model: Opus shrunk to the consensus must show EV > 0 and the price must beat the consensus by 1%', () => {
  const ok = labVerdicts(inputs({ consensus: 0.55, odds: 1.9, bestOdds: 1.9 }))['opus-price-model']!; assert.equal(ok.pass, true, JSON.stringify(ok));
  assert.equal(labVerdicts(inputs({ consensus: 0.53, odds: 1.9 }))['opus-price-model']!.gate, 'LAB_CONSENSUS_EDGE');
  assert.equal(labVerdicts(inputs({ consensus: 0.55, odds: 1.9, opus: opus(0.3) }))['opus-price-model']!.gate, 'ALT_MODEL_EV');
  assert.equal(labVerdicts(inputs({ consensus: 0.55, odds: 1.9, alternate: true }))['opus-price-model']!.gate, 'LAB_STANDARD_ONLY');
  assert.ok(OPUS_MULTI_POLICY.legsFrom.includes('opus-steady') && OPUS_MULTI_POLICY.version === 'opus-multi/2');
});

test('earlier slate checks: evening-before keys are accepted by the grant schema and marked paper only', () => {
  assert.deepEqual(LAB_CHECKPOINTS.stages.map(s => s.key), ['C-1900', 'C-2300', 'C-0500', 'C-0730', 'C-0900', 'C-1100']); assert.equal(LAB_CHECKPOINTS.paperOnly, true);
  assert.ok(v16GrantSchema.shape.stages.element.options.includes('C-1900'));
});

test('amendment 21: the 1.50+ copies accept 1.50–1.75 prices the originals refuse, and keep every other rule', () => {
  const low = gates.map(g => ({ ...g, pass: g.code !== 'CORE_MINIMUM_PRICE' })), ok = gates.map(g => ({ ...g, pass: true }));
  // Price + model at 1.60: consensus 0.66 gives a 5.6% edge; the Opus probability agrees.
  const at160 = labVerdicts(inputs({ odds: 1.6, gates: low, consensus: 0.66, bestOdds: 1.6, opus: opus(0.7), raw: pr(0.7) }));
  assert.equal(at160['opus-price-model']!.gate, 'CORE_MINIMUM_PRICE');
  assert.equal(at160['opus-price-model-150']!.pass, true, JSON.stringify(at160['opus-price-model-150']));
  assert.equal(at160['price-edge']!.gate, 'CORE_MINIMUM_PRICE');
  assert.equal(at160['price-edge-150']!.pass, true, JSON.stringify(at160['price-edge-150']));
  assert.equal(labVerdicts(inputs({ odds: 1.45, gates: low, consensus: 0.75, bestOdds: 1.45, opus: opus(0.8), raw: pr(0.8) }))['price-edge-150']!.gate, 'LAB_ODDS_RANGE', 'below 1.50');
  // Unders only at 1.60 on the projection model: an under with the model at 70%.
  const u = (side: 'over' | 'under') => labVerdicts(inputs({ odds: 1.6, side, gates: low, raw: pr(0.7), rawScenarios: Array(64).fill(pr(0.7)) }));
  assert.equal(u('under')['unders-only']!.gate, 'CORE_MINIMUM_PRICE');
  assert.equal(u('under')['unders-only-150']!.pass, true, JSON.stringify(u('under')['unders-only-150']));
  assert.equal(u('over')['unders-only-150']!.gate, 'LAB_SIDE_UNDER', 'still unders only');
  // Above 1.75 the copy and its original agree.
  for (const [a, b] of [['unders-only', 'unders-only-150'], ['price-edge', 'price-edge-150'], ['opus-price-model', 'opus-price-model-150']] as const) {
    const v = labVerdicts(inputs({ odds: 1.9, gates: ok, consensus: 0.56, bestOdds: 1.9, raw: pr(0.6), rawScenarios: Array(64).fill(pr(0.6)) }));
    assert.equal(v[a]!.pass, v[b]!.pass, a); assert.equal(v[a]!.gate, v[b]!.gate, a);
  }
});
