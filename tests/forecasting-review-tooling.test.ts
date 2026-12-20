import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertReadOnlySql, openReadOnly, readOnlyAuthorizer, sleepOutsideTransactions, ReadOnlyViolation } from '../scripts/forecasting-review/ro';
import { checkGuard } from '../scripts/forecasting-review/guard';

function fixture(setup: (db: DatabaseSync) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'fr-tooling-')), path = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(path); db.exec('PRAGMA journal_mode=WAL'); setup(db); db.close();
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const allowed = [
  'SELECT 1', 'select * from t where a = ?', "WITH x AS (SELECT 1 AS a) SELECT a FROM x", 'SELECT 1;',
  'PRAGMA busy_timeout', 'PRAGMA busy_timeout = 100', 'PRAGMA table_info(t)', 'PRAGMA table_xinfo(t)', 'PRAGMA index_list(t)',
  'PRAGMA index_info(i)', 'PRAGMA foreign_key_list(t)', 'PRAGMA schema_version', 'PRAGMA page_count', 'PRAGMA journal_mode', 'PRAGMA main.table_info(t)',
];
const rejected = [
  'INSERT INTO t VALUES (1)', 'UPDATE t SET a=1', 'DELETE FROM t', 'REPLACE INTO t VALUES (1)', 'CREATE TABLE z(a)', 'DROP TABLE t', 'ALTER TABLE t ADD b',
  "ATTACH 'x.db' AS x", 'DETACH x', 'VACUUM', 'ANALYZE', 'REINDEX', 'WITH x AS (SELECT 1) DELETE FROM t', 'SELECT 1; DELETE FROM t',
  'PRAGMA journal_mode = DELETE', 'PRAGMA user_version = 5', 'PRAGMA schema_version = 1', 'PRAGMA wal_checkpoint', 'PRAGMA wal_checkpoint(TRUNCATE)',
  'PRAGMA optimize', 'PRAGMA incremental_vacuum', 'PRAGMA query_only = 0', 'PRAGMA writable_schema = 1', 'PRAGMA busy_timeout = abc', 'PRAGMA journal_mode(DELETE)', '',
];

test('read-only SQL allowlist accepts reads and read-only PRAGMAs', () => {
  for (const sql of allowed) assert.doesNotThrow(() => assertReadOnlySql(sql), sql);
});

test('read-only SQL allowlist rejects every write, including writable PRAGMAs', () => {
  for (const sql of rejected) assert.throws(() => assertReadOnlySql(sql), ReadOnlyViolation, sql);
});

test('read-only connection runs allowed statements and blocks writes at every layer', () => {
  const f = fixture(db => { db.exec('CREATE TABLE t(a INTEGER); CREATE INDEX i ON t(a); INSERT INTO t VALUES (1),(2),(3)'); });
  try {
    const ro = openReadOnly(f.path, { maxRows: 2 });
    for (const sql of ['PRAGMA table_info(t)', 'PRAGMA index_list(t)', 'PRAGMA schema_version', 'PRAGMA journal_mode', 'PRAGMA page_count']) assert.doesNotThrow(() => ro.all(sql), sql);
    assert.equal(ro.get<{ n: number }>('SELECT count(*) AS n FROM t')!.n, 3);
    assert.throws(() => ro.all('SELECT a FROM t'), /batch bound/);
    assert.deepEqual(ro.all('SELECT a FROM t ORDER BY a LIMIT 2').map(r => r.a), [1, 2]);
    for (const sql of rejected.filter(Boolean)) assert.throws(() => ro.all(sql), sql);
    ro.close();
    const check = new DatabaseSync(f.path, { readOnly: true });
    assert.equal((check.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n, 3);
    check.close();
  } finally { f.cleanup(); }
});

test('authorizer denies writes on a writable connection, independently of the text check', () => {
  const f = fixture(db => { db.exec('CREATE TABLE t(a)'); });
  try {
    const db = new DatabaseSync(f.path);
    db.setAuthorizer(readOnlyAuthorizer);
    assert.doesNotThrow(() => db.prepare('SELECT * FROM t').all());
    assert.doesNotThrow(() => db.prepare('PRAGMA table_info(t)').all());
    for (const sql of ['INSERT INTO t VALUES (1)', 'UPDATE t SET a=2', 'DELETE FROM t', 'CREATE TABLE z(a)', 'DROP TABLE t', 'PRAGMA user_version = 3', 'PRAGMA wal_checkpoint', "ATTACH ':memory:' AS m", 'VACUUM'])
      assert.throws(() => db.exec(sql), /not authorized|authoriz/i, sql);
    db.close();
    const check = new DatabaseSync(f.path, { readOnly: true });
    assert.equal((check.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n, 0);
    assert.equal((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 0);
    check.close();
  } finally { f.cleanup(); }
});

test('batches end their read transaction and sleeping inside one is refused', async () => {
  const f = fixture(db => { db.exec('CREATE TABLE t(a); INSERT INTO t VALUES (1)'); });
  try {
    const ro = openReadOnly(f.path);
    let inside = false;
    ro.batch(() => { inside = ro.inTransaction; ro.get('SELECT a FROM t'); });
    assert.equal(inside, true);
    assert.equal(ro.inTransaction, false);
    assert.throws(() => ro.batch(() => { throw new Error('boom'); }), /boom/);
    assert.equal(ro.inTransaction, false, 'transaction ended after a thrown batch');
    await sleepOutsideTransactions(1, ro);
    await assert.rejects(() => ro.batch(() => sleepOutsideTransactions(1, ro)), ReadOnlyViolation);
    assert.equal(ro.inTransaction, false);
    ro.close();
  } finally { f.cleanup(); }
});

function safetyFixture(extra: (db: DatabaseSync, now: string, soon: string, later: string) => void) {
  return fixture(db => {
    db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE leases(name TEXT PRIMARY KEY, expires_at TEXT);
      CREATE TABLE recurring_market_jobs(id TEXT, state TEXT, deadline TEXT, due_at TEXT);
      CREATE TABLE research_jobs(id TEXT, state TEXT, deadline TEXT, next_at TEXT);
      CREATE TABLE experimental_outbox(id TEXT, state TEXT, at TEXT);
      CREATE TABLE quota(id TEXT, provider TEXT, outcome TEXT);`);
    const now = new Date(), iso = (ms: number) => new Date(now.getTime() + ms).toISOString();
    const put = (k: string, v: unknown) => db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run(k, JSON.stringify(v));
    put('live:worker', { at: iso(-10_000), state: 'idle' }); put('recurring:worker', { at: iso(-10_000), state: 'idle' }); put('reliable:active', true);
    db.prepare('INSERT INTO leases VALUES (?,?)').run('live-worker', iso(120_000));
    extra(db, iso(0), iso(5 * 60_000), iso(60 * 60_000));
  });
}

test('guard is clear when production is idle', () => {
  const f = safetyFixture(() => {});
  try { const ro = openReadOnly(f.path); const r = checkGuard(ro); assert.equal(r.safe, true, r.blocks.join()); assert.equal(ro.inTransaction, false); ro.close(); } finally { f.cleanup(); }
});

const blockingCases: [string, (db: DatabaseSync, now: string, soon: string, later: string) => void][] = [
  ['MARKET_REQUEST_OR_IMMINENT_DEADLINE', (db, now, soon, later) => db.prepare("INSERT INTO recurring_market_jobs VALUES ('j','queued',?,?)").run(later, soon)],
  ['MARKET_REQUEST_OR_IMMINENT_DEADLINE', db => db.prepare("INSERT INTO recurring_market_jobs VALUES ('j','requesting',NULL,NULL)").run()],
  ['SHADOW_SOURCE_OR_IMMINENT_DEADLINE', db => db.prepare("INSERT INTO research_jobs VALUES ('r','running',NULL,NULL)").run()],
  ['TELEGRAM_SENDING', (db, now) => db.prepare("INSERT INTO experimental_outbox VALUES ('o','sending',?)").run(now)],
  ['UNRESOLVED_PAID_RESERVATION', db => db.prepare("INSERT INTO quota VALUES ('q','odds','reserved')").run()],
  ['MARKET_CYCLE_OR_DELIVERY_OWNED', (db, now, soon) => db.prepare("INSERT INTO leases VALUES ('experimental-cycle',?)").run(soon)],
  ['SOURCE_OR_ANALYTICS_CHILD_OWNED', (db, now, soon) => db.prepare("INSERT INTO leases VALUES ('reliable-source-task',?)").run(soon)],
  ['STALE_live:worker', db => db.prepare("UPDATE meta SET value=? WHERE key='live:worker'").run(JSON.stringify({ at: '2000-01-01T00:00:00.000Z', state: 'idle' }))],
  ['ORIGINAL_SHADOW_NOT_HEALTHY', db => db.prepare("DELETE FROM leases WHERE name='live-worker'").run()],
];

for (const [reason, setup] of blockingCases) {
  test(`guard blocks on ${reason}`, () => {
    const f = safetyFixture(setup);
    try { const ro = openReadOnly(f.path); const r = checkGuard(ro); assert.equal(r.safe, false); assert.ok(r.blocks.includes(reason), r.blocks.join()); ro.close(); } finally { f.cleanup(); }
  });
}

import { scoreCount, pitHistogram, overProbability } from '../src/forecast-eval/scoring';
import { devigMultiplicative, devigPower } from '../scripts/forecasting-review/scoring';
import { scoreOne } from '../src/research/scoring';
import { negativeBinomial } from '../src/research/distributions';

test('count scores match the existing scorer for CRPS, NLL and legacy 80% coverage', () => {
  for (const [mean, variance] of [[2.3, 3.1], [11.4, 30], [0.6, 0.9], [24, 70]]) {
    const pmf = negativeBinomial(mean, variance);
    for (const y of [0, 1, 3, 7, 15, 30]) {
      const a = scoreCount(pmf, y), b = scoreOne(pmf, y, [0.5]);
      assert.ok(Math.abs(a.crps - b.crps) < 1e-9, `crps ${mean} ${y}`);
      assert.ok(Math.abs(a.logScore - b.nll) < 1e-9, `nll ${mean} ${y}`);
      assert.equal(a.legacyCover80, b.covered80, `cover ${mean} ${y}`);
    }
  }
});

test('PIT-based coverage is nominal for a calibrated count forecast while legacy coverage is inflated', () => {
  const pmf = negativeBinomial(2.2, 3.5);
  let c50 = 0, c80 = 0, c95 = 0, legacy = 0;
  const rows = pmf.map((p, y) => ({ p, s: scoreCount(pmf, y) })).filter(r => r.p > 0);
  for (const r of rows) { c50 += r.p * r.s.cover50; c80 += r.p * r.s.cover80; c95 += r.p * r.s.cover95; legacy += r.p * r.s.legacyCover80; }
  assert.ok(Math.abs(c50 - .5) < 1e-6 && Math.abs(c80 - .8) < 1e-6 && Math.abs(c95 - .95) < 1e-6, `${c50} ${c80} ${c95}`);
  assert.ok(legacy > .85, `legacy coverage ${legacy} should exceed nominal for a low-count forecast`);
  // Expected non-randomised PIT histogram is flat under calibration.
  const hist = new Array(10).fill(0);
  for (const r of rows) pitHistogram([r.s]).forEach((v, i) => hist[i] += r.p * v);
  for (const v of hist) assert.ok(Math.abs(v - .1) < 1e-6, String(v));
});

test('de-vig helpers return fair probabilities that sum to one across sides', () => {
  const m = devigMultiplicative(1.87, 1.95), p = devigPower(1.87, 1.95);
  assert.ok(m > .5 && m < .53 && p > .5 && p < .53, `${m} ${p}`);
  assert.ok(Math.abs(devigPower(1.87, 1.95) + devigPower(1.95, 1.87) - 1) < 1e-6);
  assert.deepEqual(overProbability([.2, .3, .5], 1), { over: .5, push: .3 });
});

test('logistic recovers known coefficients and the line collapse drops integer lines', async () => {
  const { logistic, collapse } = await import('../scripts/forecasting-review/analyse-market');
  const { rng } = await import('../src/research/distributions');
  const random = rng(7), xs: number[][] = [], ys: number[] = [];
  for (let i = 0; i < 20000; i++) { const x = random() * 4 - 2, p = 1 / (1 + Math.exp(-(0.3 + 1.5 * x))); xs.push([x]); ys.push(random() < p ? 1 : 0); }
  const b = logistic(xs, ys)!;
  assert.ok(Math.abs(b[0] - 0.3) < 0.08 && Math.abs(b[1] - 1.5) < 0.1, String(b));
  const base = { kind: 'pair' as const, d: '2026-12-01', fx: 'f', pl: 'p', prop: 'points', market: 'player_points', hoursBefore: 1, pushOver: 0, minutes: 30, y: 20 };
  const lines = collapse([
    { ...base, book: 'a', line: 19.5, overOdds: 1.9, underOdds: 1.9, pOver: .6, pUnder: .4 },
    { ...base, book: 'b', line: 19.5, overOdds: 2.0, underOdds: 1.8, pOver: .6, pUnder: .4 },
    { ...base, book: 'a', line: 20, overOdds: 1.9, underOdds: 1.9, pOver: .5, pUnder: .4 },
  ]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].books, 2); assert.equal(lines[0].y, 1); assert.equal(lines[0].type, 'standard');
  assert.ok(Math.abs(lines[0].pMkt - (0.5 + (1 / 2 / (1 / 2 + 1 / 1.8))) / 2) < 1e-9);
});

test('history adapter serves only the production logs query, as of the cutoff, newest first', async () => {
  const { historyAdapter } = await import('../scripts/forecasting-review/extract-projection');
  const { hash } = await import('../src/core/domain');
  const receipt = { hash: 'r1', provider: 'x' };
  const logs = new Map([['p', [
    { id: 'a', observedAt: '2026-12-01T00:00:00Z', body: '{"n":1}' },
    { id: 'c', observedAt: '2026-12-03T00:00:00Z', body: '{"n":3}' },
    { id: 'b', observedAt: '2026-12-03T00:00:00Z', body: '{"n":2}' },
    { id: 'd', observedAt: '2026-12-05T00:00:00Z', body: '{"n":4}' },
  ]]]);
  const a = historyAdapter(logs, new Set(['r1']), new Set([hash(receipt)]));
  const sql = 'SELECT id,body FROM logs WHERE player_id=? AND observed_at<=? ORDER BY observed_at DESC,id DESC';
  assert.deepEqual(a.db.prepare(sql).all('p', '2026-12-04T00:00:00Z').map(r => r.id), ['c', 'b', 'a']);
  assert.deepEqual(a.db.prepare(sql).all('q', '2026-12-04T00:00:00Z'), []);
  assert.throws(() => a.db.prepare('SELECT * FROM logs'), /ADAPTER_UNEXPECTED_SQL/);
  assert.equal(a.hasReceipt(receipt), true);
  assert.equal(a.hasReceipt({ hash: 'r1', provider: 'y' }), false);
  assert.equal(a.hasReceipt({ hash: 'r2', provider: 'x' }), false);
});

test('side collapse keeps decided sides, averages books and conditions on no push', async () => {
  const { collapseSides } = await import('../scripts/forecasting-review/analyse-projection');
  const base = { kind: 'quote' as const, d: '2026-12-01', fx: 'f', pl: 'p', prop: 'points', market: 'player_points_alternate', line: 19.5, side: 'over' as const, oppOdds: null, hoursBefore: 1, trial: null, projEV: 0, projConsEV: 0, prodPush: 0, gates: {}, minutes: 30 };
  const lines = collapseSides([
    { ...base, book: 'a', odds: 2, projWin: .5, projPush: 0, prodWin: .4, result: 'won' },
    { ...base, book: 'b', odds: 2.5, projWin: .6, projPush: 0, prodWin: .5, result: 'won' },
    { ...base, book: 'c', line: 20, odds: 2, projWin: .4, projPush: .2, prodWin: .4, result: 'push' },
    { ...base, book: 'c', line: 21, odds: 2, projWin: .4, projPush: .2, prodWin: .4, result: 'lost' },
  ]);
  assert.equal(lines.length, 2);
  const a = lines.find(l => l.hit === 1)!, b = lines.find(l => l.hit === 0)!;
  assert.ok(Math.abs(a.proj - .55) < 1e-12 && Math.abs(a.prod! - .45) < 1e-12 && Math.abs(a.implied - .45) < 1e-12);
  assert.ok(Math.abs(b.proj - .5) < 1e-12);
  assert.equal(a.type, 'alternate'); assert.equal(a.mkt, null);
});
