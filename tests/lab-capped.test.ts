import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { shrinkProbabilities } from '../src/alternate-policy/shrinkage';
import { cappedDaily, LAB_CAPPED, LAB_CAPPED_HASH } from '../src/strategy-lab/capped';
import { LAB_STRATEGIES, OPUS_HOLM_FAMILY, LAB_PREREGISTRATION_PATH, LAB_POLICY_HASHES } from '../src/strategy-lab/policy';
import type { VariantPick } from '../src/strategy-lab/stake-variants';

const p = (win: number, push = 0): P => ({ win, push, loss: 1 - win - push });
const gates = ['CORE_MINIMUM_PRICE', 'PROJECTION_CURRENT_HISTORY', 'PROJECTION_ACTUAL_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: true }));
const inputs = (x: Partial<LabInputs>): LabInputs => ({ odds: 2, side: 'over', alternate: false, gates, raw: p(0.4), rawScenarios: Array(64).fill(p(0.4)), legacy: p(0.4), applyWith: (v, w) => shrinkProbabilities(v, 0.5, w), ...x });
const opus = (win: number) => ({ raw: p(win), scenarios: Array(32).fill(p(win)), achievable: true });

test('Opus · Agreement: the Opus and M1 models must both be above break-even; it mirrors Agreement on the v2 forecaster', () => {
  const s = LAB_STRATEGIES.find(x => x.id === 'opus-agreement')!;
  assert.equal(s.n, 27); assert.equal(s.group, 'opus'); assert.equal(s.mirrors, 'agreement'); assert.equal(s.weight, 0.3); assert.equal(s.conservativeGate, true);
  assert.ok(OPUS_HOLM_FAMILY.includes('opus-agreement')); assert.match(LAB_POLICY_HASHES['opus-agreement'], /^[a-f0-9]{64}$/);
  assert.equal(labVerdicts(inputs({ opus: opus(0.7), legacy: p(0.7) }))['opus-agreement']!.pass, true, 'both agree');
  assert.equal(labVerdicts(inputs({ opus: opus(0.7), legacy: p(0.45) }))['opus-agreement']!.gate, 'LAB_MODELS_AGREE', 'M1 below break-even');
  assert.equal(labVerdicts(inputs({ opus: opus(0.45), legacy: p(0.7) }))['opus-agreement']!.pass, false, 'Opus below break-even');
  assert.equal(labVerdicts(inputs({ opus: null, legacy: p(0.7) }))['opus-agreement']!.gate, 'OPUS_PROJECTION_UNAVAILABLE');
  const v = labVerdicts(inputs({ opus: opus(0.7), legacy: p(0.6), raw: p(0.3), rawScenarios: Array(64).fill(p(0.3)) }));
  assert.equal(v['opus-agreement']!.pass, true, 'uses Opus, not the current projection'); assert.equal(v.agreement!.pass, false);
  assert.ok(Math.abs(v['opus-agreement']!.claimed - shrinkProbabilities(p(0.65), 0.5, 0.3).win) < 1e-9, 'average of Opus and M1, weighted 30%');
});

// TEST-ONLY picks: one slate, sizeable edges, all at odds 2.
const pick = (i: number, x: Partial<VariantPick> = {}): VariantPick => ({ id: 'TEST-' + String(i).padStart(3, '0'), at: new Date(Date.UTC(2026, 11, 27, 0, i)).toISOString(), slate: '2026-12-27', startsAt: '2026-12-27T09:00:00.000Z', odds: 2, conservativeEV: 0.2, units: 1, result: 'won', settledAt: '2026-12-27T12:00:00.000Z', stakeAUD: 10, marketCLV: 0, ...x });

test('capped daily: at most A$500 staked per slate, first come first served; the rest are skipped and counted', () => {
  const picks = Array.from({ length: 30 }, (_, i) => pick(i)), r = cappedDaily('agreement', 'Agreement', picks);
  const day = r.days[0];
  assert.ok(day.stakedAUD <= LAB_CAPPED.dailyLimitAUD && day.stakedAUD >= LAB_CAPPED.dailyLimitAUD - 10, `staked ${day.stakedAUD}`);
  assert.equal(day.bets + day.skipped, 30); assert.ok(day.skipped > 0);
  assert.equal(r.largestDayAUD, day.stakedAUD); assert.equal(r.profitAUD, day.stakedAUD, 'every bet won at even money');
  const next = cappedDaily('agreement', 'Agreement', [...picks, pick(40, { slate: '2026-12-28', at: '2026-12-28T00:00:00.000Z', startsAt: '2026-12-28T09:00:00.000Z', settledAt: '2026-12-28T12:00:00.000Z' })]);
  assert.equal(next.days.find(d => d.slate === '2026-12-28')!.bets, 1, 'a new day has a fresh limit');
});

test('capped daily: a combined line keeps every strategy it names and labels the result', () => {
  const r = cappedDaily('legacy-a-line', 'Legacy A + Legacy A v2', [pick(1), pick(2, { id: 'TEST-V2', at: '2026-12-27T00:30:00.000Z' })], ['legacy-a', 'legacy-a-v2']);
  assert.deepEqual(r.from, ['legacy-a', 'legacy-a-v2']); assert.equal(r.bets, 2); assert.equal(r.strategy, 'legacy-a-line');
});

test('capped daily: zero edge still bets the $10 minimum, losses reduce the balance, pending bets count against the day', () => {
  assert.equal(cappedDaily('agreement', 'Agreement', [pick(1, { conservativeEV: 0 })]).bets, 1, 'minimum $10 still placed, as the earned rule');
  const lost = cappedDaily('agreement', 'Agreement', [pick(1, { units: -1, result: 'lost' })]);
  assert.ok(lost.profitAUD < 0 && lost.days[0].lost === 1);
  const pending = cappedDaily('agreement', 'Agreement', [pick(1, { result: null, units: null, settledAt: null })]);
  assert.equal(pending.days[0].pending, 1); assert.equal(pending.profitAUD, 0); assert.ok(pending.days[0].stakedAUD > 0);
  assert.deepEqual(LAB_CAPPED.lines.map(l => [l.id, l.from]), [['agreement', ['agreement']], ['opus-agreement', ['opus-agreement']], ['legacy-a-line', ['legacy-a', 'legacy-a-v2']]]);
  assert.ok(readFileSync(LAB_PREREGISTRATION_PATH, 'utf8').includes(LAB_CAPPED_HASH), 'amendment 11 names the capped hash');
});

test('capped daily (amendment 14): picks from the same check are taken best value first; once the $500 is used the rest of the day is skipped', () => {
  const at = '2026-12-27T00:00:00.000Z';
  // Twelve picks at one check, values rising with the index: earned stakes ~$150 each (3% of $5,000), so only the best few fit.
  const picks = Array.from({ length: 12 }, (_, i) => pick(i, { at, conservativeEV: 0.1 + i * 0.01 }));
  const r = cappedDaily('agreement', 'Agreement', picks);
  const taken = picks.filter(p => r.picks[p.id].stakeAUD !== null).map(p => p.id), skipped = picks.filter(p => r.picks[p.id].skipped).map(p => p.id);
  assert.ok(taken.length >= 3 && taken.length < 12);
  assert.deepEqual(taken, picks.slice(12 - taken.length).map(p => p.id), 'the highest values are bet');
  assert.equal(taken.length + skipped.length, 12);
  assert.ok(taken.reduce((n, id) => n + r.picks[id].stakeAUD!, 0) <= 500);
  assert.deepEqual([r.picks['TEST-011'].rank, r.picks['TEST-011'].of, r.picks['TEST-000'].rank], [1, 12, 12], 'rank 1 is the best value at that check');
  // A later check never displaces an earlier bet, even with a better value.
  const later = cappedDaily('agreement', 'Agreement', [...picks, pick(50, { at: '2026-12-27T02:00:00.000Z', conservativeEV: 0.9 })]);
  assert.equal(later.picks['TEST-050'].skipped, true); assert.equal(later.picks['TEST-050'].rank, 1);
  assert.equal(LAB_CAPPED.everyStrategy, true); assert.equal(LAB_CAPPED.version, 'lab-capped-daily/3');
});
