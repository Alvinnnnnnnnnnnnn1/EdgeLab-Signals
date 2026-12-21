// Shadow selection variants (owner decision 21 Dec 2026): v2.2.2-noCons (Shadow A) and v2.2.2-w0.3 (Shadow B),
// the same-quote record on live evaluations, policy-3 cohorts and the pre-registered review. Isolated test databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { hash, type Quote } from '../src/core/domain';
import { multiFixture } from './support/multi-bookmaker-fixture';
import { normalizeFourBooks, compareOffers } from '../src/multi-bookmaker/comparison';
import { registerExperiment } from '../src/injury-paper/experiment';
import { INJURY_POLICY_HASH } from '../src/injury-paper/context';
import { injuryProjection } from '../src/injury-paper/forecast';
import { alternateNumerics, registerAlternatePolicy, ALTERNATE_POLICY_HASH } from '../src/alternate-policy/policy';
import { UNIFIED_POLICY_HASH } from '../src/strategy/unified';
import { STANDARD_KEYS, ALTERNATE_KEYS } from '../src/v16/markets';
import { STAKED_STRATEGY } from '../src/strategy/policy';
import { M2_ACQUISITION_VERSION } from '../src/au-intelligence/policy';
import { recordStandardExponents, shrinkConditional } from '../src/alternate-policy/shrinkage';
import { SHRINKAGE_POLICY } from '../src/alternate-policy/shrinkage-policy';
import { VARIANT_POLICY, VARIANT_POLICY_HASH, VARIANT_NAMES, SAME_QUOTE_COLUMNS, variantFor } from '../src/alternate-policy/variants';
import { evaluateOpportunities } from '../src/opportunities/engine';
import { recordPaperQuotes } from '../src/v16/paper-study';
import { V16Journal } from '../src/v16/journal';
import { ShadowJournal, COHORT_TRANSITION_REASON, VARIANT_TRANSITION_REASON, SHADOW_REGISTRATIONS_CLOSED } from '../src/shadow-models/journal';
import { LAB_STRATEGIES, LAB_POLICY_HASHES, LAB_IDS, PER_EVALUATION_IDS } from '../src/strategy-lab/policy';
import { computeLab } from '../src/strategy-lab/read';
import { livePause, liveIssuancePaused, LIVE_PAUSE_DECISION } from '../src/strategy-lab/pause';
import { issueQualifiedSuggestions, dispatchSuggestions } from '../src/suggestions/engine';
import { Telegram } from '../src/core/telegram';
import { SHADOW_POLICY_V2, SHADOW_POLICY_V2_HASH, SHADOW_POLICY_V3, SHADOW_POLICY_V3_HASH, CURRENT_SHADOW_POLICY_HASH, shadowPolicyFor, account } from '../src/shadow-models/ledger';
import { SHADOW_ALLOCATION_V2, SHADOW_ALLOCATION_V2_HASH, paperAllocationV2 } from '../src/shadow-models/allocation';
import { registerShadowDecision } from '../src/shadow-models/runtime';
import { clusteredMean, pairedFlatDifference, comparisonMetrics, variantReview, assignStakes, type ComparisonPick } from '../src/dashboard/same-quote';
import { variantGateSummary, type QuoteSide } from '../src/dashboard/diagnostics';

const at0 = '2026-12-21T05:00:00.000Z', authority = hash('TEST-ONLY authority');

test('variant policy: two fixed variants, never fitted; policy 3 binds them to Shadow A and B at $5,000 each', () => {
  assert.equal(VARIANT_POLICY_HASH, hash(VARIANT_POLICY)); assert.equal(VARIANT_POLICY.fittedToOutcomes, false); assert.equal(VARIANT_POLICY.review.automaticPromotion, false);
  assert.deepEqual(VARIANT_NAMES, ['v2.2.2-noCons', 'v2.2.2-w0.3']); assert.deepEqual([...SAME_QUOTE_COLUMNS], ['live', 'v2.2.2-noCons', 'v2.2.2-w0.3']);
  assert.deepEqual({ ...VARIANT_POLICY.variants['v2.2.2-noCons'], difference: '' }, { shadow: 'A', weight: SHRINKAGE_POLICY.weight, conservativeGate: false, difference: '' });
  assert.deepEqual({ ...VARIANT_POLICY.variants['v2.2.2-w0.3'], difference: '' }, { shadow: 'B', weight: 0.3, conservativeGate: true, difference: '' });
  assert.equal(SHRINKAGE_POLICY.weight, 0.2, 'live weight unchanged'); assert.deepEqual([...VARIANT_POLICY.review.checkpoints], [50, 100]);
  assert.equal(variantFor('A'), 'v2.2.2-noCons'); assert.equal(variantFor('B'), 'v2.2.2-w0.3');
  assert.equal(SHADOW_POLICY_V3.version, 'shadow-strategies/3'); assert.equal(SHADOW_POLICY_V3_HASH, hash(SHADOW_POLICY_V3)); assert.equal(CURRENT_SHADOW_POLICY_HASH, SHADOW_POLICY_V3_HASH);
  assert.deepEqual({ ...SHADOW_POLICY_V3.variants }, { A: 'v2.2.2-noCons', B: 'v2.2.2-w0.3' }); assert.equal(SHADOW_POLICY_V3.variantPolicyHash, VARIANT_POLICY_HASH); assert.equal(SHADOW_POLICY_V3.previousPolicyHash, SHADOW_POLICY_V2_HASH);
  for (const k of ['startingCents', 'coreStrategy', 'stakePolicyHash', 'minimumStakeCents', 'maximumStakeCents', 'fixtureCapCents', 'dailyLimitB', 'hoursA', 'minimumOdds', 'telegram', 'automaticPromotion'] as const) assert.deepEqual(SHADOW_POLICY_V3[k], SHADOW_POLICY_V2[k], k);
  assert.equal(shadowPolicyFor(SHADOW_POLICY_V3_HASH), SHADOW_POLICY_V3); assert.equal(shadowPolicyFor(SHADOW_POLICY_V2_HASH), SHADOW_POLICY_V2);
});

test('policy-2 cohorts close with their records kept; policy-3 variant cohorts open at $5,000; frozen records never change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'TEST-shadow-variants-')), j = new ShadowJournal(join(dir, 'journal.sqlite'));
  try {
    // The current v2.2.2 cohorts as the policy-2 code wrote them (0 positions).
    const old: Record<string, any> = {};
    for (const strategy of ['A', 'B'] as const) {
      const body = { strategy, at: '2026-12-20T14:41:00.000Z', allocation: SHADOW_ALLOCATION_V2, allocationHash: SHADOW_ALLOCATION_V2_HASH, policy: SHADOW_POLICY_V2, policyHash: SHADOW_POLICY_V2_HASH, authorityHash: hash('old authority'), previousCohortId: null, transition: COHORT_TRANSITION_REASON, prospective: true, telegram: false, automaticPromotion: false };
      old[strategy] = { ...body, id: hash(body) }; j.db.prepare('INSERT INTO shadow_cohorts VALUES(?,?,?,?)').run(old[strategy].id, strategy, body.at, JSON.stringify(old[strategy]));
    }
    const frozen = j.db.prepare('SELECT id, body FROM shadow_cohorts ORDER BY id').all().map(r => ({ ...r }));
    const a = j.cohort('A', at0, authority), b = j.cohort('B', at0, authority);
    for (const [c, strategy, variant] of [[a, 'A', 'v2.2.2-noCons'], [b, 'B', 'v2.2.2-w0.3']] as const) {
      assert.equal(c.policyHash, SHADOW_POLICY_V3_HASH); assert.equal(c.variant, variant); assert.equal(c.variantPolicyHash, VARIANT_POLICY_HASH); assert.equal(c.previousCohortId, old[strategy].id); assert.equal(c.transition, VARIANT_TRANSITION_REASON);
      assert.equal(account([], [], SHADOW_POLICY_V3).balanceCents, 500000); assert.equal(j.openCohort(strategy)!.id, c.id);
      const closed = j.db.prepare("SELECT body FROM shadow_events WHERE cohort_id=? AND kind='COHORT_CLOSED'").get(old[strategy].id) as { body: string };
      assert.deepEqual({ ...JSON.parse(closed.body).body }, { reason: VARIANT_TRANSITION_REASON, successorCohortId: c.id, closedAt: at0, positionsKept: true });
    }
    assert.equal(j.cohort('A', at0, authority).id, a.id, 'idempotent'); assert.throws(() => j.cohort('A', at0, hash('other')), /FROZEN_SHADOW_COHORT_CHANGED/);
    assert.deepEqual(frozen, j.db.prepare('SELECT id, body FROM shadow_cohorts WHERE id IN (?, ?) ORDER BY id').all(old.A.id, old.B.id).map(r => ({ ...r })), 'old cohort records unchanged');
    assert.equal(j.db.prepare('SELECT count(*) n FROM shadow_cohorts').get()!.n, 4);
    // Registration: only the open policy-3 cohort; the noCons stake input max(0, conservative EV) gives the $10 minimum.
    const allocation = paperAllocationV2(2, -0.03, 0), p = { id: hash('TEST-p'), at: at0, fixture: 'TEST-G', playerId: 'TEST-P', player: 'TEST', market: 'points', side: 'over' as const, line: 10.5, odds: 2, probability: 0.52, stakeCents: allocation.stakeCents, allocation, decisionId: 'TEST-d', forecastId: 'TEST-f', receiptHash: 'TEST-r', startsAt: '2026-12-21T09:00:00.000Z', bookmaker: 'sportsbet', quote: {}, terms: {}, forecastInputHash: 'TEST-i', modelVersion: 'TEST', cohortId: a.id, comparisonProbability: null };
    assert.equal(allocation.stakeCents, 1000); assert.equal(j.register(a.id, p, at0).registered, true);
    assert.throws(() => j.register(old.A.id, { ...p, id: hash('TEST-old'), cohortId: old.A.id }, at0), /PROSPECTIVE_OPEN_SHADOW_COHORT_ONLY/);
  } finally { j.close(); rmSync(dir, { recursive: true, force: true }); }
});

/** M2 v2.2.2 fixture with active E6 shrinkage, in UNIFIED_PAPER mode (test databases only). */
function v222() {
  const m = multiFixture(), d = m.d, env = process.env.RECOMMENDATION_MODE; delete process.env.RECOMMENDATION_MODE;
  const at = new Date(Date.parse(d.clock()) + 1).toISOString(); d.setAt(at);
  d.retain({ data: [], meta: { per_page: 100 } }, 'https://api.balldontlie.io/nba/v1/player_injuries', at);
  const terms = m.terms.filter(t => t.bookmaker !== 'tab');
  d.store.set('v16:verified-terms', { terms, marketTerms: Object.fromEntries(terms.flatMap(t => [STANDARD_KEYS[t.prop], ALTERNATE_KEYS[t.prop]].map(k => [t.bookmaker + ':' + k, t.id]))), review: { at: d.clock(), sourceHashes: terms.map(t => t.source.hash), reference: 'TEST-ONLY approved terms' } });
  for (const b of m.raw.bookmakers) for (const mk of b.markets) mk.last_update = at;
  const receipt = d.retain(m.raw, `https://api.the-odds-api.com/v4/sports/basketball_nba/events/${m.raw.id}/odds`, at, 'odds'), normal = normalizeFourBooks(d.store, m.raw, receipt, d.event.id, d.discovery, terms, at), owner = d.store.acquire('recurring-market-worker', at, 150)!;
  const review = { recommendationMode: 'UNIFIED_PAPER' as const, injuryPolicyHash: INJURY_POLICY_HASH, selectionPolicyHash: UNIFIED_POLICY_HASH, commit: 'a'.repeat(40), codeHash: hash('TEST-ONLY'), instructionHash: hash('TEST-ONLY') };
  registerAlternatePolicy(d.store, owner, at, review); d.store.set('v16:active-grant', { alternatePolicyHash: ALTERNATE_POLICY_HASH }); registerExperiment(d.store, owner, at, review); d.store.release('recurring-market-worker', owner);
  recordStandardExponents(d.store, normal.quotes);
  d.store.set('strategy:fixture:' + d.event.id, { id: 'TEST', eventId: d.event.id, fixtureHash: hash(d.event), startsAt: d.event.startsAt, strategy: 'M2', strategyVersion: 'M2/2.2.2', cohortId: 'TEST-222', activatedAt: at, assignedAt: at, minimumCoreDecimalOdds: 1.75, acquisitionPolicyVersion: M2_ACQUISITION_VERSION, qualificationPolicyVersion: STAKED_STRATEGY.qualificationPolicyVersion });
  const fs = d.fs.map(f => injuryProjection(d.store, f, at)), sb = normal.quotes.filter(q => q.bookmaker === 'sportsbet' && !q.marketKey);
  const pairOf = (q: Quote) => normal.quotes.find(p => p.bookmaker === q.bookmaker && p.prop === q.prop && p.line === q.line && p.marketKey === q.marketKey && p.side !== q.side) ?? null;
  return { m, d, at, terms, normal, receipt, fs, sb, pairOf, close() { if (env === undefined) delete process.env.RECOMMENDATION_MODE; else process.env.RECOMMENDATION_MODE = env; m.close(); } };
}

test('variant numerics: noCons waives only the conservative gate; w0.3 re-shrinks with 0.3; live is unchanged and its same-quote verdict equals its decision', () => {
  const x = v222();
  try {
    let compared = 0;
    for (const q of x.sb) {
      const f = x.fs.find(f => f.prop === q.prop)!, live = alternateNumerics(x.d.store, q, f, x.at, x.pairOf(q));
      const fair = live.report.gates.find(g => g.code === 'MARKET_FAIR_REFERENCE'); if (!fair?.pass) continue; compared++;
      assert.equal('variant' in live.report, false, 'live report carries no variant field');
      const v = live.variants!; assert.deepEqual(Object.keys(v), [...SAME_QUOTE_COLUMNS]);
      assert.equal(v.live.pass, live.report.pass); assert.equal(v.live.shrunkEV, live.metrics.estimatedEV); assert.equal(v.live.firstFailingGate, live.report.pass ? null : live.report.gates.find(g => !g.pass)!.code);
      const noCons = alternateNumerics(x.d.store, q, f, x.at, x.pairOf(q), { variant: 'v2.2.2-noCons' });
      assert.deepEqual(noCons.metrics, live.metrics, 'same weight, same numbers'); assert.equal(noCons.variants, undefined); assert.equal((noCons.report as any).variant, 'v2.2.2-noCons');
      noCons.report.gates.forEach((g, i) => { if (g.code === 'PROJECTION_CONSERVATIVE_EV') { assert.equal(g.pass, true); assert.equal((g.observed as any).waivedBy, 'v2.2.2-noCons'); } else assert.equal(g.pass, live.report.gates[i].pass, g.code); });
      assert.equal(noCons.report.pass, live.report.gates.every(g => g.pass || g.code === 'PROJECTION_CONSERVATIVE_EV')); assert.equal(v['v2.2.2-noCons'].pass, noCons.report.pass);
      if (live.metrics.estimatedEV <= 0) assert.equal(noCons.report.pass, false, 'shrunk central EV > 0 still required');
      const w = alternateNumerics(x.d.store, q, f, x.at, x.pairOf(q), { variant: 'v2.2.2-w0.3' }), raw = (live.metrics as any).unshrunkProbability, ref = (fair.observed as any).fair;
      const got = w.metrics.probability.win / (1 - w.metrics.probability.push), want = shrinkConditional(raw.win / (1 - raw.push), ref, 0.3);
      assert.ok(Math.abs(got - want) < 1e-9, 'w = 0.3');
      assert.ok(Math.abs(v['v2.2.2-w0.3'].shrunkEV - w.metrics.estimatedEV) < 1e-12); assert.ok(Math.abs(v['v2.2.2-w0.3'].conservativeEV - w.metrics.conservativeEV) < 1e-12); assert.equal(v['v2.2.2-w0.3'].pass, w.report.pass);
      assert.equal(v['v2.2.2-w0.3'].firstFailingGate, w.report.pass ? null : w.report.gates.find(g => !g.pass)!.code);
      assert.equal(alternateNumerics(x.d.store, q, f, x.at, x.pairOf(q)).report.pass, live.report.pass, 'deterministic');
    }
    assert.ok(compared > 0, 'the fixture has shrunk standard quotes');
  } finally { x.close(); }
});

test('Strategy Lab record: verdicts from the same evaluation, a pick row only on a pass (first per family), per-slate gate counts; immutable, idempotent, journals unchanged', () => {
  const x = v222(); mkdirSync('.local', { recursive: true }); const dir = mkdtempSync(resolve('.local/TEST-ONLY-strategy-lab-')), j = new V16Journal(dir + '/study.sqlite');
  try {
    const token = x.d.store.acquire('experimental-cycle', x.at, 150)!, owner = { name: 'experimental-cycle', token };
    const rows = evaluateOpportunities(x.d.store, x.d.config, x.normal.quotes, x.terms, x.at, x.fs, true, true).rows;
    const labRows = rows.filter(r => r.lab); assert.ok(labRows.length > 0);
    for (const r of rows) { const json = JSON.stringify(r); assert.equal(json.includes('"lab"') || json.includes('labHoldOnly'), false, 'not persisted with the evaluation row'); }
    for (const r of labRows) {
      const lab = r.lab!, sq = r.sameQuote;
      assert.deepEqual(Object.keys(lab).sort(), PER_EVALUATION_IDS.slice().sort());
      if (!r.quote.marketKey) {
        assert.equal(lab.strict!.pass, r.alternateQualification!.pass, 'Strict equals the live decision on the same evaluation');
        assert.equal(lab.strict!.shrunkEV, (r.metrics as any).estimatedEV);
        if (sq) { assert.equal(lab['no-pessimistic']!.pass, sq['v2.2.2-noCons'].pass); assert.equal(lab['model-30']!.pass, sq['v2.2.2-w0.3'].pass); assert.ok(Math.abs(lab['model-30']!.shrunkEV - sq['v2.2.2-w0.3'].shrunkEV) < 1e-12); }
      } else for (const id of PER_EVALUATION_IDS) if (id !== 'alt-lines') assert.equal(lab[id]!.pass, false, id + ' is standard-only');
    }
    recordPaperQuotes(x.d.store, owner, x.at, rows, x.fs, [], x.d.config, j);
    const evaluations = j.db.prepare('SELECT id, body FROM paper_quote_evaluations').all() as { id: string; body: string }[], picks = j.db.prepare('SELECT * FROM lab_picks').all() as any[];
    assert.ok(evaluations.length > 0);
    assert.equal(j.db.prepare('SELECT count(*) n FROM paper_variant_evaluations').get()!.n, 0, 'per-column same-quote rows are no longer written');
    assert.equal(j.db.prepare('SELECT count(*) n FROM lab_policies').get()!.n, LAB_STRATEGIES.length);
    const byId = new Map(evaluations.map(e => [e.id, JSON.parse(e.body)]));
    assert.equal(new Set(picks.map(p => p.strategy + '|' + p.family_key)).size, picks.length, 'one pick per strategy and family');
    for (const p of picks) {
      const e = byId.get(p.evaluation_id); assert.ok(e, 'picks reference a recorded evaluation'); assert.equal(Object.keys(p).length, 13, 'compact columns only');
      assert.equal(p.odds, e.quote.decimalOdds); assert.equal(p.side, e.quote.side); assert.equal(p.starts_ms, Date.parse(e.event.startsAt)); assert.equal(p.policy_hash, LAB_POLICY_HASHES[p.strategy as keyof typeof LAB_POLICY_HASHES]);
      if (p.strategy === 'strict') assert.equal(e.qualified, true, 'a Strict pick is a live-qualifying evaluation');
      if (p.strategy !== 'alt-lines') assert.equal(e.quote.marketKey ?? null, null);
      assert.ok(e.sourceReady || p.strategy === 'no-injury-holds');
    }
    const counts = j.db.prepare('SELECT * FROM lab_gate_counts').all() as any[];
    assert.deepEqual([...new Set(counts.map(c => c.strategy))].sort(), PER_EVALUATION_IDS.slice().sort(), 'one aggregate per strategy per slate');
    const strictCounts = JSON.parse(counts.find(c => c.strategy === 'strict').body), standard = evaluations.filter(e => !JSON.parse(e.body).quote.marketKey).length;
    assert.equal(strictCounts.evaluations, standard, 'every standard evaluation counted once'); assert.equal(strictCounts.passes + Object.values(strictCounts.gates as Record<string, number>).reduce((a, b) => a + b, 0), standard);
    assert.equal(strictCounts.newPicks, picks.filter(p => p.strategy === 'strict').length);
    const before = { picks: picks.length, counts: JSON.stringify(j.db.prepare('SELECT * FROM lab_gate_counts ORDER BY strategy').all()) };
    recordPaperQuotes(x.d.store, owner, x.at, rows, x.fs, [], x.d.config, j);
    assert.equal(j.db.prepare('SELECT count(*) n FROM lab_picks').get()!.n, before.picks, 'idempotent'); assert.equal(JSON.stringify(j.db.prepare('SELECT * FROM lab_gate_counts ORDER BY strategy').all()), before.counts, 'repeated evaluations are not recounted');
    assert.throws(() => j.db.prepare('UPDATE lab_picks SET odds=odds+1').run()); assert.throws(() => j.db.prepare('DELETE FROM lab_picks').run()); assert.throws(() => j.db.prepare('DELETE FROM lab_gate_counts').run());
    // Read model: every strategy present, pending before tip, stake and balance at the start.
    const env = { j: process.env.EDGELAB_V16_JOURNAL, db: process.env.EDGELAB_DB };
    try {
      process.env.EDGELAB_V16_JOURNAL = dir + '/study.sqlite'; delete process.env.EDGELAB_DB;
      const view = computeLab(x.at, '2000-01-01T00:00:00.000Z'); assert.equal(view.available, true); if (!view.available) throw Error('unavailable');
      assert.deepEqual(view.strategies.map(s => s.id), [...LAB_IDS]);
      for (const s of view.strategies) { assert.equal(s.record.pending, s.picks); assert.equal(s.paperBalanceAUD, 5000); assert.equal(s.status, 'collecting'); }
      assert.equal(view.strategies.find(s => s.id === 'strict')!.picks, picks.filter(p => p.strategy === 'strict').length);
      assert.ok(view.storage.latestBytes! > 0 && !view.storage.alert);
    } finally { for (const [k, v] of [['EDGELAB_V16_JOURNAL', env.j], ['EDGELAB_DB', env.db]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    assert.equal(x.d.sends(), 0);
  } finally { j.close(); x.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('pause: with the decision file set nothing is issued, queued or sent, and evaluation still runs; unreadable file fails closed', async () => {
  const x = v222(); mkdirSync('.local', { recursive: true }); const dir = mkdtempSync(resolve('.local/TEST-ONLY-pause-')), env = process.env.EDGELAB_LIVE_PAUSE;
  try {
    writeFileSync(dir + '/pause.json', JSON.stringify(LIVE_PAUSE_DECISION));
    const count = (t: string) => Number(x.d.store.db.prepare(`SELECT count(*) n FROM ${t}`).get()!.n), before = { s: count('experimental_suggestions'), o: count('experimental_outbox') };
    process.env.EDGELAB_LIVE_PAUSE = dir + '/pause.json';
    const funnel = evaluateOpportunities(x.d.store, x.d.config, x.normal.quotes, x.terms, x.at, x.fs, true, true);
    assert.ok(funnel.rows.some(r => r.lab), 'evaluation continues while paused');
    const r = issueQualifiedSuggestions(x.d.store, x.d.config, funnel.eligible, x.at);
    assert.equal(r.issued, 0); assert.equal((r as any).paused, true); assert.equal(count('experimental_suggestions'), before.s); assert.equal(count('experimental_outbox'), before.o);
    assert.equal(x.d.store.get<any>('live:issuance-pause').ownerDecision, '2026-12-21');
    assert.deepEqual(await dispatchSuggestions(x.d.store, x.d.config), { accepted: 0, state: 'paused' });
    await assert.rejects(() => new Telegram(x.d.config, x.d.store).sendSuggestions('TEST-ONLY'), /live_issuance_paused/);
    writeFileSync(dir + '/pause.json', 'not json'); assert.equal(livePause()!.source, 'decision-file-unreadable'); assert.equal(liveIssuancePaused(), true);
    delete process.env.EDGELAB_LIVE_PAUSE; assert.equal(livePause(), null);
    assert.equal(x.d.sends(), 0);
  } finally { if (env === undefined) delete process.env.EDGELAB_LIVE_PAUSE; else process.env.EDGELAB_LIVE_PAUSE = env; x.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Shadow A and B close to new registrations without a successor; records kept; idempotent', () => {
  const j = new ShadowJournal(':memory:');
  try {
    const a = j.cohort('A', at0, authority); assert.equal(j.openCohort('A')!.id, a.id);
    assert.equal(j.closeRegistrations('A', at0, SHADOW_REGISTRATIONS_CLOSED.reason), a.id); assert.equal(j.closeRegistrations('A', at0, SHADOW_REGISTRATIONS_CLOSED.reason), null, 'idempotent');
    assert.equal(j.openCohort('A'), null); assert.equal(j.db.prepare('SELECT count(*) n FROM shadow_cohorts').get()!.n, 1, 'no successor opened');
    const closed = JSON.parse((j.db.prepare("SELECT body FROM shadow_events WHERE cohort_id=? AND kind='COHORT_CLOSED'").get(a.id) as { body: string }).body).body;
    assert.deepEqual({ ...closed }, { reason: 'OWNER_DECISION_2026-12-21_STRATEGY_LAB', successorCohortId: null, closedAt: at0, positionsKept: true });
    const allocation = paperAllocationV2(2, 0.02, 0), p = { id: hash('TEST-p2'), at: at0, fixture: 'TEST-G', playerId: 'TEST-P', player: 'TEST', market: 'points', side: 'over' as const, line: 10.5, odds: 2, probability: 0.52, stakeCents: allocation.stakeCents, allocation, decisionId: 'TEST-d', forecastId: 'TEST-f', receiptHash: 'TEST-r', startsAt: '2026-12-21T09:00:00.000Z', bookmaker: 'sportsbet', quote: {}, terms: {}, forecastInputHash: 'TEST-i', modelVersion: 'TEST', cohortId: a.id, comparisonProbability: null };
    assert.throws(() => j.register(a.id, p, at0), /PROSPECTIVE_OPEN_SHADOW_COHORT_ONLY/);
    assert.equal(j.closeRegistrations('B', at0, SHADOW_REGISTRATIONS_CLOSED.reason), null, 'nothing to close');
    assert.equal(SHADOW_REGISTRATIONS_CLOSED.closed, true);
  } finally { j.close(); }
});

test('Shadow B registers its own w0.3 decision; Shadow A and B assessments re-check under their own variant only', () => {
  const x = v222(), j = new ShadowJournal(':memory:');
  try {
    const enabled = Object.fromEntries(['sportsbet', 'neds', 'ladbrokes_au'].map(b => [b, ['points', 'rebounds', 'assists', 'threes']])) as any, opts = { bookmakers: ['sportsbet', 'neds', 'ladbrokes_au'], priceFirst: true, allowOneSidedAlternates: true };
    const live = compareOffers(x.d.store, x.normal.quotes, x.terms, x.fs, x.at, enabled, x.normal.exclusions, true, opts), w = compareOffers(x.d.store, x.normal.quotes, x.terms, x.fs, x.at, enabled, x.normal.exclusions, true, { ...opts, variant: 'v2.2.2-w0.3' });
    for (const o of w.selected) if ('alternatePolicy' in o.assessment) assert.equal((o.assessment as any).alternatePolicy.variant, 'v2.2.2-w0.3');
    for (const o of live.selected) if ('alternatePolicy' in o.assessment) assert.equal('variant' in (o.assessment as any).alternatePolicy, false);
    const input = (decision: typeof w) => ({ id: hash(['TEST', decision.id]), sourceHash: x.receipt.hash, decision, forecasts: x.fs, terms: x.terms, acquisition: 'TEST-ONLY' });
    const b = registerShadowDecision(x.d.store, x.d.config, j, 'B', authority, x.at, input(w), x.d.clock);
    assert.ok(b.registered > 0, 'Shadow B registers from its own w0.3 decision');
    const crossed = registerShadowDecision(x.d.store, x.d.config, j, 'A', authority, x.at, input(w), x.d.clock);
    assert.equal(crossed.registered, 0); assert.ok((crossed.reasons as any).SHADOW_CURRENT_ASSESSMENT_CHANGED > 0, 'Shadow A re-checks under noCons, so a w0.3 assessment is refused');
    for (const p of j.positions(b.cohortId)) assert.ok(p.stakeCents === null || p.stakeCents >= 1000);
    const c = j.openCohort('B')!; assert.equal(c.variant, 'v2.2.2-w0.3'); assert.equal(c.policyHash, SHADOW_POLICY_V3_HASH);
    assert.equal(x.d.sends(), 0);
  } finally { j.close(); x.close(); }
});

const pick = (i: number, date: string, result: ComparisonPick['result'], x: Partial<ComparisonPick> = {}): ComparisonPick => ({ id: 'TEST-' + date + '-' + i, at: date + 'T0' + (i % 10) + ':00:00.000Z', date, fixture: 'TEST-G-' + date, odds: 2, claimed: 0.55, result, clv: 0.03, stakeAUD: 10, ...x });
const dates = Array.from({ length: 10 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);

test('review metrics: date-clustered intervals, claimed vs realised, paired flat difference and stake ROI', () => {
  assert.equal(clusteredMean([{ date: 'a', value: 1 }, { date: 'b', value: 3 }]).ci95, null, 'fewer than 5 dates: no interval');
  const c = clusteredMean(dates.map((date, i) => ({ date, value: 0.01 + i * 0.001 }))); assert.ok(c.ci95![0] > 0 && c.ci95![0] <= c.mean! && c.mean! <= c.ci95![1]);
  const picks = dates.flatMap(d => [pick(1, d, 'won'), pick(2, d, 'lost'), pick(3, d, 'push'), pick(4, d, null)]), m = comparisonMetrics(picks);
  assert.equal(m.picks, 40); assert.equal(m.slates, 10); assert.equal(m.picksPerSlate, 4); assert.equal(m.decided, 20); assert.equal(m.pending, 10);
  assert.equal(m.realisedPct, 50); assert.ok(Math.abs(m.claimedPct! - 55) < 1e-9); assert.ok(Math.abs(m.claimedMinusRealisedPts! - 5) < 1e-9); assert.equal(m.flatUnits, 0); assert.equal(m.stakeROI, 0); assert.equal(m.clvN, 30);
  const d = pairedFlatDifference(dates.map(x => pick(1, x, 'won')), dates.map(x => pick(1, x, 'lost'))); assert.equal(d.difference, 2); assert.deepEqual(d.ci95, [2, 2]);
});

test('pre-registered review: promotion only proposed when all three criteria hold at 50 or 100 decided picks; never automatic', () => {
  const day = (k: number) => dates[k % 10], strong = Array.from({ length: 100 }, (_, i) => pick(i, day(i), i % 20 < 11 ? 'won' : 'lost', { claimed: 0.56, clv: 0.02 + (i % 7) * 0.002 }));
  const live = Array.from({ length: 60 }, (_, i) => pick(i, day(i), i % 2 ? 'won' : 'lost', { id: 'TEST-live-' + i, claimed: 0.52 }));
  const r = variantReview('sameQuote', strong, live); assert.deepEqual(r.map(x => x.n), [50, 100]);
  for (const x of r) { assert.equal(x.reached, true); if (!x.reached) continue; assert.deepEqual(x.criteria, { meanCLVAboveZeroWithCIExcludingZero: true, claimedMinusRealisedWithin5Points: true, flatUnitsNotWorseThanLive: true }); assert.equal(x.proposePromotion, true); assert.equal(x.automaticPromotion, false); }
  // Negative CLV: report only.
  const weak = strong.map(p => ({ ...p, clv: -0.02 - (Number(p.id.slice(-1)) % 3) * 0.001 })), w = variantReview('cohort', weak, live)[0];
  assert.equal(w.reached && w.criteria.meanCLVAboveZeroWithCIExcludingZero, false); assert.equal(w.reached && w.proposePromotion, false);
  // Overclaimed by more than 5 points: report only.
  const over = strong.map(p => ({ ...p, claimed: 0.7 })), o = variantReview('cohort', over, live)[0]; assert.equal(o.reached && o.criteria.claimedMinusRealisedWithin5Points, false); assert.equal(o.reached && o.proposePromotion, false);
  // Not reached.
  const short = variantReview('cohort', strong.slice(0, 30), live); assert.deepEqual(short.map(x => x.reached), [false, false]);
});

test('same-quote stakes: fixed rule in time order with the $150 fixture cap; noCons conservative EV <= 0 gives the $10 minimum', () => {
  const s = assignStakes([
    { id: 1, at: '2026-12-21T01:00:00Z', fixture: 'G', odds: 2, conservativeEV: -0.05 },
    { id: 2, at: '2026-12-21T02:00:00Z', fixture: 'G', odds: 2, conservativeEV: 0.5 },
    { id: 3, at: '2026-12-21T03:00:00Z', fixture: 'G', odds: 2, conservativeEV: 0.5 },
    { id: 4, at: '2026-12-21T04:00:00Z', fixture: 'G', odds: 2, conservativeEV: 0.5 },
  ]);
  assert.deepEqual(s.map(p => p.stakeAUD), [10, 100, 40, null]);
});

test('diagnostics: per-variant gate counts and near-misses on the latest pre-tip sides', () => {
  const side = (id: string, at: string, odds: number, ev: number): QuoteSide => ({ id, at, startsAt: '2026-12-21T09:00:00Z', eventId: 'E', game: 'A @ B', playerId: 'P' + id, player: null, prop: 'points', side: 'over', line: 10.5, bookmaker: 'sportsbet', odds, ready: true, shrunkEV: ev, conservativeEV: ev - 0.05, fair: 0.5, qualified: false, issued: false });
  const sides = [side('1', '2026-12-21T01:00:00Z', 1.9, 0.03), side('2', '2026-12-21T01:00:00Z', 1.9, -0.01), side('3', '2026-12-21T01:00:00Z', 1.6, 0.2), side('4', '2026-12-21T01:00:00Z', 1.9, 0.01)];
  const v = (pass: boolean, gate: string | null, ev: number) => ({ pass, gate, shrunkEV: ev, conservativeEV: ev - 0.05 });
  const verdicts = new Map<string, any>([
    ['1', { live: v(false, 'PROJECTION_CONSERVATIVE_EV', 0.03), 'v2.2.2-noCons': v(true, null, 0.03), 'v2.2.2-w0.3': v(false, 'PROJECTION_CONSERVATIVE_EV', 0.045) }],
    ['2', { live: v(false, 'ALT_MODEL_EV', -0.01), 'v2.2.2-noCons': v(false, 'ALT_MODEL_EV', -0.01), 'v2.2.2-w0.3': v(false, 'ALT_MODEL_EV', -0.015) }],
    ['3', { live: v(false, 'CORE_MINIMUM_PRICE', 0.2), 'v2.2.2-noCons': v(false, 'CORE_MINIMUM_PRICE', 0.2), 'v2.2.2-w0.3': v(false, 'CORE_MINIMUM_PRICE', 0.3) }],
  ]);
  const g = variantGateSummary(sides, verdicts) as any;
  assert.equal(g.live.uniqueQuoteSides, 4); assert.equal(g.live.withVerdict, 3); assert.equal(g.live.withoutVerdict, 1); assert.equal(g.live.passed, 0); assert.equal(g['v2.2.2-noCons'].passed, 1);
  assert.deepEqual(g.live.firstFailingGate, { PROJECTION_CONSERVATIVE_EV: 1, ALT_MODEL_EV: 1, CORE_MINIMUM_PRICE: 1 });
  assert.deepEqual(g['v2.2.2-w0.3'].nearMisses.map((n: any) => n.shrunkEV), [0.045, -0.015], 'priced 1.75+ with a fair price, by the variant\'s own shrunk EV');
});
