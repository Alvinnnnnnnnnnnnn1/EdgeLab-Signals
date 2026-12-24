import test from 'node:test'; import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/core/store'; import type { Event, Quote } from '../src/core/domain';
import { historyGuard, overdueFinals, STALE_HISTORY } from '../src/research/reliability/stale-history';
import { labWriter, familyKey, type LabRecord } from '../src/strategy-lab/writer';
import { readFileSync } from 'node:fs';
import { LAB_HISTORY_GATE, LAB_HISTORY_GATE_HASH, LAB_PREREGISTRATION_PATH, PER_EVALUATION_IDS } from '../src/strategy-lab/policy';

// TEST-ONLY fixtures: team T plays at 00:00Z on 20, 21 and 22 Dec; another team plays on 21 Dec.
const ev = (id: string, home: string, away: string, startsAt: string): Event => ({ id: 'TEST-ONLY-' + id, league: 'NBA', season: '2026', homeId: home, awayId: away, home: 'Home ' + home, away: 'Away ' + away, startsAt });
const g20 = ev('G20', 'T', 'X', '2026-12-20T00:00:00.000Z'), g21 = ev('G21', 'Y', 'T', '2026-12-21T00:00:00.000Z'), g22 = ev('G22', 'T', 'Z', '2026-12-22T00:00:00.000Z'), other = ev('O21', 'A', 'B', '2026-12-21T00:00:00.000Z');
const put = (s: Store, e: Event, status = 'scheduled') => s.set('live:fixture:' + e.id, { event: e, status, source: { retrievedAt: e.startsAt } });
const box = (s: Store, e: Event) => s.db.prepare('INSERT INTO logs VALUES(?,?,?,?,?)').run('TEST-ONLY-LOG-' + e.id, e.id, 'TEST-ONLY-P', e.startsAt, '{}');

test('the guard names the team’s most recent finished game only while its box score is missing', () => {
  const s = new Store(':memory:');
  try {
    for (const e of [g20, g21, g22, other]) put(s, e); box(s, g20);
    const at = '2026-12-21T12:00:00.000Z';
    assert.equal(historyGuard(s, at).previousGameMissing('T', g22.startsAt), g21.id, '21 Dec finished, not loaded');
    assert.equal(historyGuard(s, at).previousGameMissing('Z', g22.startsAt), null, 'no earlier game for Z');
    assert.equal(historyGuard(s, '2026-12-21T02:30:00.000Z').previousGameMissing('T', g22.startsAt), null, 'still within the 3-hour finish allowance: the 20 Dec game counts, and it is loaded');
    box(s, g21); assert.equal(historyGuard(s, at).previousGameMissing('T', g22.startsAt), null, 'loaded: no hold');
    assert.equal(historyGuard(s, '2026-12-28T00:00:00.000Z').previousGameMissing('T', '2026-12-29T00:00:00.000Z'), g22.id, 'within the 7-day lookback');
    assert.equal(historyGuard(s, '2027-01-05T00:00:00.000Z').previousGameMissing('T', '2027-01-06T00:00:00.000Z'), null, 'older than the lookback: never holds a team indefinitely');
    put(s, g22, 'postponed'); assert.equal(historyGuard(s, '2026-12-28T00:00:00.000Z').previousGameMissing('T', '2026-12-29T00:00:00.000Z'), null, 'postponed fixtures are skipped');
  } finally { s.close(); }
});

test('overdue finals: only games 6 hours past the estimated finish, inside the lookback, with no box score', () => {
  const s = new Store(':memory:');
  try {
    for (const e of [g20, g21, g22, other]) put(s, e); box(s, g20);
    assert.deepEqual(overdueFinals(s, '2026-12-21T08:59:00.000Z').map(x => x.eventId), [], 'tip + 3 h + 6 h not yet reached');
    const late = overdueFinals(s, '2026-12-22T10:00:00.000Z');
    assert.deepEqual(late.map(x => x.eventId), [g21.id, other.id, g22.id]);
    assert.equal(late[0].hoursOverdue, 31); assert.equal(late[0].game, 'Away T at Home Y');
    box(s, g21); assert.deepEqual(overdueFinals(s, '2026-12-22T10:00:00.000Z').map(x => x.eventId), [other.id, g22.id]);
  } finally { s.close(); }
});

const allPass = () => Object.fromEntries(PER_EVALUATION_IDS.map(id => [id, { pass: true, gate: null, single: null, shrunkEV: 0.05, conservativeEV: 0.01, claimed: 0.56 }]));
const quote = (i: number): Quote => ({ event: { ...g22 }, playerId: 'TEST-ONLY-P' + i, teamId: 'T', player: 'TEST ' + i, prop: 'points', line: 10.5, side: 'over', decimalOdds: 1.9, bookmaker: 'sportsbet' }) as unknown as Quote;
const rec = (i: number, x: Partial<LabRecord>): LabRecord => ({ evaluationId: 'TEST-ONLY-ev-' + i, at: '2026-12-21T23:30:00.000Z', quote: quote(i), sourceReady: true, dataGate: null, holdOnly: false, lab: allPass() as any, ...x });

test('Lab writer: a stale player is held from every strategy, including the one that ignores injury holds', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, '2026-12-21T23:30:00.000Z');
  w.add(rec(1, { staleHistory: g21.id })); w.add(rec(2, { staleHistory: g21.id, sourceReady: false, holdOnly: true, dataGate: 'CURRENT_CONTEXT_AVAILABILITY' })); w.add(rec(3, { staleHistory: null })); w.flush();
  const picks = db.prepare('SELECT strategy,family_key FROM lab_picks').all() as { strategy: string; family_key: string }[];
  assert.ok(picks.length > 0 && picks.every(p => p.family_key === familyKey(quote(3))), 'only the up-to-date player is picked');
  const counts = JSON.parse((db.prepare("SELECT body FROM lab_gate_counts WHERE strategy='no-injury-holds'").get() as { body: string }).body);
  assert.equal(counts.gates.LAB_PREVIOUS_GAME_NOT_LOADED, 2);
  assert.equal(LAB_HISTORY_GATE.version, STALE_HISTORY.version);
  assert.ok(readFileSync(LAB_PREREGISTRATION_PATH, 'utf8').includes(LAB_HISTORY_GATE_HASH), 'Amendment 5 names the gate hash');
  db.close();
});
