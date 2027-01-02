// Strategy Lab (owner decision 21 Dec 2026): strategy rules, storage bound, selection, review maths and reader routes.
// Synthetic intermediates and in-memory databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { unitReturn } from '../src/alternate-policy/returns';
import { shrinkProbabilities } from '../src/alternate-policy/shrinkage';
import { ALTERNATE_POLICY } from '../src/alternate-policy/policy';
import { LAB_STRATEGIES, LAB_IDS, LAB_POLICY_HASHES, LAB_COMMON, HOLM_FAMILY, PER_EVALUATION_IDS, LAB_STORAGE_ALERT_BYTES_PER_DAY, LAB_RETIRED, LAB_PREREGISTRATION_PATH, LAB_PREREGISTRATION_HASH, LAB_ANALYSIS_CODE, LAB_ANALYSIS_CODE_HASH, LAB_POLICY_HASH } from '../src/strategy-lab/policy';
import { labVerdicts, clearUnder, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { labWriter, inWindows, coinDraw, melbourneDay, inMorningWindow, familyKey, type LabRecord } from '../src/strategy-lab/writer';
import { selectPicks, legacyAllocation, type LabPick } from '../src/strategy-lab/read';
import { holm, studentUpper, clusteredOneSided, labCheckpoints, promotionTest, reviewStatus, incompleteBeta } from '../src/strategy-lab/review';
import { readerLab, readerJSON, ReaderError } from '../src/dashboard/reader';
import { permitted } from '../scripts/dashboard-gateway.mjs';
import type { ComparisonPick } from '../src/dashboard/same-quote';
import type { Quote } from '../src/core/domain';

const FAIR = 0.5, ODDS = 1.9;
const gates = (over: Partial<Record<string, boolean>> = {}) => ['CORE_MINIMUM_PRICE', 'PROJECTION_CURRENT_HISTORY', 'PROJECTION_TEAM_CONTINUITY', 'PROJECTION_ACTUAL_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: over[code] ?? true }));
const p = (win: number, push = 0): P => ({ win, push, loss: 1 - win - push });
const scenarios = (centre: number) => Array.from({ length: 64 }, (_, i) => p(centre - 0.1 + 0.2 * i / 63));
function inputs(x: Partial<LabInputs> = {}): LabInputs {
  return { odds: ODDS, side: 'over', alternate: false, gates: gates(), raw: p(0.6), rawScenarios: scenarios(0.6), legacy: p(0.6), applyWith: (v, w) => shrinkProbabilities(v, FAIR, w), ...x };
}
const ev = (v: P) => unitReturn(ODDS, v).expected;
const consAt = (s: P[], f: (v: P) => P) => { const e = s.map(v => ev(f(v))).sort((a, b) => a - b); return e[Math.floor((e.length - 1) * .25)]; };

test('policy: thirty-three fixed strategies (three retired, eight Opus, one parlay leg pool), one frozen hash each, never fitted, nineteen in the Holm family', () => {
  assert.equal(LAB_STRATEGIES.length, 33); assert.deepEqual(LAB_STRATEGIES.map(s => s.n), Array.from({ length: 33 }, (_, i) => i + 1));
  assert.equal(new Set(LAB_IDS).size, 33); assert.equal(new Set(Object.values(LAB_POLICY_HASHES)).size, 33);
  assert.deepEqual(Object.keys(LAB_RETIRED).sort(), ['best-3', 'legacy-a', 'volume']);
  // Amendment 2 left the original fourteen hashes unchanged.
  assert.equal(LAB_POLICY_HASHES.volume, '1cf216fd27cd4618eebd0545964179b6000e2cfd825b28e093' + LAB_POLICY_HASHES.volume.slice(50));
  assert.ok(readFileSync(LAB_PREREGISTRATION_PATH, 'utf8').split('## 3. Review')[0].includes(LAB_POLICY_HASHES.strict), 'original table hash still current');
  for (const h of Object.values(LAB_POLICY_HASHES)) assert.match(h, /^[a-f0-9]{64}$/);
  assert.equal(LAB_COMMON.alternatePolicy, ALTERNATE_POLICY.version, 'bound alternate policy version'); assert.equal(LAB_COMMON.fittedToOutcomes, false); assert.equal(LAB_COMMON.automaticPromotion, false);
  assert.deepEqual(HOLM_FAMILY, LAB_IDS.filter(id => !['coin-flip', 'volume', 'best-3', 'legacy-a'].includes(id) && !id.startsWith('opus-') && id !== 'steady-leg')); assert.equal(HOLM_FAMILY.length, 19);
  const spec = Object.fromEntries(LAB_STRATEGIES.filter(s => !s.group).map(s => [s.id, [s.weight, s.conservativeGate]]));
  assert.deepEqual(spec, { 'legacy-a': [null, true], 'legacy-b': [null, true], strict: [0.2, true], 'no-pessimistic': [0.2, false], 'model-30': [0.3, true], volume: [0.5, false], 'best-3': [0.5, false], 'big-edge': [0.3, true], 'no-injury-holds': [0.2, false], 'unders-only': [0.2, false], agreement: [0.3, true], 'late-price': [0.2, false], 'alt-lines': [0.3, true], 'coin-flip': [null, false], 'price-edge': [null, false], 'price-model': [0.2, false] , 'legacy-a-v2': [null, true], 'sharp-consensus': [null, false], 'agreement-clear-unders': [0.3, true], 'agreement-capped': [0.3, true], 'agreement-trade-teammates': [0.3, true], 'unders-only-150': [0.2, false], 'price-edge-150': [null, false] });
  assert.deepEqual(PER_EVALUATION_IDS, LAB_IDS.filter(id => !['best-3', 'volume', 'legacy-a'].includes(id)));
});

test('pre-registration and review code are pinned by content', () => {
  assert.equal(createHash('sha256').update(readFileSync(LAB_PREREGISTRATION_PATH)).digest('hex'), LAB_PREREGISTRATION_HASH, 'pre-registration changed: record an amendment');
  const code = createHash('sha256'); for (const f of LAB_ANALYSIS_CODE) code.update(readFileSync(f)); assert.equal(code.digest('hex'), LAB_ANALYSIS_CODE_HASH, 'pre-registered review code changed: record an amendment');
  const doc = readFileSync(LAB_PREREGISTRATION_PATH, 'utf8'); for (const h of [...Object.values(LAB_POLICY_HASHES), LAB_POLICY_HASH, LAB_ANALYSIS_CODE_HASH]) assert.ok(doc.includes(h), 'document names ' + h);
});

test('strategy rules: shrinkage weights, conservative gate, legacy without shrinkage, big edge, side and agreement', () => {
  const x = inputs(), v = labVerdicts(x), at = (w: number) => (u: P) => shrinkProbabilities(u, FAIR, w);
  // Central EVs at each weight from the same raw probability.
  assert.ok(Math.abs(v.strict!.shrunkEV - ev(at(0.2)(x.raw))) < 1e-12); assert.ok(Math.abs(v['model-30']!.shrunkEV - ev(at(0.3)(x.raw))) < 1e-12); assert.equal(v.volume, undefined, 'retired: no verdict');
  assert.ok(Math.abs(v['legacy-a-v2']!.shrunkEV - ev(x.raw)) < 1e-12, 'M2 v2.1.0: no shrinkage'); assert.equal(v['legacy-a'], undefined, 'retired: no verdict');
  assert.ok(Math.abs(v['model-30']!.conservativeEV - consAt(x.rawScenarios as P[], at(0.3))) < 1e-12);
  // raw 0.60 at 1.90 against a 0.50 fair price: w 0.2 central EV < 0, w 0.3 and 0.5 > 0.
  assert.ok(v.strict!.shrunkEV < 0 && v['model-30']!.shrunkEV > 0);
  assert.equal(v.strict!.pass, false); assert.equal(v.strict!.gate, 'ALT_MODEL_EV'); assert.equal(v['no-pessimistic']!.gate, 'ALT_MODEL_EV', 'central EV > 0 still required');
  assert.equal(v['model-30']!.pass, v['model-30']!.conservativeEV > 0);
  assert.equal(v['big-edge']!.pass, false); assert.ok(['LAB_MIN_SHRUNK_EV', 'PROJECTION_CONSERVATIVE_EV'].includes(v['big-edge']!.gate!));
  assert.equal(v['legacy-a-v2']!.pass, true); assert.equal(v['legacy-b']!.pass, true);
  assert.equal(v['unders-only']!.gate, 'ALT_MODEL_EV'); assert.equal(labVerdicts(inputs({ raw: p(0.75), rawScenarios: scenarios(0.75) }))['unders-only']!.gate, 'LAB_SIDE_UNDER');
  assert.equal(labVerdicts(inputs({ side: 'under', raw: p(0.75), rawScenarios: scenarios(0.75) }))['unders-only']!.pass, true);
  // Agreement: both models above break-even (1/1.9 = 52.6%), average probability, w 0.3.
  const disagree = labVerdicts(inputs({ raw: p(0.75), rawScenarios: scenarios(0.75), legacy: p(0.5) })).agreement!; assert.equal(disagree.gate, 'LAB_MODELS_AGREE');
  const agree = labVerdicts(inputs({ raw: p(0.75), rawScenarios: scenarios(0.75), legacy: p(0.65) })).agreement!;
  assert.ok(Math.abs(agree.shrunkEV - ev(at(0.3)(p(0.70)))) < 1e-12, 'average of 0.75 and 0.65, shrunk with w 0.3'); assert.equal(agree.pass, agree.conservativeEV > 0);
  // Without a fair price: shrunk strategies fail MARKET_FAIR_REFERENCE; v2.1.0 rules do not use one.
  const nofair = labVerdicts(inputs({ gates: gates({ MARKET_FAIR_REFERENCE: false }), applyWith: u => u }));
  assert.equal(nofair.strict!.pass, false); assert.equal(nofair['no-pessimistic']!.gate, 'MARKET_FAIR_REFERENCE'); assert.equal(nofair['legacy-a-v2']!.pass, true); assert.equal(nofair['coin-flip']!.gate, 'MARKET_FAIR_REFERENCE');
  // Near misses name the only failing gate.
  assert.equal(v.strict!.single, v.strict!.conservativeEV > 0 ? 'ALT_MODEL_EV' : null);
});

test('alternates: only Alt lines may take them (ALT_LINES_SUSPENDED set aside); the control is standard-only', () => {
  const v = labVerdicts(inputs({ alternate: true, raw: p(0.75), rawScenarios: scenarios(0.75), gates: [...gates(), { code: 'ALT_LINES_SUSPENDED', pass: false }] }));
  for (const id of PER_EVALUATION_IDS) if (id !== 'alt-lines') { assert.equal(v[id]!.pass, false, id); assert.equal(v[id]!.gate, 'LAB_STANDARD_ONLY', id); }
  assert.equal(v['alt-lines']!.pass, v['alt-lines']!.conservativeEV > 0 && v['alt-lines']!.shrunkEV > 0);
  const min = labVerdicts(inputs({ gates: gates({ CORE_MINIMUM_PRICE: false }) })); assert.equal(min['coin-flip']!.gate, 'CORE_MINIMUM_PRICE'); assert.equal(labVerdicts(inputs())['coin-flip']!.pass, true);
});

const START = '2026-12-22T02:10:00.000Z';
function quote(i: number, x: Partial<Quote> = {}): Quote {
  return { event: { id: 'TEST-E' + (i % 4), league: 'NBA', season: '2026', homeId: 'h', awayId: 'a', home: 'H', away: 'A', startsAt: START }, playerId: 'TEST-P' + i, teamId: 't', player: 'TEST ' + i, prop: 'points', line: 10.5, side: 'over', decimalOdds: 1.9, bookmaker: 'sportsbet', ...x } as unknown as Quote;
}
const allPass = () => Object.fromEntries(PER_EVALUATION_IDS.map(id => [id, { pass: true, gate: null, single: null, shrunkEV: 0.05, conservativeEV: 0.01, claimed: 0.56 }]));
const rec = (i: number, at: string, x: Partial<LabRecord> = {}, q: Partial<Quote> = {}): LabRecord => ({ evaluationId: 'TEST-ev-' + i + '-' + at, at, quote: quote(i, q), sourceReady: true, dataGate: null, holdOnly: false, lab: allPass() as any, ...x });
const picksOf = (db: DatabaseSync, id: string) => db.prepare('SELECT * FROM lab_picks WHERE strategy=?').all(id) as any[];

test('writer: pre-tip, morning window, late window, injury holds, coin side; first pass per family; gate counts', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, START);
  assert.equal(inMorningWindow('2026-12-21T22:30:00.000Z'), true, '09:30 Melbourne'); assert.equal(inMorningWindow('2026-12-22T00:00:00.000Z'), false, '11:00 Melbourne is outside'); assert.equal(melbourneDay(START), '2026-12-22');
  w.add(rec(1, '2026-12-21T22:30:00.000Z')); // morning, early
  w.add(rec(1, '2026-12-22T01:50:00.000Z')); // same family, later: never replaces the first
  w.add(rec(2, '2026-12-22T01:50:00.000Z')); // 20 minutes before tip
  w.add(rec(3, '2026-12-22T02:20:00.000Z')); // after tip
  w.add(rec(4, '2026-12-22T01:00:00.000Z', { sourceReady: false, dataGate: 'CURRENT_CONTEXT_AVAILABILITY', holdOnly: true }));
  w.add(rec(5, '2026-12-22T01:00:00.000Z', { sourceReady: false, dataGate: 'ORIGINAL_QUOTE_CLOCK', holdOnly: false }));
  w.flush();
  const fam = (i: number) => familyKey(quote(i));
  assert.deepEqual(picksOf(db, 'strict').map(r => r.family_key).sort(), [fam(1), fam(2)].sort());
  assert.equal(picksOf(db, 'strict').find(r => r.family_key === fam(1)).evaluation_id, 'TEST-ev-1-2026-12-21T22:30:00.000Z', 'first qualifying evaluation');
  assert.deepEqual(picksOf(db, 'legacy-a'), [], 'retired: no new picks'); assert.deepEqual(picksOf(db, 'legacy-a-v2'), [], 'nothing evaluated inside 09:00-09:20 or 11:00-11:20');
  assert.deepEqual(picksOf(db, 'late-price').map(r => r.family_key).sort(), [fam(1), fam(2)].sort(), 'only the last 45 minutes: family 1 first counts at 01:50');
  assert.equal(picksOf(db, 'late-price').find(r => r.family_key === fam(1)).evaluation_id, 'TEST-ev-1-2026-12-22T01:50:00.000Z');
  assert.deepEqual(picksOf(db, 'no-injury-holds').map(r => r.family_key).sort(), [fam(1), fam(2), fam(4)].sort(), 'a hold alone is set aside; a stale quote is not');
  const coin = picksOf(db, 'coin-flip'); for (const r of coin) assert.equal(r.side, coinDraw('2026-12-22', r.family_key).side);
  const counts = (id: string) => JSON.parse((db.prepare('SELECT body FROM lab_gate_counts WHERE strategy=?').get(id) as { body: string }).body);
  const s = counts('strict'); assert.equal(s.evaluations, 6); assert.equal(s.gates.LAB_PRE_TIP, 1); assert.equal(s.gates.CURRENT_CONTEXT_AVAILABILITY, 1); assert.equal(s.gates.ORIGINAL_QUOTE_CLOCK, 1); assert.equal(s.newPicks, 2); assert.equal(s.passes, 3);
  assert.equal(counts('legacy-a-v2').gates.LAB_CHECKPOINT_WINDOW, 5); assert.equal(counts('late-price').gates.LAB_LATE_WINDOW, 3);
  assert.equal(db.prepare('SELECT count(*) n FROM lab_gate_counts').get()!.n, PER_EVALUATION_IDS.length, 'one aggregate per strategy per slate');
  w.add(rec(6, '2026-12-22T01:55:00.000Z')); w.flush(); assert.equal(counts('strict').evaluations, 7, 'later batches fold into the same aggregate');
  db.close();
});

test('storage bound: pick rows grow with families, not evaluations, and stay far below 50 MB a day', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, START), families = 600;
  // An extreme slate: 30,000 passing evaluations over 600 families, every strategy passing every time (real slates pass far fewer).
  for (let k = 0; k < 50; k++) { for (let i = 0; i < families; i++) w.add(rec(i, new Date(Date.parse('2026-12-21T20:00:00.000Z') + k * 60000).toISOString())); w.flush(); }
  const rows = db.prepare('SELECT count(*) n FROM lab_picks').get()!.n as number; assert.ok(rows <= PER_EVALUATION_IDS.length * families, 'at most one row per strategy and family');
  const bytes = (db.prepare('SELECT sum(json_extract(body,\'$.bytes\'))+sum(length(body)) b FROM lab_gate_counts').get() as { b: number }).b;
  assert.ok(bytes < 5 * 1024 * 1024, `about ${Math.round(bytes / 1024)} KB for the slate`); assert.ok(bytes < LAB_STORAGE_ALERT_BYTES_PER_DAY);
  assert.equal(db.prepare('SELECT count(*) n FROM lab_gate_counts').get()!.n, PER_EVALUATION_IDS.length);
  db.close();
});

const row = (strategy: string, i: number, atMs: number, x: Record<string, unknown> = {}) => ({ strategy, family: 'F' + i, evaluationId: strategy + i, eventId: 'E', slate: '2026-12-22', atMs, startsMs: Date.parse(START), odds: 1.9, side: 'over', shrunkEV: 0.01 * i, conservativeEV: 0.01, claimed: 0.55, ...x }) as any;
test('selection: Legacy B 10 per Melbourne day; Best 3 by shrunk EV at the slate cut-off; coin flip 5 per slate by the fixed draw', () => {
  const t0 = Date.parse('2026-12-21T21:00:00.000Z'), cutoff = Date.parse(START) - 15 * 60000;
  const rows = [...Array.from({ length: 15 }, (_, i) => row('legacy-b', i, t0 + i * 60000)), ...Array.from({ length: 6 }, (_, i) => row('volume', i, t0 + i * 60000)), row('volume', 9, cutoff + 60000), ...Array.from({ length: 8 }, (_, i) => row('coin-flip', i, t0 + i * 60000))];
  const counts = new Map([['2026-12-22', { firstStartMs: Date.parse(START) } as any]]), s = selectPicks(rows, counts, Date.parse(START));
  assert.deepEqual(s.get('legacy-b')!.map(r => r.family), Array.from({ length: 10 }, (_, i) => 'F' + i));
  assert.deepEqual(s.get('best-3')!.map(r => r.family).sort(), ['F3', 'F4', 'F5'], 'largest shrunk EV before the cut-off; F9 came after it');
  assert.equal(s.get('volume')!.length, 7);
  assert.equal(selectPicks(rows, counts, cutoff - 1).get('best-3')!.length, 0, 'not chosen before the cut-off');
  const coin = s.get('coin-flip')!.map(r => r.family), ranked = Array.from({ length: 8 }, (_, i) => 'F' + i).sort((a, b) => coinDraw('2026-12-22', a).rank - coinDraw('2026-12-22', b).rank).slice(0, 5);
  assert.deepEqual(coin.sort(), ranked.sort());
});

test('legacy allocation: bounded-paper-allocation/1 on the balance, reserved until settled', () => {
  const mk = (i: number, at: string, result: any): LabPick => ({ id: 'L' + i, at, date: '2026-12-22', slate: '2026-12-22', fixture: 'E', startsAt: START, odds: 2, side: 'over', claimed: 0.55, shrunkEV: 0.1, conservativeEV: 0.1, result, clv: null, stakeAUD: null, units: null, stakeProfitAUD: null, settledAt: result ? '2026-12-22T03:00:00.000Z' : null, strategy: 'legacy-a', evaluationId: 'L' + i, player: 'T', prop: 'points', line: 1, bookmaker: 'b', market: 'player_points' });
  const a = legacyAllocation([mk(1, '2026-12-21T22:00:00.000Z', 'won'), mk(2, '2026-12-21T22:05:00.000Z', 'lost'), mk(3, '2026-12-21T22:10:00.000Z', null)]);
  // f = 0.1/(2-1) × 0.05 = 0.5% of capital, capped at 0.5%: $25 on $5,000, then $25 on $5,000 less nothing settled yet.
  assert.equal(a.stakes.get('L1'), 2500); assert.equal(a.stakes.get('L2'), 2500); assert.equal(a.stakes.get('L3'), 2500);
  assert.equal(a.balanceAUD, 5000); assert.equal(a.reservedAUD, 25); assert.equal(a.equity.length, 2);
});

test('review maths: Student t tail, cluster-robust one-sided test, Holm step-down', () => {
  assert.ok(Math.abs(studentUpper(2.228, 10) - 0.025) < 5e-4); assert.equal(studentUpper(0, 7), 0.5); assert.ok(Math.abs(studentUpper(-1.812, 10) - 0.95) < 5e-4);
  assert.ok(Math.abs(incompleteBeta(0.5, 2, 2) - 0.5) < 1e-12);
  assert.equal(clusteredOneSided([{ date: 'a', value: 1 }, { date: 'a', value: 2 }]).p, null, 'one date: no test');
  const strong = Array.from({ length: 40 }, (_, i) => ({ date: 'd' + (i % 10), value: 0.02 + (i % 3) * 0.01 })), weak = strong.map(r => ({ ...r, value: r.value - 0.03 }));
  assert.ok(clusteredOneSided(strong).p! < 0.001); assert.ok(clusteredOneSided(weak).p! > 0.5);
  assert.deepEqual(holm({ a: 0.01, b: 0.04, c: 0.03 }), { a: 0.03, c: 0.06, b: 0.06 }); assert.equal(holm({ a: null, b: 0.001 }).a, 1);
});

const cp = (i: number, date: string, result: ComparisonPick['result'], x: Partial<ComparisonPick> = {}): ComparisonPick => ({ id: 'TEST-' + date + '-' + i, at: `${date}T${String(i % 24).padStart(2, '0')}:00:00.000Z`, date, fixture: 'G', odds: 2, claimed: 0.55, result, clv: 0.02 + (i % 5) * 0.002, stakeAUD: 10, ...x });
test('checkpoints at 50, 100 and 250 against Strict and the coin flip; promotion only proposed when all three criteria hold', () => {
  const days = Array.from({ length: 25 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
  const picks = Array.from({ length: 260 }, (_, i) => cp(i, days[i % 25], i % 20 < 11 ? 'won' : 'lost')), strict = days.map((d, i) => cp(i, d, 'lost', { id: 'S' + i })), coin = days.map((d, i) => cp(i, d, i % 2 ? 'won' : 'lost', { id: 'C' + i, clv: -0.01 }));
  const cps = labCheckpoints(picks, strict, coin); assert.deepEqual(cps.map(c => [c.n, c.reached]), [[50, true], [100, true], [250, true]]);
  const c250 = cps[2]; if (!c250.reached) throw Error('unreached');
  assert.ok(c250.vsStrict.flatPerPick.difference! > 0); assert.ok(c250.vsControl.meanCLV.difference! > 0);
  const yes = promotionTest(c250, 0.001)!; assert.equal(yes.proposeForLive, true); assert.equal(yes.automaticPromotion, false); assert.equal(yes.ownerApprovalRequired, true); assert.equal(reviewStatus(cps, yes), 'flagged');
  assert.equal(promotionTest(c250, 0.2)!.proposeForLive, false, 'Holm-adjusted p not below 0.05'); assert.equal(reviewStatus(cps, promotionTest(c250, 0.2)), '250 reached');
  const over = labCheckpoints(picks.map(p => ({ ...p, claimed: 0.7 })), strict, coin)[2]; assert.equal(promotionTest(over, 0.001)!.criteria.claimedWithin5Points, false);
  assert.equal(promotionTest(cps[1], 0.001), null, 'proposed only at 250');
  assert.equal(reviewStatus(labCheckpoints(picks.slice(0, 30), strict, coin), null), 'collecting');
});

test('reader: /api/reader/lab validates the strategy and range, GET only, and the gateway allows it', () => {
  assert.throws(() => readerLab(new URLSearchParams('strategy=nope')), (e: unknown) => e instanceof ReaderError && e.status === 400);
  assert.throws(() => readerLab(new URLSearchParams('strategy=strict&from=2026-01-01&to=2026-12-31')), /RANGE_OVER_62_DAYS/);
  const env = process.env.EDGELAB_V16_JOURNAL; delete process.env.EDGELAB_V16_JOURNAL;
  try {
    const all = readerLab(new URLSearchParams()) as any; assert.equal(all.available, false); assert.equal(all.paused.ownerDecision, '2026-12-21'); assert.equal(all.stakePolicy, 'lab-suggested-stake/2'); assert.match(all.stakePolicyHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(readerLab(new URLSearchParams('strategy=strict&from=2026-12-21&to=2026-12-22')), { strategy: 'strict', available: false });
  } finally { if (env !== undefined) process.env.EDGELAB_V16_JOURNAL = env; }
  assert.equal(readerJSON(new Request('http://x/api/reader/lab?strategy=nope'), p => readerLab(p)).status, 400);
  assert.equal(readerJSON(new Request('http://x/api/reader/lab', { method: 'POST' }), p => readerLab(p)).status, 405);
  assert.equal(permitted('GET', '/api/reader/lab?strategy=volume&from=2026-12-21&to=2026-12-22'), true); assert.equal(permitted('POST', '/api/reader/lab'), false);
});

test('Legacy A v2: every qualifying quote evaluated in the 09:00-09:20 and 11:00-11:20 Melbourne checks, one per family', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, START), at = (t: string) => '2026-12-21T' + t + ':00.000Z';
  w.add(rec(1, at('22:05'))); w.add(rec(2, at('22:19'))); w.add(rec(3, at('22:20'))); // 09:05, 09:19, 09:20 (outside)
  w.add(rec(1, '2026-12-22T00:05:00.000Z')); w.add(rec(4, '2026-12-22T00:10:00.000Z')); // 11:05 (family 1 already taken), 11:10
  w.add(rec(5, '2026-12-22T01:00:00.000Z')); w.flush(); // 12:00: outside both checks
  const got = picksOf(db, 'legacy-a-v2').map(r => r.family_key).sort(), fam = (i: number) => familyKey(quote(i));
  assert.deepEqual(got, [fam(1), fam(2), fam(4)].sort());
  assert.equal(picksOf(db, 'legacy-a-v2').find(r => r.family_key === fam(1)).evaluation_id, 'TEST-ev-1-' + at('22:05'), 'the 09:00 check keeps the family');
  assert.equal(inWindows(at('22:00'), [{ fromMinutes: 540, toMinutes: 560 }]), true);
});

test('amendment 18: Agreement · Clear unders needs an under whose projection, rounded up, is still below the line', () => {
  assert.equal(clearUnder({ side: 'under', projectionMean: 2.0, line: 2.5 }), true);
  assert.equal(clearUnder({ side: 'under', projectionMean: 2.2, line: 2.5 }), false, '2.2 rounds up to 3, above an under 2.5');
  assert.equal(clearUnder({ side: 'under', projectionMean: 8.9, line: 9.5 }), true);
  assert.equal(clearUnder({ side: 'over', projectionMean: 12, line: 9.5 }), false, 'overs never qualify');
  assert.equal(clearUnder({ side: 'under', projectionMean: null, line: 9.5 }), false, 'no projection, no pick');
  const s = LAB_STRATEGIES.find(x => x.id === 'agreement-clear-unders')!;
  assert.equal(s.probability, 'agreement'); assert.equal(s.side, 'under'); assert.equal(s.weight, 0.3); assert.equal(s.conservativeGate, true);
});

test('amendment 19: Agreement · Capped at 2.00 is Agreement with an upper price limit of 2.00', () => {
  const s = LAB_STRATEGIES.find(x => x.id === 'agreement-capped')!;
  assert.equal(s.probability, 'agreement'); assert.equal(s.weight, 0.3); assert.equal(s.conservativeGate, true); assert.equal(s.maxOdds, 2.0); assert.equal(s.side, null);
  assert.ok(HOLM_FAMILY.includes('agreement-capped'));
  assert.equal(LAB_STRATEGIES.filter(x => x.maxOdds !== undefined).map(x => x.id).sort().join(), 'agreement-capped,steady-leg', 'no other strategy gains a cap');
  const strong = { raw: p(0.75), rawScenarios: scenarios(0.75), legacy: p(0.7) };
  for (const odds of [1.9, 2.0, 2.05, 2.3]) {
    const v = labVerdicts(inputs({ ...strong, odds }));
    assert.equal(v.agreement!.pass, true, `Agreement passes at ${odds}`);
    assert.equal(v['agreement-capped']!.pass, odds <= 2.0, `the capped strategy at ${odds}`);
    if (odds > 2.0) assert.equal(v['agreement-capped']!.gate, 'LAB_MAX_ODDS');
    else assert.equal(v['agreement-capped']!.shrunkEV, v.agreement!.shrunkEV);
  }
});
