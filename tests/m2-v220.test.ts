import test from 'node:test';
import assert from 'node:assert/strict';
import { hash, type Quote } from '../src/core/domain';
import { Store } from '../src/core/store';
import { probabilities } from '../src/core/models';
import { multiFixture } from './support/multi-bookmaker-fixture';
import { normalizeFourBooks } from '../src/multi-bookmaker/comparison';
import { registerExperiment } from '../src/injury-paper/experiment';
import { INJURY_POLICY_HASH } from '../src/injury-paper/context';
import { injuryProjection } from '../src/injury-paper/forecast';
import { alternateNumerics, registerAlternatePolicy, ALTERNATE_POLICY_HASH } from '../src/alternate-policy/policy';
import { assessConfiguredOffer } from '../src/suggestions/engine';
import { UNIFIED_POLICY_HASH } from '../src/strategy/unified';
import { STANDARD_KEYS, ALTERNATE_KEYS, ALL_MARKET_KEYS } from '../src/v16/markets';
import { SHRUNK_STRATEGY, UNIFIED_STRATEGY, ALT_SUSPENDED_STRATEGY, STAKED_STRATEGY, knownM2Strategy } from '../src/strategy/policy';
import { v16GrantSchema } from '../src/v16/authority';
import { M2_ACQUISITION_VERSION, M2_POLICY_HASH } from '../src/au-intelligence/policy';
import { SHRINKAGE_POLICY, SHRINKAGE_POLICY_HASH, ALT_SUSPENSION_POLICY, ALT_SUSPENSION_POLICY_HASH } from '../src/alternate-policy/shrinkage-policy';
import { logit, sigmoid, powerExponent, powerFair, shrinkConditional, shrinkProbabilities, marketReference, recordStandardExponents, medianExponent, standardPairs } from '../src/alternate-policy/shrinkage';
import { devigPower } from '../scripts/forecasting-review/scoring';

test('E6 shrinkage: fixed weight 0.2 on the logit scale, push mass preserved, fair price below break-even', () => {
  assert.equal(SHRINKAGE_POLICY.weight, 0.2); assert.equal(SHRINKAGE_POLICY.fittedToOutcomes, false);
  assert.ok(Math.abs(shrinkConditional(0.7, 0.5) - sigmoid(0.2 * logit(0.7))) < 1e-12);
  assert.ok(Math.abs(shrinkConditional(0.5, 0.5) - 0.5) < 1e-12);
  for (const [m, fair] of [[0.7, 0.45], [0.3, 0.55], [0.62, 0.6]]) { const x = shrinkConditional(m, fair); assert.ok((x - fair) * (m - fair) >= 0 && Math.abs(x - fair) <= Math.abs(m - fair)); }
  const v = shrinkProbabilities({ win: 0.6, push: 0.1, loss: 0.3 }, 0.5);
  assert.ok(Math.abs(v.push - 0.1) < 1e-12 && Math.abs(v.win + v.push + v.loss - 1) < 1e-12);
  assert.ok(Math.abs(v.win / 0.9 - shrinkConditional(0.6 / 0.9, 0.5)) < 1e-12);
  const k = powerExponent(1.87, 1.95); assert.ok(k > 1);
  assert.ok(Math.abs(powerFair(1.87, k) - devigPower(1.87, 1.95)) < 1e-9);
  assert.ok(Math.abs(powerFair(1.87, k) + powerFair(1.95, k) - 1) < 1e-9);
  assert.ok(powerFair(2.4, k) < 1 / 2.4);
});

const event = { id: 'bdl:nba:game:TEST-1', league: 'NBA', season: 2026, startsAt: '2026-12-21T00:00:00.000Z', homeId: 'h', awayId: 'a' } as unknown as Quote['event'];
const quote = (over: Partial<Quote>): Quote => ({ event, playerId: 'bdl:nba:player:TEST-1', teamId: 'h', prop: 'points', line: 19.5, side: 'over', decimalOdds: 1.87, bookmaker: 'sportsbet', termsId: 'T', quotedAt: '2026-12-20T20:00:00.000Z', retrievedAt: '2026-12-20T20:00:00.000Z', expiresAt: '2026-12-20T20:03:00.000Z', ...over } as unknown as Quote);

test('market reference: standard two-sided power; alternate same-book exponent at or before the quote; 14-day median; otherwise ineligible', () => {
  const s = new Store(':memory:'); const prev = process.env.EDGELAB_M2_EXPONENT_SEED; delete process.env.EDGELAB_M2_EXPONENT_SEED;
  try {
    const over = quote({}), under = quote({ side: 'under', decimalOdds: 1.95 });
    const std = marketReference(s, over, under)!; assert.equal(std.method, 'STANDARD_TWO_SIDED_POWER'); assert.ok(Math.abs(std.fair - devigPower(1.87, 1.95)) < 1e-9);
    assert.equal(marketReference(s, over, null), null);
    assert.equal(marketReference(s, over, { ...under, line: 20.5 }), null);
    const alt = quote({ marketKey: ALTERNATE_KEYS.points, line: 24.5, decimalOdds: 3.1, quotedAt: '2026-12-20T20:05:00.000Z' });
    assert.equal(marketReference(s, alt, null), null, 'no reference: ineligible');
    assert.equal(standardPairs([over, under]).length, 1);
    assert.equal(recordStandardExponents(s, [over, under]), 1); assert.equal(recordStandardExponents(s, [over, under]), 0, 'idempotent');
    const same = marketReference(s, alt, null)!; assert.equal(same.method, 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT');
    assert.ok(Math.abs(same.fair - (1 / 3.1) ** powerExponent(1.87, 1.95)) < 1e-5); // exponents are stored to 5 dp
    // A standard pair quoted after the alternate is never used (the decision and the issuance re-check agree).
    const later = marketReference(s, { ...alt, quotedAt: '2026-12-20T19:59:00.000Z' }, null); assert.equal(later, null);
    // Other books fall back to the 14-day median of earlier days, needing at least 10 values.
    const altNeds = { ...alt, bookmaker: 'neds' };
    const day = (d: number, i: number, k: number) => [quote({ bookmaker: 'neds', playerId: 'p' + i, quotedAt: `2026-12-${String(d).padStart(2, '0')}T20:00:00.000Z`, retrievedAt: `2026-12-${String(d).padStart(2, '0')}T20:00:00.000Z`, event: { ...event, id: 'E' + d, startsAt: `2026-12-${String(d + 1).padStart(2, '0')}T00:00:00.000Z` } as any }), quote({ bookmaker: 'neds', playerId: 'p' + i, side: 'under', decimalOdds: k, quotedAt: `2026-12-${String(d).padStart(2, '0')}T20:00:00.000Z`, retrievedAt: `2026-12-${String(d).padStart(2, '0')}T20:00:00.000Z`, event: { ...event, id: 'E' + d, startsAt: `2026-12-${String(d + 1).padStart(2, '0')}T00:00:00.000Z` } as any })];
    for (let i = 0; i < 9; i++) recordStandardExponents(s, day(10 + (i % 3), i, 1.9 + i / 100));
    assert.equal(marketReference(s, altNeds, null), null, 'nine values are not enough');
    recordStandardExponents(s, day(12, 99, 1.95));
    const med = marketReference(s, altNeds, null)!; assert.equal(med.method, 'ALTERNATE_14_DAY_MEDIAN_EXPONENT'); assert.equal(med.values, 10);
    // The quote's own day is excluded, so later same-day records cannot change a decision.
    recordStandardExponents(s, day(20, 100, 3.5)); assert.equal(medianExponent(s, 'neds', 'points', alt.quotedAt)!.values, 10);
  } finally { if (prev === undefined) delete process.env.EDGELAB_M2_EXPONENT_SEED; else process.env.EDGELAB_M2_EXPONENT_SEED = prev; s.close(); }
});

test('v2.2.0 contract binds the shrinkage policy and is accepted by the grant schema with the unchanged unified selection hash', () => {
  assert.equal(SHRUNK_STRATEGY.version, 'M2/2.2.0'); assert.equal(SHRUNK_STRATEGY.shrinkagePolicyHash, SHRINKAGE_POLICY_HASH);
  assert.equal(knownM2Strategy({ version: 'M2/2.2.0' }), SHRUNK_STRATEGY); assert.equal(knownM2Strategy({ version: 'M2/2.1.0' }), UNIFIED_STRATEGY);
  const at = '2026-12-20T00:00:00.000Z', grant = { version: 'v16-existing-envelope/1', id: '30000000-0000-4000-8000-000000000220', ownerApproved: true, approvedAt: at, expiresAt: '2027-01-20T00:00:00.000Z', ownerReference: 'TEST-ONLY v2.2.0', instructionHash: hash('TEST-ONLY'), commit: 'a'.repeat(40), codeHash: hash('code'), policyId: '30000000-0000-4000-8000-000000000221', policyBinding: hash('p'), apiKeyFingerprint: hash('k'), bookmakers: ['sportsbet'], marketKeys: ALL_MARKET_KEYS, stages: ['T-120', 'T-60', 'T-30', 'T-15'], acquisition: { version: M2_ACQUISITION_VERSION, policyHash: M2_POLICY_HASH, regions: 'au' }, selectionPolicyHash: UNIFIED_POLICY_HASH, strategy: { ...SHRUNK_STRATEGY }, eventIds: ['E'], protectionPath: '/tmp/p', protectionHash: hash('x'), maxRequestsPerMonth: 1, maxCreditsPerMonth: 1 };
  assert.equal(v16GrantSchema.parse(grant).strategy?.version, 'M2/2.2.0');
  // Lab amendment 4: an M2 grant may add the two full-slate check keys and nothing else.
  assert.deepEqual(v16GrantSchema.parse({ ...grant, stages: [...grant.stages, 'C-0900', 'C-1100'] }).stages.slice(-2), ['C-0900', 'C-1100']);
  assert.throws(() => v16GrantSchema.parse({ ...grant, stages: [...grant.stages, 'T-90'].filter((k, i, a) => a.indexOf(k) === i), acquisition: undefined }));
  assert.throws(() => v16GrantSchema.parse({ ...grant, selectionPolicyHash: undefined }));
  assert.throws(() => v16GrantSchema.parse({ ...grant, strategy: { ...SHRUNK_STRATEGY, shrinkagePolicyHash: hash('other') } }));
  assert.equal(ALT_SUSPENDED_STRATEGY.version, 'M2/2.2.1'); assert.equal(ALT_SUSPENDED_STRATEGY.altSuspensionPolicyHash, ALT_SUSPENSION_POLICY_HASH); assert.equal(ALT_SUSPENDED_STRATEGY.shrinkagePolicyHash, SHRINKAGE_POLICY_HASH);
  assert.equal(knownM2Strategy({ strategyVersion: 'M2/2.2.1' }), ALT_SUSPENDED_STRATEGY);
  assert.equal(ALT_SUSPENSION_POLICY.outcomeInformed, true); assert.equal(ALT_SUSPENSION_POLICY.validatedImprovement, false);
  assert.equal(v16GrantSchema.parse({ ...grant, strategy: { ...ALT_SUSPENDED_STRATEGY } }).strategy?.version, 'M2/2.2.1');
  assert.throws(() => v16GrantSchema.parse({ ...grant, strategy: { ...ALT_SUSPENDED_STRATEGY, altSuspensionPolicyHash: hash('other') } }));
  assert.throws(() => v16GrantSchema.parse({ ...grant, selectionPolicyHash: hash('other'), strategy: { ...ALT_SUSPENDED_STRATEGY } }));
  assert.equal(STAKED_STRATEGY.version, 'M2/2.2.2'); assert.equal(knownM2Strategy({ strategyVersion: 'M2/2.2.2' }), STAKED_STRATEGY);
  assert.equal(v16GrantSchema.parse({ ...grant, strategy: { ...STAKED_STRATEGY } }).strategy?.version, 'M2/2.2.2');
  assert.throws(() => v16GrantSchema.parse({ ...grant, strategy: { ...STAKED_STRATEGY, stakePolicyHash: hash('other') } }));
  assert.throws(() => v16GrantSchema.parse({ ...grant, strategy: { ...STAKED_STRATEGY, stakePolicyHash: undefined } }));
});

test('alternateNumerics: v2.1.0 fixtures are unchanged; v2.2.0 fixtures shrink central and scenario probabilities and re-check identically', () => {
  const m = multiFixture(), d = m.d, env = process.env.RECOMMENDATION_MODE;
  try {
    delete process.env.RECOMMENDATION_MODE; const at = new Date(Date.parse(d.clock()) + 1).toISOString(); d.setAt(at);
    d.retain({ data: [], meta: { per_page: 100 } }, 'https://api.balldontlie.io/nba/v1/player_injuries', at);
    const terms = m.terms.filter(t => t.bookmaker !== 'tab');
    d.store.set('v16:verified-terms', { terms, marketTerms: Object.fromEntries(terms.flatMap(t => [STANDARD_KEYS[t.prop], ALTERNATE_KEYS[t.prop]].map(k => [t.bookmaker + ':' + k, t.id]))), review: { at: d.clock(), sourceHashes: terms.map(t => t.source.hash), reference: 'TEST-ONLY approved terms' } });
    for (const b of m.raw.bookmakers) { for (const mk of b.markets) mk.last_update = at; const original = b.markets[0]; b.markets.push({ ...structuredClone(original), key: 'player_points_alternate', outcomes: original.outcomes.filter((o: any) => o.name === 'Over').map((o: any) => ({ ...o, point: 13.5 })) }); }
    const receipt = d.retain(m.raw, `https://api.the-odds-api.com/v4/sports/basketball_nba/events/${m.raw.id}/odds`, at, 'odds'), normal = normalizeFourBooks(d.store, m.raw, receipt, d.event.id, d.discovery, terms, at), owner = d.store.acquire('recurring-market-worker', at, 150)!;
    const review = { recommendationMode: 'UNIFIED_PAPER' as const, injuryPolicyHash: INJURY_POLICY_HASH, selectionPolicyHash: UNIFIED_POLICY_HASH, commit: 'a'.repeat(40), codeHash: hash('TEST-ONLY'), instructionHash: hash('TEST-ONLY') };
    registerAlternatePolicy(d.store, owner, at, review); d.store.set('v16:active-grant', { alternatePolicyHash: ALTERNATE_POLICY_HASH }); registerExperiment(d.store, owner, at, review);
    const fs = d.fs.map(f => injuryProjection(d.store, f, at)), sb = normal.quotes.filter(q => q.bookmaker === 'sportsbet');
    const pairOf = (q: Quote) => sb.find(p => p.prop === q.prop && p.line === q.line && p.marketKey === q.marketKey && p.side !== q.side) ?? null;
    const before = sb.map(q => alternateNumerics(d.store, q, fs.find(f => f.prop === q.prop)!, at, pairOf(q)));
    for (const n of before) { assert.equal(n.report.gates.some(g => g.code === 'MARKET_FAIR_REFERENCE'), false); assert.equal('unshrunkProbability' in n.metrics, false); assert.equal('shrinkage' in n.report.metrics, false); }
    recordStandardExponents(d.store, normal.quotes);
    d.store.set('strategy:fixture:' + d.event.id, { id: 'TEST', eventId: d.event.id, fixtureHash: hash(d.event), startsAt: d.event.startsAt, strategy: 'M2', strategyVersion: 'M2/2.2.0', cohortId: 'TEST', activatedAt: at, assignedAt: at, minimumCoreDecimalOdds: 1.75, acquisitionPolicyVersion: M2_ACQUISITION_VERSION, qualificationPolicyVersion: SHRUNK_STRATEGY.qualificationPolicyVersion });
    let checked = 0; const v220: any[] = [];
    sb.forEach((q, i) => {
      const f = fs.find(f => f.prop === q.prop)!, n = alternateNumerics(d.store, q, f, at, pairOf(q)), gate = n.report.gates.find(g => g.code === 'MARKET_FAIR_REFERENCE')!, m0 = before[i].metrics;
      assert.ok(gate, 'reference gate present'); const ref = gate.observed as any; v220.push(n);
      assert.equal(n.report.gates.some(g => g.code === 'ALT_LINES_SUSPENDED'), false, 'v2.2.0 has no suspension gate');
      if (!q.marketKey) { assert.equal(gate.pass, true); assert.equal(ref.method, 'STANDARD_TWO_SIDED_POWER'); }
      else { assert.equal(gate.pass, true); assert.equal(ref.method, 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT'); }
      const raw = (n.metrics as any).unshrunkProbability; assert.deepEqual(raw, m0.probability, 'unshrunk probability kept');
      assert.equal(n.report.metrics.modelWin, m0.probability.win, 'model metrics stay unshrunk');
      const c = raw.win / (1 - raw.push), cs = n.metrics.probability.win / (1 - n.metrics.probability.push);
      assert.ok(Math.abs(cs - shrinkConditional(c, ref.fair)) < 1e-9, 'central conditional shrunk');
      assert.ok(Math.abs(cs - ref.fair) <= Math.abs(c - ref.fair) + 1e-12);
      n.metrics.sensitivity.forEach((x: any, j: number) => { const r = m0.sensitivity[j], rc = r.win / (1 - r.push); assert.ok(Math.abs(x.win / (1 - x.push) - shrinkConditional(rc, ref.fair)) < 1e-9, 'scenario shrunk'); });
      assert.equal(n.report.gates.find(g => g.code === 'ALT_MODEL_EV')!.pass, n.metrics.estimatedEV > 0);
      if (n.report.pass) { const t = terms.find(t => t.id === q.termsId)!, a = assessConfiguredOffer(d.store, q, pairOf(q), f, t, at); assert.equal(hash(a), hash(assessConfiguredOffer(d.store, q, pairOf(q), f, t, new Date(Date.parse(at) + 1000).toISOString()))); checked++; }
      assert.equal(probabilities(f.distribution, q.line, q.side).win, n.report.metrics.legacyModelWin, 'forecast untouched');
    });
    assert.ok(sb.some(q => q.marketKey), 'fixture includes an alternate'); void checked;
    // v2.2.1: identical numerics; alternates fail ALT_LINES_SUSPENDED and stay recorded as unissued observations.
    d.store.set('strategy:fixture:' + d.event.id, { id: 'TEST', eventId: d.event.id, fixtureHash: hash(d.event), startsAt: d.event.startsAt, strategy: 'M2', strategyVersion: 'M2/2.2.1', cohortId: 'TEST-221', activatedAt: at, assignedAt: at, minimumCoreDecimalOdds: 1.75, acquisitionPolicyVersion: M2_ACQUISITION_VERSION, qualificationPolicyVersion: ALT_SUSPENDED_STRATEGY.qualificationPolicyVersion });
    let standardPassed = 0;
    sb.forEach((q, i) => {
      const f = fs.find(f => f.prop === q.prop)!, n = alternateNumerics(d.store, q, f, at, pairOf(q)), gate = n.report.gates.find(g => g.code === 'ALT_LINES_SUSPENDED')!;
      assert.ok(gate, 'suspension gate present'); assert.equal(gate.pass, !q.marketKey);
      assert.deepEqual(n.metrics.probability, v220[i].metrics.probability, 'same shrunk probability as v2.2.0');
      assert.deepEqual((n.metrics as any).unshrunkProbability, (v220[i].metrics as any).unshrunkProbability, 'unshrunk probability still recorded');
      assert.equal(n.metrics.estimatedEV, v220[i].metrics.estimatedEV, 'alternate EV still computed');
      if (q.marketKey) assert.equal(n.report.pass, false, 'alternates cannot qualify');
      else { assert.equal(n.report.pass, v220[i].report.pass, 'standard qualification unchanged'); if (n.report.pass) standardPassed++; }
    });
    void standardPassed;
    // v2.2.2: selection identical to v2.2.1 (same-book anchor, alternates suspended); only the stake record is added at issuance.
    const v221 = sb.map(q => alternateNumerics(d.store, q, fs.find(f => f.prop === q.prop)!, at, pairOf(q)));
    d.store.set('strategy:fixture:' + d.event.id, { ...d.store.get<any>('strategy:fixture:' + d.event.id), strategyVersion: 'M2/2.2.2', cohortId: 'TEST-222', qualificationPolicyVersion: STAKED_STRATEGY.qualificationPolicyVersion });
    sb.forEach((q, i) => { const n = alternateNumerics(d.store, q, fs.find(f => f.prop === q.prop)!, at, pairOf(q)); assert.deepEqual(n.metrics, v221[i].metrics, 'v2.2.2 numerics equal v2.2.1'); assert.equal(n.report.pass, v221[i].report.pass); assert.equal(n.report.gates.find(g => g.code === 'ALT_LINES_SUSPENDED')!.pass, !q.marketKey); });
    assert.equal(d.sends(), 0);
  } finally { if (env === undefined) delete process.env.RECOMMENDATION_MODE; else process.env.RECOMMENDATION_MODE = env; m.close(); }
});

test('performance summary reports closing-line value only where a same-book close was observed', async () => {
  const { summarize } = await import('../src/dashboard/performance');
  const row = (closing: any) => ({ result: null, profitAUD: null, conditionalProbability: null, quote: { decimalOdds: 2 }, closing }) as any;
  const s = summarize([row({ status: 'OBSERVED_PRETIP_SAME_BOOK', odds: 1.9, observedAt: '2026-12-20T00:00:00Z', priceCLV: 2 / 1.9 - 1 }), row({ status: 'MISSING_SAME_BOOK', odds: null, observedAt: null, priceCLV: null }), row(null), row({ status: 'OBSERVED_PRETIP_SAME_BOOK', odds: 2.1, observedAt: '2026-12-20T00:00:00Z', priceCLV: 2 / 2.1 - 1 })]);
  assert.equal(s.clvN, 2);
  assert.ok(Math.abs(s.meanCLV! - ((2 / 1.9 - 1) + (2 / 2.1 - 1)) / 2) < 1e-12);
  assert.equal(s.positiveCLVRate, 0.5);
  assert.equal(summarize([row(null)]).meanCLV, null);
});

test('2.1.0 to 2.2.0 activation opens a new cohort, re-labels future fixtures and leaves acquisition rows byte-identical', async () => {
  const { activateM2, installStrategy, fixtureStrategy, assertCurrentM2 } = await import('../src/strategy/m2');
  const { UNIFIED_STRATEGY, SHRUNK_STRATEGY } = await import('../src/strategy/policy');
  const { UNIFIED_POLICY_HASH } = await import('../src/strategy/unified');
  const { M2_POLICY_HASH, M2_ACQUISITION_VERSION, M2_STAGES } = await import('../src/au-intelligence/policy');
  const { seedAU } = await import('../src/au-intelligence/runtime');
  const at = '2026-12-20T08:00:00Z', e = { id: 'TEST-ONLY-V220-EVENT', homeId: 'TEST-H', awayId: 'TEST-A', home: 'Test home', away: 'Test away', startsAt: '2026-12-21T01:00:00Z', league: 'NBA', season: '2026' } as const;
  const s = new Store(':memory:');
  try {
    installStrategy(s);
    const old = { id: 'TEST-ONLY-V210-ASSIGNMENT', eventId: e.id, fixtureHash: hash(e), startsAt: e.startsAt, strategy: 'M2', strategyVersion: 'M2/2.1.0', cohortId: 'TEST-ONLY-210', activatedAt: at, assignedAt: at, minimumCoreDecimalOdds: 1.75, acquisitionPolicyVersion: M2_ACQUISITION_VERSION, qualificationPolicyVersion: UNIFIED_STRATEGY.qualificationPolicyVersion, legacyAcquisition: null, previousId: null, reason: 'TEST-ONLY v2.1.0 registration' };
    s.set('strategy:active', { ...UNIFIED_STRATEGY, strategyVersion: UNIFIED_STRATEGY.version, cohortId: old.cohortId, activatedAt: at, grantId: 'TEST-ONLY-GRANT' });
    s.set('strategy:fixture:' + e.id, old);
    s.db.prepare('INSERT INTO strategy_fixture_assignments VALUES(?,?,?,?)').run(old.id, e.id, at, JSON.stringify(old));
    s.set('live:fixture:' + e.id, { event: e, status: 'scheduled', source: { retrievedAt: at } });
    for (const stage of M2_STAGES) s.db.prepare("INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,'queued',?,NULL)").run(hash(['M2-fixture-stage/1', old.id, stage.key]), e.id, stage.key, new Date(Date.parse(e.startsAt) - stage.minutes * 60000).toISOString(), new Date(Math.min(Date.parse(e.startsAt) - 120000, Date.parse(e.startsAt) - stage.minutes * 60000 + 900000)).toISOString(), JSON.stringify({ event: e, strategyName: 'M2', strategyVersion: 'M2/2.1.0', fixtureStrategyId: old.id, cohortId: old.cohortId }));
    const before = s.db.prepare('SELECT * FROM recurring_market_jobs ORDER BY id').all(), prior = s.db.prepare('SELECT body FROM strategy_fixture_assignments WHERE id=?').get(old.id);
    s.set('production:m1-trial', { enabled: true, protocol: { modelId: 'TEST-ONLY-FROZEN' } });
    const g = { id: 'TEST-ONLY-GRANT', strategy: SHRUNK_STRATEGY, selectionPolicyHash: UNIFIED_POLICY_HASH, bookmakers: ['sportsbet'], futureNBA: true, eventIds: [], approvedAt: at, expiresAt: '2026-12-31T00:00:00Z', stages: M2_STAGES.map(x => x.key), maxCreditsPerMonth: 18000, maxRequestsPerMonth: 3000, acquisition: { version: M2_ACQUISITION_VERSION, policyHash: M2_POLICY_HASH, regions: 'au' } };
    const activated = activateM2(s, at, g, 'TEST-ONLY base qualification')!;
    assert.equal(activated.strategyVersion, 'M2/2.2.0'); assert.equal(activated.previousPolicyVersion, 'M2/2.1.0'); assert.notEqual(activated.cohortId, old.cohortId);
    assert.equal(activateM2(s, at, g, 'TEST-ONLY base qualification')!.cohortId, activated.cohortId, 'repeat activation is idempotent');
    seedAU(s, g, at); seedAU(s, g, at);
    assert.deepEqual(s.db.prepare('SELECT * FROM recurring_market_jobs ORDER BY id').all(), before);
    assert.deepEqual(s.db.prepare('SELECT body FROM strategy_fixture_assignments WHERE id=?').get(old.id), prior);
    const a = fixtureStrategy(s, e.id)!;
    assert.equal(a.strategyVersion, 'M2/2.2.0'); assert.equal(a.cohortId, activated.cohortId); assert.equal(a.minimumCoreDecimalOdds, 1.75);
    assert.doesNotThrow(() => assertCurrentM2(s));
  } finally { s.close(); }
});
