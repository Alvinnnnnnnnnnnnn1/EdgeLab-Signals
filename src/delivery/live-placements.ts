// What the owner actually placed for a live alert (owner request of 31 Dec 2026), kept beside the alert and never in
// place of it. The alert stays the model's record (the stop-loss and daily limit use it); a placement records the
// owner's line, price and stake when they differ, and is graded on the same official final at its own line.
// Owner-reported and append-only: a correction is a newer placement for the same alert (the latest counts).
// Analytical only: no bookmaker link, account, balance or execution.
import { hash, ms } from '../core/domain';
import type { Store } from '../core/store';
import { installLive, type LiveRow } from './live-alerts';

export const LIVE_PLACEMENTS = Object.freeze({ version: 'edgelab-live-placements/1', source: 'owner-reported' });

export interface Placement { id: string; alert_id: string; recorded_at: string; side: 'over' | 'under'; line: number; odds: number; stake_aud: number; bookmaker: string; note: string | null; source: string }
export interface PlacedBet extends Placement { evaluationId: string; slate: string; result: string | null; settled: boolean; profitAUD: number | null }

export const installPlacements = (s: Store) => { installLive(s); s.db.exec(`CREATE TABLE IF NOT EXISTS live_placements(id TEXT PRIMARY KEY,alert_id TEXT NOT NULL REFERENCES live_alerts(id),recorded_at TEXT NOT NULL,side TEXT NOT NULL CHECK(side IN('over','under')),line REAL NOT NULL,odds REAL NOT NULL CHECK(odds>1),stake_aud REAL NOT NULL CHECK(stake_aud>0),bookmaker TEXT NOT NULL,note TEXT,source TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS live_placements_immutable BEFORE UPDATE ON live_placements BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_placements_no_delete BEFORE DELETE ON live_placements BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;`); };

/** Record the owner's placed bet for a sent bet alert (matched by id or a unique id prefix). */
export function recordPlacement(s: Store, x: { alert: string; side: 'over' | 'under'; line: number; odds: number; stakeAUD: number; bookmaker: string; note?: string }, at: string) {
  installPlacements(s);
  if (!(x.odds > 1) || !(x.stakeAUD > 0) || !Number.isFinite(x.line) || !['over', 'under'].includes(x.side) || !x.bookmaker) throw Error('PLACEMENT_INVALID');
  const rows = s.db.prepare("SELECT * FROM live_alerts WHERE kind='bet' AND id LIKE ?").all(x.alert + '%') as unknown as LiveRow[];
  if (rows.length !== 1) throw Error(rows.length ? 'PLACEMENT_ALERT_AMBIGUOUS' : 'PLACEMENT_ALERT_NOT_FOUND');
  const a = rows[0]; if (!['accepted', 'uncertain'].includes(a.state) || a.skipped) throw Error('PLACEMENT_ALERT_NOT_SENT');
  if (ms(at) < ms(a.queued_at)) throw Error('PLACEMENT_BEFORE_ALERT');
  const p: Placement = { id: hash(['live-placement', a.id, at, x.side, x.line, x.odds, x.stakeAUD, x.bookmaker]), alert_id: a.id, recorded_at: at, side: x.side, line: x.line, odds: x.odds, stake_aud: x.stakeAUD, bookmaker: x.bookmaker, note: x.note ?? null, source: LIVE_PLACEMENTS.source };
  s.db.prepare('INSERT INTO live_placements(id,alert_id,recorded_at,side,line,odds,stake_aud,bookmaker,note,source) VALUES (?,?,?,?,?,?,?,?,?,?)').run(p.id, p.alert_id, p.recorded_at, p.side, p.line, p.odds, p.stake_aud, p.bookmaker, p.note, p.source);
  return p;
}

/** The latest placement for each alert (read-only stores without the table give none). */
export function latestPlacements(s: Store): Map<string, Placement> {
  if (!s.db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_placements'").get()) return new Map();
  const out = new Map<string, Placement>();
  for (const p of s.db.prepare('SELECT * FROM live_placements ORDER BY recorded_at,id').all() as unknown as Placement[]) out.set(p.alert_id, p);
  return out;
}

/** The placed bets with their grades (graded at their own line; null until the final is in). */
export function placedLedger(alerts: readonly LiveRow[], placements: ReadonlyMap<string, Placement>, grades: ReadonlyMap<string, { result: string | null; units: number | null }>) {
  const list: PlacedBet[] = [];
  for (const a of alerts) {
    const p = placements.get(a.id); if (!p) continue;
    const g = grades.get(p.id), settled = !!g?.result && g.units !== null;
    list.push({ ...p, evaluationId: a.evaluation_id!, slate: a.slate!, result: settled ? g!.result : null, settled, profitAUD: settled ? Math.round(p.stake_aud * g!.units! * 100) / 100 : null });
  }
  const done = list.filter(b => b.settled), staked = list.reduce((n, b) => n + b.stake_aud, 0);
  return { list, bets: list.length, stakedAUD: staked, profitAUD: Math.round(done.reduce((n, b) => n + b.profitAUD!, 0) * 100) / 100, won: done.filter(b => b.profitAUD! > 0).length, lost: done.filter(b => b.profitAUD! < 0).length, pending: list.length - done.length };
}
