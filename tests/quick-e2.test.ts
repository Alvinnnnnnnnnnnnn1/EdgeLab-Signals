// P6a quick E2: frozen recipe, pre-registration pins, and mixture validity in the worker
// (synthetic source database and journal only; isolated temp folders removed after).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expandPMF } from '../src/forecast-shadow/record';
import { registryEntry, shadowPlanSchema } from '../src/forecast-shadow/plan';
import { ShadowJournal } from '../src/forecast-shadow/journal';
import { openSource, loadFrozenEngine, registerModels, shadowCycle } from '../src/forecast-shadow/worker';
import { DEFAULT_PLAN } from '../src/forecast-eval/gate';
import {
  QUICK_E2_MODELS, QUICK_E2_COMPONENTS, QUICK_E2_FREEZE_AT, QUICK_E2_FROZEN_M1, QUICK_E2_ARTIFACT_HASHES, QUICK_E2_PREREGISTRATION_PATH, QUICK_E2_PREREGISTRATION_HASH,
  QUICK_E2_ANALYSIS_CODE, QUICK_E2_ANALYSIS_CODE_HASH, QUICK_E2_GATE_PLAN, QUICK_E2_THREES_GATE_PLAN, QUICK_E2_THREES_SELECTION, sha256File, withQuickE2,
} from '../src/forecast-shadow/quick-e2';
import { setup, clear } from './support/forecast-shadow-setup';

const AFTER_FREEZE = '2026-12-20T14:00:00.000Z';

test('quick E2 recipe: fixed equal weights, pts/reb/ast use M1+EWA+season-shrunk, threes uses EWA+season-shrunk only', () => {
  const [pra, threes] = QUICK_E2_MODELS;
  assert.deepEqual(pra.props, ['points', 'rebounds', 'assists']);
  assert.deepEqual(pra.components, [QUICK_E2_COMPONENTS.m1, QUICK_E2_COMPONENTS.ewa, QUICK_E2_COMPONENTS.seasonShrunk]);
  assert.deepEqual(threes.props, ['threes']);
  assert.deepEqual(threes.components, [QUICK_E2_COMPONENTS.ewa, QUICK_E2_COMPONENTS.seasonShrunk]);
  for (const m of QUICK_E2_MODELS) {
    assert.equal(m.kind, 'MIXTURE'); assert.equal(m.role, 'challenger'); assert.equal(m.freezeAt, QUICK_E2_FREEZE_AT);
    assert.ok(m.weights!.every(w => w === m.weights![0]), 'equal weights');
    assert.equal(m.weights!.reduce((a, b) => a + b, 0), 1);
    assert.equal(m.preRegistration, QUICK_E2_PREREGISTRATION_HASH);
  }
  assert.equal(QUICK_E2_THREES_SELECTION.chosen, 'EWA + season-shrunk');
  assert.match(QUICK_E2_THREES_SELECTION.reason, /Phase 1 data/);
  assert.throws(() => (QUICK_E2_MODELS as any).push({}), 'recipe list is frozen');
});

test('quick E2 recipe rebuilds bit-identically; pre-registration and analysis code are pinned', () => {
  const plan = { frozenM1: { ...QUICK_E2_FROZEN_M1 } } as any;
  for (const m of QUICK_E2_MODELS) {
    const a = registryEntry(plan, { ...m, registeredAt: AFTER_FREEZE }), b = registryEntry(plan, { ...JSON.parse(JSON.stringify(m)), registeredAt: AFTER_FREEZE });
    assert.equal(a.artifactHash, b.artifactHash);
    assert.equal(a.artifactHash, QUICK_E2_ARTIFACT_HASHES[m.id], 'artifact hash pinned in the pre-registration');
    // Any other weights are a different model.
    assert.notEqual(registryEntry(plan, { ...m, weights: m.weights!.map((_, i, w) => i === 0 ? 0.6 : 0.4 / (w.length - 1)), registeredAt: AFTER_FREEZE }).artifactHash, a.artifactHash);
  }
  assert.equal(createHash('sha256').update(readFileSync(QUICK_E2_PREREGISTRATION_PATH)).digest('hex'), QUICK_E2_PREREGISTRATION_HASH, 'pre-registration document changed after freeze');
  assert.equal(sha256File(QUICK_E2_ANALYSIS_CODE), QUICK_E2_ANALYSIS_CODE_HASH, 'pre-registered analysis code changed: record an amendment before the next look (docs/forecasting-review/preregistrations/quick-e2.md §6)');
  const doc = readFileSync(QUICK_E2_PREREGISTRATION_PATH, 'utf8');
  for (const h of [...Object.values(QUICK_E2_ARTIFACT_HASHES), QUICK_E2_ANALYSIS_CODE_HASH, QUICK_E2_FREEZE_AT]) assert.ok(doc.includes(h), 'document names ' + h);
  assert.deepEqual(QUICK_E2_GATE_PLAN.claimedProps, ['points', 'rebounds', 'assists']); assert.equal(QUICK_E2_GATE_PLAN.plannedDates, 40);
  assert.deepEqual(QUICK_E2_THREES_GATE_PLAN.claimedProps, []);
  assert.equal(QUICK_E2_GATE_PLAN.boundaryConstant, DEFAULT_PLAN.boundaryConstant);
});

test('withQuickE2: registry validation, components required, registration after freeze, no duplicates', async () => {
  const s = await setup(undefined, { ...QUICK_E2_COMPONENTS }, false);
  try {
    const plan = withQuickE2(s.plan, AFTER_FREEZE, s.root);
    shadowPlanSchema.parse(plan);
    assert.equal(plan.models.length, s.plan.models.length + 2);
    assert.throws(() => withQuickE2(s.plan, '2026-12-20T13:00:00.000Z', s.root), /REGISTERED_BEFORE_FREEZE/);
    assert.throws(() => withQuickE2(plan, AFTER_FREEZE, s.root), /ALREADY_IN_PLAN/);
    assert.throws(() => withQuickE2({ ...s.plan, models: s.plan.models.filter(m => m.kind !== 'EWA') }, AFTER_FREEZE, s.root), /COMPONENT_MISSING/);
  } finally { s.close(); }
});

test('worker: quick E2 PMFs are valid and equal the fixed-weight mixture of the component records; weights come only from the plan', async () => {
  const s = await setup(undefined, { ...QUICK_E2_COMPONENTS }, false), plan = withQuickE2(s.plan, AFTER_FREEZE, s.root);
  const source = openSource(plan.sourcePath), journal = new ShadowJournal(plan.journalPath, plan.capBytes);
  try {
    registerModels(plan, journal);
    const r = shadowCycle({ plan, source, journal, engine: await loadFrozenEngine(plan), clock: s.d.clock, guard: clear });
    assert.equal(r.state, 'COMPLETE', JSON.stringify(r));
    const rows = (journal.db.prepare('SELECT body FROM shadow_forecasts').all() as { body: string }[]).map(x => JSON.parse(x.body));
    const get = (model: string, player: string, prop: string) => rows.find(x => x.model === model && x.player === player && x.prop === prop);
    let checked = 0;
    for (const m of plan.models.filter(x => x.kind === 'MIXTURE')) {
      assert.equal(registryEntry(plan, m).artifactHash === QUICK_E2_ARTIFACT_HASHES[m.id], false, 'synthetic frozen M1 gives a different identity than production');
      for (const rec of rows.filter(x => x.model === m.id)) {
        assert.ok(m.props.includes(rec.prop));
        const mix = expandPMF(rec.pmf), parts = m.components!.map(c => expandPMF(get(c, rec.player, rec.prop).pmf));
        assert.ok(Math.abs(mix.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'valid PMF');
        mix.forEach((x, k) => assert.ok(Math.abs(x - parts.reduce((n, p, i) => n + m.weights![i] * (p[k] ?? 0), 0)) <= 3e-5, 'mixture of components with the plan weights'));
        assert.equal(get(m.id, rec.player, rec.prop).inputHash, get(m.components![0], rec.player, rec.prop).inputHash, 'same input snapshot');
        checked++;
      }
    }
    assert.ok(checked > 0);
    assert.equal(rows.filter(x => x.model === 'quick-e2-threes').every(x => x.prop === 'threes'), true);
    assert.equal(rows.filter(x => x.model === 'quick-e2-pts-reb-ast').some(x => x.prop === 'threes'), false);
  } finally { source.db.close(); journal.close(); s.close(); }
});
