// P6a quick E2: a frozen recipe with no new modelling. Fixed-weight PMF mixtures of
// forecasts the shadow worker already produces. The weights are fixed here and copied
// into the private plan once; the worker reads them only from that plan, never estimates
// them. Pre-registration: docs/forecasting-review/preregistrations/quick-e2.md.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DEFAULT_PLAN, type ForecastPlan } from '../forecast-eval/gate';
import { validatePlan, type ShadowModel, type ShadowPlan } from './plan';

/** After this time the recipe can no longer change. */
export const QUICK_E2_FREEZE_AT = '2026-12-20T13:45:00.000Z';
/** Ids of the day-one models in the installed plan (P10). */
export const QUICK_E2_COMPONENTS = { m1: 'm1-pooled-minutes-rate-1.0.1', ewa: 'ewa-control', seasonShrunk: 'season-shrunk-control' } as const;
const COMPONENT_KINDS: Record<string, ShadowModel['kind']> = { [QUICK_E2_COMPONENTS.m1]: 'M1', [QUICK_E2_COMPONENTS.ewa]: 'EWA', [QUICK_E2_COMPONENTS.seasonShrunk]: 'SEASON_SHRUNK' };

export const QUICK_E2_PREREGISTRATION_PATH = 'docs/forecasting-review/preregistrations/quick-e2.md';
/** sha256 of the pre-registration document's bytes. */
export const QUICK_E2_PREREGISTRATION_HASH = '6759a2844ad986521e308a2d1f3c79a480d71a748b009578f31636617cd1affd';
/** The code that will compute the gate, pinned by content (sha256 over the files in this order). */
export const QUICK_E2_ANALYSIS_CODE = ['src/forecast-eval/gate.ts', 'src/forecast-eval/cluster.ts', 'src/forecast-eval/scoring.ts', 'src/forecast-eval/registry.ts'] as const;
export const QUICK_E2_ANALYSIS_CODE_HASH = '7524a5cafd13e6ec1643a38eefbfd6f9d60752f1b6ea3ab14e7ec87ff9aeaecd';

/**
 * Owner choice, 20 Dec 2026: threes uses EWA and season-shrunk only, equal weights.
 * Informed by Phase 1 data (M1 threes CRPS about 8% worse than EWA on seen dates), so it is a
 * selection on seen dates. Every date used is before the freeze, so later dates stay untouched;
 * the choice is recorded here and in the pre-registration, and no claim is made for threes.
 */
export const QUICK_E2_THREES_SELECTION = {
  at: '2026-12-20', by: 'owner', candidates: ['M1 + EWA + season-shrunk', 'EWA + season-shrunk'], chosen: 'EWA + season-shrunk',
  datesUsed: 'Phase 1 scored dates, 25 Nov - 19 Dec 2026 (all before the freeze)', reason: 'Owner choice informed by Phase 1 data: M1 threes is not used in production and scored about 8% worse in CRPS than EWA',
} as const;

const recipe = (id: string, props: ShadowModel['props'], components: string[], trainingCutoff: string | null): Omit<ShadowModel, 'registeredAt'> => ({
  id, kind: 'MIXTURE', role: 'challenger', props, freezeAt: QUICK_E2_FREEZE_AT, trainingCutoff, preRegistration: QUICK_E2_PREREGISTRATION_HASH,
  components, weights: components.map(() => 1 / components.length),
});

export const QUICK_E2_MODELS: readonly Omit<ShadowModel, 'registeredAt'>[] = Object.freeze([
  // M1's training cutoff is the latest outcome any component could see.
  recipe('quick-e2-pts-reb-ast', ['points', 'rebounds', 'assists'], [QUICK_E2_COMPONENTS.m1, QUICK_E2_COMPONENTS.ewa, QUICK_E2_COMPONENTS.seasonShrunk], '2026-11-23T00:00:00.000Z'),
  recipe('quick-e2-threes', ['threes'], [QUICK_E2_COMPONENTS.ewa, QUICK_E2_COMPONENTS.seasonShrunk], null),
]);

/** Registry artifact hashes for the installed plan's frozen M1 (rebuilt bit-identically by the tests). */
export const QUICK_E2_FROZEN_M1 = { modelId: '46b6bf59eba812071c08b223264b431d0a5637ebe0e9fc7e50a0febe36030850', sourceHash: 'e48c36e476f99e3153a4fddbd9e39f1bc6810444bb6fba3105695933e227c59e' } as const;
export const QUICK_E2_ARTIFACT_HASHES: Readonly<Record<string, string>> = Object.freeze({ 'quick-e2-pts-reb-ast': 'fc15d1d09d31d55557a387cb7fc652b79d9d94f33045b22617c7985bfd2a7b9e', 'quick-e2-threes': 'd912586e066103798a45ad52374a36cecc2f84124e64474f636f27cc093f952e' });

/** Gate plans (Phase 2 §5, §7, §11.1). Points, rebounds and assists are claimed; threes is not. */
export const QUICK_E2_GATE_PLAN: ForecastPlan = { ...DEFAULT_PLAN, id: 'quick-e2-pts-reb-ast/1', allProps: ['points', 'rebounds', 'assists'], claimedProps: ['points', 'rebounds', 'assists'], plannedDates: 40 };
export const QUICK_E2_THREES_GATE_PLAN: ForecastPlan = { ...DEFAULT_PLAN, id: 'quick-e2-threes/1', allProps: ['threes'], claimedProps: [], plannedDates: 40 };

export const sha256File = (paths: readonly string[], root = process.cwd()) => { const h = createHash('sha256'); for (const p of paths) h.update(readFileSync(`${root}/${p}`)); return h.digest('hex'); };

/** Returns the plan with quick E2 appended as a challenger, registered at `registeredAt`. */
export function withQuickE2(plan: ShadowPlan, registeredAt: string, root = process.cwd()): ShadowPlan {
  if (!(Date.parse(registeredAt) >= Date.parse(QUICK_E2_FREEZE_AT))) throw Error('QUICK_E2_REGISTERED_BEFORE_FREEZE');
  for (const [id, kind] of Object.entries(COMPONENT_KINDS)) { const m = plan.models.find(x => x.id === id); if (!m || m.kind !== kind) throw Error('QUICK_E2_COMPONENT_MISSING:' + id); }
  if (plan.models.some(m => QUICK_E2_MODELS.some(q => q.id === m.id))) throw Error('QUICK_E2_ALREADY_IN_PLAN');
  return validatePlan({ ...plan, models: [...plan.models, ...QUICK_E2_MODELS.map(m => ({ ...m, props: [...m.props], components: [...m.components!], weights: [...m.weights!], registeredAt }))] }, root);
}
