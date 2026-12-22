import { existsSync } from 'node:fs';
import { DatabaseSync as CompactReader } from '../../storage/database.mjs';
import type { Event } from '../../core/domain';

/** Games picked by the Strategy Lab (paper only), so the finals collector fetches their official box scores.
 * While live issuance is paused the Lab has no issued picks, shadow positions or forecasts to register its games,
 * so without this they are never graded. Read-only on the v16 journal, bounded to games that started in the last
 * LAB_FINAL_LOOKBACK_MS, cached briefly, and fail-soft: any error yields no Lab games and never blocks other finals. */
export const LAB_FINAL_LOOKBACK_MS = 4 * 86400000;
export const LAB_EVENT_CACHE_MS = 10 * 60000;
export const LAB_EVENT_LIMIT = 200;
let cache: { key: string; until: number; events: Event[]; error: string | null } | null = null;

export function labFinalEvents(at: string, path = process.env.EDGELAB_V16_JOURNAL ?? null, now = Date.now()): Event[] {
  if (!path) return [];
  if (cache && cache.key === path && cache.until > now) return cache.events;
  let events: Event[] = [], error: string | null = null;
  try {
    if (existsSync(path)) {
      const db = new CompactReader(path, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout=50');
        const has = (t: string) => !!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get(t);
        if (has('lab_picks') && has('paper_quote_evaluations')) {
          const atMs = Date.parse(at), rows = db.prepare(`SELECT event_id, min(evaluation_id) AS evaluation_id FROM lab_picks WHERE starts_ms>=? AND starts_ms<=? GROUP BY event_id ORDER BY event_id LIMIT ${LAB_EVENT_LIMIT}`).all(atMs - LAB_FINAL_LOOKBACK_MS, atMs) as { event_id: string; evaluation_id: string }[];
          const body = db.prepare('SELECT edgelab_expand(body) AS b FROM paper_quote_evaluations WHERE id=?');
          for (const r of rows) {
            const b = body.get(r.evaluation_id) as { b: string } | undefined; if (!b) continue;
            const e = JSON.parse(b.b)?.quote?.event as Event | undefined;
            if (e && e.id === r.event_id && e.league === 'NBA') events.push(e);
          }
        }
      } finally { db.close(); }
    }
  } catch (e) { events = []; error = (e as Error).message; }
  cache = { key: path, until: now + LAB_EVENT_CACHE_MS, events, error };
  return events;
}
export const labFinalEventsStatus = () => cache ? { events: cache.events.length, error: cache.error } : null;
export const resetLabFinalEvents = () => { cache = null; };
