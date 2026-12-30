import { createHash } from 'node:crypto';
import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { hash, type Receipt, type Terms } from '../src/core/domain';
import { planRenewal, applyRenewal, settlementContent, runRenewalJob, TERMS_RENEWAL_JOB } from '../src/v16/terms-renewal';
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

test('terms renewal: a retained PDF renews only when the fetched raw bytes are identical; the record keeps its bytes and derived text', () => {
  const s = new Store(':memory:');
  try {
    const raw = Buffer.from('%PDF-1.7 TEST-ONLY basketball rules: overtime counts; a player who does not take the court is void');
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const wrapped = JSON.stringify({ encoding: 'pdf-base64-with-derived-text/1', rawBase64: raw.toString('base64'), rawSHA256: sha(raw), extractedText: 'TEST-ONLY rules', textSHA256: hash('TEST-ONLY rules') });
    const r: Receipt = { provider: 'neds-public-rules-binary-container', endpoint: 'https://assets.ctfassets.net/TEST-ONLY/rules.pdf', retrievedAt: '2026-11-29T13:38:40.364Z', publishedAt: null, hash: hash(wrapped), simulated: false };
    s.receipt(r, wrapped);
    const terms: Terms[] = (['points', 'rebounds'] as const).map(prop => ({ id: hash(['TEST-ONLY-neds', prop]), bookmaker: 'neds', prop, league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true, source: r }));
    s.set('v16:verified-terms', { terms, marketTerms: {}, review: { at: '2026-12-04T00:00:00.000Z', sourceHashes: [r.hash], reference: 'TEST-ONLY' } });
    const at = '2026-12-30T00:00:00.000Z', f = (bytes: Buffer | undefined) => planRenewal(s, [{ provider: r.provider, endpoint: r.endpoint, body: raw.toString('latin1'), bytes, retrievedAt: '2026-12-29T23:59:00.000Z' }], at)[0];
    assert.throws(() => scopedTerms(s, at), /V16_VERIFIED_MARKET_TERMS_REQUIRED/);
    assert.equal(f(undefined).status, 'CONTENT_CHANGED', 'no raw bytes: fails closed');
    assert.equal(f(Buffer.concat([raw, Buffer.from(' ')])).status, 'CONTENT_CHANGED', 'one byte different: fails closed');
    const d = f(raw); assert.equal(d.status, 'RENEW');
    const body = JSON.parse(d.body!); assert.equal(body.rawBase64, raw.toString('base64')); assert.equal(body.extractedText, 'TEST-ONLY rules'); assert.equal(body.renewal.rawSHA256, sha(raw));
    assert.notEqual(d.next!.hash, r.hash);
    assert.equal(applyRenewal(s, [d], at).renewed, 1);
    assert.doesNotThrow(() => scopedTerms(s, at)); assert.ok(s.hasReceipt(r), 'original receipt kept');
    assert.deepEqual(s.get<any>('v16:verified-terms').terms.map((t: Terms) => t.id), terms.map(t => t.id));
  } finally { s.close(); }
});

// TEST-ONLY bookmaker pages shaped like the reviewed PointsBet article and Dabble page.
const PB = 'https://support.pointsbet.com.au/api/v2/help_center/en-au/articles/15152059329551.json', DAB = 'https://helpdesk.dabble.com.au/en/articles/9783616-basketball';
const pbArticle = (header: string, nba = 'Player markets: the relevant player must take the court and play in the match for bets to stand.') => JSON.stringify({ article: { id: 15152059329551, body: `<p>Last Updated: ${header}</p><p>In a two-way market that involves a flat line or total, if the result lands exactly on the specified number it is a push and the bet will be void and the stake will be returned.</p><h2>2.5 BASKETBALL (NBA)</h2><p>All NBA markets, including statistical markets, are settled using official results from NBA.com.</p><p>When overtime is required, bets are settled at the completion of the required overtime.</p><p>${nba}</p><h2>2.6 BOXING</h2><p>Boxing rules.</p>` } });
const dabRules = '6.2.1 Should overtime be required, all bets are settled on the score at the completion of overtime. 6.2.2 Other. 6.16.1 You are betting on the selected player to get above or below the quoted line in the relevant market. Player stats markets include total points, total rebounds and total assists. 6.16.2 Bets will be void with stakes refunded if the selected player does not take to the court during the entire match, all other bets stand. 6.16.3 Resulting. 6.17 Futures';
const dabExtract = JSON.stringify({ version: 'official-web-extract/1', pageURL: DAB, retrievedAt: '2026-12-04T12:50:29.295Z', toolResponse: 'Total lines: 210\n' + dabRules.split('. ').map((x, i) => `L${i + 1}: ${x}.`).join('\n') + '\n# Basketball – Same Game Multi\nL99: SGM.' });
function seedBook(s: Store, provider: string, endpoint: string, body: string, terms: Omit<Terms, 'source' | 'id'>[]) {
  const r: Receipt = { provider, endpoint, retrievedAt: '2026-11-29T00:00:00.000Z', publishedAt: null, hash: hash(body), simulated: false }; s.receipt(r, body);
  const t = terms.map(x => ({ ...x, id: hash(['TEST-ONLY', provider, x.prop]), source: r }) as Terms);
  s.set('v16:verified-terms', { terms: t, marketTerms: {}, review: { at: '2026-12-04T13:00:00.000Z', sourceHashes: [r.hash], reference: 'TEST-ONLY' } }); return r;
}
const at2 = '2026-12-30T01:00:00.000Z', got = '2026-12-30T00:59:00.000Z';

test('section review: a page changed elsewhere renews only with --section-review and an identical NBA settlement section that still passes its rule check', () => {
  const s = new Store(':memory:');
  try {
    const r = seedBook(s, 'pointsbetau-public-rules', PB, pbArticle('12 October 2026'), [{ bookmaker: 'pointsbetau', prop: 'points', league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true }]);
    const plan = (body: string, sectionReview = true) => planRenewal(s, [{ provider: r.provider, endpoint: PB, body, retrievedAt: got }], at2, { sectionReview })[0];
    assert.equal(plan(pbArticle('16 December 2026'), false).status, 'CONTENT_CHANGED', 'off by default');
    assert.equal(plan(pbArticle('16 December 2026', 'Player markets: bets stand whether or not the player plays.')).status, 'CONTENT_CHANGED', 'NBA section changed');
    const d = plan(pbArticle('16 December 2026')); assert.equal(d.status, 'RENEW_SECTION_UNCHANGED');
    assert.throws(() => scopedTerms(s, at2), /V16_VERIFIED_MARKET_TERMS_REQUIRED/);
    assert.equal(applyRenewal(s, [d], at2).renewed, 1); assert.doesNotThrow(() => scopedTerms(s, at2));
    assert.equal(s.get<any>(`terms:renewal:${at2}`).renewed[0].how, 'RENEW_SECTION_UNCHANGED');
  } finally { s.close(); }
});

test('section review: Dabble renews from its page HTML when clauses 6.2.1, 6.16.1 and 6.16.2 are unchanged; the HTML copy passes the Dabble rule check', () => {
  const s = new Store(':memory:');
  try {
    const r = seedBook(s, 'dabble_au-public-rules-web-extract', DAB, dabExtract, [{ bookmaker: 'dabble_au', prop: 'points', league: 'NBA', includesOvertime: true, integerPush: null, dnpVoid: true, lineScope: 'HALF_ONLY' }] as any);
    const html = (rules: string) => `<!doctype html><html><body><nav>Basketball – Same Game Multi</nav><h1>Basketball</h1><p>${rules.replace(/\. (?=6\.)/g, '.</p><p>')}</p><h2>Basketball – Same Game Multi</h2><p>SGM rules.</p></body></html>`;
    const plan = (body: string) => planRenewal(s, [{ provider: r.provider, endpoint: DAB, body, retrievedAt: got }], at2, { sectionReview: true })[0].status;
    assert.equal(plan(html(dabRules.replace('all other bets stand', 'bets stand'))), 'CONTENT_CHANGED');
    assert.equal(plan('{"not":"a page"}'), 'CONTENT_CHANGED');
    assert.equal(plan(html(dabRules)), 'RENEW_SECTION_UNCHANGED');
  } finally { s.close(); }
});

test('daily renewal job: renews identical copies near their limit, lists changed ones for review, never section-reviews, records status', async () => {
  const s = new Store(':memory:');
  try {
    const r = seedBook(s, 'pointsbetau-public-rules', PB, pbArticle('12 October 2026'), [{ bookmaker: 'pointsbetau', prop: 'points', league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true }]);
    const now = () => '2026-12-26T00:00:00.000Z', calls: string[] = [];
    const serve = (body: string) => (async (url: string) => { calls.push(url); return new Response(body, { status: 200 }); }) as any;
    // Changed elsewhere (header only): the job does not section-review, so it is left for owner review.
    let st = await runRenewalJob(s, { fetcher: serve(pbArticle('16 December 2026')), now });
    assert.deepEqual([st.due, st.renewed, st.needsReview.map(x => x.status)], [1, 0, ['CONTENT_CHANGED']]);
    assert.equal(s.get<any>(TERMS_RENEWAL_JOB.statusKey).needsReview[0].provider, 'pointsbetau-public-rules');
    // Identical copy: renewed, and the next expiry moves 30 days on.
    st = await runRenewalJob(s, { fetcher: serve(pbArticle('12 October 2026')), now });
    assert.deepEqual([st.renewed, st.needsReview.length], [1, 0]); assert.equal(st.nextExpiry!.expiresAt, '2027-01-25T00:00:00.000Z');
    // Not within 7 days: nothing fetched.
    calls.length = 0; st = await runRenewalJob(s, { fetcher: serve('x'), now });
    assert.deepEqual([st.due, calls.length], [0, 0]);
    // A failed fetch is recorded, nothing changes.
    const s2 = new Store(':memory:'); try { seedBook(s2, 'pointsbetau-public-rules', PB, pbArticle('x'), [{ bookmaker: 'pointsbetau', prop: 'points', league: 'NBA', includesOvertime: true, integerPush: true, dnpVoid: true }]); const f = await runRenewalJob(s2, { fetcher: (async () => new Response('no', { status: 503 })) as any, now }); assert.deepEqual([f.renewed, f.failures[0].reason], [0, 'HTTP_503']); } finally { s2.close(); }
    assert.ok(r);
  } finally { s.close(); }
});
