/** Lossless, opt-in persistence format. No schema creation on ordinary startup.
 * Objects and referencing records commit in the SAME SQLite transaction.
 * Raw receipts, issued selections, delivery, leases and quota are never encoded.
 */
import { DatabaseSync as NativeDatabase } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
export * from 'node:sqlite';
const states = new WeakMap();
const ROOT = '$edgelabStorage', REF = '$edgelabRef', LIMIT = 64 * 1024 * 1024;
const sha = value => createHash('sha256').update(value).digest('hex');
const tables = new Set([
  'shadow_forecasts', 'experimental_forecasts', 'experimental_candidates',
  'injury_paper_forecasts', 'incumbent_threes_forecasts', 'v16_market_decisions',
  'opportunities', 'observations', 'evaluations', 'normalization_exclusions',
  'v16_candidates', 'v16_research_stages', 'paper_population',
  'paper_population_checks', 'paper_quote_evaluations', 'paper_study_grades',
  'engineering_predictions', 'engineering_holds', 'engineering_checks',
  'engineering_grades', 'm1_trial_ready', 'm1_trial_reviews'
]);
const sharedObjects = new Set(['intelligence', 'projection', 'historyDiagnostic', 'mappingProof', 'forecast', 'inputs', 'context', 'raw', 'sourceEvidence', 'control', 'sameInputControl', 'originalControl', 'frozenProduction']);
// Exact existing index expressions: all remain inline, never a shared subtree.
const indexedPaths = new Set(['$.quote.expiresAt', '$.event.startsAt', '$.cohortId']);
function state(db) {
  const s = states.get(db);
  if (!s) throw Error('STORAGE_COMPATIBLE_CONNECTION_REQUIRED');
  return s;
}
function point(s, sql, ...args) { return s.prepare(sql).get(...args); }
function clear(s) { s.cache.clear(); s.cacheBytes = 0; }
function enabled(s) {
  if (!s.schema) return false;
  const r = point(s, "SELECT version,write_enabled FROM edgelab_storage_schema WHERE id='active'");
  if (r?.version !== 2 || ![0, 1].includes(r.write_enabled)) throw Error('STORAGE_SCHEMA_UNSUPPORTED');
  return r.write_enabled === 1;
}
function rewrite(sql) {
  // Do not interpret function-looking text inside quoted literals/comments.
  const quoted = new Uint8Array(sql.length);
  let mode = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i], next = sql[i + 1];
    if (mode) {
      quoted[i] = 1;
      if (mode === '--' && c === '\n') mode = '';
      else if (mode === '/*' && c === '*' && next === '/') { quoted[++i] = 1; mode = ''; }
      else if (c === mode) { if (next === mode) quoted[++i] = 1; else mode = ''; }
    } else if (c === "'" || c === '"' || c === '`') { quoted[i] = 1; mode = c; }
    else if (c === '-' && next === '-') { quoted[i] = quoted[++i] = 1; mode = '--'; }
    else if (c === '/' && next === '*') { quoted[i] = quoted[++i] = 1; mode = '/*'; }
  }
  // Only JSON calls on body columns. Parameters, value/meta/lease columns and DDL
  // are untouched. Existing indexed scalar expressions retain their query plans.
  return sql.replace(/\b(json_extract|json_type|json_array_length|json_each|json_tree|json_valid)\s*\(\s*((?:[\w]+\.)?body)\b(\s*,\s*'([^']*)')?/gi,
    (whole, fn, col, arg, path, offset) => {
      if (quoted[offset]) return whole;
      if (fn.toLowerCase() === 'json_extract' && indexedPaths.has(path) && /^\s*\)/.test(sql.slice(offset + whole.length))) return whole;
      if (fn.toLowerCase() === 'json_extract' && path === '$.raw' && /^\s*\)\s*IS\s+(?:NOT\s+)?NULL/i.test(sql.slice(offset + whole.length))) return whole;
      return `${fn}(edgelab_expand(${col})${arg ?? ''}`;
    });
}
function object(db, id, trail = new Set()) {
  const s = state(db);
  if (!/^[a-f0-9]{64}$/.test(id) || trail.has(id) || trail.size >= 64) throw Error('STORAGE_OBJECT_REFERENCE_INVALID');
  if (s.cache.has(id)) return s.cache.get(id);
  const r = point(s, 'SELECT payload,encoded_sha,logical_bytes FROM edgelab_objects WHERE id=?', id);
  if (!r) throw Error('STORAGE_OBJECT_MISSING:' + id);
  if (r.logical_bytes > LIMIT || sha(r.payload) !== r.encoded_sha) throw Error('STORAGE_OBJECT_CORRUPT');
  const next = new Set(trail); next.add(id);
  const encoded = gunzipSync(r.payload, { maxOutputLength: LIMIT }).toString('utf8');
  const raw = JSON.stringify(expand(db, JSON.parse(encoded), next));
  if (Buffer.byteLength(raw) !== r.logical_bytes || sha(raw) !== id) throw Error('STORAGE_OBJECT_HASH_MISMATCH');
  const bytes = Buffer.byteLength(raw);
  if (bytes <= 4 * 1024 * 1024) {
    if (s.cacheBytes + bytes > 8 * 1024 * 1024) clear(s);
    s.cache.set(id, raw); s.cacheBytes += bytes;
  }
  return raw;
}
function expand(db, value, trail = new Set()) {
  if (!value || typeof value !== 'object') return value;
  if (!Array.isArray(value) && Object.keys(value).length === 1 && typeof value[REF] === 'string') return JSON.parse(object(db, value[REF], trail));
  if (Array.isArray(value)) return value.map(v => expand(db, v, trail));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(db, v, trail)]));
}
function decode(db, raw) {
  if (!state(db).schema) return raw;
  if (typeof raw !== 'string' || !raw.includes('"' + ROOT + '"') && !raw.includes('"' + REF + '"')) return raw;
  // A SQL scalar (including a literal explanation mentioning the marker) is not
  // a compact JSON record. Valid reserved envelopes fail closed if malformed.
  let value;
  try { value = JSON.parse(raw); } catch { return raw; }
  if (!value || typeof value !== 'object') return raw;
  const meta = value[ROOT];
  if (!meta) return JSON.stringify(expand(db, value));
  if (meta.version !== 2 || !Number.isSafeInteger(meta.logicalBytes) || meta.logicalBytes < 0 || meta.logicalBytes > LIMIT) throw Error('STORAGE_RECORD_VERSION_OR_SIZE');
  delete value[ROOT];
  const result = JSON.stringify(expand(db, value));
  if (Buffer.byteLength(result) !== meta.logicalBytes || sha(result) !== meta.sha256) throw Error('STORAGE_RECORD_HASH_MISMATCH');
  return result;
}
function row(db, r) {
  if (!r) return r;
  return Array.isArray(r) ? r.map(v => decode(db, v)) : Object.assign(Object.create(Object.getPrototypeOf(r)), Object.fromEntries(Object.entries(r).map(([k, v]) => [k, decode(db, v)])));
}
function put(db, value, counts) {
  const s = state(db), raw = JSON.stringify(value), id = sha(raw);
  counts.refs++;
  if (point(s, 'SELECT id FROM edgelab_objects WHERE id=?', id)) return { [REF]: id };
  const encoded = walk(db, value, counts, false), payload = gzipSync(Buffer.from(JSON.stringify(encoded)), { level: 1 });
  const result = s.prepare('INSERT OR IGNORE INTO edgelab_objects(id,payload,encoded_sha,logical_bytes) VALUES(?,?,?,?)').run(id, payload, sha(payload), Buffer.byteLength(raw));
  if (result.changes) { counts.objectBytes += payload.length; counts.objects++; }
  return { [REF]: id };
}
function walk(db, value, counts, share = true, key = '') {
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, ROOT) || Object.hasOwn(value, REF)) throw Error('STORAGE_RESERVED_KEY');
  if (share && (Array.isArray(value) || sharedObjects.has(key)) && Buffer.byteLength(JSON.stringify(value)) >= 512) return put(db, value, counts);
  if (Array.isArray(value)) return value.map(v => walk(db, v, counts));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(db, v, counts, true, k)]));
}
function write(db, statement, sql, args) {
  const s = state(db);
  if (/^\s*(ROLLBACK|END|COMMIT)/i.test(sql)) clear(s);
  const m = sql.match(/^\s*INSERT\s+(?:OR\s+(IGNORE|ABORT|FAIL|ROLLBACK)\s+)?INTO\s+["`]?([\w]+)["`]?\s*(?:\(([^)]*)\))?\s*VALUES\s*\(([^)]*)\)\s*;?\s*$/i);
  if (!m || !tables.has(m[2]) || !enabled(s) || args.some(v => v && typeof v === 'object' && !ArrayBuffer.isView(v))) return statement.run(...args);
  const cols = m[3] ? m[3].split(',').map(x => x.trim().replace(/["`]/g, '')) : s.prepare('PRAGMA table_info("' + m[2] + '")').all().map(x => x.name);
  const bi = cols.indexOf('body'), ii = cols.indexOf('id');
  if (bi < 0 || ii < 0 || m[4].split(',').some(x => x.trim() !== '?') || typeof args[bi] !== 'string') return statement.run(...args);
  const raw = args[bi], value = JSON.parse(raw);
  if (!value || Array.isArray(value) || JSON.stringify(value) !== raw || Buffer.byteLength(raw) > LIMIT) return statement.run(...args);
  const save = 'edgelab_compact_' + (++s.serial);
  // A standalone SAVEPOINT starts a deferred transaction. Reading the identity
  // or object store there before obtaining the writer lock permits a concurrent
  // lease renewal to invalidate that read snapshot (SQLITE_BUSY_SNAPSHOT).
  // Acquire exactly the native single-write reservation before those reads.
  // Existing fenced/batched transactions retain their own ownership and mode.
  const outer = db.isTransaction;
  if (!outer) s.exec('BEGIN IMMEDIATE');
  s.exec('SAVEPOINT ' + save);
  const finish = result => { s.exec('RELEASE ' + save); if (!outer) s.exec('COMMIT'); return result; };
  try {
    // Known repeated identities retain native constraint/IGNORE behaviour.
    if (point(s, 'SELECT id FROM "' + m[2] + '" WHERE id=?', args[ii])) {
      return finish(statement.run(...args));
    }
    const counts = { refs: 0, objects: 0, objectBytes: 0 }, encoded = walk(db, value, counts, false);
    if (!counts.refs) return finish(statement.run(...args));
    encoded[ROOT] = { version: 2, sha256: sha(raw), logicalBytes: Buffer.byteLength(raw) };
    const stored = JSON.stringify(encoded), bound = args.slice(); bound[bi] = stored;
    const result = statement.run(...bound);
    if (!result.changes) { s.exec('ROLLBACK TO ' + save); clear(s); return finish(result); }
    const day = new Date().toISOString().slice(0, 10);
    s.prepare(`INSERT INTO edgelab_storage_daily VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET
      records=records+excluded.records,logical_bytes=logical_bytes+excluded.logical_bytes,
      inline_bytes=inline_bytes+excluded.inline_bytes,object_bytes=object_bytes+excluded.object_bytes,
      new_objects=new_objects+excluded.new_objects`).run(day, 1, Buffer.byteLength(raw), Buffer.byteLength(stored), counts.objectBytes, counts.objects);
    return finish(result);
  } catch (e) {
    if (db.isTransaction) { try { s.exec('ROLLBACK TO ' + save); s.exec('RELEASE ' + save); } catch {} }
    if (!outer && db.isTransaction) { try { s.exec('ROLLBACK'); } catch {} }
    clear(s); throw e;
  }
}
export class DatabaseSync extends NativeDatabase {
  constructor(path, options = {}) {
    super(path, options);
    const s = { prepare: super.prepare.bind(this), exec: super.exec.bind(this), schema: false, serial: 0, cache: new Map(), cacheBytes: 0 };
    states.set(this, s);
    try {
      this.function('edgelab_expand', { deterministic: true }, raw => decode(this, raw));
      s.schema = !!point(s, "SELECT name FROM sqlite_master WHERE type='table' AND name='edgelab_storage_schema'");
      if (s.schema) enabled(s);
    } catch (e) { super.close(); throw e; }
  }
  exec(sql) { const s = states.get(this); if (s && /\b(ROLLBACK|COMMIT|END)\b/i.test(sql)) clear(s); return super.exec(sql); }
  prepare(sql) {
    const affected = [...sql.matchAll(/\b(?:FROM|JOIN|INTO)\s+["`]?([\w]+)/gi)].some(m => tables.has(m[1]));
    // Raw receipt and issued/delivery queries remain native, byte-for-byte.
    const statement = super.prepare(affected ? rewrite(sql) : sql), db = this;
    return new Proxy(statement, { get(target, key) {
      if (key === 'run') return (...args) => write(db, target, sql, args);
      if (key === 'get') return (...args) => affected ? row(db, target.get(...args)) : target.get(...args);
      if (key === 'all') return (...args) => target.all(...args).map(r => affected ? row(db, r) : r);
      if (key === 'iterate') return function* (...args) { for (const r of target.iterate(...args)) yield affected ? row(db, r) : r; };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
}
/** Maintenance primitive only. Caller MUST establish stopped compatible readers,
 * current recovery proof, capacity, ownership and authorisation before calling.
 * No production startup, config flag or environment variable activates writes.
 */
export function activateCompactStorage(db, authorize) {
  if (typeof authorize !== 'function') throw Error('STORAGE_MAINTENANCE_AUTHORITY_REQUIRED');
  authorize();
  const s = state(db); s.exec('SAVEPOINT edgelab_storage_activation');
  try {
    // WITHOUT ROWID is essential: internal object/metric inserts must not change
    // the application connection's last_insert_rowid() or returned row identity.
    s.exec(`CREATE TABLE IF NOT EXISTS edgelab_storage_schema(id TEXT PRIMARY KEY,version INTEGER NOT NULL,write_enabled INTEGER NOT NULL CHECK(write_enabled IN(0,1))) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS edgelab_objects(id TEXT PRIMARY KEY,payload BLOB NOT NULL,encoded_sha TEXT NOT NULL,logical_bytes INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS edgelab_storage_daily(day TEXT PRIMARY KEY,records INTEGER NOT NULL,logical_bytes INTEGER NOT NULL,inline_bytes INTEGER NOT NULL,object_bytes INTEGER NOT NULL,new_objects INTEGER NOT NULL) WITHOUT ROWID;`);
    for (const op of ['UPDATE', 'DELETE']) s.exec(`CREATE TRIGGER IF NOT EXISTS immutable_edgelab_objects_${op} BEFORE ${op} ON edgelab_objects BEGIN SELECT RAISE(ABORT,'Canonical evidence is immutable'); END;`);
    s.prepare("INSERT INTO edgelab_storage_schema VALUES('active',2,1) ON CONFLICT(id) DO UPDATE SET write_enabled=1 WHERE version=2").run();
    if (point(s, "SELECT version FROM edgelab_storage_schema WHERE id='active'")?.version !== 2) throw Error('STORAGE_SCHEMA_UNSUPPORTED');
    s.exec('RELEASE edgelab_storage_activation'); s.schema = true;
  } catch (e) { if (db.isTransaction) { s.exec('ROLLBACK TO edgelab_storage_activation'); s.exec('RELEASE edgelab_storage_activation'); } throw e; }
}
export function suspendCompactWrites(db, authorize) {
  if (typeof authorize !== 'function') throw Error('STORAGE_MAINTENANCE_AUTHORITY_REQUIRED');
  authorize(); const s = state(db);
  s.prepare("UPDATE edgelab_storage_schema SET write_enabled=0 WHERE id='active' AND version=2").run();
}
export function storageMetrics(db) {
  const s = state(db);
  if (!s.schema) return { version: 1, compactWrites: false, days: [] };
  return { version: 2, compactWrites: enabled(s), days: s.prepare('SELECT * FROM edgelab_storage_daily ORDER BY day DESC LIMIT 8').all() };
}
/** Explicit stopped-writer maintenance only. Re-encode existing legacy rows
 * losslessly in place, preserving IDs, indexed scalar paths and decoded bytes.
 * Trigger changes, new objects and row changes are ONE atomic transaction. */
export function compactLegacyBatch(db, table, afterRowid, authorize, limit = 64) {
  if (typeof authorize !== 'function' || !tables.has(table) || !Number.isSafeInteger(afterRowid) || afterRowid < 0 || !Number.isInteger(limit) || limit < 1 || limit > 64) throw Error('EXACT_BOUNDED_COMPACTION_AUTHORITY_REQUIRED');
  authorize();const s=state(db);if(db.isTransaction||!enabled(s))throw Error('EXCLUSIVE_COMPACT_TRANSACTION_REQUIRED');
  const info=s.prepare('PRAGMA table_info("'+table+'")').all();if(!info.some(x=>x.name==='body')||!info.some(x=>x.name==='id'))throw Error('CANONICAL_BODY_TABLE_REQUIRED');
  const ids=s.prepare('SELECT rowid,id FROM "'+table+'" WHERE rowid>? ORDER BY rowid LIMIT ?').all(afterRowid,limit),triggers=s.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger'AND tbl_name=?").all(table);
  if(triggers.some(t=>!/^immutable_[a-zA-Z0-9_]+$/.test(t.name)||!/BEFORE\s+(UPDATE|DELETE)/i.test(t.sql)))throw Error('UNREVIEWED_TRIGGER_SEMANTICS');
  // Flat holds and already compact records need no writer lock or DDL.
  // This is the exact same eligibility predicate as walk(), not sampling.
  const shareable=(v,share=false,key='')=>{if(!v||typeof v!=='object')return false;if(Object.hasOwn(v,ROOT)||Object.hasOwn(v,REF))throw Error('STORAGE_RESERVED_KEY');if(share&&(Array.isArray(v)||sharedObjects.has(key))&&Buffer.byteLength(JSON.stringify(v))>=512)return true;return Array.isArray(v)?v.some(x=>shareable(x,true)):Object.entries(v).some(([k,x])=>shareable(x,true,k));};
  let needsWrite=false,dryAlready=0,dryNoncanonical=0;
  for(const r of ids){authorize();const raw=point(s,'SELECT body FROM "'+table+'" WHERE rowid=?AND id=?',r.rowid,r.id)?.body;if(typeof raw!=='string')throw Error('LEGACY_ROW_IDENTITY_CHANGED');if(raw.includes('"'+ROOT+'"')){decode(db,raw);dryAlready++;continue;}const v=JSON.parse(raw);if(!v||Array.isArray(v)||JSON.stringify(v)!==raw||Buffer.byteLength(raw)>LIMIT){dryNoncanonical++;continue;}if(shareable(v)){needsWrite=true;break;}dryAlready++;}
  if(!needsWrite)return{cursor:ids.length?Number(ids.at(-1).rowid):afterRowid,examined:ids.length,rewritten:0,already:dryAlready,noncanonical:dryNoncanonical,logicalBytes:0,inlineBytes:0,originalSHA256:sha(''),reopenedSHA256:sha('')};
  let cursor=afterRowid,rewritten=0,already=0,noncanonical=0,logicalBytes=0,inlineBytes=0;const before=createHash('sha256'),after=createHash('sha256');
  s.exec('BEGIN IMMEDIATE');try{
    for(const t of triggers)s.exec('DROP TRIGGER "'+t.name+'"');
    for(const r of ids){authorize();const raw=point(s,'SELECT body FROM "'+table+'" WHERE rowid=?AND id=?',r.rowid,r.id)?.body;if(typeof raw!=='string')throw Error('LEGACY_ROW_IDENTITY_CHANGED');cursor=Number(r.rowid);
      if(raw.includes('"'+ROOT+'"')){decode(db,raw);already++;continue;}
      const value=JSON.parse(raw);if(!value||Array.isArray(value)||JSON.stringify(value)!==raw||Buffer.byteLength(raw)>LIMIT){noncanonical++;continue;}
      const counts={refs:0,objects:0,objectBytes:0},encoded=walk(db,value,counts,false);if(!counts.refs){already++;continue;}
      encoded[ROOT]={version:2,sha256:sha(raw),logicalBytes:Buffer.byteLength(raw)};const stored=JSON.stringify(encoded);if(decode(db,stored)!==raw)throw Error('LEGACY_COMPACTION_NOT_BYTE_EQUIVALENT');
      if(s.prepare('UPDATE "'+table+'" SET body=?WHERE rowid=?AND id=?').run(stored,r.rowid,r.id).changes!==1)throw Error('LEGACY_ROW_WRITE_LOST');
      const reopened=point(s,'SELECT body FROM "'+table+'" WHERE rowid=?',r.rowid).body;before.update(String(r.id)+'\0'+sha(raw)+'\n');after.update(String(r.id)+'\0'+sha(decode(db,reopened))+'\n');rewritten++;logicalBytes+=Buffer.byteLength(raw);inlineBytes+=Buffer.byteLength(stored);
    }
    for(const t of triggers)s.exec(t.sql);const original=before.digest('hex'),reopened=after.digest('hex');if(original!==reopened)throw Error('REOPENED_COMPACTION_HASH_DRIFT');authorize();s.exec('COMMIT');clear(s);return{cursor,examined:ids.length,rewritten,already,noncanonical,logicalBytes,inlineBytes,originalSHA256:original,reopenedSHA256:reopened};
  }catch(e){if(db.isTransaction)s.exec('ROLLBACK');clear(s);throw e;}
}
