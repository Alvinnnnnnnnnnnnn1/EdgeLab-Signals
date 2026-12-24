import { existsSync } from 'node:fs';
import { Store } from '../../core/store';
import { loadConfig } from '../../core/config';
import { ms, type Event } from '../../core/domain';
import { STALE_HISTORY } from './stale-history-policy';
export { STALE_HISTORY };

/**
 * Stale-history guard (forecaster review, 24 December 2026, finding F4). From 17 to 22 December, box scores loaded
 * 7 to 127 hours late and forecasts ran without each player's most recent games. Two protections:
 * - previousGameMissing: the Strategy Lab holds a player's evaluation while his team's most recent finished game has
 *   no box score loaded (gate LAB_PREVIOUS_GAME_NOT_LOADED);
 * - overdueFinals: lists finished games still without a box score, for the dashboard and the health check.
 * A game counts as finished FINISH_MINUTES after its start. Games older than LOOKBACK_HOURS are ignored, so a
 * postponed game the fixture store still shows as scheduled cannot hold a team for longer than that.
 */

const FINISH = STALE_HISTORY.finishMinutes * 60000, LOOKBACK = STALE_HISTORY.lookbackHours * 3600000, ALERT = STALE_HISTORY.alertAfterMinutes * 60000;
const SKIPPED = /postpon|cancel/i;

interface Fixture { event: Event; status?: string; startsMs: number }
function fixtures(store: Store): Fixture[] {
  const out: Fixture[] = [];
  for (const r of store.db.prepare("SELECT value FROM meta WHERE key LIKE 'live:fixture:%'").all() as { value: string }[]) {
    let f: { event?: Event; status?: string } | null = null; try { f = JSON.parse(r.value); } catch { continue; }
    const e = f?.event; if (!e?.id || !e.startsAt || e.league !== 'NBA' || SKIPPED.test(String(f?.status ?? ''))) continue;
    const startsMs = ms(e.startsAt); if (Number.isFinite(startsMs)) out.push({ event: e, status: f?.status, startsMs });
  }
  return out;
}

/** One guard per evaluation batch: reads the fixture store once and caches the box-score lookups. */
export function historyGuard(store: Store, at: string) {
  const all = fixtures(store), atMs = ms(at), loaded = store.db.prepare('SELECT 1 AS x FROM logs WHERE event_id=? LIMIT 1'), seen = new Map<string, boolean>(), memo = new Map<string, string | null>();
  const has = (id: string) => { let v = seen.get(id); if (v === undefined) seen.set(id, v = !!loaded.get(id)); return v; };
  return {
    /** The id of the team's most recent finished game before `before` when it has no box score yet, else null. */
    previousGameMissing(teamId: string, before: string): string | null {
      const key = teamId + '|' + before; if (memo.has(key)) return memo.get(key)!;
      const b = ms(before); let prev: Fixture | null = null;
      for (const f of all) if ((f.event.homeId === teamId || f.event.awayId === teamId) && f.startsMs < b && f.startsMs + FINISH <= atMs && atMs - f.startsMs <= LOOKBACK && (!prev || f.startsMs > prev.startsMs)) prev = f;
      const missing = prev && !has(prev.event.id) ? prev.event.id : null; memo.set(key, missing); return missing;
    },
  };
}

export interface OverdueFinal { eventId: string; game: string; startsAt: string; hoursOverdue: number }
/** Finished NBA games (within the lookback) whose box score is still missing ALERT minutes after the estimated finish. */
export function overdueFinals(store: Store, at: string): OverdueFinal[] {
  const atMs = ms(at), loaded = store.db.prepare('SELECT 1 AS x FROM logs WHERE event_id=? LIMIT 1');
  return fixtures(store).filter(f => f.startsMs + FINISH + ALERT <= atMs && atMs - f.startsMs <= LOOKBACK && !loaded.get(f.event.id))
    .sort((a, b) => a.startsMs - b.startsMs)
    .map(f => ({ eventId: f.event.id, game: `${f.event.away} at ${f.event.home}`, startsAt: f.event.startsAt, hoursOverdue: Math.round((atMs - f.startsMs - FINISH) / 360000) / 10 }));
}

/** Dashboard read: opens the research database read-only. Null when it cannot be read (the page then shows nothing). */
export function overdueFinalsSnapshot(at = new Date().toISOString()): OverdueFinal[] | null {
  try {
    const path = process.env.EDGELAB_DB ?? loadConfig().database; if (!existsSync(path)) return null;
    const s = new Store(path, true); try { return overdueFinals(s, at); } finally { s.close(); }
  } catch { return null; }
}
