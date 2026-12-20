// Appends the frozen quick E2 recipe (P6a) to the private forecast-shadow plan.
// Writes the plan atomically with mode 0600; touches no database. Restart only the
// forecast-shadow worker afterwards.
//   node --import tsx scripts/forecasting-review/add-quick-e2.ts .local/forecast-shadow/plan.json
import { renameSync, writeFileSync } from 'node:fs';
import { readPlan, registryEntry } from '../../src/forecast-shadow/plan';
import { withQuickE2, QUICK_E2_ARTIFACT_HASHES, QUICK_E2_MODELS } from '../../src/forecast-shadow/quick-e2';

const path = process.argv[2];
const plan = readPlan(path);
if (!plan) throw Error('PLAN_REQUIRED');
const next = withQuickE2(plan, new Date().toISOString());
for (const m of next.models.filter(x => QUICK_E2_MODELS.some(q => q.id === x.id))) if (registryEntry(next, m).artifactHash !== QUICK_E2_ARTIFACT_HASHES[m.id]) throw Error('QUICK_E2_ARTIFACT_HASH_MISMATCH:' + m.id);
const tmp = path + '.tmp';
writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600, flag: 'wx' });
renameSync(tmp, path);
console.log(JSON.stringify(next.models.slice(-QUICK_E2_MODELS.length).map(m => ({ id: m.id, props: m.props, components: m.components, weights: m.weights, registeredAt: m.registeredAt, artifactHash: registryEntry(next, m).artifactHash }))));
