// Entry point: node --import tsx src/forecast-shadow/service.ts <plan.json>
// Disabled by default: with no plan, or a plan whose `enabled` is not true, it exits
// without opening any database. Network access is disabled for the whole process.
import { randomUUID } from 'node:crypto';
import { readPlan } from './plan';
import { ShadowJournal } from './journal';
import { openSource, loadFrozenEngine, registerModels, shadowCycle } from './worker';

export function disableNetwork() {
  const blocked = () => { throw Error('FORECAST_SHADOW_NETWORK_DISABLED'); };
  (globalThis as any).fetch = blocked;
}

const LEASE_MS = 10 * 60000;
export function acquireLease(j: ShadowJournal, pid = process.pid, now = Date.now()) {
  const prior = j.meta<{ pid: number; token: string; expiresAt: string }>('owner');
  if (prior && Date.parse(prior.expiresAt) > now && prior.pid !== pid) { try { process.kill(prior.pid, 0); return null; } catch { /* stale owner */ } }
  const lease = { pid, token: randomUUID(), expiresAt: new Date(now + LEASE_MS).toISOString() };
  j.setMeta('owner', lease); return lease;
}

export async function main(planPath = process.argv[2]) {
  disableNetwork();
  const plan = readPlan(planPath);
  if (!plan || plan.enabled !== true) { console.log(JSON.stringify({ at: new Date().toISOString(), state: 'FORECAST_SHADOW_DISABLED' })); return; }
  const engine = await loadFrozenEngine(plan), journal = new ShadowJournal(plan.journalPath, plan.capBytes), source = openSource(plan.sourcePath);
  let stopping = false; const stop = () => { stopping = true; }; process.once('SIGTERM', stop); process.once('SIGINT', stop);
  try {
    if (!acquireLease(journal)) throw Error('FORECAST_SHADOW_ALREADY_RUNNING');
    registerModels(plan, journal);
    while (!stopping) {
      const lease = acquireLease(journal); if (!lease) throw Error('FORECAST_SHADOW_LEASE_LOST');
      const r = shadowCycle({ plan, source, journal, engine });
      journal.setMeta('heartbeat', { ...r, pid: process.pid, bytes: journal.bytesUsed(), cap: plan.capBytes });
      console.log(JSON.stringify(r));
      for (let waited = 0; waited < plan.cycleSeconds * 1000 && !stopping; waited += 1000) await new Promise(res => setTimeout(res, 1000));
    }
  } finally { source.db.close(); journal.close(); }
}

if (process.argv[1]?.endsWith('forecast-shadow/service.ts')) main().catch(e => { console.error(String(e)); process.exitCode = 1; });
