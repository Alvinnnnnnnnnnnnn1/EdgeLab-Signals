// Records the state needed for the before/after non-interference check:
// launchd PIDs of the EdgeLab services and the size and mtime of each
// production database and its -wal / -shm files. Read-only; it writes one
// small JSON file under .local/forecasting-review/.
//   node --import tsx scripts/forecasting-review/noninterference.ts <label>
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';

export const PRODUCTION_DBS = [
  '.local/signals.sqlite',
  '.local/trial-20261124/production-v4/engineering-shadow.sqlite',
  '.local/m1-inputs/challenger.sqlite',
  '.local/high-volume-20261128/opportunities.sqlite',
  '.local/v16-20261129/performance.sqlite',
  '.local/historical-evidence/retired-models.sqlite',
];

export function snapshot() {
  const services = execFileSync('launchctl', ['list'], { encoding: 'utf8' }).split('\n')
    .filter(l => l.includes('com.edgelab.signals.')).map(l => { const [pid, status, label] = l.trim().split(/\s+/); return { label, pid, status }; });
  const files = PRODUCTION_DBS.flatMap(db => ['', '-wal', '-shm'].map(s => db + s)).map(path => {
    if (!existsSync(path)) return { path, exists: false };
    const st = statSync(path); return { path, exists: true, bytes: st.size, mtime: st.mtime.toISOString() };
  });
  return { at: new Date().toISOString(), services, files };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const label = (process.argv[2] ?? 'snapshot').replace(/[^\w.-]/g, '_'), s = snapshot();
  mkdirSync('.local/forecasting-review', { recursive: true });
  const out = `.local/forecasting-review/noninterference-${s.at.replace(/[:.]/g, '-')}-${label}.json`;
  writeFileSync(out, JSON.stringify(s, null, 1));
  console.log(out);
  for (const f of s.files) if (f.exists && /-wal$/.test(f.path)) console.log(`${f.path}: ${(('bytes' in f ? f.bytes : 0)! / 1e6).toFixed(1)} MB`);
  console.log(s.services.map(x => `${x.label} ${x.pid}`).join('\n'));
}
