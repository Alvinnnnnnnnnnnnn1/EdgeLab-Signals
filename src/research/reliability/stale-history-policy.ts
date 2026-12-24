/** Stale-history guard constants (no imports, so the Lab policy and client code can read them). See stale-history.ts. */
export const STALE_HISTORY = Object.freeze({
  version: 'lab-previous-game/1',
  finishMinutes: 180,
  alertAfterMinutes: 360,
  lookbackHours: 168,
});
