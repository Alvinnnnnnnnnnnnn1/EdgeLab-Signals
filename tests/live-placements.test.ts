import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { installLive } from '../src/delivery/live-alerts';
import { recordPlacement, latestPlacements, placedLedger } from '../src/delivery/live-placements';

// TEST-ONLY alert rows; nothing is sent.
function seed(s: Store, state = 'accepted') {
  installLive(s);
  s.db.prepare("INSERT INTO live_alerts(id,kind,strategy,evaluation_id,slate,registered_at,starts_at,odds,conservative_ev,stake_aud,skipped,rank,queued_at,approval_hash,text,state) VALUES (?,'bet','agreement',?,?,?,?,?,?,?,0,1,?,?,?,?)")
    .run('c98c26c0TESTONLY', 'TEST-ONLY-e1', '2026-12-31', '2026-12-30T12:12:00.000Z', '2026-12-31T02:00:00.000Z', 2.05, 0.03, 80, '2026-12-30T12:12:32.580Z', 'h', 'TEST ONLY', state);
}

test('a placement is recorded beside a sent alert, never changes it, and the latest correction counts', () => {
  const s = new Store(':memory:');
  try {
    seed(s);
    const p = recordPlacement(s, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T13:45:00.000Z');
    assert.equal(p.source, 'owner-reported');
    assert.equal(s.db.prepare("SELECT odds FROM live_alerts").get()!.odds, 2.05, 'the alert is unchanged');
    assert.throws(() => s.db.prepare('UPDATE live_placements SET odds=2').run(), /immutable/);
    assert.throws(() => s.db.prepare('DELETE FROM live_placements').run(), /immutable/);
    recordPlacement(s, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.7, stakeAUD: 80, bookmaker: 'dabble_au', note: 'TEST correction' }, '2026-12-30T13:50:00.000Z');
    assert.equal(latestPlacements(s).get('c98c26c0TESTONLY')!.odds, 1.7);
    for (const bad of [{ alert: 'nope' }, { odds: 1 }, { stakeAUD: 0 }]) assert.throws(() => recordPlacement(s, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au', ...bad }, '2026-12-30T14:00:00.000Z'));
    assert.throws(() => recordPlacement(s, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T12:00:00.000Z'), /BEFORE_ALERT/);
  } finally { s.close(); }
});

test('only sent alerts take placements; the placed ledger grades at the placed line and price', () => {
  const s = new Store(':memory:');
  try {
    seed(s, 'expired'); assert.throws(() => recordPlacement(s, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T13:45:00.000Z'), /NOT_SENT/);
  } finally { s.close(); }
  const s2 = new Store(':memory:');
  try {
    seed(s2); const p = recordPlacement(s2, { alert: 'c98c26c0', side: 'under', line: 9.5, odds: 1.68, stakeAUD: 80, bookmaker: 'dabble_au' }, '2026-12-30T13:45:00.000Z');
    const rows = s2.db.prepare('SELECT * FROM live_alerts').all() as any;
    // 9 assists: the alert (under 8.5) loses, the placed bet (under 9.5 @1.68) wins 0.68 units.
    const l = placedLedger(rows, latestPlacements(s2), new Map([[p.id, { result: 'won', units: 0.68 }]]));
    assert.deepEqual([l.bets, l.won, l.lost, l.profitAUD, l.list[0].line], [1, 1, 0, 54.4, 9.5]);
    assert.equal(placedLedger(rows, latestPlacements(s2), new Map()).pending, 1);
  } finally { s2.close(); }
});
