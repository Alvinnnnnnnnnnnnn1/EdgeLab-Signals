// Evaluation library (Phase 3, P1; designed in Phase 2 §3): frozen-model registry and evidence labelling.
// Pure functions, no I/O. The forecast-shadow worker (P9) stores registry rows; this module labels them.
//
// Rule: a player-game is UNTOUCHED evidence for a frozen model when its forecast was registered
// immutably before tip, after the model's freeze, by the registered artifact, for a game that starts
// after the freeze, and the date was not used in a later selection that picked this model.
// Inspecting outcomes after a freeze cannot change a frozen artifact, so it does not make dates
// SEEN for that model. Selecting one model among several on post-freeze dates does: those dates
// become SELECTION_SEEN for the selected model (the "best of five controls" problem).

export type Role = 'incumbent' | 'control' | 'challenger' | 'selection';
export interface FrozenModel {
  id: string;            // registry id, e.g. 'm1-pooled-minutes-rate-1.0.1'
  artifactHash: string;  // content hash of the exact artifact/code that produces forecasts
  role: Role;
  props: string[];
  trainingCutoff: string | null; // last outcome time the fit could see (null for fixed recipes)
  freezeAt: string;      // time after which the artifact can no longer change
  registeredAt: string;  // time the registry entry was written (must be >= freezeAt)
  preRegistration: string | null; // hash of the pre-registered evaluation plan, if any
  retiredAt?: string | null;
}
export interface SelectionEvent { at: string; candidates: string[]; chosen: string; datesUsed: string[]; reason: string }
export interface ForecastRecord { modelId: string; artifactHash: string; registeredAt: string; startsAt: string; date: string }
export type EvidenceLabel = 'UNTOUCHED' | 'SELECTION_SEEN' | 'BEFORE_FREEZE' | 'NOT_PREGAME' | 'ARTIFACT_MISMATCH' | 'UNREGISTERED' | 'RETIRED';

const t = (s: string) => Date.parse(s);

export function validateModel(m: FrozenModel) {
  const errors: string[] = [];
  if (!m.id || !m.artifactHash) errors.push('IDENTITY_REQUIRED');
  if (!Number.isFinite(t(m.freezeAt)) || !Number.isFinite(t(m.registeredAt))) errors.push('TIMES_REQUIRED');
  if (t(m.registeredAt) < t(m.freezeAt)) errors.push('REGISTERED_BEFORE_FREEZE');
  if (m.trainingCutoff !== null && !(t(m.trainingCutoff) <= t(m.freezeAt))) errors.push('TRAINING_CUTOFF_AFTER_FREEZE');
  if (!m.props.length) errors.push('PROPS_REQUIRED');
  return errors;
}

/** Evidence label of one registered forecast for the model that produced it. */
export function evidenceLabel(models: ReadonlyMap<string, FrozenModel>, selections: readonly SelectionEvent[], f: ForecastRecord): EvidenceLabel {
  const m = models.get(f.modelId);
  if (!m || validateModel(m).length) return 'UNREGISTERED';
  if (f.artifactHash !== m.artifactHash) return 'ARTIFACT_MISMATCH';
  if (!(t(f.registeredAt) < t(f.startsAt))) return 'NOT_PREGAME';
  if (m.retiredAt && t(f.registeredAt) >= t(m.retiredAt)) return 'RETIRED';
  if (!(t(f.startsAt) > t(m.freezeAt)) || t(f.registeredAt) < t(m.freezeAt)) return 'BEFORE_FREEZE';
  if (selections.some(s => s.chosen === m.id && s.datesUsed.includes(f.date))) return 'SELECTION_SEEN';
  return 'UNTOUCHED';
}

/** Dates that count as untouched evidence for a model, given the forecasts it registered. */
export function untouchedDates(models: ReadonlyMap<string, FrozenModel>, selections: readonly SelectionEvent[], forecasts: readonly ForecastRecord[], modelId: string) {
  const out = new Map<string, number>(), excluded: Record<string, number> = {};
  for (const f of forecasts) {
    if (f.modelId !== modelId) continue;
    const label = evidenceLabel(models, selections, f);
    if (label === 'UNTOUCHED') out.set(f.date, (out.get(f.date) ?? 0) + 1); else excluded[label] = (excluded[label] ?? 0) + 1;
  }
  return { dates: [...out.keys()].sort(), playerGames: [...out.values()].reduce((a, b) => a + b, 0), excluded };
}

/** A paired player-game counts for a challenger claim when the challenger's forecast is UNTOUCHED and the
 *  comparator was also frozen before the game. A comparator that was itself selected on these dates
 *  (SELECTION_SEEN) is allowed: that bias favours the comparator, so it is conservative for the challenger. */
export function pairedEligible(models: ReadonlyMap<string, FrozenModel>, selections: readonly SelectionEvent[], challenger: ForecastRecord, comparator: ForecastRecord) {
  const c = evidenceLabel(models, selections, comparator);
  return challenger.date === comparator.date && challenger.startsAt === comparator.startsAt && evidenceLabel(models, selections, challenger) === 'UNTOUCHED' && (c === 'UNTOUCHED' || c === 'SELECTION_SEEN');
}
