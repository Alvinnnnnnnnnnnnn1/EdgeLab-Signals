// Read-only access to production SQLite databases for the forecasting review.
//
// Three independent layers keep every call read-only:
//   1. the connection is opened with { readOnly: true };
//   2. each statement must pass a text allowlist (SELECT / WITH … SELECT and a
//      fixed set of read-only PRAGMAs; `PRAGMA busy_timeout = n` is the only
//      assignment allowed);
//   3. a SQLite authorizer denies every action except reads, selects,
//      functions, recursive CTEs, read-only PRAGMAs and transaction control.
//
// Reads happen in short transactions: `batch()` opens a deferred read
// transaction, runs one bounded unit of work and always ends it before
// returning, so no read snapshot is held across sleeps, retries or guard waits
// and WAL checkpoints on production are never pinned.
import { DatabaseSync, constants, type SQLInputValue } from 'node:sqlite';

/** PRAGMAs that only ever read, whatever their argument. */
const ARGUMENT_READ_PRAGMAS = new Set(['table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list']);
/** PRAGMAs that read when bare, but write when assigned. */
const BARE_READ_PRAGMAS = new Set(['schema_version', 'user_version', 'page_count', 'page_size', 'journal_mode', 'data_version', 'freelist_count', 'busy_timeout']);
export const MAX_BATCH_ROWS = 2000;

export class ReadOnlyViolation extends Error {}

function stripComments(sql: string) {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
}

/** Throws ReadOnlyViolation unless `sql` is one allowed read-only statement. */
export function assertReadOnlySql(sql: string): void {
  const text = stripComments(sql).replace(/;\s*$/, '');
  if (!text) throw new ReadOnlyViolation('Empty statement');
  // One statement only: any remaining semicolon outside string literals is rejected.
  if (text.replace(/'(?:[^']|'')*'/g, "''").includes(';')) throw new ReadOnlyViolation('Multiple statements are not allowed');
  const upper = text.toUpperCase();
  if (/^PRAGMA\b/.test(upper)) {
    const m = /^PRAGMA\s+(?:(\w+)\s*\.\s*)?(\w+)\s*(?:(=)\s*([^()]+)|\(\s*([^()]*)\s*\))?\s*$/i.exec(text);
    if (!m) throw new ReadOnlyViolation(`Unrecognised PRAGMA: ${text}`);
    const name = m[2].toLowerCase(), assigned = m[3] === '=', value = (m[4] ?? '').trim(), arg = m[5];
    if (name === 'busy_timeout') {
      if (assigned && !/^\d{1,6}$/.test(value)) throw new ReadOnlyViolation('busy_timeout needs an integer');
      if (arg !== undefined) throw new ReadOnlyViolation('busy_timeout(...) form is not allowed');
      return;
    }
    if (ARGUMENT_READ_PRAGMAS.has(name) && !assigned) return;
    if (BARE_READ_PRAGMAS.has(name) && !assigned && arg === undefined) return;
    throw new ReadOnlyViolation(`PRAGMA ${name} is not allowed${assigned || arg !== undefined ? ' in this form' : ''}`);
  }
  if (/^(SELECT|WITH)\b/.test(upper)) {
    // A WITH clause may wrap DML (WITH … DELETE/INSERT/UPDATE); reject those keywords anywhere outside literals.
    const bare = upper.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
    if (/\b(INSERT|UPDATE|DELETE|REPLACE|UPSERT|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE|PRAGMA)\b/.test(bare)) throw new ReadOnlyViolation('Write keyword inside a read statement');
    return;
  }
  throw new ReadOnlyViolation(`Only SELECT, WITH … SELECT and read-only PRAGMAs are allowed: ${text.slice(0, 60)}`);
}

/** SQLite authorizer allowing only read actions; exported for tests. */
export function readOnlyAuthorizer(action: number, arg1: string | null, arg2: string | null): number {
  switch (action) {
    case constants.SQLITE_READ: case constants.SQLITE_SELECT: case constants.SQLITE_FUNCTION: case constants.SQLITE_RECURSIVE: case constants.SQLITE_TRANSACTION:
      return constants.SQLITE_OK;
    case constants.SQLITE_PRAGMA: {
      const name = (arg1 ?? '').toLowerCase();
      if (name === 'busy_timeout') return constants.SQLITE_OK;
      if (ARGUMENT_READ_PRAGMAS.has(name)) return constants.SQLITE_OK;
      if (BARE_READ_PRAGMAS.has(name) && arg2 === null) return constants.SQLITE_OK;
      return constants.SQLITE_DENY;
    }
    default: return constants.SQLITE_DENY;
  }
}

export interface ReadOnlyDb {
  readonly path: string;
  /** Runs one allowed statement and returns all rows. Refuses more than `maxRows`. */
  all<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[];
  get<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined;
  /** Runs `fn` inside one short read transaction that is always ended before returning. */
  batch<T>(fn: () => T): T;
  /** True while a read transaction is open (must be false at every sleep point). */
  readonly inTransaction: boolean;
  close(): void;
}

export function openReadOnly(path: string, { busyTimeoutMs = 100, maxRows = MAX_BATCH_ROWS } = {}): ReadOnlyDb {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
  db.setAuthorizer(readOnlyAuthorizer);
  const run = (sql: string) => { assertReadOnlySql(sql); return db.prepare(sql); };
  return {
    path,
    all<T>(sql: string, ...params: SQLInputValue[]) {
      const rows = run(sql).all(...params) as T[];
      if (rows.length > maxRows) throw new ReadOnlyViolation(`Query returned ${rows.length} rows, above the ${maxRows}-row batch bound; add a LIMIT`);
      return rows;
    },
    get<T>(sql: string, ...params: SQLInputValue[]) { return run(sql).get(...params) as T | undefined; },
    batch<T>(fn: () => T): T {
      if (db.isTransaction) throw new ReadOnlyViolation('Nested read transaction');
      db.exec('BEGIN DEFERRED');
      try { return fn(); } finally { if (db.isTransaction) db.exec('COMMIT'); }
    },
    get inTransaction() { return db.isTransaction; },
    close() { if (db.isTransaction) db.exec('COMMIT'); db.close(); },
  };
}

/** Sleeps only when no read transaction is open on any of the given connections. */
export async function sleepOutsideTransactions(ms: number, ...dbs: ReadOnlyDb[]) {
  for (const d of dbs) if (d.inTransaction) throw new ReadOnlyViolation(`Refusing to sleep while a read transaction is open on ${d.path}`);
  await new Promise(resolve => setTimeout(resolve, ms));
}
