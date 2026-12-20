// The forecast-shadow worker's own small journal. It is the only database the
// worker writes. Forecasts and grades are append-only; writing stops at the cap.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, statSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { hash } from '../core/domain';
import type { FrozenModel } from '../forecast-eval/registry';
import { encodeRecord, type ShadowRecord } from './record';

export class ShadowJournal {
  readonly db: DatabaseSync;
  constructor(readonly path: string, readonly capBytes: number) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path); chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS shadow_registry(model_id TEXT PRIMARY KEY, registered_at TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shadow_forecasts(id TEXT PRIMARY KEY, model_id TEXT NOT NULL REFERENCES shadow_registry(model_id), event_id TEXT NOT NULL, player_id TEXT NOT NULL, prop TEXT NOT NULL, starts_at TEXT NOT NULL, registered_at TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(model_id,event_id,player_id,prop));
      CREATE INDEX IF NOT EXISTS shadow_forecasts_starts ON shadow_forecasts(starts_at);
      CREATE TABLE IF NOT EXISTS shadow_grades(id TEXT PRIMARY KEY, forecast_id TEXT NOT NULL REFERENCES shadow_forecasts(id), graded_at TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS shadow_grades_forecast ON shadow_grades(forecast_id);
      CREATE TABLE IF NOT EXISTS shadow_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    for (const t of ['shadow_registry', 'shadow_forecasts', 'shadow_grades']) for (const op of ['UPDATE', 'DELETE'])
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${t}_${op} BEFORE ${op} ON ${t} BEGIN SELECT RAISE(ABORT,'forecast-shadow records are immutable'); END;`);
  }
  /** Bytes on disk: database, WAL and shared-memory files. */
  bytesUsed() { return ['', '-wal', '-shm'].reduce((n, s) => n + (existsSync(this.path + s) ? statSync(this.path + s).size : 0), 0); }
  /** True when a write of `bytes` more would reach the cap. */
  capped(bytes = 0) { return this.bytesUsed() + bytes + 64 * 1024 >= this.capBytes; }
  private guardCap(bytes: number) { if (this.capped(bytes)) throw new CapReached(); }

  register(m: FrozenModel) {
    const body = JSON.stringify(m), prior = this.db.prepare('SELECT body FROM shadow_registry WHERE model_id=?').get(m.id) as { body: string } | undefined;
    if (prior) { if (prior.body !== body) throw Error('REGISTRY_ENTRY_CHANGED:' + m.id); return false; }
    this.guardCap(body.length); this.db.prepare('INSERT INTO shadow_registry VALUES(?,?,?)').run(m.id, m.registeredAt, body); return true;
  }
  registry() { return (this.db.prepare('SELECT body FROM shadow_registry ORDER BY model_id').all() as { body: string }[]).map(r => JSON.parse(r.body) as FrozenModel); }
  has(model: string, event: string, player: string, prop: string) { return !!this.db.prepare('SELECT 1 FROM shadow_forecasts WHERE model_id=? AND event_id=? AND player_id=? AND prop=?').get(model, event, player, prop); }

  /** Pregame only: a record at or after tip is refused. */
  addForecast(r: ShadowRecord) {
    if (!(Date.parse(r.registeredAt) < Date.parse(r.startsAt)) || !(Date.parse(r.cutoff) <= Date.parse(r.registeredAt))) throw Error('NOT_PREGAME');
    const text = encodeRecord(r), id = hash([r.model, r.event, r.player, r.prop]);
    this.guardCap(text.length * 2);
    return this.db.prepare('INSERT OR IGNORE INTO shadow_forecasts VALUES(?,?,?,?,?,?,?,?)').run(id, r.model, r.event, r.player, r.prop, r.startsAt, r.registeredAt, text).changes === 1;
  }
  ungraded(before: string, limit: number) {
    return (this.db.prepare('SELECT f.id,f.body FROM shadow_forecasts f WHERE f.starts_at<? AND NOT EXISTS(SELECT 1 FROM shadow_grades g WHERE g.forecast_id=f.id) ORDER BY f.starts_at,f.id LIMIT ?').all(before, limit) as { id: string; body: string }[]).map(r => ({ id: r.id, record: JSON.parse(r.body) as ShadowRecord }));
  }
  /** Appends a grade; a provider correction (different outcome source) appends another revision. */
  addGrade(forecastId: string, at: string, body: Record<string, unknown>) {
    const text = JSON.stringify(body), id = hash([forecastId, body.outcomeRef ?? null, body.state]);
    this.guardCap(text.length * 2);
    return this.db.prepare('INSERT OR IGNORE INTO shadow_grades VALUES(?,?,?,?)').run(id, forecastId, at, text).changes === 1;
  }
  setMeta(key: string, value: unknown) { if (!this.capped(1024)) this.db.prepare('INSERT INTO shadow_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value)); }
  meta<T>(key: string) { const r = this.db.prepare('SELECT value FROM shadow_meta WHERE key=?').get(key) as { value: string } | undefined; return r ? JSON.parse(r.value) as T : null; }
  close() { this.db.close(); }
}
export class CapReached extends Error { constructor() { super('FORECAST_SHADOW_CAP_REACHED'); } }
