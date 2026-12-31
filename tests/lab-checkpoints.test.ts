import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../src/core/store'; import type { Event } from '../src/core/domain';
import { M2_POLICY_HASH, M2_ACQUISITION_VERSION, M2_STAGES, AU_STAGES, LAB_CHECKPOINT_KEYS, checkpointDue, stageDeadline, stageCurrent, isLabCheckpoint } from '../src/au-intelligence/policy';
import { M2_STRATEGY, activateM2, assertStrategyStage, issuanceStrategy } from '../src/strategy/m2';
import { seedAU } from '../src/au-intelligence/runtime';
import { ALTERNATE_POLICY_HASH } from '../src/alternate-policy/policy';

// TEST-ONLY fixtures. 12:30 Melbourne (AEDT, UTC+11) tip = 01:30Z; 09:00 Melbourne = 22:00Z the day before.
const at = '2026-12-11T06:00:00.000Z';
const event = (i: number, startsAt: string): Event => ({ id: 'TEST-ONLY-CP-' + i, league: 'NBA', season: '2026', homeId: 'TEST-H-' + i, awayId: 'TEST-A-' + i, home: 'Test home', away: 'Test away', startsAt });
const base = { id: 'TEST-ONLY-GRANT', strategy: M2_STRATEGY, eventIds: [], futureNBA: true, approvedAt: at, expiresAt: '2026-12-20T00:00:00.000Z', maxCreditsPerMonth: 18000, maxRequestsPerMonth: 3000, bookmakers: ['sportsbet', 'neds', 'ladbrokes_au'], acquisition: { version: M2_ACQUISITION_VERSION, policyHash: M2_POLICY_HASH, regions: 'au' } };
const grant = { ...base, stages: [...AU_STAGES, ...M2_STAGES.map(s => s.key), ...LAB_CHECKPOINT_KEYS] }, without = { ...base, stages: [...AU_STAGES, ...M2_STAGES.map(s => s.key)] };
function begin(s: Store, g: any) { s.set('production:m1-trial', { enabled: true, protocol: { modelId: 'TEST-ONLY-FROZEN-M1' } }); return activateM2(s, at, g, ALTERNATE_POLICY_HASH); }
const put = (s: Store, e: Event) => s.set('live:fixture:' + e.id, { event: e, status: 'scheduled', source: { retrievedAt: at } });
const jobs = (s: Store) => s.db.prepare("SELECT * FROM recurring_market_jobs WHERE stage LIKE 'C-%' ORDER BY event_id,stage").all() as any[];

test('checkpoint times follow Melbourne wall clock on the slate date, across daylight saving', () => {
  assert.equal(new Date(checkpointDue('2026-12-12T01:30:00.000Z', 'C-0900')).toISOString(), '2026-12-11T22:00:00.000Z', 'AEDT');
  assert.equal(new Date(checkpointDue('2026-12-12T01:30:00.000Z', 'C-1100')).toISOString(), '2026-12-12T00:00:00.000Z');
  assert.equal(new Date(checkpointDue('2027-06-12T03:30:00.000Z', 'C-0900')).toISOString(), '2027-06-11T23:00:00.000Z', 'AEST');
  assert.equal(new Date(stageDeadline('2026-12-12T01:30:00.000Z', 'C-0900')).toISOString(), '2026-12-11T23:00:00.000Z', 'checkpoints/4: 60 minutes');
  assert.equal(new Date(stageDeadline('2026-12-12T00:15:00.000Z', 'C-1100')).toISOString(), '2026-12-12T00:13:00.000Z', 'never past tip minus 2 minutes');
  assert.ok(isLabCheckpoint('C-0900') && !isLabCheckpoint('T-120'));
  assert.equal(new Date(checkpointDue('2026-12-12T01:30:00.000Z', 'C-0730')).toISOString(), '2026-12-11T20:30:00.000Z', '07:30 AEDT');
  assert.equal(new Date(checkpointDue('2027-06-12T03:30:00.000Z', 'C-0730')).toISOString(), '2027-06-11T21:30:00.000Z', '07:30 AEST');
  assert.ok(isLabCheckpoint('C-0500'), 'retired 05:00 jobs queued before the move still validate');
});

test('Lab amendment 15: the 05:00 check moved to 07:30; a grant that still lists C-0500 seeds no new 05:00 checks', () => {
  const s = new Store(':memory:'), old = { ...base, stages: [...AU_STAGES, ...M2_STAGES.map(x => x.key), 'C-1900', 'C-2300', 'C-0500', 'C-0900', 'C-1100'] };
  try {
    begin(s, old); put(s, event(1, '2026-12-12T03:30:00.000Z')); seedAU(s, old, at);
    assert.deepEqual(jobs(s).map(j => j.stage), ['C-0900', 'C-1100', 'C-1900', 'C-2300'], 'no C-0500 and no unlisted C-0730');
  } finally { s.close(); }
});

test('M2 fixtures get the full-slate checks (19:00 and 23:00 the evening before, 07:30, 09:00, 11:00) only when the grant lists them, and only 10+ minutes before tip; idempotent', () => {
  const s = new Store(':memory:');
  try {
    begin(s, grant); put(s, event(1, '2026-12-12T03:30:00.000Z')); put(s, event(2, '2026-12-12T00:05:00.000Z')); put(s, event(3, '2026-12-11T22:05:00.000Z'));
    seedAU(s, grant, at); const first = jobs(s);
    assert.deepEqual(first.map(j => [j.event_id, j.stage]), [['TEST-ONLY-CP-1', 'C-0730'], ['TEST-ONLY-CP-1', 'C-0900'], ['TEST-ONLY-CP-1', 'C-1100'], ['TEST-ONLY-CP-1', 'C-1900'], ['TEST-ONLY-CP-1', 'C-2300'], ['TEST-ONLY-CP-2', 'C-0730'], ['TEST-ONLY-CP-2', 'C-0900'], ['TEST-ONLY-CP-2', 'C-1900'], ['TEST-ONLY-CP-2', 'C-2300'], ['TEST-ONLY-CP-3', 'C-0730'], ['TEST-ONLY-CP-3', 'C-1900'], ['TEST-ONLY-CP-3', 'C-2300']], '11:05 tip has no 11:00 check; 09:05 tip has neither');
    assert.equal(new Date(checkpointDue('2026-12-12T01:30:00.000Z', 'C-1900')).toISOString(), '2026-12-11T08:00:00.000Z', '19:00 AEDT the evening before');
    assert.equal(new Date(checkpointDue('2027-01-01T01:30:00.000Z', 'C-2300')).toISOString(), '2026-12-31T12:00:00.000Z', 'across a month and year end');
    assert.ok(first.every(j => JSON.parse(j.body).researchOnly === true && JSON.parse(j.body).labCheckpoint === 'lab-slate-checkpoints/4'));
    assert.equal(s.db.prepare("SELECT count(*) n FROM recurring_market_jobs WHERE stage LIKE 'T-%'").get()!.n, 12, 'the four regular windows are unchanged');
    seedAU(s, grant, '2026-12-11T06:05:00.000Z'); assert.deepEqual(jobs(s), first);
  } finally { s.close(); }
  const t = new Store(':memory:');
  try { begin(t, without); put(t, event(1, '2026-12-12T03:30:00.000Z')); seedAU(t, without, at); assert.equal(jobs(t).length, 0, 'not authorised: no checks'); } finally { t.close(); }
});

test('checkpoint jobs pass the exact stage scope only inside their window', () => {
  const s = new Store(':memory:');
  try {
    begin(s, grant); const e = event(1, '2026-12-12T03:30:00.000Z'); put(s, e); seedAU(s, grant, at);
    const j = jobs(s).find(x => x.stage === 'C-0900');
    assert.doesNotThrow(() => assertStrategyStage(s, e, j, '2026-12-11T22:10:00.000Z'));
    assert.doesNotThrow(() => assertStrategyStage(s, e, j, '2026-12-11T22:50:00.000Z'), 'checkpoints/4: a 60-minute window, so a check queued behind pre-game refreshes still runs');
    assert.throws(() => assertStrategyStage(s, e, j, '2026-12-11T23:00:00.000Z'), /M2_EXACT_LAB_CHECKPOINT_SCOPE_REQUIRED/);
    // A check seeded before Amendment 17 keeps its stored 20-minute deadline and stays valid inside it; other deadlines are refused.
    const legacy = { ...j, deadline: '2026-12-11T22:20:00.000Z' };
    assert.doesNotThrow(() => assertStrategyStage(s, e, legacy, '2026-12-11T22:10:00.000Z'));
    assert.throws(() => assertStrategyStage(s, e, legacy, '2026-12-11T22:25:00.000Z'), /M2_EXACT_LAB_CHECKPOINT_SCOPE_REQUIRED/);
    assert.throws(() => assertStrategyStage(s, e, { ...j, deadline: '2026-12-11T22:40:00.000Z' }, '2026-12-11T22:10:00.000Z'), /M2_EXACT_LAB_CHECKPOINT_SCOPE_REQUIRED/);
    assert.throws(() => assertStrategyStage(s, e, { ...j, due_at: '2026-12-11T22:01:00.000Z' }, '2026-12-11T22:10:00.000Z'), /M2_EXACT_LAB_CHECKPOINT_SCOPE_REQUIRED/);
    assert.equal(stageCurrent(j, '2026-12-11T22:10:00.000Z'), true); assert.equal(stageCurrent(j, '2026-12-11T22:55:00.000Z'), true); assert.equal(stageCurrent(j, '2026-12-11T23:05:00.000Z'), false);
  } finally { s.close(); }
});

test('a checkpoint price can never become a live pick', () => {
  const s = new Store(':memory:');
  try {
    begin(s, grant); const e = event(1, '2026-12-12T03:30:00.000Z'); put(s, e); seedAU(s, grant, at);
    const j = jobs(s).find(x => x.stage === 'C-0900'), q = { event: e, retrievedAt: '2026-12-11T22:10:00.000Z', quotedAt: '2026-12-11T22:10:00.000Z', decimalOdds: 2 } as any;
    assert.throws(() => issuanceStrategy(s, q, '2026-12-11T22:10:00.000Z', { forecast: { id: 'TEST-ONLY-F' }, market: { jobId: j.id } }), /M2_LAB_CHECKPOINT_PAPER_ONLY/);
  } finally { s.close(); }
});

test('checkpoints/4: the window is 60 minutes and never runs past 2 minutes before tip (31 Dec 2026 early-tip slate)', () => {
  // 11:00 check on 31 Dec 2026 Melbourne = 00:00Z; games at 01:00Z, 02:00Z and 03:00Z expired at 00:20Z under /3.
  for (const [tip, deadline] of [['2026-12-31T01:00:00.000Z', '2026-12-31T00:58:00.000Z'], ['2026-12-31T02:00:00.000Z', '2026-12-31T01:00:00.000Z'], ['2026-12-31T03:00:00.000Z', '2026-12-31T01:00:00.000Z'], ['2026-12-31T00:30:00.000Z', '2026-12-31T00:28:00.000Z']])
    assert.equal(new Date(stageDeadline(tip, 'C-1100')).toISOString(), deadline, tip);
  assert.equal(new Date(stageDeadline('2026-12-31T02:00:00.000Z', 'C-1900')).toISOString(), '2026-12-30T09:00:00.000Z', '19:00 check open until 20:00');
});
