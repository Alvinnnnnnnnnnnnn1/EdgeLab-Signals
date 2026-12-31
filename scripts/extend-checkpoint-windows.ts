// Extend queued Lab slate checks planned before amendment 17 to the 60-minute window.
//   node --import tsx scripts/extend-checkpoint-windows.ts --db <signals.sqlite> --reference <owner reference> --instruction <owner words> [--stages C-1100,C-0900] [--apply]
// Without --apply it only lists what would change.
import { DatabaseSync } from 'node:sqlite';
import { windowExtensionPlan, extendCheckpointWindows } from '../src/au-intelligence/window-extension';
const arg = (k: string) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : undefined; };
const path = arg('db'); if (!path) throw Error('--db required');
const stages = arg('stages')?.split(','), at = new Date().toISOString(), db = new DatabaseSync(path);
db.exec('PRAGMA busy_timeout=30000');
if (!process.argv.includes('--apply')) { for (const p of windowExtensionPlan(db, at, stages)) console.log('PLAN', p.job.stage, p.job.event_id, p.job.due_at, p.from, '->', p.to); }
else { const r = extendCheckpointWindows(db, at, { reference: arg('reference') ?? '', instruction: arg('instruction') ?? '' }, stages); for (const x of r.extended) console.log('EXTENDED', x.stage, x.eventId, x.from, '->', x.to); console.log(JSON.stringify({ at: r.at, extended: r.extended.length, skipped: r.skipped.length })); }
db.close();
