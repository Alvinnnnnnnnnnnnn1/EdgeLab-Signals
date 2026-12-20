import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rng, normal } from '../src/research/distributions';
import { evidenceLabel, pairedEligible, untouchedDates, validateModel, type FrozenModel, type SelectionEvent } from '../src/forecast-eval/registry';
import { DEFAULT_PLAN, clusterMean, forecastGate, type ForecastPair } from '../src/forecast-eval/gate';
import { selectionGate, type SelectionPick } from '../src/forecast-eval/selection-gate';
import { fitShrinkage, logit, oneSidedFair, powerExponent, shrink, sigmoid } from '../scripts/forecasting-review/shrinkage';

const model = (id: string, freezeAt: string, extra: Partial<FrozenModel> = {}): FrozenModel => ({ id, artifactHash: 'h-' + id, role: 'challenger', props: ['points'], trainingCutoff: null, freezeAt, registeredAt: freezeAt, preRegistration: null, ...extra });

test('registry labels evidence relative to each model freeze and to later selections', () => {
  const models = new Map([['a', model('a', '2026-11-26T07:37:49Z')], ['ctrl', model('ctrl', '2026-11-20T00:00:00Z', { role: 'control' })]]);
  const f = (date: string, extra: Record<string, string> = {}) => ({ modelId: 'a', artifactHash: 'h-a', registeredAt: `${date}T20:00:00Z`, startsAt: `${date}T23:00:00Z`, date, ...extra });
  assert.equal(evidenceLabel(models, [], f('2026-11-27')), 'UNTOUCHED');
  assert.equal(evidenceLabel(models, [], f('2026-11-25')), 'BEFORE_FREEZE');
  assert.equal(evidenceLabel(models, [], f('2026-11-27', { registeredAt: '2026-11-28T00:00:00Z' })), 'NOT_PREGAME');
  assert.equal(evidenceLabel(models, [], f('2026-11-27', { artifactHash: 'other' })), 'ARTIFACT_MISMATCH');
  assert.equal(evidenceLabel(models, [], f('2026-11-27', { modelId: 'missing' })), 'UNREGISTERED');
  const sel: SelectionEvent[] = [{ at: '2026-12-01T00:00:00Z', candidates: ['a', 'b'], chosen: 'a', datesUsed: ['2026-11-27'], reason: 'best CRPS' }];
  assert.equal(evidenceLabel(models, sel, f('2026-11-27')), 'SELECTION_SEEN');
  assert.equal(evidenceLabel(models, sel, f('2026-11-28')), 'UNTOUCHED');
  const u = untouchedDates(models, sel, [f('2026-11-25'), f('2026-11-27'), f('2026-11-28'), f('2026-11-29')], 'a');
  assert.deepEqual(u.dates, ['2026-11-28', '2026-11-29']); assert.deepEqual(u.excluded, { BEFORE_FREEZE: 1, SELECTION_SEEN: 1 });
  const ctrl = { modelId: 'ctrl', artifactHash: 'h-ctrl', registeredAt: '2026-11-28T20:00:00Z', startsAt: '2026-11-28T23:00:00Z', date: '2026-11-28' };
  assert.equal(pairedEligible(models, sel, f('2026-11-28'), ctrl), true);
  assert.deepEqual(validateModel(model('bad', '2026-11-26T00:00:00Z', { registeredAt: '2026-11-25T00:00:00Z', trainingCutoff: '2026-11-27T00:00:00Z' })), ['REGISTERED_BEFORE_FREEZE', 'TRAINING_CUTOFF_AFTER_FREEZE']);
});

test('the O\'Brien-Fleming-type constant 2.024 gives about 2.5% one-sided error over four looks', () => {
  const random = rng(11), looks = [0.25, 0.5, 0.75, 1], sims = 200_000; let crossed = 0;
  for (let i = 0; i < sims; i++) {
    let w = 0, prev = 0, hit = false;
    for (const t of looks) { w += normal(random) * Math.sqrt(t - prev); prev = t; if (w / Math.sqrt(t) >= 2.024 / Math.sqrt(t)) { hit = true; break; } }
    if (hit) crossed++;
  }
  const rate = crossed / sims; assert.ok(rate > 0.022 && rate < 0.028, String(rate));
});

function pairs(dates: number, perDate: number, opts: { effect: number; c50?: number; label?: ForecastPair['label']; seed?: number }) {
  const random = rng(opts.seed ?? 3), rows: ForecastPair[] = [];
  for (let d = 0; d < dates; d++) {
    const date = `2026-12-${String(d + 1).padStart(2, '0')}`, shared = normal(random) * 0.05;
    for (let i = 0; i < perDate; i++) {
      const inc = 3.2 + normal(random), y = 10 + normal(random) * 6, sd = 6;
      rows.push({ date, fixture: `${date}-${i % 6}`, prop: 'points', label: opts.label ?? 'UNTOUCHED', subgroups: { minutesBand: i % 2 ? 'high' : 'low' }, y,
        cand: { crps: inc - opts.effect + shared + normal(random) * 0.5, ls: 3.0 - opts.effect / 10 + normal(random) * 0.1, mean: y + normal(random) * sd, variance: sd * sd, c50: opts.c50 ?? 0.5, c80: 0.8, c95: 0.95 },
        incumbent: { crps: inc, ls: 3.0 }, control: { crps: inc, ls: 3.0 } });
    }
  }
  return rows;
}
const plan = (plannedDates: number) => ({ ...DEFAULT_PLAN, id: 'test', claimedProps: ['points'], allProps: ['points'], plannedDates });

test('release gate v2 can pass on calibrated, better, untouched evidence and only then', () => {
  const pass = forecastGate(pairs(20, 120, { effect: 0.1 }), plan(20));
  assert.equal(pass.decision, 'ELIGIBLE_FOR_OWNER_REVIEW', JSON.stringify(pass.checks.filter(c => !c.pass)));
  assert.equal(pass.automaticPromotion, false);
  const miscalibrated = forecastGate(pairs(20, 120, { effect: 0.1, c50: 0.62 }), plan(20));
  assert.equal(miscalibrated.decision, 'NOT_ESTABLISHED');
  assert.deepEqual(miscalibrated.checks.filter(c => !c.pass).map(c => c.name), ['CALIBRATION_ON_UNTOUCHED_EVIDENCE:points']);
  const seen = forecastGate(pairs(20, 120, { effect: 0.1, label: 'BEFORE_FREEZE' }), plan(20));
  assert.notEqual(seen.decision, 'ELIGIBLE_FOR_OWNER_REVIEW');
  const early = forecastGate(pairs(6, 120, { effect: 0.01 }), plan(20));
  assert.equal(early.decision, 'CONTINUE_COLLECTING');
  const none = forecastGate(pairs(20, 120, { effect: 0 }), plan(20));
  assert.equal(none.decision, 'NOT_ESTABLISHED');
});

test('cluster-robust mean treats a date as one unit of evidence', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ d: i < 500 ? 'a' : 'b', v: i < 500 ? 1 : 0 }));
  const r = clusterMean(rows, x => x.v, x => x.d);
  assert.equal(r.mean, 0.5); assert.equal(r.clusters, 2); assert.ok(r.se > 0.4, String(r.se));
});

test('selection gate requires untouched picks that beat the de-vigged market', () => {
  const make = (edge: number, seed: number) => { const random = rng(seed), out: SelectionPick[] = []; for (let d = 0; d < 60; d++) for (let i = 0; i < 40; i++) { const q = 0.45 + random() * 0.1; out.push({ date: `d${d}`, fixture: `d${d}-${i % 5}`, label: 'UNTOUCHED', result: random() < q + edge ? 'won' : 'lost', odds: 0.95 / q, marketFair: q }); } return out; };
  const p = { id: 's', minPicks: 500, minDates: 20, plannedPicks: 2400, looks: [0.5, 1], boundaryConstant: 1.977 };
  assert.equal(selectionGate(make(0.08, 5), p).decision, 'ELIGIBLE_FOR_OWNER_REVIEW');
  assert.equal(selectionGate(make(0, 6), p).decision, 'NOT_ESTABLISHED');
});

test('edge shrinkage moves noisy estimates to the market and keeps informative ones', () => {
  assert.ok(Math.abs(shrink({ p: 0.7, draws: [0.7, 0.7], q: 0.5 }, { lambda: 1, s0: 0, tau2: 1 }).p - 0.7) < 1e-9);
  assert.ok(Math.abs(shrink({ p: 0.7, draws: [0.5, 0.9], q: 0.5 }, { lambda: 1, s0: 100, tau2: 0.01 }).p - 0.5) < 0.01);
  const synth = (signal: number, noise: number, seed: number) => { const random = rng(seed); return Array.from({ length: 6000 }, () => {
    const k = normal(random) * 0.3, truth = k + normal(random) * signal, m = truth + normal(random) * noise;
    const draws = Array.from({ length: 16 }, () => sigmoid(m + normal(random) * noise));
    return { p: sigmoid(m), q: sigmoid(k), draws, hit: (random() < sigmoid(truth) ? 1 : 0) as 0 | 1 };
  }); };
  const noiseOnly = synth(0, 0.6, 7), fitA = fitShrinkage(noiseOnly), wA = noiseOnly.reduce((a, r) => a + shrink(r, fitA.params).weight, 0) / noiseOnly.length;
  const informative = synth(0.8, 0.1, 8), fitB = fitShrinkage(informative), wB = informative.reduce((a, r) => a + shrink(r, fitB.params).weight, 0) / informative.length;
  assert.ok(wA < 0.3, `noise-only weight ${wA}`); assert.ok(wB > 0.6, `informative weight ${wB}`);
  assert.ok(Math.abs(logit(0.5)) < 1e-12);
  const k = powerExponent(1.87, 1.95); assert.ok(Math.abs(oneSidedFair(1.87, k) + oneSidedFair(1.95, k) - 1) < 1e-9);
});
