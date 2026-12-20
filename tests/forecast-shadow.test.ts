// P9 forecast-shadow worker: synthetic source database and journal only (isolated temp folders, removed after).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { backup } from 'node:sqlite';
import { hash, props } from '../src/core/domain';
import { fixture } from './support/suggestions-fixture';
import { M1_VERSION, predictM1, type M1Artifact } from '../src/model-engineering/m1';
import { statisticalHash } from '../src/m1-trial/code';
import { retainedRows } from '../src/model-engineering/data';
import { generationFeatures } from '../src/m1-trial/cycle';
import { predict, modelSpec } from '../src/research/models';
import { shadowPlanSchema, validatePlan, readPlan, registryEntry, HARD_CAP_BYTES, type ShadowPlan } from '../src/forecast-shadow/plan';
import { quantisePMF, expandPMF, encodeRecord, RECORD_LIMIT_BYTES } from '../src/forecast-shadow/record';
import { ShadowJournal } from '../src/forecast-shadow/journal';
import { openSource, loadFrozenEngine, registerModels, shadowCycle } from '../src/forecast-shadow/worker';
import { main as serviceMain } from '../src/forecast-shadow/service';

const clear = () => ({ safe: true, blocks: [] as string[] });

async function setup(capBytes = 64 * 1024 * 1024) {
  mkdirSync('.local', { recursive: true });
  const root = mkdtempSync(resolve('.local/TEST-ONLY-forecast-shadow-')), d = fixture(undefined, 60);
  const prior = { rate: .5, priorMinutes: 120, excess: .1, minuteSlope: 0, attemptRate: .2, makeRate: .35 };
  const body: Omit<M1Artifact, 'id'> = { algorithm: M1_VERSION, seed: 2401, trainingCutoff: '2026-10-01T00:00:00Z', dataAsOf: d.at, trainedAt: d.at, trainingMode: 'retrospective', trainingOriginHash: hash('TEST-ONLY'), sourceHash: statisticalHash(), featureManifest: ['TEST-ONLY isolated mock'], trainingDates: ['2026-09-01'], trainingRows: 100, priors: Object.fromEntries(props.map(p => [p, prior])) as M1Artifact['priors'], roleRates: Object.fromEntries(props.map(p => [p, { low: .2, rotation: .5, high: .7 }])) as M1Artifact['roleRates'], minuteResiduals: { low: [-5, 0, 5], rotation: [-3, 0, 3], high: [-2, 0, 2] } };
  const artifact = { ...body, id: hash(body) } as M1Artifact, modelPath = join(root, 'frozen-m1.json'), sourcePath = join(root, 'source.sqlite');
  writeFileSync(modelPath, JSON.stringify(artifact));
  await backup(d.store.db as any, sourcePath);
  const t = '2026-11-20T00:00:00.000Z', model = (id: string, kind: any, role: any, extra = {}) => ({ id, kind, role, props: [...props], freezeAt: t, registeredAt: t, trainingCutoff: null, preRegistration: null, ...extra });
  const plan: ShadowPlan = shadowPlanSchema.parse({
    version: 'forecast-shadow-plan/1', enabled: true, ownerApproval: 'TEST-ONLY', sourcePath, journalPath: join(root, '.local/forecast-shadow/journal.sqlite'), capBytes,
    frozenM1: { root: process.cwd(), modelPath, modelId: artifact.id, sourceHash: artifact.sourceHash },
    cycleSeconds: 300, budgetMs: 5000, maxTargetsPerCycle: 50, registrationLeadMinutes: 120, minimumLeadMinutes: 5, gradeAfterHours: 3, seasonEnd: '2027-04-15',
    models: [model('m1-incumbent', 'M1', 'incumbent'), model('ewa-control', 'EWA', 'control'), model('season-shrunk-control', 'SEASON_SHRUNK', 'control'), model('projection-first-control', 'PROJECTION_FIRST', 'control'), model('quick-e2-test', 'MIXTURE', 'challenger', { components: ['m1-incumbent', 'ewa-control', 'season-shrunk-control'], weights: [1 / 3, 1 / 3, 1 / 3] })],
  });
  validatePlan(plan, root);
  return { root, d, plan, artifact, close: () => { d.store.db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('disabled by default: no plan, or enabled false, does nothing and opens no database', async () => {
  assert.equal(readPlan(undefined), null);
  const s = await setup(); const logs: string[] = [], log = console.log;
  try {
    console.log = (x: string) => { logs.push(x); };
    await serviceMain(undefined);
    const path = join(s.root, 'plan.json'); writeFileSync(path, JSON.stringify({ ...s.plan, enabled: false, journalPath: '.local/forecast-shadow/TEST-ONLY-never-created.sqlite' }), { mode: 0o600 });
    await serviceMain(path);
  } finally { console.log = log; }
  try {
    assert.equal(logs.filter(l => l.includes('FORECAST_SHADOW_DISABLED')).length, 2);
    assert.equal(existsSync(s.plan.journalPath), false, 'no journal created'); assert.equal(existsSync('.local/forecast-shadow/TEST-ONLY-never-created.sqlite'), false);
    assert.throws(() => (globalThis as any).fetch('https://example.invalid'), /NETWORK_DISABLED/);
  } finally { s.close(); }
});

test('plan validation: journal location, production databases, 2 GB hard cap, controls and fixed mixture weights', async () => {
  const s = await setup();
  try {
    assert.throws(() => validatePlan({ ...s.plan, journalPath: '.local/signals.sqlite' }), /JOURNAL_MUST/);
    assert.throws(() => validatePlan({ ...s.plan, journalPath: join(s.root, 'elsewhere.sqlite') }, s.root), /JOURNAL_MUST_BE_UNDER_LOCAL_FORECAST_SHADOW/);
    assert.throws(() => shadowPlanSchema.parse({ ...s.plan, capBytes: HARD_CAP_BYTES + 1 }));
    assert.throws(() => shadowPlanSchema.parse({ ...s.plan, models: [{ ...s.plan.models[4], weights: [.5, .3, .1] }] }));
    assert.throws(() => validatePlan({ ...s.plan, models: s.plan.models.map(m => m.kind === 'EWA' ? { ...m, role: 'challenger' as const } : m) }, s.root), /PRE_REGISTERED_CONTROLS/);
    assert.throws(() => validatePlan({ ...s.plan, models: s.plan.models.filter(m => m.kind !== 'M1' && m.kind !== 'MIXTURE') }, s.root), /INCUMBENT_M1_REQUIRED/);
    assert.throws(() => validatePlan({ ...s.plan, models: s.plan.models.map(m => m.id === 'm1-incumbent' ? { ...m, registeredAt: '2026-11-19T00:00:00.000Z' } : m) }, s.root), /REGISTERED_BEFORE_FREEZE/);
  } finally { s.close(); }
});

test('compact records: exact unit sum, round trip within 1e-5 and the 2 KB limit', () => {
  const pmf = Array.from({ length: 60 }, (_, k) => Math.exp(-((k - 20) ** 2) / 50)), c = quantisePMF(pmf), back = expandPMF(c), total = pmf.reduce((a, b) => a + b, 0);
  assert.equal(c.q.reduce((a, b) => a + b, 0), 100000);
  back.forEach((x, k) => assert.ok(Math.abs(x - pmf[k] / total) <= 1e-5));
  const rec = { v: 1 as const, model: 'm', artifact: hash('a'), event: 'e', player: 'p', team: 't', prop: 'points', startsAt: 'x', registeredAt: 'x', cutoff: 'x', inputHash: 'h', pmf: c, minutesMean: 30 };
  assert.ok(Buffer.byteLength(encodeRecord(rec)) <= RECORD_LIMIT_BYTES);
  assert.throws(() => encodeRecord({ ...rec, pmf: { o: 0, q: Array(900).fill(111) } }), /OVER_2KB/);
});

test('cycle: read-only source, no network, pregame-only immutable registration, M1 identical to the frozen computation', async () => {
  const s = await setup(), realFetch = globalThis.fetch; let calls = 0;
  (globalThis as any).fetch = () => { calls++; throw Error('TEST-ONLY network attempted'); };
  const source = openSource(s.plan.sourcePath), journal = new ShadowJournal(s.plan.journalPath, s.plan.capBytes);
  try {
    assert.throws(() => source.db.prepare('DELETE FROM meta').run(), /readonly|not authorized/i);
    assert.throws(() => source.db.exec('CREATE TABLE x(a)'), /readonly|not authorized/i);
    const engine = await loadFrozenEngine(s.plan); registerModels(s.plan, journal);
    const r = shadowCycle({ plan: s.plan, source, journal, engine, clock: s.d.clock, guard: clear });
    assert.equal(r.state, 'COMPLETE', JSON.stringify(r)); assert.equal(calls, 0);
    const rows = journal.db.prepare('SELECT model_id, prop, body FROM shadow_forecasts ORDER BY model_id, prop').all() as { model_id: string; prop: string; body: string }[];
    assert.equal(new Set(rows.map(x => x.model_id)).size, 5, JSON.stringify(r.holds));
    for (const x of rows) assert.ok(Buffer.byteLength(x.body) <= RECORD_LIMIT_BYTES);
    // Fidelity: the stored M1 record equals the frozen computation on the same features (quantised).
    const at = s.d.clock(), m1Row = rows.find(x => x.model_id === 'm1-incumbent' && x.prop === 'points')!, rec = JSON.parse(m1Row.body);
    const f = generationFeatures(retainedRows(source, at), at)({ event: s.d.event, playerId: rec.player, teamId: rec.team }, 'points')!; f.cutoff = at;
    assert.deepEqual(rec.pmf, quantisePMF(predictM1(f, s.artifact)!.pmf));
    assert.deepEqual(JSON.parse(rows.find(x => x.model_id === 'ewa-control' && x.prop === 'points')!.body).pmf, quantisePMF(predict(f, modelSpec('ewa'))!.pmf));
    const mix = expandPMF(JSON.parse(rows.find(x => x.model_id === 'quick-e2-test' && x.prop === 'points')!.body).pmf);
    assert.ok(Math.abs(mix.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'mixture is a valid PMF');
    // Immutable and once per model and target.
    assert.equal(shadowCycle({ plan: s.plan, source, journal, engine, clock: s.d.clock, guard: clear }).registered, 0);
    assert.throws(() => journal.db.prepare('DELETE FROM shadow_forecasts').run(), /immutable/);
    // Never at or after tip.
    assert.throws(() => journal.addForecast({ ...rec, model: 'm1-incumbent', prop: 'threes', registeredAt: s.d.event.startsAt }), /NOT_PREGAME/);
    const late = new Date(Date.parse(s.d.event.startsAt) - 60000).toISOString();
    const j2 = new ShadowJournal(join(s.root, '.local/forecast-shadow/late.sqlite'), s.plan.capBytes); registerModels(s.plan, j2);
    assert.equal(shadowCycle({ plan: s.plan, source, journal: j2, engine, clock: () => late, guard: clear }).registered, 0); j2.close();
    // Production guard is honoured.
    assert.equal(shadowCycle({ plan: s.plan, source, journal, engine, clock: s.d.clock, guard: () => ({ safe: false, blocks: ['TEST-ONLY'] }) }).state, 'YIELDED');
  } finally { (globalThis as any).fetch = realFetch; source.db.close(); journal.close(); s.close(); }
});

test('cap: writing stops at the cap', async () => {
  const s = await setup(), source = openSource(s.plan.sourcePath), tiny = new ShadowJournal(join(s.root, '.local/forecast-shadow/tiny.sqlite'), 1);
  try {
    const before = tiny.db.prepare('SELECT count(*) n FROM shadow_forecasts').get() as { n: number };
    assert.throws(() => registerModels(s.plan, tiny), /CAP_REACHED/);
    assert.equal(shadowCycle({ plan: s.plan, source, journal: tiny, engine: await loadFrozenEngine(s.plan), clock: s.d.clock, guard: clear }).state, 'CAPPED');
    assert.equal((tiny.db.prepare('SELECT count(*) n FROM shadow_forecasts').get() as { n: number }).n, before.n);
  } finally { source.db.close(); tiny.close(); s.close(); }
});

test('grading from official finals appends scores; frozen code drift is refused', async () => {
  const s = await setup(), journal = new ShadowJournal(s.plan.journalPath, s.plan.capBytes);
  try {
    let source = openSource(s.plan.sourcePath); const engine = await loadFrozenEngine(s.plan); registerModels(s.plan, journal);
    shadowCycle({ plan: s.plan, source, journal, engine, clock: s.d.clock, guard: clear }); source.db.close();
    const after = new Date(Date.parse(s.d.event.startsAt) + 4 * 3600000).toISOString(), player = (s.d.store.db.prepare("SELECT value FROM meta WHERE key LIKE 'live:roster:%'").get() as { value: string }).value, p = JSON.parse(player);
    const body = JSON.stringify({ label: 'TEST-ONLY final', after }), src = { provider: 'TEST-ONLY', endpoint: 'https://example.invalid/TEST-ONLY/final', retrievedAt: after, publishedAt: null, hash: hash(body), simulated: false };
    s.d.store.receipt(src as any, body);
    s.d.store.ingest([{ event: s.d.event, playerId: p.playerId, player: 'TEST-ONLY Player', teamId: p.teamId, observedAt: after, completedAt: null, minutes: 31, participated: true, stats: { points: 18, rebounds: 5, assists: 4, threes: 2 }, final: true, source: src, research: { phase: 'regular', overtimePeriods: 0, threeAttempts: 6, rosterOpportunityVerified: false } } as any], after);
    rmSync(s.plan.sourcePath); await backup(s.d.store.db as any, s.plan.sourcePath); source = openSource(s.plan.sourcePath);
    const r = shadowCycle({ plan: s.plan, source, journal, engine, clock: () => after, guard: clear });
    assert.ok(r.graded > 0, JSON.stringify(r));
    const g = JSON.parse((journal.db.prepare('SELECT body FROM shadow_grades LIMIT 1').get() as { body: string }).body);
    assert.equal(g.state, 'GRADED'); assert.ok(Number.isFinite(g.crps) && Number.isFinite(g.logScore));
    assert.equal(shadowCycle({ plan: s.plan, source, journal, engine, clock: () => after, guard: clear }).graded, 0, 'grades append once per outcome revision');
    source.db.close();
    await assert.rejects(loadFrozenEngine({ ...s.plan, frozenM1: { ...s.plan.frozenM1, sourceHash: hash('other') } }), /FROZEN_M1_ARTIFACT_OR_CODE_REQUIRED/);
    assert.notEqual(registryEntry(s.plan, s.plan.models[0]).artifactHash, registryEntry({ ...s.plan, frozenM1: { ...s.plan.frozenM1, modelId: 'other' } }, s.plan.models[0]).artifactHash);
  } finally { journal.close(); s.close(); }
});

test('market-free: projection-first distribution path takes no price, line or market-derived input', () => {
  const projection = readFileSync('src/alternate-policy/projection.ts', 'utf8'), imports = [...projection.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports.sort(), ['../core/domain', '../core/models', '../research/distributions', '../suggestions/forecasts'].sort());
  assert.match(projection, /import\{countDistribution\}from'..\/core\/models'/, 'only the line-free count distribution is used from core/models');
  assert.match(projection, /import type\{ExperimentalForecast\}from'..\/suggestions\/forecasts'/, 'forecasts is a type-only import');
  const fn = projection.slice(projection.indexOf('export function projectOutput'));
  assert.doesNotMatch(fn, /decimalOdds|bookmaker|marketKey|\bquote\b|devig|\bodds\b/i);
  const policy = readFileSync('src/alternate-policy/policy.ts', 'utf8'), start = policy.indexOf('export function alternateHistory'), history = policy.slice(start, policy.indexOf('\nexport', start + 10));
  assert.doesNotMatch(history, /decimalOdds|bookmaker|marketKey|\bq\.|devig|\bodds\b/i);
  const worker = readFileSync('src/forecast-shadow/worker.ts', 'utf8');
  assert.doesNotMatch(worker, /from ['"][^'"]*(providers|telegram|multi-bookmaker|v16\/|odds)[^'"]*['"]/, 'worker imports no provider, messaging or market module');
});
