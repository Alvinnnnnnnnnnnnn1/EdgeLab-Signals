import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { EngineeringJournal } from '../src/model-engineering/journal';
test('evidence-bound holds survive journal restart and retain first observation and changed evidence', () => {
  mkdirSync('.local', { recursive: true });
  const dir = mkdtempSync(resolve('.local/hold-idempotence-')), file = dir + '/engineering-shadow.sqlite';
  let at = '2026-12-14T01:00:00Z', j = new EngineeringJournal(file, true, () => at);
  try {
    const target = { id: 'TEST_ONLY' }, evidence = { finalRef: { id: 'TEST_ONLY_A', bodyHash: 'A' } };
    j.hold(target, 'UNKNOWN_PARTICIPATION_OR_STAT', evidence);
    const original = j.db.prepare('SELECT body FROM engineering_holds').get()!.body;
    j.close(); j = new EngineeringJournal(file, true, () => at); at = '2026-12-14T02:00:00Z';
    j.hold(target, 'UNKNOWN_PARTICIPATION_OR_STAT', evidence);
    assert.equal(j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n, 1);
    assert.equal(j.db.prepare('SELECT body FROM engineering_holds').get()!.body, original);
    j.hold(target, 'UNKNOWN_PARTICIPATION_OR_STAT', { finalRef: { ...evidence.finalRef, bodyHash: 'B' } });
    assert.equal(j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n, 2);
    j.hold(target, 'MISSING_FINAL', { finalRef: null });
    assert.equal(j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n, 3);
    assert.throws(() => j.db.prepare('DELETE FROM engineering_holds').run(), /immutable/);
  } finally { j.close(); rmSync(dir, { recursive: true, force: true }); }
});
