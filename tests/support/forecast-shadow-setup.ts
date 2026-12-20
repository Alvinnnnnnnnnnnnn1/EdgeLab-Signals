// Synthetic forecast-shadow setup shared by tests (isolated temp folder under .local, removed by close()).
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { backup } from 'node:sqlite';
import { hash, props } from '../../src/core/domain';
import { fixture } from './suggestions-fixture';
import { M1_VERSION, type M1Artifact } from '../../src/model-engineering/m1';
import { statisticalHash } from '../../src/m1-trial/code';
import { shadowPlanSchema, validatePlan, type ShadowPlan } from '../../src/forecast-shadow/plan';

export const clear = () => ({ safe: true, blocks: [] as string[] });

/** ids: names of the M1, EWA and season-shrunk models (defaults match the original test plan). */
export async function setup(capBytes = 64 * 1024 * 1024, ids = { m1: 'm1-incumbent', ewa: 'ewa-control', seasonShrunk: 'season-shrunk-control' }, mixture = true) {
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
    models: [model(ids.m1, 'M1', 'incumbent'), model(ids.ewa, 'EWA', 'control'), model(ids.seasonShrunk, 'SEASON_SHRUNK', 'control'), model('projection-first-control', 'PROJECTION_FIRST', 'control'), ...(mixture ? [model('quick-e2-test', 'MIXTURE', 'challenger', { components: [ids.m1, ids.ewa, ids.seasonShrunk], weights: [1 / 3, 1 / 3, 1 / 3] })] : [])],
  });
  validatePlan(plan, root);
  return { root, d, plan, artifact, close: () => { d.store.db.close(); rmSync(root, { recursive: true, force: true }); } };
}
