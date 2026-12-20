// P9 fidelity check (read-only, guarded): M1 PMFs computed by the forecast-shadow worker's
// frozen engine must equal the M1 trial journal's stored PMFs exactly, for a bounded sample of
// stored forecasts (default 200) across at least 10 dates.
//   node --import tsx scripts/forecasting-review/check-shadow-fidelity.ts <frozen-m1-root> <frozen-m1.json> [n] [days]
// Aggregates only are printed and written to .local/forecasting-review/shadow-fidelity.json.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { openReadOnly } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';
import { openSource, loadFrozenEngine } from '../../src/forecast-shadow/worker';

const JOURNAL = '.local/trial-20261124/production-v4/engineering-shadow.sqlite', SOURCE = '.local/signals.sqlite';

async function main() {
  const [root, modelPath] = process.argv.slice(2, 4), n = Number(process.argv[4] ?? 200), days = Number(process.argv[5] ?? 12);
  if (!root || !modelPath) throw Error('usage: check-shadow-fidelity.ts <frozen-m1-root> <frozen-m1.json> [n] [days]');
  const artifact = JSON.parse(readFileSync(modelPath, 'utf8'));
  const engine = await loadFrozenEngine({ frozenM1: { root, modelPath, modelId: artifact.id, sourceHash: artifact.sourceHash } } as any);
  const guard = openGuard(), j = openReadOnly(JOURNAL), objects = new ObjectReader(j);
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime(), perDay = Math.ceil(n / days), samples: any[] = [];
  for (let i = days; i >= 1 && samples.length < n; i--) {
    const from = new Date(today - i * 86400000).toISOString(), to = new Date(today - (i - 1) * 86400000).toISOString();
    const r = await waitForClear(guard, { others: [j] }); if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
    const rows = j.batch(() => j.all<{ id: string; registered_at: string; prop: string; as_of: string; body: string }>('SELECT id, registered_at, prop, as_of, body FROM engineering_predictions WHERE registered_at >= ? AND registered_at < ? AND model_id = ? ORDER BY registered_at, id LIMIT ?', from, to, engine.modelId, perDay).map(x => ({ ...x, decoded: objects.decode(x.body) })));
    for (const x of rows) samples.push({ id: x.id, date: from.slice(0, 10), prop: x.prop, asOf: x.decoded.asOf, event: x.decoded.state.event, playerId: x.decoded.state.playerId, teamId: x.decoded.state.teamId, stored: x.decoded.distribution });
  }
  j.close();
  const source = openSource(SOURCE), r = await waitForClear(guard, { maxWaitMs: 6 * 3600_000 }); if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
  const maxAsOf = samples.reduce((m, s) => s.asOf > m ? s.asOf : m, '');
  source.db.exec('BEGIN DEFERRED');
  let rows: any[];
  try { rows = engine.retainedRows(source, maxAsOf); } finally { source.db.exec('COMMIT'); }
  source.db.close(); guard.close();
  let exact = 0, maxDiff = 0, missing = 0; const byDate = new Map<string, { n: number; exact: number }>(), mismatches: { date: string; prop: string; maxDiff: number }[] = [];
  for (const s of samples) {
    const asOfRows = rows.filter(x => x.log.observedAt <= s.asOf), f = engine.generationFeatures(asOfRows, s.asOf)({ event: s.event, playerId: s.playerId, teamId: s.teamId }, s.prop);
    const d = byDate.get(s.date) ?? { n: 0, exact: 0 }; d.n++; byDate.set(s.date, d);
    if (!f) { missing++; continue; }
    f.cutoff = s.asOf;
    const pmf = engine.predictM1(f, engine.artifact)!.pmf, diff = Math.max(pmf.length === s.stored.length ? 0 : 1, ...pmf.map((x: number, k: number) => Math.abs(x - (s.stored[k] ?? 0))));
    if (pmf.length === s.stored.length && pmf.every((x: number, k: number) => x === s.stored[k])) { exact++; d.exact++; } else { mismatches.push({ date: s.date, prop: s.prop, maxDiff: diff }); maxDiff = Math.max(maxDiff, diff); }
  }
  const out = { at: new Date().toISOString(), modelId: engine.modelId, sampled: samples.length, dates: byDate.size, exact, missingFeatures: missing, mismatched: mismatches.length, maxAbsDiff: maxDiff, byDate: Object.fromEntries(byDate), mismatchesByProp: mismatches.reduce((m: any, x) => { m[x.prop] = (m[x.prop] ?? 0) + 1; return m; }, {}) };
  mkdirSync('.local/forecasting-review', { recursive: true }); writeFileSync('.local/forecasting-review/shadow-fidelity.json', JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}
main().catch(e => { console.error(String(e)); process.exitCode = 1; });
