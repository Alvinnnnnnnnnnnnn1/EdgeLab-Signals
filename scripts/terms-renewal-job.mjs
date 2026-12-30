// launchd entry for the daily settlement-terms renewal (terms-renewal-job/1, owner request of 30 Dec 2026).
// Exact renewal only (identical content), applied; anything changed is listed for owner review. One run, then exits.
import { appendFileSync, mkdirSync } from 'node:fs';
const { Store } = await import('../src/core/store.ts');
const { loadConfig } = await import('../src/core/config.ts');
const { runRenewalJob } = await import('../src/v16/terms-renewal.ts');
mkdirSync('.local/logs', { recursive: true, mode: 0o700 });
const log = x => appendFileSync('.local/logs/terms-renewal.jsonl', JSON.stringify({ at: new Date().toISOString(), ...x }) + '\n', { mode: 0o600 });
const store = new Store(process.env.EDGELAB_DB ?? loadConfig().database);
try { log({ status: await runRenewalJob(store) }); }
catch (e) { log({ error: String(e?.message ?? e).slice(0, 300) }); process.exitCode = 1; }
finally { store.close(); }
