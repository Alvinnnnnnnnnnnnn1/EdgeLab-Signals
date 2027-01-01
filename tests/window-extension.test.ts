import test from 'node:test'; import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { stageDeadline, checkpointDue, LEGACY_CHECKPOINT_WINDOW_MINUTES } from '../src/au-intelligence/policy';
import { windowExtensionPlan, extendCheckpointWindows } from '../src/au-intelligence/window-extension';

// TEST-ONLY fixtures: an in-memory jobs table, never a production database.
const startsAt = '2027-01-01T02:00:00.000Z', at = '2026-12-31T06:30:00.000Z';
const iso = (n: number) => new Date(n).toISOString();
function db() {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)'); d.exec('CREATE TABLE recurring_market_jobs(id TEXT PRIMARY KEY, event_id TEXT NOT NULL, stage TEXT NOT NULL, due_at TEXT NOT NULL, deadline TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, error TEXT)');
  const add = (id: string, stage: string, state = 'queued', deadline?: string, s = startsAt) => d.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,NULL)').run(id, 'TEST-E', stage, iso(checkpointDue(s, stage)), deadline ?? iso(stageDeadline(s, stage, LEGACY_CHECKPOINT_WINDOW_MINUTES)), state, JSON.stringify({ event: { id: 'TEST-E', startsAt: s } }));
  add('a', 'C-1100'); add('b', 'C-0900'); add('c', 'C-1100', 'complete'); d.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,NULL)').run('d', 'TEST-E', 'T-60', '2027-01-01T01:00:00.000Z', '2027-01-01T01:10:00.000Z', 'queued', JSON.stringify({ event: { id: 'TEST-E', startsAt } })); d.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,NULL)').run('e', 'TEST-E2', 'C-1100', '2026-12-31T06:35:00.000Z', '2026-12-31T06:55:00.000Z', 'queued', JSON.stringify({ event: { id: 'TEST-E2', startsAt: '2026-12-31T08:00:00.000Z' } }));
  add('f', 'C-0730', 'queued', iso(stageDeadline(startsAt, 'C-0730')));
  return d;
}
test('only queued legacy-window slate checks at least 10 minutes away are extended, with a record in the existing meta table', () => {
  const d = db();
  assert.deepEqual(windowExtensionPlan(d, at).map(p => p.job.id).sort(), ['a', 'b']);
  assert.deepEqual(windowExtensionPlan(d, at, ['C-1100']).map(p => p.job.id), ['a']);
  assert.throws(() => extendCheckpointWindows(d, at, { reference: 'x', instruction: 'y' }), /OWNER_REFERENCE_REQUIRED/);
  const r = extendCheckpointWindows(d, at, { reference: 'TEST-ONLY-OWNER', instruction: 'TEST-ONLY instruction' });
  assert.equal(r.extended.length, 2);
  const a = d.prepare("SELECT * FROM recurring_market_jobs WHERE id='a'").get() as any;
  assert.equal(a.deadline, iso(stageDeadline(startsAt, 'C-1100'))); assert.equal(Date.parse(a.deadline) - Date.parse(a.due_at), 60 * 60000);
  assert.equal((d.prepare("SELECT deadline FROM recurring_market_jobs WHERE id='c'").get() as any).deadline, iso(stageDeadline(startsAt, 'C-1100', 20)), 'completed check untouched');
  const rec = JSON.parse((d.prepare("SELECT value FROM meta WHERE key='lab:checkpoint-window-extension:a'").get() as any).value).body;
  assert.equal(rec.original.deadline, iso(stageDeadline(startsAt, 'C-1100', 20))); assert.equal(rec.newDeadline, a.deadline);
  assert.equal((d.prepare("SELECT count(*) n FROM sqlite_schema WHERE name NOT IN ('meta','recurring_market_jobs') AND name NOT LIKE 'sqlite_autoindex%'").get() as any).n, 0, 'no new schema objects');
  assert.equal(extendCheckpointWindows(d, at, { reference: 'TEST-ONLY-OWNER', instruction: 'TEST-ONLY instruction' }).extended.length, 0, 'idempotent');
});
