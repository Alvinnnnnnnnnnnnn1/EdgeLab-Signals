import { createHash } from 'node:crypto';
import { hash, ms, receiptSchema, termsSchema, type Receipt } from '../core/domain';
import { validateTermsBundle, type TermsBundle } from './reviewed-terms';
import { settlementContent, settlementSection } from './terms-renewal';

/** Fresh review of the reviewed terms bundle (owner request of 31 Dec 2026). The bundle's validator needs every document,
 * index pages included, under 30 days old; the daily renewal keeps only the rule documents current. This re-reads every
 * document from its own public endpoint and rebuilds the bundle, accepting a rule document only when its settlement content
 * is unchanged, then runs the existing, unchanged validator on the result. Writes nothing itself. */
export const TERMS_REVIEW_POLICY = Object.freeze({
  version: 'terms-review/1',
  maxAgeDays: 30,
  ruleDocuments: 'a retained PDF: the fetched raw bytes hash to the retained rawSHA256 (the record is kept, with its index links pointed at the refreshed index pages); any other rule document: the same bytes, the same help-centre article body, or the same NBA settlement section (terms-renewal/2 sections)',
  indexPages: 'index and bridge pages are refreshed as fetched; the existing validator then checks that each still links the exact rule document',
  carryForward: 'a document that cannot be fetched (HTTP error, bot checkpoint, timeout) is carried forward unchanged only while it is under 30 days old, and is reported with its expiry; never fetched around a checkpoint',
  validation: 'validateTermsBundle, unchanged, on the rebuilt bundle at the review time',
});

type Source = { receipt: Receipt; body: string };
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export type ReviewStatus = 'PDF_SAME' | 'BYTES_SAME' | 'ARTICLE_SAME' | 'SECTION_SAME' | 'INDEX_REFRESHED' | 'CARRIED_FORWARD' | 'CONTENT_CHANGED' | 'NOT_FETCHED_EXPIRED';
const PDF = 'pdf-base64-with-derived-text/1';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const pdfRecord = (body: string) => { try { const c = JSON.parse(body); return c?.encoding === PDF ? c : null; } catch { return null; } };

export async function reviewBundle(old: TermsBundle, options: { instructionHash: string; fetcher?: Fetcher; now?: () => string; validate?: typeof validateTermsBundle }) {
  const now = options.now ?? (() => new Date().toISOString()), fetcher = options.fetcher ?? fetch, validate = options.validate ?? validateTermsBundle;
  const ruleHashes = new Set(old.terms.map(t => t.source.hash)), report: { provider: string; endpoint: string; status: ReviewStatus; detail: string; expiresAt?: string }[] = [];
  const fresh = new Map<string, { body: string; bytes: Uint8Array; retrievedAt: string } | null>();
  for (const s of old.sources) {
    try {
      const res = await fetcher(s.receipt.endpoint, { headers: { accept: 'application/json, text/html;q=0.9, application/pdf;q=0.8', 'user-agent': 'edgelab-terms-review/1' }, redirect: 'error', signal: AbortSignal.timeout(25000) });
      const bytes = new Uint8Array(await res.arrayBuffer());
      fresh.set(s.receipt.hash, res.ok ? { body: new TextDecoder().decode(bytes), bytes, retrievedAt: now() } : null);
      if (!res.ok) report.push({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, status: 'CARRIED_FORWARD', detail: 'HTTP ' + res.status });
    } catch (e) { fresh.set(s.receipt.hash, null); report.push({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, status: 'CARRIED_FORWARD', detail: String((e as Error).message).slice(0, 100) }); }
  }
  const at = now(), limit = TERMS_REVIEW_POLICY.maxAgeDays * 86400000;
  // Fix any carried-forward document's status: it must still be under 30 days old.
  for (const r of report) { const s = old.sources.find(x => x.receipt.endpoint === r.endpoint && x.receipt.provider === r.provider)!; r.expiresAt = new Date(ms(s.receipt.retrievedAt) + limit).toISOString(); if (ms(at) - ms(s.receipt.retrievedAt) >= limit) r.status = 'NOT_FETCHED_EXPIRED'; }
  // Index and bridge pages (not PDFs) first, so PDFs can point at their refreshed hashes.
  const remap = new Map<string, string>(), next = new Map<string, Source>();
  const put = (s: Source, body: string, retrievedAt: string, status: ReviewStatus, detail: string) => {
    const receipt = receiptSchema.parse({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, retrievedAt, publishedAt: null, hash: hash(body), simulated: false });
    remap.set(s.receipt.hash, receipt.hash); next.set(s.receipt.hash, { receipt, body }); report.push({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, status, detail });
  };
  const ordered = [...old.sources].sort((a, b) => Number(!!pdfRecord(a.body)) - Number(!!pdfRecord(b.body)));
  for (const s of ordered) {
    const f = fresh.get(s.receipt.hash), pdf = pdfRecord(s.body);
    if (!f) { next.set(s.receipt.hash, s); remap.set(s.receipt.hash, s.receipt.hash); continue; }
    if (pdf) {
      if (sha(f.bytes) !== pdf.rawSHA256 || sha(Buffer.from(pdf.rawBase64, 'base64')) !== pdf.rawSHA256) { report.push({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, status: 'CONTENT_CHANGED', detail: 'PDF bytes differ from the reviewed copy' }); continue; }
      const links: Record<string, string> = {}; for (const k of ['registryHash', 'bridgeHash']) if (typeof pdf[k] === 'string') { const to = remap.get(pdf[k]); if (!to) throw Error('TERMS_REVIEW_LINK_UNRESOLVED:' + s.receipt.provider + ':' + k); links[k] = to; }
      const { renewal: _r, review: _v, ...kept } = pdf;
      put(s, JSON.stringify({ ...kept, ...links, review: { policy: TERMS_REVIEW_POLICY.version, retrievedAt: f.retrievedAt, rawSHA256: sha(f.bytes) } }), f.retrievedAt, 'PDF_SAME', 'raw bytes identical');
      continue;
    }
    if (!ruleHashes.has(s.receipt.hash)) { put(s, f.body, f.retrievedAt, f.body === s.body ? 'BYTES_SAME' : 'INDEX_REFRESHED', f.body === s.body ? 'identical' : 'index page refreshed'); continue; }
    if (f.body === s.body) { put(s, f.body, f.retrievedAt, 'BYTES_SAME', 'identical'); continue; }
    if (settlementContent(f.body) === settlementContent(s.body)) { put(s, f.body, f.retrievedAt, 'ARTICLE_SAME', 'help-centre article body identical'); continue; }
    const was = settlementSection(s.receipt.provider, s.body);
    if (was && settlementSection(s.receipt.provider, f.body) === was) { put(s, f.body, f.retrievedAt, 'SECTION_SAME', 'NBA settlement section word for word unchanged'); continue; }
    report.push({ provider: s.receipt.provider, endpoint: s.receipt.endpoint, status: 'CONTENT_CHANGED', detail: 'settlement content changed: needs an owner review' });
  }
  const blocked = report.filter(r => r.status === 'CONTENT_CHANGED' || r.status === 'NOT_FETCHED_EXPIRED');
  if (blocked.length) return { ok: false as const, at, report, blocked };
  const sources = old.sources.map(s => next.get(s.receipt.hash)!);
  const byOld = new Map(old.sources.map(s => [s.receipt.hash, next.get(s.receipt.hash)!.receipt]));
  const terms = old.terms.map(t => termsSchema.parse({ ...t, source: byOld.get(t.source.hash) ?? t.source }));
  const bundle: TermsBundle = { version: old.version, reviewedAt: at, instructionHash: options.instructionHash, sources, terms, marketTerms: old.marketTerms };
  validate(bundle, at, options.instructionHash);
  return { ok: true as const, at, report, bundle, bundleHash: hash(bundle) };
}
