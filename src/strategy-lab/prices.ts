// Strategy Lab price evidence (Lab amendment 7, owner request of 25 December 2026): the best price at the moment a pick is
// taken and the market's closing fair price, both from the stored AU price rows (au_prices). Pure functions over rows plus a
// read-only lookup: nothing is acquired, written or delivered. Versioned on its own, so no strategy hash depends on it
// except Sharp consensus, which uses the best price as a gate.
import { hash, ms, type Quote } from '../core/domain';

// Same power de-vig as src/alternate-policy/shrinkage.ts (kept local so the dashboard read path stays light).
function powerExponent(o: number, u: number) { const a = 1 / o, b = 1 / u; if (a + b <= 1) return 1; let lo = 1, hi = 50; for (let i = 0; i < 100; i++) { const k = (lo + hi) / 2; if (a ** k + b ** k > 1) lo = k; else hi = k; } return (lo + hi) / 2; }
const powerFair = (odds: number, k: number) => (1 / odds) ** k;

export const LAB_PRICE_EVIDENCE = Object.freeze({
  version: 'lab-price-evidence/1',
  source: 'au_prices rows of the same game, player, market, side and line (the books in the approved grant scope); Betfair excluded',
  validRow: 'odds above 1; quoted no later than observed; observed within 180 seconds of the quote',
  bestWindowMinutes: 15,
  best: 'the highest price among each book’s latest valid price quoted at or up to 15 minutes before the moment considered (the pick’s own quote included)',
  close: 'each book’s latest valid over/under pair at the line observed together before tip, power de-vigged; the median over books of P(side)',
  closeMinimumBooks: 2,
  maxQuoteAgeSeconds: 180,
  excludeBooks: ['betfair'],
  marketCLV: 'taken odds × closing fair probability − 1 (EV at the closing market price); beat the close = above 0',
  bestUnits: 'flat units had the pick been taken at the best price (same result)',
});
export const LAB_PRICE_EVIDENCE_HASH = hash(LAB_PRICE_EVIDENCE);

export interface PriceRow { book: string; side: string; line: number; odds: number; quoted_at: string; observed_at: string }
const valid = (r: PriceRow) => r.odds > 1 && Number.isFinite(r.odds) && !LAB_PRICE_EVIDENCE.excludeBooks.some(b => String(r.book).toLowerCase().includes(b)) && ms(r.quoted_at) <= ms(r.observed_at) && ms(r.observed_at) - ms(r.quoted_at) <= LAB_PRICE_EVIDENCE.maxQuoteAgeSeconds * 1000;

/** The au_prices key of a quote, or null when it carries no mapping proof. */
export function priceKey(q: Quote): { eventId: string; player: string; market: string } | null {
  const m = (q as any)?.mappingProof; if (!m?.event?.oddsId || !m?.player?.description) return null;
  return { eventId: String(m.event.oddsId), player: String(m.player.description), market: q.marketKey ?? 'player_' + q.prop };
}

/** Best price for the quote's side and line at `at`: each book's latest valid price quoted in the 15 minutes up to `at`. */
export function bestPrice(rows: readonly PriceRow[], q: Pick<Quote, 'side' | 'line' | 'decimalOdds' | 'bookmaker'>, at: string): { odds: number; book: string; books: number } {
  const t = ms(at), window = LAB_PRICE_EVIDENCE.bestWindowMinutes * 60000, latest = new Map<string, PriceRow>();
  for (const r of rows) {
    if (r.side !== q.side || r.line !== q.line || !valid(r) || ms(r.observed_at) > t || ms(r.quoted_at) > t || t - ms(r.quoted_at) > window) continue;
    const prior = latest.get(r.book); if (!prior || ms(r.quoted_at) > ms(prior.quoted_at) || (r.quoted_at === prior.quoted_at && ms(r.observed_at) > ms(prior.observed_at))) latest.set(r.book, r);
  }
  let best = { odds: q.decimalOdds, book: q.bookmaker };
  for (const r of latest.values()) if (r.book !== q.bookmaker && r.odds > best.odds + 1e-9) best = { odds: r.odds, book: r.book };
  return { ...best, books: new Set([q.bookmaker, ...latest.keys()]).size };
}

/** Closing fair probability of the quote's side: median over books of the power de-vigged latest pre-tip pair. */
export function closingFair(rows: readonly PriceRow[], q: Pick<Quote, 'side' | 'line'> & { event: { startsAt: string } }): { fair: number; books: number } | null {
  const tip = ms(q.event.startsAt);
  const groups = new Map<string, { book: string; at: number; over?: number; under?: number; n: { over: number; under: number } }>();
  for (const r of rows) {
    if (r.line !== q.line || !valid(r) || ms(r.observed_at) >= tip || ms(r.quoted_at) >= tip || (r.side !== 'over' && r.side !== 'under')) continue;
    const k = r.book + '|' + r.observed_at, g = groups.get(k) ?? { book: r.book, at: ms(r.observed_at), n: { over: 0, under: 0 } };
    g[r.side as 'over' | 'under'] = r.odds; g.n[r.side as 'over' | 'under']++; groups.set(k, g);
  }
  const latest = new Map<string, { at: number; over: number; under: number }>();
  for (const g of groups.values()) {
    if (g.n.over !== 1 || g.n.under !== 1) continue; // ambiguous or one-sided snapshot
    const prior = latest.get(g.book); if (!prior || g.at > prior.at) latest.set(g.book, { at: g.at, over: g.over!, under: g.under! });
  }
  const fairs = [...latest.values()].map(p => powerFair(p.over, powerExponent(p.over, p.under)));
  if (fairs.length < LAB_PRICE_EVIDENCE.closeMinimumBooks) return null;
  const a = fairs.sort((x, y) => x - y), over = (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
  return { fair: q.side === 'over' ? over : 1 - over, books: fairs.length };
}

/** Read-only lookup of a quote's price rows (both sides of its line) on a signals.sqlite connection. */
export function priceRowsReader(db: { prepare(sql: string): { all(...a: unknown[]): unknown[] } }) {
  const has = !!(db.prepare("SELECT name FROM sqlite_schema WHERE name='au_prices'").all() as unknown[]).length;
  const stmt = has ? db.prepare('SELECT book,side,line,odds,quoted_at,observed_at FROM au_prices WHERE event_id=? AND player=? AND market=? AND line=? LIMIT 4000') : null;
  return (q: Quote): PriceRow[] => { const k = priceKey(q); return stmt && k ? (stmt.all(k.eventId, k.player, k.market, q.line) as PriceRow[]).map(r => ({ ...r, line: Number(r.line), odds: Number(r.odds) })) : []; };
}
