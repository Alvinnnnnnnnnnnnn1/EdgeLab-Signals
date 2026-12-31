import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hash } from '../src/core/domain';
import { reviewBundle } from '../src/v16/terms-review';
import type { TermsBundle } from '../src/v16/reviewed-terms';

// TEST-ONLY documents and endpoints; the fetcher is a stub and nothing leaves the process.
const pdfBytes = Buffer.from('%PDF-TEST-ONLY rules'), rawSHA = createHash('sha256').update(pdfBytes).digest('hex');
const rec = (provider: string, endpoint: string, body: string, retrievedAt = '2026-12-04T13:00:00.000Z') => ({ receipt: { provider, endpoint, retrievedAt, publishedAt: null, hash: hash(body), simulated: false }, body });
const registry = rec('unibet-public-rules-registry', 'https://test.invalid/index', '<html>TEST ONLY index v1 https://test.invalid/rules.pdf</html>');
const bridge = rec('tabtouch-public-rules-web-bridge', 'https://test.invalid/bridge', '<html>TEST ONLY bridge</html>');
const pdf = rec('unibet-public-rules-binary-container', 'https://test.invalid/rules.pdf', JSON.stringify({ encoding: 'pdf-base64-with-derived-text/1', rawBase64: pdfBytes.toString('base64'), rawSHA256: rawSHA, extractedText: 'TEST', textSHA256: hash('TEST'), registryHash: registry.receipt.hash, bridgeHash: bridge.receipt.hash }));
const article = (body: string, extra = '') => JSON.stringify({ article: { id: 1, body, updated_at: extra } });
const art = rec('picklebet_au-public-rules', 'https://test.invalid/article.json', article('<p>TEST ONLY 5.1 rules</p>', 'a'));
const term = (id: string, source: any) => ({ id, bookmaker: 'unibet', prop: 'points', league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true, source: source.receipt });
const bundle = (): TermsBundle => ({ version: 'reviewed-au-book-terms/2', reviewedAt: '2026-12-04T13:20:00.000Z', instructionHash: 'old', sources: [registry, bridge, pdf, art] as any, terms: [term('t1', pdf), term('t2', art)] as any, marketTerms: { 'unibet:player_points': 't1' } });
const site = (pages: Record<string, { status?: number; body: string | Uint8Array }>) => async (url: string) => { const p = pages[url]; if (!p) throw Error('TEST: no page'); return new Response(p.body as BodyInit, { status: p.status ?? 200 }); };
const at = '2026-12-31T03:30:00.000Z', validated: TermsBundle[] = [], validate = (b: TermsBundle) => { validated.push(b); return null as any; };

test('rebuilds the bundle: identical PDF re-linked to refreshed index pages, unchanged article accepted, validator run on the result', async () => {
  const r = await reviewBundle(bundle(), { instructionHash: 'new', now: () => at, validate, fetcher: site({
    'https://test.invalid/index': { body: '<html>TEST ONLY index v2 https://test.invalid/rules.pdf</html>' }, 'https://test.invalid/bridge': { body: '<html>TEST ONLY bridge</html>' },
    'https://test.invalid/rules.pdf': { body: pdfBytes }, 'https://test.invalid/article.json': { body: article('<p>TEST ONLY 5.1 rules</p>', 'b') } }) as any });
  assert.ok(r.ok); const b = r.bundle!;
  assert.deepEqual(r.report.map(x => x.status).sort(), ['ARTICLE_SAME', 'BYTES_SAME', 'INDEX_REFRESHED', 'PDF_SAME']);
  assert.equal(b.reviewedAt, at); assert.equal(b.instructionHash, 'new'); assert.ok(b.sources.every(s => s.receipt.retrievedAt === at && s.receipt.hash === hash(s.body)));
  const p = JSON.parse(b.sources[2].body); assert.equal(p.registryHash, b.sources[0].receipt.hash, 'PDF points at the refreshed index'); assert.equal(p.bridgeHash, bridge.receipt.hash, 'unchanged bridge keeps its hash');
  assert.equal(p.rawSHA256, rawSHA); assert.equal(p.review.policy, 'terms-review/1');
  assert.deepEqual(b.terms.map(t => t.source.hash), [b.sources[2].receipt.hash, b.sources[3].receipt.hash], 'terms point at the new receipts'); assert.deepEqual(b.marketTerms, bundle().marketTerms);
  assert.equal(validated.at(-1), b, 'the existing validator ran on the rebuilt bundle');
});

test('fails closed: changed PDF bytes or a changed rule article block it, and nothing is built', async () => {
  for (const pages of [{ 'https://test.invalid/rules.pdf': { body: Buffer.from('%PDF-CHANGED') }, 'https://test.invalid/article.json': { body: art.body } }, { 'https://test.invalid/rules.pdf': { body: pdfBytes }, 'https://test.invalid/article.json': { body: article('<p>TEST ONLY 5.1 NEW rules</p>') } }]) {
    const n = validated.length, r = await reviewBundle(bundle(), { instructionHash: 'new', now: () => at, validate, fetcher: site({ 'https://test.invalid/index': { body: registry.body }, 'https://test.invalid/bridge': { body: bridge.body }, ...pages }) as any });
    assert.equal(r.ok, false); assert.equal(r.blocked![0].status, 'CONTENT_CHANGED'); assert.equal(validated.length, n, 'no validation, no bundle');
  }
});

test('an unfetchable page (bot checkpoint) is carried forward only while under 30 days old', async () => {
  const pages = { 'https://test.invalid/index': { body: registry.body }, 'https://test.invalid/bridge': { status: 429, body: 'checkpoint' }, 'https://test.invalid/rules.pdf': { body: pdfBytes }, 'https://test.invalid/article.json': { body: art.body } };
  const r = await reviewBundle(bundle(), { instructionHash: 'new', now: () => at, validate, fetcher: site(pages) as any });
  assert.ok(r.ok); const carried = r.report.find(x => x.status === 'CARRIED_FORWARD')!; assert.equal(carried.provider, 'tabtouch-public-rules-web-bridge'); assert.equal(carried.expiresAt, '2027-01-03T13:00:00.000Z');
  assert.deepEqual(r.bundle!.sources[1], bridge, 'carried unchanged'); assert.equal(JSON.parse(r.bundle!.sources[2].body).bridgeHash, bridge.receipt.hash);
  const late = await reviewBundle(bundle(), { instructionHash: 'new', now: () => '2027-01-04T00:00:00.000Z', validate, fetcher: site(pages) as any });
  assert.equal(late.ok, false); assert.equal(late.blocked![0].status, 'NOT_FETCHED_EXPIRED');
});
