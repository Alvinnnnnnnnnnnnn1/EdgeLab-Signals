import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { installLive, type LiveBet } from '../src/delivery/live-alerts';
import { recordPlacement, recordNotPlaced, latestPlacements, placedLedger, isPlacement } from '../src/delivery/live-placements';

// TEST-ONLY alert rows; nothing is sent.
function seed(s: Store, id: string, state = 'accepted') {
  installLive(s);
  s.db.prepare("INSERT INTO live_alerts(id,kind,strategy,evaluation_id,slate,registered_at,starts_at,odds,conservative_ev,stake_aud,skipped,rank,queued_at,approval_hash,text,state) VALUES (?,'bet','agreement',?,?,?,?,?,?,?,0,1,?,?,?,?)")
    .run(id, 'TEST-ONLY-' + id, '2026-12-31', '2026-12-30T12:12:00.000Z', '2026-12-31T02:00:00.000Z', 2.05, 0.03, 80, '2026-12-30T12:12:32.580Z', 'h', 'TEST ONLY', state);
}
const bet = (id: string, x: Partial<LiveBet> = {}): LiveBet => ({ id, evaluationId: 'TEST-ONLY-' + id, slate: '2026-12-31', registeredAt: '2026-12-30T12:12:00.000Z', startsAt: '2026-12-31T02:00:00.000Z', odds: 2.05, stakeAUD: 80, state: 'accepted', result: null, profitAUD: null, settled: false, text: 'TEST ONLY', ...x });

test('a different placement is recorded beside a sent alert, never changes it, and the latest record counts', () => {
  const s = new Store(':memory:');
  try {
    seed(s, 'aaaa1111TESTONLY');
    const p = recordPlacement(s, { alert: 'aaaa1111', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T13:45:00.000Z');
    assert.equal(p.source, 'owner-reported');
    assert.equal(s.db.prepare('SELECT odds FROM live_alerts').get()!.odds, 2.05, 'the alert is unchanged');
    recordPlacement(s, { alert: 'aaaa1111', side: 'under', line: 9.5, odds: 1.7, stakeAUD: 80, bookmaker: 'dabble_au', note: 'TEST correction' }, '2026-12-30T13:50:00.000Z');
    const latest = latestPlacements(s).get('aaaa1111TESTONLY'); assert.ok(isPlacement(latest) && latest.odds === 1.7);
    recordNotPlaced(s, { alert: 'aaaa1111' }, '2026-12-30T13:55:00.000Z'); assert.equal(isPlacement(latestPlacements(s).get('aaaa1111TESTONLY')), false, 'a later not-placed record wins');
    for (const t of ['live_placements', 'live_not_placed']) { assert.throws(() => s.db.prepare(`UPDATE ${t} SET note='x'`).run(), /immutable/); assert.throws(() => s.db.prepare(`DELETE FROM ${t}`).run(), /immutable/); }
    for (const bad of [{ alert: 'nope' }, { alert: '' }, { odds: 1 }, { stakeAUD: 0 }]) assert.throws(() => recordPlacement(s, { alert: 'aaaa1111', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au', ...bad }, '2026-12-30T14:00:00.000Z'));
    assert.throws(() => recordNotPlaced(s, { alert: 'aaaa1111' }, '2026-12-30T12:00:00.000Z'), /BEFORE_ALERT/);
  } finally { s.close(); }
});

test('only sent alerts take records', () => {
  const s = new Store(':memory:');
  try { seed(s, 'bbbb2222TESTONLY', 'expired'); assert.throws(() => recordNotPlaced(s, { alert: 'bbbb2222' }, '2026-12-30T13:45:00.000Z'), /NOT_SENT/); } finally { s.close(); }
});

test('every sent alert is assumed placed as alerted unless recorded otherwise', () => {
  const s = new Store(':memory:');
  try {
    for (const id of ['a1TESTONLY', 'a2TESTONLY', 'a3TESTONLY']) seed(s, id);
    const p = recordPlacement(s, { alert: 'a2', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T13:45:00.000Z');
    recordNotPlaced(s, { alert: 'a3' }, '2026-12-30T13:45:00.000Z');
    const bets = [bet('a1TESTONLY', { odds: 1.8, stakeAUD: 100, result: 'won', profitAUD: 80, settled: true }), bet('a2TESTONLY'), bet('a3TESTONLY', { result: 'lost', profitAUD: -80, settled: true }), bet('a4TESTONLY', { state: 'expired' })];
    // 9 assists: the alert (under 8.5) loses, the placed bet (under 9.5 @1.68) wins 0.68 units.
    const l = placedLedger(bets, latestPlacements(s), new Map([[p.id, { result: 'won', units: 0.68 }]]));
    assert.deepEqual(l.list.map(b => b.how), ['as-alerted', 'different', 'not-placed'], 'expired alerts are left out');
    assert.deepEqual([l.bets, l.asAlerted, l.different, l.notPlaced, l.won, l.lost, l.pending, l.stakedAUD, l.profitAUD], [2, 1, 1, 1, 2, 0, 0, 180, 134.4]);
    assert.equal(placedLedger(bets, latestPlacements(s), new Map()).pending, 1, 'a different bet stays pending until graded');
  } finally { s.close(); }
});
