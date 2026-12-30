import { createHash } from 'node:crypto';
import { hash, ms, receiptSchema, termsSchema, type Receipt, type Terms } from '../core/domain';
import { validateAdditionalBookTerms, dabbleRulesText } from './bookmaker-terms';
import type { Store } from '../core/store';

/** Settlement-terms renewal (owner request of 23 Dec 2026). Retained bookmaker settlement evidence is trusted for 30 days.
 * Renewal re-reads the SAME public endpoint and renews a term only when the settlement content is identical to the retained
 * original bytes: a help-centre article's id and body HTML, otherwise every byte. Anything else fails closed and needs a new
 * owner review. Term ids, rules and every old receipt stay unchanged; only a new immutable source receipt is added. */
export const TERMS_RENEWAL_POLICY = Object.freeze({
  version: 'terms-renewal/2',
  maxAgeDays: 30,
  rule: 'same provider and endpoint; settlement content identical to the retained original bytes; ids and rule fields unchanged',
  comparison: 'help-centre JSON: article id and article.body; a retained PDF (pdf-base64-with-derived-text/1): the SHA-256 of the fetched raw bytes equals the retained rawSHA256 and the retained rawBase64; any other source: exact bytes',
  pdfRenewal: 'the new receipt body is the retained PDF record unchanged (same raw bytes, same derived text) plus a renewal note {policy, retrievedAt, rawSHA256}',
  sectionReview: 'only with --section-review (owner-approved re-review of 30 Dec 2026): a source whose page changed elsewhere renews when the bookmaker\'s own NBA settlement section is word for word unchanged and every term on it passes its existing rule check',
  sections: 'PointsBet: 2.5 BASKETBALL (NBA) to 2.6 BOXING, plus the flat-line push clause; BetRight: 4.5. Basketball to 4.6.; Dabble: clauses 6.2.1, 6.16.1 and 6.16.2',
});

const compact = (x: string) => x.replace(/\s+/g, ' ').trim();
const articleText = (body: string) => { try { const a = JSON.parse(body)?.article; return typeof a?.body === 'string' ? compact(a.body.replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/g, ' ')) : null; } catch { return null; } };
const between = (t: string, a: string, b: string) => { const i = t.indexOf(a), j = t.indexOf(b, i + a.length); return i >= 0 && j > i ? t.slice(i, j).trim() : null; };
/** The bookmaker's own NBA settlement section of a source, or null when it cannot be found exactly. */
export function settlementSection(provider: string, body: string): string | null {
  if (provider === 'pointsbetau-public-rules') {
    const t = articleText(body); if (!t) return null;
    const a = t.lastIndexOf('2.5 BASKETBALL (NBA)'), e = t.indexOf('2.6 BOXING', a), push = t.match(/in a two-way market that involves a flat line or total[^.]*\.[^.]*\./i)?.[0];
    return a >= 0 && e > a && push ? t.slice(a, e) + ' | ' + push : null;
  }
  if (provider === 'betright-public-rules') { const t = articleText(body); return t ? between(t, '4.5. Basketball', '4.6.') : null; }
  if (provider === 'dabble_au-public-rules-web-extract') {
    const t = dabbleRulesText(body); if (!t) return null;
    const parts = [between(t, '6.2.1 ', '6.2.2 '), between(t, '6.16.1 ', '6.16.2 '), between(t, '6.16.2 ', '6.16.3 ')];
    return parts.every(Boolean) ? parts.join(' | ') : null;
  }
  return null;
}

/** A fetched source: its text, and its raw bytes when the source is a binary document. */
export interface Fetched { provider: string; endpoint: string; body: string; retrievedAt: string; bytes?: Uint8Array }
const PDF = 'pdf-base64-with-derived-text/1';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function retainedPdf(body: string): { rawSHA256: string; rawBase64: string } & Record<string, unknown> | null {
  try { const c = JSON.parse(body); return c && c.encoding === PDF && typeof c.rawSHA256 === 'string' && typeof c.rawBase64 === 'string' ? c : null; } catch { return null; }
}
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
export function planRenewal(s: Store, fetched: readonly Fetched[], at: string, options: { sectionReview?: boolean } = {}) {
  const decisions: { old: Receipt; status: 'RENEW' | 'RENEW_SECTION_UNCHANGED' | 'CONTENT_CHANGED' | 'NOT_FETCHED' | 'ORIGINAL_BYTES_MISSING' | 'INVALID_FETCH'; next?: Receipt; body?: string }[] = [];
  const allTerms = [...(s.get<{ terms: Terms[] }>('suggestions:terms')?.terms ?? []), ...(s.get<Scoped>('v16:verified-terms')?.terms ?? [])];
  for (const old of termSources(s)) {
    const row = s.db.prepare('SELECT body FROM receipts WHERE hash=?').get(old.hash) as { body: string } | undefined;
    if (!row || hash(row.body) !== old.hash) { decisions.push({ old, status: 'ORIGINAL_BYTES_MISSING' }); continue; }
    const f = fetched.find(x => x.provider === old.provider && x.endpoint === old.endpoint);
    if (!f) { decisions.push({ old, status: 'NOT_FETCHED' }); continue; }
    if (!(ms(f.retrievedAt) <= ms(at)) || ms(f.retrievedAt) <= ms(old.retrievedAt) || !f.body) { decisions.push({ old, status: 'INVALID_FETCH' }); continue; }
    const pdf = retainedPdf(row.body);
    if (pdf) {
      // A retained PDF is stored as a record of its raw bytes and derived text: compare the fetched bytes with it.
      if (!f.bytes || sha(f.bytes) !== pdf.rawSHA256 || sha(Buffer.from(pdf.rawBase64, 'base64')) !== pdf.rawSHA256) { decisions.push({ old, status: 'CONTENT_CHANGED' }); continue; }
      const body = JSON.stringify({ ...pdf, renewal: { policy: TERMS_RENEWAL_POLICY.version, retrievedAt: f.retrievedAt, rawSHA256: sha(f.bytes) } });
      decisions.push({ old, status: 'RENEW', next: receiptSchema.parse({ provider: old.provider, endpoint: old.endpoint, retrievedAt: f.retrievedAt, publishedAt: null, hash: hash(body), simulated: false }), body });
      continue;
    }
    if (settlementContent(f.body) !== settlementContent(row.body)) {
      const was = options.sectionReview ? settlementSection(old.provider, row.body) : null, now = was ? settlementSection(old.provider, f.body) : null;
      if (was && now === was) {
        const next = receiptSchema.parse({ provider: old.provider, endpoint: old.endpoint, retrievedAt: f.retrievedAt, publishedAt: null, hash: hash(f.body), simulated: false });
        const own = allTerms.filter(t => t.source.hash === old.hash);
        try { for (const t of own) validateAdditionalBookTerms({ ...t, source: next }, { receipt: next, body: f.body }, new Map()); }
        catch { decisions.push({ old, status: 'CONTENT_CHANGED' }); continue; }
        if (own.length) { decisions.push({ old, status: 'RENEW_SECTION_UNCHANGED', next, body: f.body }); continue; }
      }
      decisions.push({ old, status: 'CONTENT_CHANGED' }); continue;
    }
    const next = receiptSchema.parse({ provider: old.provider, endpoint: old.endpoint, retrievedAt: f.retrievedAt, publishedAt: null, hash: hash(f.body), simulated: false });
    decisions.push({ old, status: 'RENEW', next, body: f.body });
  }
  return decisions;
}

/** Applies the renewals in one transaction: new receipts, then the same terms with their new source. */
export function applyRenewal(s: Store, decisions: ReturnType<typeof planRenewal>, at: string) {
  const renew = new Map(decisions.filter(d => d.status === 'RENEW' || d.status === 'RENEW_SECTION_UNCHANGED').map(d => [d.old.hash, d]));
  if (!renew.size) return { renewed: 0 };
  const swap = (t: Terms): Terms => { const d = renew.get(t.source.hash); return d ? termsSchema.parse({ ...t, source: d.next! }) : t; };
  s.db.exec('BEGIN IMMEDIATE');
  try {
    for (const d of renew.values()) s.receipt(d.next!, d.body!);
    const base = s.get<{ terms: Terms[] } & Record<string, unknown>>('suggestions:terms');
    if (base) s.set('suggestions:terms', { ...base, terms: base.terms.map(swap) });
    const extra = s.get<Scoped>('v16:verified-terms');
    if (extra) s.set('v16:verified-terms', { ...extra, terms: extra.terms.map(swap), review: { ...extra.review, sourceHashes: [...new Set([...extra.review.sourceHashes, ...[...renew.values()].map(d => d.next!.hash)])] } });
    s.set('terms:renewal:' + at, { at, policy: TERMS_RENEWAL_POLICY, renewed: [...renew.values()].map(d => ({ provider: d.old.provider, endpoint: d.old.endpoint, how: d.status, from: d.old.hash, to: d.next!.hash, previousRetrievedAt: d.old.retrievedAt, retrievedAt: d.next!.retrievedAt })) });
    s.db.exec('COMMIT');
  } catch (e) { s.db.exec('ROLLBACK'); throw e; }
  return { renewed: renew.size };
}

export const TERMS_RENEWAL_JOB = Object.freeze({
  version: 'terms-renewal-job/1',
  statusKey: 'terms:renewal:status',
  withinDays: 7,
  rule: 'daily (owner request of 30 Dec 2026): renew every source within 7 days of its 30-day limit whose content is identical to the reviewed copy (exact bytes, help-centre article body, or PDF raw bytes). Never section review; a source whose content changed is listed for owner review and left as it is.',
});
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Fetch the sources within `withinDays` of their limit (or past it) and plan, optionally applying, their renewal. */
export async function renewDue(s: Store, options: { withinDays?: number; apply?: boolean; sectionReview?: boolean; fetcher?: Fetcher; now?: () => string } = {}) {
  const now = options.now ?? (() => new Date().toISOString()), fetcher = options.fetcher ?? fetch, within = options.withinDays ?? TERMS_RENEWAL_JOB.withinDays, limit = TERMS_RENEWAL_POLICY.maxAgeDays * 86400000, start = now();
  const due = termSources(s).filter(r => ms(start) - ms(r.retrievedAt) > limit - within * 86400000 && /^https:\/\//.test(r.endpoint));
  const fetched: Fetched[] = [], failures: { endpoint: string; reason: string }[] = [], seen = new Set<string>();
  for (const r of due) {
    const key = r.provider + '|' + r.endpoint; if (seen.has(key)) continue; seen.add(key);
    try {
      const res = await fetcher(r.endpoint, { headers: { accept: 'application/json, text/html;q=0.9, application/pdf;q=0.8', 'user-agent': 'edgelab-terms-renewal/1' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (res.ok) fetched.push({ provider: r.provider, endpoint: r.endpoint, body: new TextDecoder().decode(bytes), bytes, retrievedAt: now() }); else failures.push({ endpoint: r.endpoint, reason: 'HTTP_' + res.status });
    } catch (e) { failures.push({ endpoint: r.endpoint, reason: String((e as Error).message).slice(0, 120) }); }
  }
  const at = now(), decisions = planRenewal(s, fetched, at, { sectionReview: options.sectionReview }).filter(d => due.some(r => r.hash === d.old.hash));
  const applied = options.apply ? applyRenewal(s, decisions, at) : { renewed: 0 };
  return { at, due: due.length, decisions, failures, applied };
}

/** When each current source passes its 30-day limit, earliest first. */
export function termsExpiry(s: Store) {
  return termSources(s).map(r => ({ provider: r.provider, retrievedAt: r.retrievedAt, expiresAt: new Date(ms(r.retrievedAt) + TERMS_RENEWAL_POLICY.maxAgeDays * 86400000).toISOString() })).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
}

/** The daily job: exact renewal only, applied, with a status record for the dashboard. */
export async function runRenewalJob(s: Store, options: { fetcher?: Fetcher; now?: () => string } = {}) {
  const r = await renewDue(s, { ...options, apply: true, sectionReview: false, withinDays: TERMS_RENEWAL_JOB.withinDays });
  const expiry = termsExpiry(s), status = {
    version: TERMS_RENEWAL_JOB.version, at: r.at, due: r.due, renewed: r.applied.renewed,
    needsReview: r.decisions.filter(d => d.status !== 'RENEW').map(d => ({ provider: d.old.provider, status: d.status, expiresAt: new Date(ms(d.old.retrievedAt) + TERMS_RENEWAL_POLICY.maxAgeDays * 86400000).toISOString() })),
    failures: r.failures, nextExpiry: expiry[0] ?? null,
  };
  s.set(TERMS_RENEWAL_JOB.statusKey, status);
  return status;
}
