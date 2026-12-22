import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/core/store';
import { registeredEvents, finalSchedule } from '../src/research/reliability/finals';
import { labFinalEvents, resetLabFinalEvents, LAB_FINAL_LOOKBACK_MS } from '../src/research/reliability/lab-events';

const ev = (n: number, startsAt: string) => ({ id: 'bdl:nba:game:' + n, league: 'NBA', season: '2026', homeId: 'h', awayId: 'a', home: 'H', away: 'A', startsAt });
function journal(dir: string, picks: { event: ReturnType<typeof ev>; evaluation: string }[]) {
  const path = join(dir, 'v16.sqlite'), db = new DatabaseSync(path);
  db.exec("CREATE TABLE lab_picks(strategy TEXT,family_key TEXT,evaluation_id TEXT,event_id TEXT,slate TEXT,at_ms INTEGER,starts_ms INTEGER,odds REAL,side TEXT,shrunk_ev REAL,conservative_ev REAL,claimed REAL,policy_hash TEXT);CREATE TABLE paper_quote_evaluations(id TEXT PRIMARY KEY,at TEXT,a TEXT,b TEXT,c TEXT,body TEXT)");
  for (const [i, p] of picks.entries()) {
    db.prepare('INSERT INTO lab_picks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('no-injury-holds', 'f' + i, p.evaluation, p.event.id, '2026-12-22', Date.parse(p.event.startsAt) - 3600000, Date.parse(p.event.startsAt), 1.9, 'under', 0.05, 0.01, 0.55, 'h');
    db.prepare('INSERT OR IGNORE INTO paper_quote_evaluations VALUES (?,?,?,?,?,?)').run(p.evaluation, p.event.startsAt, '', '', '', JSON.stringify({ quote: { event: p.event, playerId: 'p' + i } }));
  }
  db.close(); return path;
}

test('finals: Strategy Lab games are registered for final collection (bounded, read-only, fail-soft)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lab-finals-')), env = process.env.EDGELAB_V16_JOURNAL;
  try {
    const at = '2026-12-22T05:00:00.000Z', recent = ev(1, '2026-12-22T00:00:00.000Z'), old = ev(2, new Date(Date.parse(at) - LAB_FINAL_LOOKBACK_MS - 3600000).toISOString()), future = ev(3, '2026-12-23T00:00:00.000Z');
    const path = journal(dir, [{ event: recent, evaluation: 'e1' }, { event: recent, evaluation: 'e2' }, { event: old, evaluation: 'e3' }, { event: future, evaluation: 'e4' }]);
    resetLabFinalEvents(); assert.deepEqual(labFinalEvents(at, path), [recent], 'one event per game, started within the lookback, not before tip');
    process.env.EDGELAB_V16_JOURNAL = path; resetLabFinalEvents();
    const s = new Store(':memory:');
    try {
      assert.deepEqual(registeredEvents(s, at).map(e => e.id), [recent.id]);
      const due = finalSchedule(s, at)[0]; assert.equal(due.event.id, recent.id); assert.equal(due.nextAt, new Date(Date.parse(recent.startsAt) + 105 * 60000).toISOString());
    } finally { s.close?.(); }
    resetLabFinalEvents(); assert.deepEqual(labFinalEvents(at, join(dir, 'missing.sqlite')), []);
    const broken = join(dir, 'broken.sqlite'); new DatabaseSync(broken).exec('CREATE TABLE lab_picks(x)'); resetLabFinalEvents(); assert.deepEqual(labFinalEvents(at, broken), [], 'no paper_quote_evaluations table: nothing, no throw');
    const bad = join(dir, 'bad.sqlite'), b = new DatabaseSync(bad); b.exec('CREATE TABLE lab_picks(x);CREATE TABLE paper_quote_evaluations(y)'); b.close(); resetLabFinalEvents(); assert.deepEqual(labFinalEvents(at, bad), [], 'unexpected schema: fail-soft');
  } finally { if (env === undefined) delete process.env.EDGELAB_V16_JOURNAL; else process.env.EDGELAB_V16_JOURNAL = env; resetLabFinalEvents(); rmSync(dir, { recursive: true, force: true }); }
});
