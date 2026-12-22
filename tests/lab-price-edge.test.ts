import test from 'node:test'; import assert from 'node:assert/strict';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { shrinkProbabilities, consensusFromRecord, recordStandardExponents, consensusFair, powerExponent, powerFair, CONSENSUS_POLICY } from '../src/alternate-policy/shrinkage';
import { unitReturn } from '../src/alternate-policy/returns';
import { labStakeAUD } from '../src/strategy-lab/stake';
import { Store } from '../src/core/store';
import type { Quote } from '../src/core/domain';

const p = (win: number, push = 0): P => ({ win, push, loss: 1 - win - push });
const gates = (over: Partial<Record<string, boolean>> = {}) => ['CORE_MINIMUM_PRICE', 'PROJECTION_CURRENT_HISTORY', 'PROJECTION_TEAM_CONTINUITY', 'PROJECTION_ACTUAL_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: over[code] ?? true }));
const inputs = (x: Partial<LabInputs> = {}): LabInputs => ({ odds: 2.1, side: 'over', alternate: false, gates: gates(), raw: p(0.55), rawScenarios: Array.from({ length: 64 }, () => p(0.55)), legacy: p(0.55), applyWith: v => v, consensus: 0.52, ...x });

test('Price edge: bets when the price beats the other books\' consensus by 3%, the model only vetoes', () => {
  const v = labVerdicts(inputs())['price-edge']!;
  assert.equal(v.pass, true); assert.ok(Math.abs(v.shrunkEV - (0.52 * 2.1 - 1)) < 1e-12); assert.equal(v.claimed, 0.52); assert.equal(v.conservativeEV, v.shrunkEV);
  // Model EV gates and the same-book fair price do not decide it.
  assert.equal(labVerdicts(inputs({ gates: gates({ ALT_MODEL_EV: false, PROJECTION_CONSERVATIVE_EV: false, MARKET_FAIR_REFERENCE: false }) }))['price-edge']!.pass, true);
  // Edge below 3%: 0.49 × 2.1 − 1 = 2.9%.
  assert.equal(labVerdicts(inputs({ consensus: 0.49 }))['price-edge']!.gate, 'LAB_CONSENSUS_EDGE');
  assert.equal(labVerdicts(inputs({ consensus: null }))['price-edge']!.gate, 'LAB_CONSENSUS_PRICE');
  // Veto: model 0.46 is more than 5 points under a 0.52 consensus; the achievable-threshold gate is kept.
  assert.equal(labVerdicts(inputs({ raw: p(0.46) }))['price-edge']!.gate, 'LAB_MODEL_VETO');
  assert.equal(labVerdicts(inputs({ raw: p(0.48) }))['price-edge']!.pass, true);
  assert.equal(labVerdicts(inputs({ gates: gates({ PROJECTION_ACHIEVABLE_THRESHOLD: false }) }))['price-edge']!.gate, 'PROJECTION_ACHIEVABLE_THRESHOLD');
  assert.equal(labVerdicts(inputs({ alternate: true }))['price-edge']!.gate, 'LAB_STANDARD_ONLY');
  assert.equal(labStakeAUD(v.conservativeEV, 2.1), 40, '¼ Kelly on the 9.2% consensus EV: 0.25 × 0.092 / 1.1 × 2000 = 41.8, rounded to $5');
});

test('Price + model: the model shrunk towards the consensus must agree, and the price must beat it by 1%', () => {
  const v = labVerdicts(inputs())['price-model']!, shrunk = shrinkProbabilities(p(0.55), 0.52, 0.2);
  assert.equal(v.pass, true); assert.ok(Math.abs(v.shrunkEV - unitReturn(2.1, shrunk).expected) < 1e-12); assert.ok(v.conservativeEV <= v.shrunkEV);
  assert.equal(labVerdicts(inputs({ raw: p(0.40) }))['price-model']!.pass, true, 'w 0.2: the consensus dominates a mild disagreement'); assert.equal(labVerdicts(inputs({ raw: p(0.20) }))['price-model']!.gate, 'ALT_MODEL_EV');
  assert.equal(labVerdicts(inputs({ consensus: 0.475, raw: p(0.6) }))['price-model']!.gate, 'LAB_CONSENSUS_EDGE', '0.475 × 2.1 − 1 < 1%');
  assert.equal(labVerdicts(inputs()).volume, undefined, 'Volume retired'); assert.equal(labVerdicts(inputs())['best-3'], undefined);
});

const q = (book: string, side: 'over' | 'under', odds: number, at: string, line = 20.5): Quote => ({ event: { id: 'TEST-ONLY:e1', league: 'NBA', season: '2026', homeId: 'h', awayId: 'a', home: 'H', away: 'A', startsAt: '2026-12-23T00:00:00.000Z' }, playerId: 'TEST-ONLY:p1', player: 'TEST-ONLY', teamId: 'h', prop: 'points', side, line, decimalOdds: odds, bookmaker: book, quotedAt: at, retrievedAt: at, expiresAt: at, termsId: 't-' + book } as unknown as Quote);

test('consensus: median of the other books\' latest de-vigged price at the same line, within 15 minutes, at least two books', () => {
  const s = new Store(':memory:');
  try {
    const t = '2026-12-22T20:00:00.000Z', old = '2026-12-22T19:40:00.000Z';
    recordStandardExponents(s, [q('a', 'over', 1.9, t), q('a', 'under', 1.9, t), q('b', 'over', 1.8, t), q('b', 'under', 2.0, t), q('c', 'over', 1.7, old), q('c', 'under', 2.15, old), q('d', 'over', 1.5, t, 22.5), q('d', 'under', 2.6, t, 22.5)]);
    const target = q('e', 'over', 2.1, '2026-12-22T20:01:00.000Z'), c = consensusFair(s, target)!;
    const fa = powerFair(1.9, powerExponent(1.9, 1.9)), fb = powerFair(1.8, powerExponent(1.8, 2.0));
    assert.equal(c.books, 2, 'book c is too old and book d is another line');
    assert.ok(Math.abs(c.fair - (fa + fb) / 2) < 1e-4);
    assert.ok(Math.abs(consensusFair(s, { ...target, side: 'under' })!.fair - (1 - (fa + fb) / 2)) < 1e-4);
    assert.equal(consensusFair(s, { ...target, bookmaker: 'a' }), null, 'own book excluded leaves one');
    assert.equal(consensusFair(s, { ...target, marketKey: 'player_points_alternate' } as Quote), null, 'standard lines only');
    assert.equal(consensusFair(s, { ...target, quotedAt: '2026-12-22T19:59:00.000Z' }), null, 'never a later price');
    assert.equal(consensusFromRecord({ 'TEST-ONLY:p1|points|a': [{ quotedAt: t, line: 20.5, k: 1 }], 'TEST-ONLY:p1|points|b': [{ quotedAt: t, line: 20.5, k: 1 }] }, target), null, 'older entries without fo are not used');
    assert.equal(CONSENSUS_POLICY.minimumOtherBooks, 2);
  } finally { s.close(); }
});
