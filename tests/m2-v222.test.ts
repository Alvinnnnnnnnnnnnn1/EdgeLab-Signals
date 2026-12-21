// M2 v2.2.2: suggested-stake rule, fixture cap, live stake record, Shadow A/B policy-2 cohorts,
// dashboard read models and the read-only machine feed. In-memory or isolated temp databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { hash } from '../src/core/domain';
import { Store } from '../src/core/store';
import { STAKE_POLICY, STAKE_POLICY_HASH, suggestedStake, applyFixtureCap, stakeRecord, stakeProfitAUD } from '../src/alternate-policy/stake-policy';
import { stakeVsFlat, stakeReviews, drawdowns, stakeBucket, type StakedResult } from '../src/alternate-policy/stake-review';
import { STAKED_STRATEGY_VERSIONS, ALT_SUSPENDED_STRATEGY_VERSIONS, SHRUNK_STRATEGY_VERSIONS } from '../src/alternate-policy/shrinkage-policy';
import { STAKED_STRATEGY, UNIFIED_STRATEGY_VERSIONS } from '../src/strategy/policy';
import { liveStake } from '../src/suggestions/engine';
import { ShadowJournal, COHORT_TRANSITION_REASON, type ShadowPosition } from '../src/shadow-models/journal';
import { SHADOW_POLICY, SHADOW_POLICY_HASH, SHADOW_POLICY_V2, SHADOW_POLICY_V3_HASH, account } from '../src/shadow-models/ledger';
import { SHADOW_ALLOCATION, SHADOW_ALLOCATION_HASH, SHADOW_ALLOCATION_V2_HASH, paperAllocationV2 } from '../src/shadow-models/allocation';
import { rollbackStatus, filterLedger } from '../src/dashboard/tabs';
import { breakdowns, groupResult, ODDS_BANDS } from '../src/dashboard/performance';
import { readerRange, readerJSON, ReaderError, RESPONSE_CAP_BYTES } from '../src/dashboard/reader';

test('stake rule: f = max(0, EV)/(odds-1); clamp(round5(0.25 f 2000), 10, 100); fixed policy, never fitted', () => {
  assert.deepEqual({ ...STAKE_POLICY }, { version: 'm2-suggested-stake/1', formula: STAKE_POLICY.formula, evInput: STAKE_POLICY.evInput, kellyMultiplier: 0.25, notionalAUD: 2000, compounding: false, roundToAUD: 5, minimumAUD: 10, maximumAUD: 100, fixtureCapAUD: 150, fixtureCapRule: STAKE_POLICY.fixtureCapRule, analyticalOnly: true, primaryEvaluation: 'flat 1-unit results', fittedToOutcomes: false });
  assert.equal(STAKE_POLICY_HASH, hash(STAKE_POLICY));
  const s = (ev: number, odds: number) => suggestedStake(ev, odds).stakeAUD;
  assert.equal(s(0.02, 2), 10); assert.equal(suggestedStake(0.02, 2).f, 0.02);
  assert.equal(s(0.10, 1.9), 55); // 0.25 × 0.1111 × 2000 = 55.6 → 55
  assert.equal(s(0.025, 2), 15); // 12.5 rounds half up to 15
  assert.equal(s(0.5, 2), 100); assert.equal(s(0.0001, 2), 10); assert.equal(s(-0.1, 2), 10);
  assert.equal(suggestedStake(-0.1, 2).f, 0);
  for (const [ev, odds] of [[NaN, 2], [0.1, 1], [0.1, Infinity]]) assert.throws(() => suggestedStake(ev, odds));
  for (let ev = 0; ev < 0.6; ev += 0.013) for (const odds of [1.75, 1.9, 2.05, 2.4, 3.1]) { const x = s(ev, odds); assert.ok(x >= 10 && x <= 100 && x % 5 === 0); }
});

test('fixture cap: at most $150 per fixture; reduce to the room left (min $10); else flat units only with a null stake and a reason', () => {
  assert.deepEqual(applyFixtureCap(100, 0), { stakeAUD: 100, roomAUD: 150, reason: null });
  assert.deepEqual(applyFixtureCap(100, 100), { stakeAUD: 50, roomAUD: 50, reason: 'FIXTURE_CAP_REDUCED' });
  assert.deepEqual(applyFixtureCap(15, 140), { stakeAUD: 10, roomAUD: 10, reason: 'FIXTURE_CAP_REDUCED' });
  assert.deepEqual(applyFixtureCap(10, 140), { stakeAUD: 10, roomAUD: 10, reason: null });
  assert.deepEqual(applyFixtureCap(60, 145), { stakeAUD: null, roomAUD: 5, reason: 'FIXTURE_CAP_EXHAUSTED' });
  assert.deepEqual(applyFixtureCap(10, 150), { stakeAUD: null, roomAUD: 0, reason: 'FIXTURE_CAP_EXHAUSTED' });
  const r = stakeRecord(0.2, 2, 120); assert.equal(r.uncappedStakeAUD, 100); assert.equal(r.stakeAUD, 30); assert.equal(r.reason, 'FIXTURE_CAP_REDUCED'); assert.equal(r.policyHash, STAKE_POLICY_HASH); assert.deepEqual(r.inputs, { shrunkConservativeEV: 0.2, odds: 2, kellyMultiplier: 0.25, notionalAUD: 2000 });
  assert.equal(stakeProfitAUD(30, 1), 30); assert.equal(stakeProfitAUD(30, -1), -30); assert.equal(stakeProfitAUD(null, 1), null); assert.equal(stakeProfitAUD(30, null), null);
});

test('v2.2.2 contract: v2.2.1 selection plus the stake policy hash; issuance records the stake inside the transaction', () => {
  assert.equal(STAKED_STRATEGY.version, 'M2/2.2.2'); assert.equal(STAKED_STRATEGY.stakePolicyHash, STAKE_POLICY_HASH);
  for (const list of [STAKED_STRATEGY_VERSIONS, ALT_SUSPENDED_STRATEGY_VERSIONS, SHRUNK_STRATEGY_VERSIONS, UNIFIED_STRATEGY_VERSIONS as readonly string[]]) assert.ok(list.includes('M2/2.2.2'));
  const engine = readFileSync('src/suggestions/engine.ts', 'utf8'), insert = engine.indexOf("INSERT INTO experimental_suggestions VALUES"), stake = engine.indexOf('const stake=liveStake(store,record)');
  assert.ok(stake > 0 && stake < insert && engine.lastIndexOf('store.transaction(', stake) > engine.lastIndexOf('const record:Suggestion', stake), 'stake is computed inside the issuance transaction before the insert');
  const s = new Store(':memory:');
  try {
    const add = (id: string, event: string, stakeAUD: number | null) => s.db.prepare('INSERT INTO experimental_suggestions VALUES (?,?,?,?)').run(id, '2026-12-21T00:00:00Z', hash([id]), JSON.stringify({ id, quote: { event: { id: event } }, ...(stakeAUD === undefined ? {} : { suggestedStake: { stakeAUD } }) }));
    add('TEST-1', 'TEST-E', 100); add('TEST-2', 'TEST-E', 40); add('TEST-3', 'TEST-OTHER', 100); add('TEST-4', 'TEST-E', null);
    const record = (version: string, ev: unknown = 0.2) => ({ strategy: { name: 'M2', strategyVersion: version }, alternatePolicy: { metrics: { robustEV: ev } }, quote: { event: { id: 'TEST-E' }, decimalOdds: 2 } }) as any;
    const r = liveStake(s, record('M2/2.2.2'))!; assert.equal(r.fixtureUsedBeforeAUD, 140); assert.equal(r.uncappedStakeAUD, 100); assert.equal(r.stakeAUD, 10); assert.equal(r.reason, 'FIXTURE_CAP_REDUCED');
    add('TEST-5', 'TEST-E', 10); const none = liveStake(s, record('M2/2.2.2'))!; assert.equal(none.stakeAUD, null); assert.equal(none.reason, 'FIXTURE_CAP_EXHAUSTED');
    assert.equal(liveStake(s, record('M2/2.2.1')), null, 'earlier versions keep no stake');
    assert.throws(() => liveStake(s, record('M2/2.2.2', null)), /STAKE_CONSERVATIVE_EV_REQUIRED/);
  } finally { s.close(); }
});

const at = '2026-12-21T00:00:00Z', authority = hash('TEST ONLY reviewed authority');
const position = (cohortId: string, n: number, ev: number, fixture: string, used: number, extra: Partial<ShadowPosition> = {}): ShadowPosition => { const allocation = paperAllocationV2(2, ev, used); return { id: `TEST-${cohortId.slice(0, 6)}-${n}`, at, startsAt: '2026-12-21T02:00:00Z', fixture, playerId: 'TEST-player-' + n, player: 'TEST ONLY', market: 'points', side: 'over', line: 10.5, odds: 2, probability: 0.6, stakeCents: allocation.stakeCents, decisionId: 'TEST-d', forecastId: 'TEST-f', receiptHash: 'TEST-r', bookmaker: 'TEST-BOOK', quote: { TEST_ONLY: true }, terms: { TEST_ONLY: true }, forecastInputHash: 'TEST-h', modelVersion: 'M2/2.2.2', cohortId, comparisonProbability: 0.5, allocation, ...extra }; };

test('Shadow A/B: v2.1.0 cohorts close (kept and still settling); new v2.2.2 cohorts open at $5,000 with the stake rule and fixture cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'TEST-shadow-v222-')), j = new ShadowJournal(join(dir, 'journal.sqlite'));
  try {
    assert.equal(SHADOW_POLICY.version, 'shadow-strategies/1'); assert.equal(SHADOW_POLICY_HASH, hash(SHADOW_POLICY)); assert.equal(SHADOW_ALLOCATION.version, 'bounded-paper-allocation/1'); assert.equal(SHADOW_ALLOCATION_HASH, hash(SHADOW_ALLOCATION));
    assert.equal(SHADOW_POLICY_V2.coreStrategy, 'M2/2.2.2'); assert.equal(SHADOW_POLICY_V2.startingCents, 500000); assert.equal(SHADOW_POLICY_V2.dailyLimitB, 10); assert.deepEqual(SHADOW_POLICY_V2.hoursA, [9, 10]); assert.equal(SHADOW_POLICY_V2.fixtureCapCents, 15000);
    // An existing frozen policy-1 cohort with one position (inserted as the old code wrote it).
    const oldBody = { strategy: 'A', at: '2026-12-16T00:00:00Z', allocation: SHADOW_ALLOCATION, allocationHash: SHADOW_ALLOCATION_HASH, policy: SHADOW_POLICY, policyHash: SHADOW_POLICY_HASH, authorityHash: hash('old authority'), prospective: true, telegram: false, automaticPromotion: false }, old = { ...oldBody, id: hash(oldBody) };
    j.db.prepare('INSERT INTO shadow_cohorts VALUES(?,?,?,?)').run(old.id, 'A', old.at, JSON.stringify(old));
    const oldPos = { ...position(old.id, 0, 0.02, 'TEST-OLD', 0), at: '2026-12-16T01:00:00Z', startsAt: '2026-12-16T02:00:00Z', stakeCents: 500, allocation: undefined };
    j.db.prepare('INSERT INTO shadow_positions VALUES(?,?,?,?,?,?,?)').run(oldPos.id, old.id, oldPos.at, '2026-12-16', oldPos.fixture, oldPos.playerId, JSON.stringify(oldPos));
    const a = j.cohort('A', at, authority);
    assert.notEqual(a.id, old.id); assert.equal(a.policyHash, SHADOW_POLICY_V3_HASH, 'a policy-1 cohort is succeeded by the current policy (3)'); assert.equal(a.allocationHash, SHADOW_ALLOCATION_V2_HASH); assert.equal(a.previousCohortId, old.id); assert.equal(a.transition, COHORT_TRANSITION_REASON);
    assert.equal(j.cohort('A', at, authority).id, a.id, 'idempotent'); assert.throws(() => j.cohort('A', at, hash('other')), /FROZEN_SHADOW_COHORT_CHANGED/);
    const closed = j.db.prepare("SELECT body FROM shadow_events WHERE cohort_id=? AND kind='COHORT_CLOSED'").get(old.id) as { body: string }; assert.equal(JSON.parse(closed.body).body.successorCohortId, a.id);
    assert.equal(j.db.prepare('SELECT count(*) n FROM shadow_cohorts').get()!.n, 2); assert.equal(j.positions(old.id).length, 1, 'old positions kept');
    assert.throws(() => j.register(old.id, { ...position(old.id, 9, 0.02, 'TEST-X', 0), cohortId: old.id }, at), /PROSPECTIVE_OPEN_SHADOW_COHORT_ONLY/);
    // The closed cohort still settles under its own frozen policy.
    assert.equal(j.settle({ id: 'TEST-old-grade', positionId: oldPos.id, at: '2026-12-16T05:00:00Z', result: 'won', evidenceHash: 'TEST-final' }), true);
    assert.equal(account(j.positions(old.id), j.revisions(old.id)).profitCents, 500);
    // Policy 2: $100, then reduced to $50 by the $150 game cap, then flat only (null stake).
    const p1 = position(a.id, 1, 0.2, 'TEST-G', 0); assert.equal(p1.stakeCents, 10000); assert.equal(j.register(a.id, p1, at).registered, true);
    const p2 = position(a.id, 2, 0.2, 'TEST-G', 10000); assert.equal(p2.stakeCents, 5000); assert.equal((p2.allocation as any).reason, 'FIXTURE_CAP_REDUCED'); assert.equal(j.register(a.id, p2, at).registered, true);
    const p3 = position(a.id, 3, 0.2, 'TEST-G', 15000); assert.equal(p3.stakeCents, null); assert.equal(j.register(a.id, p3, at).registered, true);
    assert.throws(() => j.register(a.id, { ...position(a.id, 4, 0.2, 'TEST-G', 0) }, at), /FROZEN_STAKE_ALLOCATION_EVIDENCE_REQUIRED/, 'fixture usage must match the journal');
    const before = account(j.positions(a.id), j.revisions(a.id), SHADOW_POLICY_V2); assert.equal(before.startingCents, 500000); assert.equal(before.reservedCents, 15000); assert.equal(before.availableCents, 485000);
    for (const [p, result] of [[p1, 'won'], [p2, 'lost'], [p3, 'won']] as const) j.settle({ id: 'TEST-g-' + p.id, positionId: p.id, at: '2026-12-21T05:00:00Z', result, evidenceHash: 'TEST-final' });
    const after = account(j.positions(a.id), j.revisions(a.id), SHADOW_POLICY_V2); assert.equal(after.balanceCents, 500000 + 10000 - 5000); assert.equal(after.flatUnits, 1); assert.equal(after.turnoverCents, 15000);
    const b = j.cohort('B', at, authority); assert.equal(b.previousCohortId, null, 'no earlier B cohort in this journal');
    for (let i = 0; i < 10; i++) assert.equal(j.register(b.id, position(b.id, i, 0.02, 'TEST-B' + i, 0), at).registered, true);
    assert.equal(j.register(b.id, position(b.id, 10, 0.02, 'TEST-B10', 0), at).reason, 'DAILY_CAP');
  } finally { j.close(); rmSync(dir, { recursive: true, force: true }); }
});

const row = (i: number, x: { date?: string; result?: string | null; claimed?: number; clv?: number | null; odds?: number; side?: string; book?: string; prop?: string; stake?: number | null } = {}) => {
  const odds = x.odds ?? 2, result = x.result === undefined ? 'won' : x.result, units = result === 'won' ? odds - 1 : result === 'lost' ? -1 : result === null ? null : 0;
  return { id: 'TEST-' + i, at: `${x.date ?? '2026-12-21'}T0${i % 10}:00:00Z`, date: x.date ?? '2026-12-21', quote: { decimalOdds: odds, side: x.side ?? 'over', bookmaker: x.book ?? 'sportsbet', prop: x.prop ?? 'points', player: 'TEST', event: { home: 'H', away: 'A', startsAt: '2026-12-21T09:00:00Z' } }, conditionalProbability: x.claimed ?? 0.55, result, units, stakeAUD: x.stake === undefined ? 20 : x.stake, stakeProfitAUD: units === null || x.stake === null ? null : (x.stake ?? 20) * units, stakeReason: null, closing: x.clv === undefined || x.clv === null ? null : { status: 'OBSERVED', odds: 2, observedAt: null, priceCLV: x.clv }, origin: { strategy: { name: 'M2', strategyVersion: 'M2/2.2.2' } } } as any;
};

test('rollback trigger on flat results: collecting before 10 dates; CLV below zero or a gap over 10 points with 50+ decided picks triggers', () => {
  const dates = (n: number) => Array.from({ length: n }, (_, d) => `2026-12-${String(d + 1).padStart(2, '0')}`);
  assert.equal(rollbackStatus(dates(9).map((d, i) => row(i, { date: d, clv: -0.1 }))).state, 'COLLECTING');
  assert.equal(rollbackStatus(dates(10).map((d, i) => row(i, { date: d, clv: -0.01 }))).state, 'TRIGGERED');
  assert.equal(rollbackStatus(dates(10).map((d, i) => row(i, { date: d, clv: 0.02 }))).state, 'WITHIN_LIMITS');
  const many = Array.from({ length: 50 }, (_, i) => row(i, { date: dates(10)[i % 10], clv: 0.01, claimed: 0.7, result: i % 2 ? 'won' : 'lost' }));
  const s = rollbackStatus(many); assert.equal(s.state, 'TRIGGERED'); assert.ok(s.gapBreach && Math.abs(s.gapPoints! - 20) < 1e-9);
  assert.equal(rollbackStatus(many.slice(0, 49).concat(row(99, { date: '2026-12-10', clv: 0.01, result: null }))).gapBreach, false, 'needs 50 decided');
});

test('breakdowns by side, bookmaker, odds band and prop report n, claimed vs realised, flat units, stake ROI and CLV', () => {
  const rows = [row(1, { odds: 1.8, side: 'under', book: 'neds', prop: 'assists', clv: 0.02 }), row(2, { odds: 1.9, result: 'lost' }), row(3, { odds: 2.1, result: 'lost' }), row(4, { odds: 2.2, stake: null }), row(5, { odds: 2.0, result: null })];
  const b = breakdowns(rows);
  assert.deepEqual(ODDS_BANDS.map(x => x.key), ['1.75-1.9', '1.9-2.1', '>2.1']);
  assert.deepEqual(b.oddsBand.map(g => g.n), [1, 3, 1]);
  assert.deepEqual(b.side.map(g => [g.key, g.n]), [['over', 4], ['under', 1]]);
  assert.deepEqual(b.bookmaker.map(g => g.key), ['neds', 'sportsbet']);
  const pts = b.prop.find(g => g.key === 'points')!; assert.equal(pts.n, 4); assert.equal(pts.decided, 3); assert.equal(pts.pending, 1);
  const all = groupResult(rows); assert.ok(Math.abs(all.flatUnits - (0.8 - 1 - 1 + 1.2)) < 1e-9); assert.equal(all.stakeTurnoverAUD, 60); assert.ok(Math.abs(all.stakeROI! - (16 - 20 - 20) / 60) < 1e-9); assert.equal(all.clvN, 1);
  assert.equal(filterLedger(rows, { side: 'under' }).length, 1); assert.equal(filterLedger(rows, { result: 'pending' }).length, 1); assert.equal(filterLedger(rows, { from: '2026-12-22' }).length, 0);
});

test('stake vs flat reviews at 100 and 250 decided picks; the 250 review flags an interval entirely below zero', () => {
  const r = (i: number, won: boolean, stake: number | null): StakedResult => ({ date: `2026-12-${String(1 + (i % 20)).padStart(2, '0')}`, at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), units: won ? 1 : -1, stakeAUD: stake, decided: true });
  const small = [r(0, true, 10), r(1, false, 100), r(2, true, 10), r(3, true, null)], x = stakeVsFlat(small);
  assert.equal(x.flatROI, 0.5); assert.ok(Math.abs(x.stakeROI - (10 - 100 + 10) / 120) < 1e-12); assert.equal(x.differenceCI95, null, 'fewer than 5 dates');
  assert.deepEqual(drawdowns(small), { flatUnits: 1, stakeAUD: 100 });
  const bad = Array.from({ length: 260 }, (_, i) => r(i, i % 2 === 0, i % 2 === 0 ? 10 : 100)), reviews = stakeReviews(bad);
  assert.equal(reviews[0].n, 100); assert.equal(reviews[0].reached, true); assert.equal((reviews[0] as any).ownerFlag, false);
  assert.equal(reviews[1].n, 250); assert.equal((reviews[1] as any).ownerFlag, true);
  assert.equal(stakeReviews(bad.slice(0, 99))[0].reached, false);
  assert.deepEqual([10, 15, 40, 45, 95, 100, null].map(stakeBucket), ['$10', '$15-40', '$15-40', '$45-95', '$45-95', '$100', 'none']);
});

test('reader feed: GET only, bounded ranges, 1 MB cap, gzip; route files export GET only', async () => {
  const p = (q: string) => new URLSearchParams(q);
  assert.deepEqual(readerRange(p(''), '2026-12-21T05:00:00Z'), { from: '2026-12-08', to: '2026-12-21' });
  assert.deepEqual(readerRange(p('from=2026-11-01&to=2026-12-01')), { from: '2026-11-01', to: '2026-12-01' });
  assert.throws(() => readerRange(p('from=2026-10-01&to=2026-12-21')), /RANGE_OVER_62_DAYS/);
  assert.throws(() => readerRange(p('from=2026-12-21&to=2026-12-01')), /FROM_AFTER_TO/);
  assert.equal((await readerJSON(new Request('http://127.0.0.1/api/reader/summary', { method: 'POST' }), () => ({}))).status, 405);
  assert.equal((await readerJSON(new Request('http://127.0.0.1/x'), () => { throw new ReaderError(400, 'COHORT_MUST_BE_A_OR_B'); })).status, 400);
  assert.equal((await readerJSON(new Request('http://127.0.0.1/x'), () => 'x'.repeat(RESPONSE_CAP_BYTES))).status, 413);
  const ok = await readerJSON(new Request('http://127.0.0.1/x', { headers: { 'accept-encoding': 'gzip' } }), () => ({ n: 1 }));
  assert.equal(ok.headers.get('content-encoding'), 'gzip'); assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await ok.arrayBuffer())).toString()).data, { n: 1 });
  const routes = readdirSync('src/app/api/reader'); assert.deepEqual(routes.sort(), ['alternates', 'diagnostics', 'lab', 'models', 'performance', 'picks', 'shadow', 'summary']);
  for (const r of routes) { const src = readFileSync(`src/app/api/reader/${r}/route.ts`, 'utf8'); assert.match(src, /export function GET\(/); assert.doesNotMatch(src, /export (async )?function (POST|PUT|PATCH|DELETE)/); }
  const reader = readFileSync('src/dashboard/reader.ts', 'utf8') + readFileSync('src/dashboard/tabs.ts', 'utf8');
  assert.doesNotMatch(reader, /\b(INSERT|UPDATE|DELETE|CREATE|DROP)\b\s/, 'read models issue no writes');
  assert.match(readFileSync('src/dashboard/tabs.ts', 'utf8'), /new Store\(path, true\)/); assert.match(readFileSync('src/dashboard/tabs.ts', 'utf8'), /readOnly: true/);
});

test('diagnostics: cycles per slate, latest pre-tip gate waterfall, near-misses and exact hold reasons; read-only and bounded', async () => {
  const { DatabaseSync } = await import('node:sqlite'), { diagnosticsData, slateWindow, firstFailure } = await import('../src/dashboard/diagnostics'), { readerDiagnostics } = await import('../src/dashboard/reader');
  const dir = mkdtempSync(join(tmpdir(), 'TEST-diagnostics-')), sig = join(dir, 'signals.sqlite'), perf = join(dir, 'performance.sqlite'), env = { db: process.env.EDGELAB_DB, j: process.env.EDGELAB_V16_JOURNAL };
  try {
    assert.deepEqual(slateWindow('2026-12-21'), { from: '2026-12-20T12:00:00.000Z', to: '2026-12-21T12:00:00.000Z' });
    const event = { id: 'TEST-E1', home: 'TEST Home', away: 'TEST Away', startsAt: '2026-12-20T20:00:00.000Z' };
    const s = new DatabaseSync(sig);
    s.exec('CREATE TABLE recurring_market_jobs(id TEXT PRIMARY KEY,event_id TEXT,stage TEXT,due_at TEXT,deadline TEXT,state TEXT,body TEXT,error TEXT); CREATE TABLE v16_stage_metrics(id TEXT PRIMARY KEY,at TEXT,job_id TEXT,source_hash TEXT,body TEXT)');
    s.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,?)').run('TEST-J1', event.id, 'T-60', '2026-12-20T19:00:00Z', '', 'complete', JSON.stringify({ event }), null);
    s.prepare('INSERT INTO v16_stage_metrics VALUES(?,?,?,?,?)').run('TEST-M1', '2026-12-20T19:01:00.000Z', 'TEST-J1', 'h', JSON.stringify({ stage: 'T-60', bookmakers: ['a', 'b'], issued: 0, strategyVersion: 'M2/2.2.2', coverage: { capturedQuoteSides: 6, evaluationAttempts: 6, fullyEvaluatedOpportunities: 2, rejectionReasons: { ALT_MODEL_EV: 3, 'ALT_POLICY_REJECTED:ALT_MODEL_EV,PROJECTION_CONSERVATIVE_EV': 1 } } }));
    s.close();
    const p = new DatabaseSync(perf);
    p.exec("CREATE TABLE paper_quote_evaluations(id TEXT PRIMARY KEY,at TEXT NOT NULL,policy_hash TEXT NOT NULL,family_key TEXT NOT NULL,event_id TEXT NOT NULL,body TEXT NOT NULL); CREATE INDEX paper_quote_evaluations_grade_start ON paper_quote_evaluations(json_extract(body,'$.event.startsAt'))");
    let n = 0; const add = (at: string, x: { player: string; odds: number; fair: number | null; ev: number; cev: number; ready: boolean; alt?: boolean; rejections?: unknown[]; side?: string }) => p.prepare('INSERT INTO paper_quote_evaluations VALUES(?,?,?,?,?,?)').run('TEST-' + n++, at, 'h', 'f', event.id, JSON.stringify({ at, event, playerId: 'TEST-P-' + x.player, prop: 'points', quote: { event, player: 'TEST ' + x.player, side: x.side ?? 'over', line: 10.5, decimalOdds: x.odds, bookmaker: 'testbook', ...(x.alt ? { marketKey: 'player_points_alternate' } : {}) }, sourceReady: x.ready, estimatedEV: x.ev, conservativeEV: x.cev, noVig: x.fair, qualified: false, actualIssuedId: null, rejections: x.rejections ?? [] }));
    add('2026-12-20T18:00:00Z', { player: 'A', odds: 1.9, fair: 0.5, ev: 0.05, cev: 0.02, ready: true }); // superseded by the later evaluation below
    add('2026-12-20T19:00:00Z', { player: 'A', odds: 1.9, fair: 0.5, ev: -0.01, cev: -0.03, ready: true });
    add('2026-12-20T19:00:00Z', { player: 'B', odds: 1.6, fair: 0.6, ev: 0.02, cev: 0.01, ready: true });
    add('2026-12-20T19:00:00Z', { player: 'C', odds: 1.9, fair: null, ev: 0.3, cev: 0.2, ready: false });
    add('2026-12-20T19:00:00Z', { player: 'D', odds: 2.0, fair: 0.48, ev: 0.04, cev: -0.01, ready: true });
    add('2026-12-20T19:00:00Z', { player: 'E', odds: 1.95, fair: 0.49, ev: 0.06, cev: 0.03, ready: false, rejections: [{ code: 'CURRENT_CONTEXT_AVAILABILITY', pass: false, observed: 'INJURY_PAPER_HOLD:MATERIAL_TEAMMATE_STATUS_UNCERTAIN' }, { code: 'ALT_MODEL_EV', pass: true }] });
    add('2026-12-20T19:00:00Z', { player: 'F', odds: 2.1, fair: 0.47, ev: 0.03, cev: 0.01, ready: true });
    add('2026-12-20T19:00:00Z', { player: 'G', odds: 2.5, fair: 0.4, ev: 0.5, cev: 0.4, ready: true, alt: true }); // alternates excluded
    add('2026-12-20T20:05:00Z', { player: 'H', odds: 2.5, fair: 0.4, ev: 0.5, cev: 0.4, ready: true }); // after tip: excluded
    p.close();
    process.env.EDGELAB_DB = sig; process.env.EDGELAB_V16_JOURNAL = perf;
    const d: any = diagnosticsData({ slate: '2026-12-21' }, '2026-12-20T22:00:00.000Z');
    assert.equal(d.cycles.count, 1); assert.equal(d.cycles.preTip, 1); assert.equal(d.cycles.gamesCoveredPreTip, 1);
    assert.deepEqual(d.cycles.slate[0].rejections, { ALT_MODEL_EV: 3 }, 'only simple gate codes'); assert.equal(d.cycles.slate[0].bookmakers, 2); assert.equal(d.cycles.latest.length, 1);
    assert.equal(d.gates.scanned, 9); assert.equal(d.gates.evaluations, 8); assert.equal(d.gates.uniqueQuoteSides, 6);
    assert.deepEqual(d.gates.waterfall, { 'PRICE_BELOW_1.75': 1, NO_TWO_SIDED_FAIR_PRICE: 1, SHRUNK_EV_NOT_POSITIVE: 1, CONSERVATIVE_EV_NOT_POSITIVE: 1, CONTEXT_OR_DATA_HOLD: 1, PASSED_NUMERIC_GATES: 1 });
    assert.deepEqual(d.gates.nearMisses.map((x: any) => x.player), ['TEST E', 'TEST D', 'TEST F', 'TEST A'], 'priced 1.75+ with a fair price, by shrunk EV');
    assert.deepEqual(d.gates.heldAfterNumericGates, { held: 1, reasons: { 'CURRENT_CONTEXT_AVAILABILITY: INJURY_PAPER_HOLD:MATERIAL_TEAMMATE_STATUS_UNCERTAIN': 1 } });
    assert.equal(d.gates.perGame[0].bothEVPositive, 4, 'raw count: both EVs positive regardless of price or fair-price gate');
    assert.equal(firstFailure({ odds: 1.9, fair: 0.5, shrunkEV: 0.1, conservativeEV: 0.1, ready: true } as any), 'PASSED_NUMERIC_GATES');
    assert.throws(() => readerDiagnostics(new URLSearchParams('slate=21-12-2026')), /SLATE_MUST_BE_YYYY-MM-DD/);
    const src = readFileSync('src/dashboard/diagnostics.ts', 'utf8'); assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|CREATE|DROP)\b\s/); assert.equal((src.match(/readOnly: true/g) ?? []).length, 3);
  } finally { if (env.db === undefined) delete process.env.EDGELAB_DB; else process.env.EDGELAB_DB = env.db; if (env.j === undefined) delete process.env.EDGELAB_V16_JOURNAL; else process.env.EDGELAB_V16_JOURNAL = env.j; rmSync(dir, { recursive: true, force: true }); }
});
