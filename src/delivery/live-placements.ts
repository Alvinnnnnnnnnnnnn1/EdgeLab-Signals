// What the owner actually placed for a live alert (owner request of 31 Dec 2026), kept beside the alert and never in
// place of it. The alert stays the model's record (the stop-loss and daily limit use it); a placement records the
// owner's line, price and stake when they differ, and is graded on the same official final at its own line.
// Owner-reported and append-only: a correction is a newer placement for the same alert (the latest counts).
// Default (owner request of 31 Dec 2026): a sent alert with no record is assumed placed exactly as alerted
// (same line, price and stake); only a different bet or a bet not placed needs recording.
// Analytical only: no bookmaker link, account, balance or execution.
import { hash, ms } from '../core/domain';
import type { Store } from '../core/store';
import { installLive, type LiveBet, type LiveRow } from './live-alerts';

export const LIVE_PLACEMENTS = Object.freeze({ version: 'edgelab-live-placements/2', source: 'owner-reported', default: 'ASSUMED_PLACED_AS_ALERTED' });

export interface Placement { id: string; alert_id: string; recorded_at: string; side: 'over' | 'under'; line: number; odds: number; stake_aud: number; bookmaker: string; note: string | null; source: string }
export interface NotPlaced { id: string; alert_id: string; recorded_at: string; note: string | null; source: string }
/** How the owner's bet relates to the alert: as alerted (assumed unless recorded), different (recorded), or not placed (recorded). */
export interface PlacedBet { alert_id: string; how: 'as-alerted' | 'different' | 'not-placed'; side: 'over' | 'under' | null; line: number | null; odds: number; stake_aud: number; bookmaker: string | null; note: string | null; slate: string; result: string | null; settled: boolean; profitAUD: number | null }

export const installPlacements = (s: Store) => { installLive(s); s.db.exec(`CREATE TABLE IF NOT EXISTS live_placements(id TEXT PRIMARY KEY,alert_id TEXT NOT NULL REFERENCES live_alerts(id),recorded_at TEXT NOT NULL,side TEXT NOT NULL CHECK(side IN('over','under')),line REAL NOT NULL,odds REAL NOT NULL CHECK(odds>1),stake_aud REAL NOT NULL CHECK(stake_aud>0),bookmaker TEXT NOT NULL,note TEXT,source TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS live_placements_immutable BEFORE UPDATE ON live_placements BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_placements_no_delete BEFORE DELETE ON live_placements BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;
CREATE TABLE IF NOT EXISTS live_not_placed(id TEXT PRIMARY KEY,alert_id TEXT NOT NULL REFERENCES live_alerts(id),recorded_at TEXT NOT NULL,note TEXT,source TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS live_not_placed_immutable BEFORE UPDATE ON live_not_placed BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_not_placed_no_delete BEFORE DELETE ON live_not_placed BEGIN SELECT RAISE(ABORT,'live placements are immutable'); END;`); };

function sentAlert(s: Store, alert: string, at: string) {
  const rows = s.db.prepare("SELECT * FROM live_alerts WHERE kind='bet' AND id LIKE ?").all(alert + '%') as unknown as LiveRow[];
  if (!alert || rows.length !== 1) throw Error(rows.length ? 'PLACEMENT_ALERT_AMBIGUOUS' : 'PLACEMENT_ALERT_NOT_FOUND');
  const a = rows[0]; if (!['accepted', 'uncertain'].includes(a.state) || a.skipped) throw Error('PLACEMENT_ALERT_NOT_SENT');
  if (ms(at) < ms(a.queued_at)) throw Error('PLACEMENT_BEFORE_ALERT');
  return a;
}

/** Record that the owner did not place a sent alert (so it is not assumed placed). */
export function recordNotPlaced(s: Store, x: { alert: string; note?: string }, at: string): NotPlaced {
  installPlacements(s); const a = sentAlert(s, x.alert, at);
  const r: NotPlaced = { id: hash(['live-not-placed', a.id, at]), alert_id: a.id, recorded_at: at, note: x.note ?? null, source: LIVE_PLACEMENTS.source };
  s.db.prepare('INSERT INTO live_not_placed(id,alert_id,recorded_at,note,source) VALUES (?,?,?,?,?)').run(r.id, r.alert_id, r.recorded_at, r.note, r.source);
  return r;
}

/** Record the owner's placed bet for a sent bet alert (matched by id or a unique id prefix). */
export function recordPlacement(s: Store, x: { alert: string; side: 'over' | 'under'; line: number; odds: number; stakeAUD: number; bookmaker: string; note?: string }, at: string) {
  installPlacements(s);
  if (!(x.odds > 1) || !(x.stakeAUD > 0) || !Number.isFinite(x.line) || !['over', 'under'].includes(x.side) || !x.bookmaker) throw Error('PLACEMENT_INVALID');
  const a = sentAlert(s, x.alert, at);
  const p: Placement = { id: hash(['live-placement', a.id, at, x.side, x.line, x.odds, x.stakeAUD, x.bookmaker]), alert_id: a.id, recorded_at: at, side: x.side, line: x.line, odds: x.odds, stake_aud: x.stakeAUD, bookmaker: x.bookmaker, note: x.note ?? null, source: LIVE_PLACEMENTS.source };
  s.db.prepare('INSERT INTO live_placements(id,alert_id,recorded_at,side,line,odds,stake_aud,bookmaker,note,source) VALUES (?,?,?,?,?,?,?,?,?,?)').run(p.id, p.alert_id, p.recorded_at, p.side, p.line, p.odds, p.stake_aud, p.bookmaker, p.note, p.source);
  return p;
}

/** The latest owner record for each alert: a different placement or a not-placed record (read-only stores without the tables give none). */
export function latestPlacements(s: Store): Map<string, Placement | NotPlaced> {
  const out = new Map<string, Placement | NotPlaced>(), has = (t: string) => !!s.db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(t);
  const all = [...(has('live_placements') ? s.db.prepare('SELECT * FROM live_placements').all() : []), ...(has('live_not_placed') ? s.db.prepare('SELECT * FROM live_not_placed').all() : [])] as unknown as (Placement | NotPlaced)[];
  for (const r of all.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id.localeCompare(b.id))) out.set(r.alert_id, r);
  return out;
}
export const isPlacement = (r: Placement | NotPlaced | undefined): r is Placement => !!r && 'odds' in r;

/** What the owner placed for every sent bet alert: as alerted unless a record says otherwise. A different bet is graded at its own line
 * (grades keyed by placement id; null until the final is in); an as-alerted bet takes the alert's own grade. */
export function placedLedger(bets: readonly LiveBet[], records: ReadonlyMap<string, Placement | NotPlaced>, grades: ReadonlyMap<string, { result: string | null; units: number | null }>) {
  const list: PlacedBet[] = [];
  for (const b of bets) {
    if (!['accepted', 'uncertain'].includes(b.state) || !(b.stakeAUD > 0)) continue;
    const r = records.get(b.id);
    if (r && !isPlacement(r)) { list.push({ alert_id: b.id, how: 'not-placed', side: null, line: null, odds: b.odds, stake_aud: 0, bookmaker: null, note: r.note, slate: b.slate, result: null, settled: true, profitAUD: 0 }); continue; }
    if (!r) { list.push({ alert_id: b.id, how: 'as-alerted', side: null, line: null, odds: b.odds, stake_aud: b.stakeAUD, bookmaker: null, note: null, slate: b.slate, result: b.result, settled: b.settled, profitAUD: b.profitAUD }); continue; }
    const g = grades.get(r.id), settled = !!g?.result && g.units !== null;
    list.push({ alert_id: b.id, how: 'different', side: r.side, line: r.line, odds: r.odds, stake_aud: r.stake_aud, bookmaker: r.bookmaker, note: r.note, slate: b.slate, result: settled ? g!.result : null, settled, profitAUD: settled ? Math.round(r.stake_aud * g!.units! * 100) / 100 : null });
  }
  const placed = list.filter(b => b.how !== 'not-placed'), done = placed.filter(b => b.settled);
  return { list, bets: placed.length, asAlerted: list.filter(b => b.how === 'as-alerted').length, different: list.filter(b => b.how === 'different').length, notPlaced: list.length - placed.length,
    stakedAUD: placed.reduce((n, b) => n + b.stake_aud, 0), profitAUD: Math.round(done.reduce((n, b) => n + b.profitAUD!, 0) * 100) / 100,
    won: done.filter(b => b.profitAUD! > 0).length, lost: done.filter(b => b.profitAUD! < 0).length, pending: placed.length - done.length };
}
