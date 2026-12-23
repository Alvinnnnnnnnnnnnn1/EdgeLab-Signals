import { hash, ms, receiptSchema, termsSchema, type Receipt, type Terms } from '../core/domain';
import type { Store } from '../core/store';

/** Settlement-terms renewal (owner request of 23 Dec 2026). Retained bookmaker settlement evidence is trusted for 30 days.
 * Renewal re-reads the SAME public endpoint and renews a term only when the settlement content is identical to the retained
 * original bytes: a help-centre article's id and body HTML, otherwise every byte. Anything else fails closed and needs a new
 * owner review. Term ids, rules and every old receipt stay unchanged; only a new immutable source receipt is added. */
export const TERMS_RENEWAL_POLICY = Object.freeze({
  version: 'terms-renewal/1',
  maxAgeDays: 30,
  rule: 'same provider and endpoint; settlement content identical to the retained original bytes; ids and rule fields unchanged',
  comparison: 'help-centre JSON: article id and article.body; any other source: exact bytes',
});

export interface Fetched { provider: string; endpoint: string; body: string; retrievedAt: string }
type Scoped = { terms: Terms[]; marketTerms: Record<string, string>; review: { at: string; sourceHashes: string[]; reference: string } };

/** The part of a source that carries the settlement rules. */
export function settlementContent(body: string): string {
  try { const j = JSON.parse(body); if (j && typeof j === 'object' && j.article && typeof j.article.body === 'string') return 'article:' + String(j.article.id) + ':' + j.article.body; } catch { /* not JSON */ }
  return 'bytes:' + body;
}

/** The distinct sources behind the current Sportsbet and v16 terms, oldest first. */
export function termSources(s: Store) {
  const all = [...(s.get<{ terms: Terms[] }>('suggestions:terms')?.terms ?? []), ...(s.get<Scoped>('v16:verified-terms')?.terms ?? [])];
  const out = new Map<string, Receipt>(); for (const t of all) out.set(t.source.hash, t.source);
  return [...out.values()].sort((a, b) => ms(a.retrievedAt) - ms(b.retrievedAt));
}

/** Decides each source's renewal. Pure apart from reading retained bodies. */
export function planRenewal(s: Store, fetched: readonly Fetched[], at: string) {
  const decisions: { old: Receipt; status: 'RENEW' | 'CONTENT_CHANGED' | 'NOT_FETCHED' | 'ORIGINAL_BYTES_MISSING' | 'INVALID_FETCH'; next?: Receipt; body?: string }[] = [];
  for (const old of termSources(s)) {
    const row = s.db.prepare('SELECT body FROM receipts WHERE hash=?').get(old.hash) as { body: string } | undefined;
    if (!row || hash(row.body) !== old.hash) { decisions.push({ old, status: 'ORIGINAL_BYTES_MISSING' }); continue; }
    const f = fetched.find(x => x.provider === old.provider && x.endpoint === old.endpoint);
    if (!f) { decisions.push({ old, status: 'NOT_FETCHED' }); continue; }
    if (!(ms(f.retrievedAt) <= ms(at)) || ms(f.retrievedAt) <= ms(old.retrievedAt) || !f.body) { decisions.push({ old, status: 'INVALID_FETCH' }); continue; }
    if (settlementContent(f.body) !== settlementContent(row.body)) { decisions.push({ old, status: 'CONTENT_CHANGED' }); continue; }
    const next = receiptSchema.parse({ provider: old.provider, endpoint: old.endpoint, retrievedAt: f.retrievedAt, publishedAt: null, hash: hash(f.body), simulated: false });
    decisions.push({ old, status: 'RENEW', next, body: f.body });
  }
  return decisions;
}

/** Applies the renewals in one transaction: new receipts, then the same terms with their new source. */
export function applyRenewal(s: Store, decisions: ReturnType<typeof planRenewal>, at: string) {
  const renew = new Map(decisions.filter(d => d.status === 'RENEW').map(d => [d.old.hash, d]));
  if (!renew.size) return { renewed: 0 };
  const swap = (t: Terms): Terms => { const d = renew.get(t.source.hash); return d ? termsSchema.parse({ ...t, source: d.next! }) : t; };
  s.db.exec('BEGIN IMMEDIATE');
  try {
    for (const d of renew.values()) s.receipt(d.next!, d.body!);
    const base = s.get<{ terms: Terms[] } & Record<string, unknown>>('suggestions:terms');
    if (base) s.set('suggestions:terms', { ...base, terms: base.terms.map(swap) });
    const extra = s.get<Scoped>('v16:verified-terms');
    if (extra) s.set('v16:verified-terms', { ...extra, terms: extra.terms.map(swap), review: { ...extra.review, sourceHashes: [...new Set([...extra.review.sourceHashes, ...[...renew.values()].map(d => d.next!.hash)])] } });
    s.set('terms:renewal:' + at, { at, policy: TERMS_RENEWAL_POLICY, renewed: [...renew.values()].map(d => ({ provider: d.old.provider, endpoint: d.old.endpoint, from: d.old.hash, to: d.next!.hash, previousRetrievedAt: d.old.retrievedAt, retrievedAt: d.next!.retrievedAt })) });
    s.db.exec('COMMIT');
  } catch (e) { s.db.exec('ROLLBACK'); throw e; }
  return { renewed: renew.size };
}
