// Protected-window guard for the forecasting review.
//
// Before each read batch it evaluates production's own idle definition,
// `shadowIdle` (src/model-engineering/runtime.ts), which wraps
// `deploymentSafety` (src/production/deployment.ts). Those functions run
// against a read-only adapter on .local/signals.sqlite, never a `Store`
// (whose constructor can migrate). Any block means: end the current read
// transaction, sleep, and re-check. Reads never proceed through a block.
// `deploymentSafety` already blocks on market requests and on any market or
// source deadline within ten minutes.
import type { Store } from '../../src/core/store';
import { shadowIdle } from '../../src/model-engineering/runtime';
import { openReadOnly, sleepOutsideTransactions, type ReadOnlyDb } from './ro';

export interface GuardResult { at: string; safe: boolean; blocks: string[] }

/** Minimal read-only stand-in for the parts of `Store` that the safety checks use. */
export function readOnlyStoreAdapter(ro: ReadOnlyDb): Store {
  const adapter = {
    db: { prepare: (sql: string) => ({ get: (...p: never[]) => ro.get(sql, ...p), all: (...p: never[]) => ro.all(sql, ...p) }) },
    get<T>(key: string): T | null {
      const row = ro.get<{ value: string }>('SELECT value FROM meta WHERE key=?', key);
      return row ? JSON.parse(row.value) as T : null;
    },
  };
  return adapter as unknown as Store;
}

export function checkGuard(ro: ReadOnlyDb, at = new Date().toISOString()): GuardResult {
  const r = ro.batch(() => shadowIdle(readOnlyStoreAdapter(ro), at));
  return { at, safe: r.safe, blocks: r.blocks };
}

/**
 * Waits until production is idle. Returns the clear result, or the last
 * blocked result if `maxWaitMs` runs out (the caller must then stop reading).
 */
export async function waitForClear(ro: ReadOnlyDb, { pollMs = 30_000, maxWaitMs = 30 * 60_000, others = [] as ReadOnlyDb[], log = (_: GuardResult) => {} } = {}) {
  const started = Date.now();
  for (;;) {
    const r = checkGuard(ro);
    if (r.safe) return r;
    log(r);
    if (Date.now() - started >= maxWaitMs) return r;
    await sleepOutsideTransactions(pollMs, ro, ...others);
  }
}

export function openGuard(signalsPath = '.local/signals.sqlite') { return openReadOnly(signalsPath); }
