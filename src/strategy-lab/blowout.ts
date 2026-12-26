// Lab blowout guard (amendment 10, owner request of 26 December 2026). Paper only.
// A box-score study (findings report §7) found minutes drive every stat, and blowouts sit the starters: on 26 Dec a 46-point
// game cost more than the whole slate. The guard holds "over" bets in games the bookmakers expect to be one-sided, using the
// game spread bought in the same event request. Unknown spreads stay unknown: the guard then does not act.
import { hash, ms } from '../core/domain';

export const LAB_BLOWOUT_GUARD = Object.freeze({
  version: 'lab-blowout-guard/1',
  gate: 'LAB_BLOWOUT_RISK',
  market: 'spreads',
  side: 'over',
  minExpectedMargin: 10,
  minBooks: 2,
  maxQuoteAgeHours: 12,
  rule: 'Expected margin = the median over bookmakers of the favourite’s spread (each book’s latest valid spread quoted at or before the evaluation, within 12 hours, observed within 180 seconds of its quote, Betfair excluded); at least two books. When it is 10 points or more, every “over” bet in that game is held, at every strategy and parlay leg. Unders are not affected. With fewer than two books the guard does not act.',
  appliesTo: 'every Lab strategy, including the coin-flip control and the parlay legs',
  fittedToOutcomes: false,
});
export const LAB_BLOWOUT_GUARD_HASH = hash(LAB_BLOWOUT_GUARD);

export interface GameLineRow { book: string; team: string; point: number; odds: number; quoted_at: string; observed_at: string }

/** The expected winning margin from stored spreads, or null when fewer than two books priced it. */
export function expectedMargin(rows: readonly GameLineRow[], at: string): { margin: number; books: number } | null {
  const t = ms(at), G = LAB_BLOWOUT_GUARD, latest = new Map<string, { quoted: number; rows: GameLineRow[] }>();
  for (const r of rows) {
    const q = Date.parse(r.quoted_at), o = Date.parse(r.observed_at);
    if (!Number.isFinite(q) || !Number.isFinite(o) || q > t || t - q > G.maxQuoteAgeHours * 3600000 || o < q || o - q > 180000 || String(r.book).includes('betfair') || !Number.isFinite(r.point) || !(r.odds > 1)) continue;
    const cur = latest.get(r.book);
    if (!cur || q > cur.quoted) latest.set(r.book, { quoted: q, rows: [r] }); else if (q === cur.quoted) cur.rows.push(r);
  }
  const margins: number[] = [];
  for (const { rows: rs } of latest.values()) { const fav = Math.min(...rs.map(r => r.point)); if (rs.length === 2 && Number.isFinite(fav)) margins.push(Math.abs(fav)); }
  if (margins.length < G.minBooks) return null;
  margins.sort((a, b) => a - b); const n = margins.length;
  return { margin: n % 2 ? margins[(n - 1) / 2] : (margins[n / 2 - 1] + margins[n / 2]) / 2, books: n };
}

/** True when the guard holds this bet. */
export const blowoutHeld = (side: string, m: { margin: number } | null | undefined) => side === LAB_BLOWOUT_GUARD.side && !!m && m.margin >= LAB_BLOWOUT_GUARD.minExpectedMargin;

/** Reader over the signals database (au_game_lines), cached per event for one evaluation batch. */
export function gameLineReader(db: { prepare(sql: string): { all(...a: unknown[]): unknown[] } }) {
  let stmt: { all(...a: unknown[]): unknown[] } | null = null; const memo = new Map<string, GameLineRow[]>();
  return (oddsId: string | undefined | null, at: string) => {
    if (!oddsId) return null;
    try {
      stmt ??= db.prepare("SELECT book,team,point,odds,quoted_at,observed_at FROM au_game_lines WHERE event_id=? AND market='spreads' ORDER BY quoted_at LIMIT 2000");
      let rows = memo.get(oddsId); if (!rows) { rows = stmt.all(oddsId) as GameLineRow[]; if (memo.size >= 64) memo.delete(memo.keys().next().value!); memo.set(oddsId, rows); }
      return expectedMargin(rows, at);
    } catch { return null; }
  };
}
