// Forecast-shadow worker plan (Phase 3, P9). Without an explicit plan file whose
// `enabled` is true, the worker does nothing. Installation needs the owner's
// approval of the P10 deployment proposal; merging this code installs nothing.
import { readFileSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { z } from 'zod';
import { hash, props } from '../core/domain';
import { validateModel, type FrozenModel } from '../forecast-eval/registry';

export const SHADOW_PLAN_VERSION = 'forecast-shadow-plan/1';
export const HARD_CAP_BYTES = 2 * 1024 ** 3;
/** Production databases the worker may never write; the journal must be none of them. */
export const PRODUCTION_DATABASES = ['.local/signals.sqlite', '.local/high-volume-20261128/opportunities.sqlite', '.local/v16-20261129/performance.sqlite', '.local/trial-20261124/production-v4/engineering-shadow.sqlite', '.local/m1-inputs/challenger.sqlite', '.local/historical-evidence/retired-models.sqlite'];

const iso = z.string().datetime({ offset: true });
export const MODEL_KINDS = ['M1', 'EWA', 'SEASON_SHRUNK', 'PROJECTION_FIRST', 'MIXTURE'] as const;
const modelSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,80}$/),
  kind: z.enum(MODEL_KINDS),
  role: z.enum(['incumbent', 'control', 'challenger']),
  props: z.array(z.enum(props)).min(1),
  freezeAt: iso,
  registeredAt: iso,
  trainingCutoff: iso.nullable(),
  preRegistration: z.string().nullable(),
  /** MIXTURE only: component model ids and fixed weights (summing to 1), never estimated. */
  components: z.array(z.string()).optional(),
  weights: z.array(z.number().positive()).optional(),
}).strict().refine(m => m.kind !== 'MIXTURE' ? !m.components && !m.weights : !!m.components?.length && m.components.length === m.weights?.length && Math.abs(m.weights.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'Mixture components and fixed weights (sum 1) are required for MIXTURE only');
export type ShadowModel = z.infer<typeof modelSchema>;

export const shadowPlanSchema = z.object({
  version: z.literal(SHADOW_PLAN_VERSION),
  enabled: z.boolean(),
  ownerApproval: z.string().min(1),
  sourcePath: z.string(),
  journalPath: z.string(),
  capBytes: z.number().int().positive().max(HARD_CAP_BYTES),
  frozenM1: z.object({ root: z.string(), modelPath: z.string(), modelId: z.string(), sourceHash: z.string() }).strict(),
  cycleSeconds: z.number().int().min(60).max(3600),
  budgetMs: z.number().int().min(100).max(5000),
  maxTargetsPerCycle: z.number().int().min(1).max(200),
  /** Register once per model and target when tip is within this lead, and never at or after tip. */
  registrationLeadMinutes: z.number().int().min(15).max(24 * 60),
  minimumLeadMinutes: z.number().int().min(2).max(60),
  gradeAfterHours: z.number().min(1).max(48),
  seasonEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  models: z.array(modelSchema).min(1),
}).strict();
export type ShadowPlan = z.infer<typeof shadowPlanSchema>;

const inside = (root: string, p: string) => { const r = relative(resolve(root), resolve(root, p)); return !!r && !r.startsWith('..') && !isAbsolute(r); };

/** Validates a plan; throws with every reason. `root` is the repository/data root. */
export function validatePlan(plan: ShadowPlan, root = process.cwd()) {
  const errors: string[] = [];
  if (!inside(root, plan.journalPath) || !relative(resolve(root), resolve(root, plan.journalPath)).startsWith('.local/forecast-shadow/')) errors.push('JOURNAL_MUST_BE_UNDER_LOCAL_FORECAST_SHADOW');
  if (PRODUCTION_DATABASES.some(p => resolve(root, p) === resolve(root, plan.journalPath)) || resolve(root, plan.journalPath) === resolve(root, plan.sourcePath)) errors.push('JOURNAL_MUST_NOT_BE_A_PRODUCTION_DATABASE');
  if (plan.minimumLeadMinutes >= plan.registrationLeadMinutes) errors.push('LEAD_WINDOW_EMPTY');
  const ids = new Set<string>();
  for (const m of plan.models) {
    if (ids.has(m.id)) errors.push('DUPLICATE_MODEL:' + m.id); ids.add(m.id);
    errors.push(...validateModel(registryEntry(plan, m)).map(e => e + ':' + m.id));
    if (m.kind === 'M1' && m.role !== 'incumbent') errors.push('M1_IS_THE_INCUMBENT_REFERENCE');
    if (['EWA', 'SEASON_SHRUNK', 'PROJECTION_FIRST'].includes(m.kind) && m.role !== 'control') errors.push('PRE_REGISTERED_CONTROLS_ARE_CONTROLS:' + m.id);
    if (m.kind === 'MIXTURE') for (const c of m.components!) { const comp = plan.models.find(x => x.id === c); if (!comp || comp.kind === 'MIXTURE') errors.push('MIXTURE_COMPONENT_UNKNOWN:' + c); else if (!m.props.every(p => comp.props.includes(p))) errors.push('MIXTURE_COMPONENT_PROPS:' + c); }
  }
  if (!plan.models.some(m => m.kind === 'M1')) errors.push('INCUMBENT_M1_REQUIRED');
  if (errors.length) throw Error('FORECAST_SHADOW_PLAN_INVALID:' + errors.join(','));
  return plan;
}

/** Registry identity: the artifact hash covers everything that determines the forecast. */
export function registryEntry(plan: ShadowPlan, m: ShadowModel): FrozenModel {
  const code = m.kind === 'PROJECTION_FIRST' ? { projection: 'projection-first-rate-minutes/1.0.1', minutes: plan.frozenM1.modelId } : { m1: plan.frozenM1.modelId, statisticalSource: plan.frozenM1.sourceHash };
  return { id: m.id, artifactHash: hash({ kind: m.kind, props: m.props, code, components: m.components ?? null, weights: m.weights ?? null }), role: m.role, props: m.props, trainingCutoff: m.trainingCutoff, freezeAt: m.freezeAt, registeredAt: m.registeredAt, preRegistration: m.preRegistration };
}

/** Reads a plan. Returns null when no plan is given: the worker is disabled by default. */
export function readPlan(path: string | undefined, root = process.cwd()) {
  if (!path) return null;
  if (statSync(path).mode & 0o077) throw Error('PRIVATE_FORECAST_SHADOW_PLAN_REQUIRED');
  return validatePlan(shadowPlanSchema.parse(JSON.parse(readFileSync(path, 'utf8'))), root);
}
