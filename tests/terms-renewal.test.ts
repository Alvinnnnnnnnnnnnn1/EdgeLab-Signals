import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { hash, type Receipt, type Terms } from '../src/core/domain';
import { planRenewal, applyRenewal, settlementContent } from '../src/v16/terms-renewal';
import { scopedTerms } from '../src/v16/terms';

const article = (body: string, updated = '2026-11-01') => JSON.stringify({ article: { id: 115013564287, body, updated_at: updated, vote_sum: 3 } });
const RULES = '<p>15. Player Performance Markets: once a player takes the court ... inclusive of overtime ... all bets will be void</p>';
const receipt = (body: string, at: string): Receipt => ({ provider: 'sportsbet-public-rules', endpoint: 'https://helpcentre.sportsbet.com.au/api/v2/help_center/en-us/articles/115013564287.json', retrievedAt: at, publishedAt: null, hash: hash(body), simulated: false });
function seed(s: Store) {
  const body = article(RULES), r = receipt(body, '2026-11-22T06:03:43.981Z'); s.receipt(r, body);
  const terms: Terms[] = (['points', 'rebounds', 'assists', 'threes'] as const).map(prop => ({ id: hash(['TEST-ONLY', prop]), bookmaker: 'sportsbet', prop, league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true, source: r }));
  s.set('suggestions:terms', { at: '2026-11-22T06:05:00.000Z', terms, reference: 'TEST-ONLY' });
  s.set('v16:verified-terms', { terms, marketTerms: Object.fromEntries(terms.map(t => ['sportsbet:player_' + t.prop, t.id])), review: { at: '2026-11-29T00:00:00.000Z', sourceHashes: [r.hash], reference: 'TEST-ONLY' } });
  return { r, terms };
}

test('terms renewal: same settlement content renews with a new receipt; ids, rules and old receipts unchanged', () => {
  const s = new Store(':memory:');
  try {
    const { r, terms } = seed(s), at = '2026-12-23T00:00:00.000Z';
    assert.throws(() => scopedTerms(s, at), /V16_VERIFIED_MARKET_TERMS_REQUIRED/, 'stale before renewal');
    const body = article(RULES, '2026-12-20'), d = planRenewal(s, [{ provider: r.provider, endpoint: r.endpoint, body, retrievedAt: '2026-12-22T23:59:00.000Z' }], at);
    assert.deepEqual(d.map(x => x.status), ['RENEW'], 'metadata such as updated_at does not matter');
    assert.equal(applyRenewal(s, d, at).renewed, 1);
    const after = s.get<{ terms: Terms[]; reference: string }>('suggestions:terms')!;
    assert.deepEqual(after.terms.map(t => t.id), terms.map(t => t.id)); assert.equal(after.reference, 'TEST-ONLY');
    assert.ok(after.terms.every(t => t.source.retrievedAt === '2026-12-22T23:59:00.000Z' && t.source.hash === hash(body) && s.hasReceipt(t.source)));
    assert.ok(s.hasReceipt(r), 'original receipt kept');
    assert.doesNotThrow(() => scopedTerms(s, at)); assert.ok(s.get<any>('v16:verified-terms').review.sourceHashes.includes(r.hash));
    assert.ok(s.get(`terms:renewal:${at}`));
  } finally { s.close(); }
});

test('terms renewal fails closed: changed rules, another endpoint, missing fetch or an earlier clock change nothing', () => {
  const s = new Store(':memory:');
  try {
    const { r } = seed(s), at = '2026-12-23T00:00:00.000Z', before = JSON.stringify(s.get('suggestions:terms'));
    const plan = (f: Partial<{ provider: string; endpoint: string; body: string; retrievedAt: string }>[]) => planRenewal(s, f.map(x => ({ provider: r.provider, endpoint: r.endpoint, body: article(RULES), retrievedAt: '2026-12-22T23:59:00.000Z', ...x })), at)[0].status;
    assert.equal(plan([{ body: article(RULES.replace('void', 'settled')) }]), 'CONTENT_CHANGED');
    assert.equal(plan([{ endpoint: 'https://example.invalid/rules.json' }]), 'NOT_FETCHED');
    assert.equal(plan([]), 'NOT_FETCHED');
    assert.equal(plan([{ retrievedAt: '2026-11-01T00:00:00.000Z' }]), 'INVALID_FETCH');
    assert.equal(plan([{ retrievedAt: '2026-12-24T00:00:00.000Z' }]), 'INVALID_FETCH', 'no future clock');
    assert.equal(applyRenewal(s, planRenewal(s, [{ provider: r.provider, endpoint: r.endpoint, body: article('changed'), retrievedAt: '2026-12-22T23:59:00.000Z' }], at), at).renewed, 0);
    assert.equal(JSON.stringify(s.get('suggestions:terms')), before);
    assert.equal(settlementContent('plain bytes'), 'bytes:plain bytes');
  } finally { s.close(); }
});
