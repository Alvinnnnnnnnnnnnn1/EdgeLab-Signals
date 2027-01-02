import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configSchema } from '../src/core/config';
import { Store } from '../src/core/store';
import { melbourneInstant, liveAlertWindow } from '../src/research/schedule';
import { enqueueLiveAlerts, dispatchLiveAlerts, liveApproval, liveAlertsHeld, readLiveLedger, liveLedger, type LiveApproval } from '../src/delivery/live-alerts';
import type { LabPick } from '../src/strategy-lab/read';

// TEST-ONLY data throughout; the transport is a mock and nothing is sent.
const config = configSchema.parse({ networkEnabled: true, operatingMode: 'shadow', telegram: { allowlist: ['123'] } });
const ON = { EDGELAB_LIVE_ALERTS: 'on' } as unknown as NodeJS.ProcessEnv, OFF = {} as unknown as NodeJS.ProcessEnv;
const approval: LiveApproval = { version: 'owner-live-approval/2', strategy: 'agreement', approvedAt: '2026-12-29T13:00:00.000Z', firstSlate: '2026-12-31', startingBankrollAUD: 5000, dailyLimitAUD: 500, stopLossPct: 15, ownerInstruction: 'TEST ONLY' };
const T0 = '2026-12-30T08:00:00.000Z', TIP = '2026-12-31T00:00:00.000Z';
const pick = (i: number, x: Partial<LabPick> = {}): LabPick => ({ id: 'TEST-ONLY-e' + i, strategy: 'agreement', evaluationId: 'TEST-ONLY-e' + i, at: T0, date: '2026-12-31', slate: '2026-12-31', fixture: 'TEST-ONLY-g', startsAt: TIP, odds: 1.91, side: 'over', claimed: 0.61, shrunkEV: 0.1, conservativeEV: 0.06 - i * 0.001, result: null, clv: null, stakeAUD: 10, player: 'TEST Player ' + i, prop: 'rebounds', line: 11.5, bookmaker: 'sportsbet', market: 'player_rebounds', settledAt: null, units: null, stakeProfitAUD: null, away: 'Denver Nuggets', home: 'Utah Jazz', team: 'Denver Nuggets', projection: null, ...x }) as LabPick;
const at = (min: number) => new Date(Date.parse(T0) + min * 60000).toISOString();
const mock = () => { const sent: string[] = []; return { sent, transport: { verified: () => true, sendAlert: async (t: string) => { sent.push(t); return { guid: String(sent.length), deliveredAt: null }; } } }; };

test('held without the owner approval, with the switch off or the network off; the approval file is strict', () => {
  assert.equal(liveAlertsHeld(config, null, ON), 'NO_OWNER_LIVE_APPROVAL');
  assert.equal(liveAlertsHeld(config, approval, OFF), 'LIVE_ALERTS_SWITCHED_OFF', 'off unless the service sets the switch');
  assert.equal(liveAlertsHeld(configSchema.parse({ operatingMode: 'shadow' }), approval, ON), 'LIVE_ALERTS_SWITCHED_OFF');
  assert.equal(liveAlertsHeld(config, approval, ON), null);
  const dir = mkdtempSync(join(tmpdir(), 'edgelab-test-')), path = join(dir, 'a.json');
  try {
    assert.equal(liveApproval(path), null);
    writeFileSync(path, JSON.stringify(approval)); assert.deepEqual(liveApproval(path, T0), approval);
    assert.throws(() => liveApproval(path, '2026-12-29T12:00:00.000Z'), /FUTURE/);
    for (const bad of [{ ...approval, dailyLimitAUD: 600 }, { ...approval, stopLossPct: 60 }, { ...approval, strategy: 'nope' }, { ...approval, extra: 1 }]) { writeFileSync(path, JSON.stringify(bad)); assert.throws(() => liveApproval(path, T0)); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only the approved strategy, from the first slate, fresh and before tip; each alert carries the Aggressive and the suggested stake, each under its own daily limit, best value first; a bet neither fits is recorded as skipped, never alerted', async () => {
  const live = new Store(':memory:');
  try {
    const picks = [1, 2, 3, 4, 5].map(i => pick(i)).concat([pick(6, { strategy: 'strict' }), pick(7, { slate: '2026-12-30' }), pick(8, { at: at(-40) }), pick(9, { startsAt: at(3) })]);
    assert.deepEqual(enqueueLiveAlerts(live, config, picks, at(1), approval, ON), { queued: 5, skipped: 0, held: null });
    const rows = live.db.prepare("SELECT evaluation_id e,stake_aud s,suggested_aud g,skipped,rank,state FROM live_alerts LEFT JOIN live_alert_stakes ON alert_id=id WHERE kind='bet' ORDER BY rank").all() as any[];
    // Aggressive: ½ Kelly at 6% EV and 1.91 is about $165, capped at 3% of $5,000 = $150; the 10% slate cap and $500 day
    // leave $50, then nothing. Suggested: ¼ Kelly at a fixed $2,000 is about $30 each, well inside its own $500 day.
    assert.deepEqual(rows.map(r => [r.e, r.s, r.g, r.skipped, r.state]), [['TEST-ONLY-e1', 150, 30, 0, 'pending'], ['TEST-ONLY-e2', 150, 30, 0, 'pending'], ['TEST-ONLY-e3', 150, 30, 0, 'pending'], ['TEST-ONLY-e4', 50, 30, 0, 'pending'], ['TEST-ONLY-e5', 0, 30, 0, 'pending']]);
    assert.deepEqual(enqueueLiveAlerts(live, config, picks, at(2), approval, ON), { queued: 0, skipped: 0, held: null }, 'never twice');
    const m = mock();
    assert.deepEqual(await dispatchLiveAlerts(live, config, m.transport, at(2), approval, ON), { accepted: 5, expired: 0, held: null });
    assert.equal(m.sent.length, 5); assert.match(m.sent[0], /<b>Sportsbet @ 1\.91<\/b>\n💵 Suggested <b>\$30<\/b> · Aggressive <b>\$150<\/b>/); assert.match(m.sent[3], /Aggressive <b>\$50<\/b>/);
    assert.match(m.sent[4], /Suggested <b>\$30<\/b> · Aggressive <b>— \(daily limit reached\)<\/b>/);
    assert.doesNotMatch(m.sent[0], /· stake \$/, 'one stake line, not two');
    // Each stake has its own record from the same bankroll; the Aggressive one keeps the stop-loss.
    const r = readLiveLedger(live, picks, approval, at(3));
    assert.equal(r.dual, true); assert.deepEqual([r.ledger.bets, r.ledger.stakedAUD, r.ledger.skipped], [4, 500, 1]); assert.deepEqual([r.suggested.bets, r.suggested.stakedAUD], [5, 150]);
    assert.throws(() => live.db.prepare('UPDATE live_alert_stakes SET suggested_aud=1').run(), /immutable/);
    assert.deepEqual(await dispatchLiveAlerts(live, config, m.transport, at(3), approval, ON), { accepted: 0, expired: 0, held: null });
    assert.throws(() => live.db.prepare('UPDATE live_alerts SET stake_aud=1').run(), /immutable/);
    assert.throws(() => live.db.prepare('DELETE FROM live_alerts').run(), /immutable/);
    assert.deepEqual(await dispatchLiveAlerts(live, config, { ...m.transport, verified: () => false }, at(3), approval, ON), { accepted: 0, expired: 0, held: 'TELEGRAM_NOT_VERIFIED' });
  } finally { live.close(); }
});

test('a queued bet not sent within 30 minutes is expired, never sent late, and does not count', async () => {
  const live = new Store(':memory:');
  try {
    enqueueLiveAlerts(live, config, [pick(1)], at(1), approval, ON);
    const m = mock();
    assert.deepEqual(await dispatchLiveAlerts(live, config, m.transport, at(31), approval, ON), { accepted: 0, expired: 1, held: null });
    assert.equal(m.sent.length, 0);
    assert.equal(readLiveLedger(live, [pick(1)], approval, at(31)).ledger.bets, 0);
  } finally { live.close(); }
});

test('the ledger uses the stored stakes and the Lab grades; the 15% stop-loss stops new bets and sends one notice', async () => {
  const live = new Store(':memory:');
  try {
    const first = [1, 2, 3, 4].map(i => pick(i));
    enqueueLiveAlerts(live, config, first, at(1), approval, ON); const m = mock(); await dispatchLiveAlerts(live, config, m.transport, at(2), approval, ON);
    const graded = first.map((p, i) => ({ ...p, result: i === 0 ? 'won' : 'lost', units: i === 0 ? 0.91 : -1, settledAt: '2026-12-31T03:00:00.000Z' }) as LabPick);
    const l = readLiveLedger(live, graded, approval, '2026-12-31T04:00:00.000Z').ledger;
    assert.deepEqual([l.balanceAUD, l.won, l.lost, l.pending, l.stakedAUD, l.stopLossAUD, l.stopped], [5000 + 136.5 - 350, 1, 3, 0, 500, 4250, false]);
    assert.equal(readLiveLedger(live, graded, approval, '2026-12-31T02:00:00.000Z').ledger.pending, 4, 'not settled before its final');
    // A bankroll at or below $4,250 stops: no more bets, one stop record and one notice, sent once.
    const rows = [{ id: 'x', kind: 'bet', strategy: 'agreement', evaluation_id: 'TEST-ONLY-big', slate: '2026-12-31', registered_at: T0, starts_at: TIP, odds: 1.9, conservative_ev: 0.05, stake_aud: 800, skipped: 0, rank: 1, queued_at: T0, approval_hash: 'h', text: '', state: 'accepted', attempts: 1, message_id: '1', error: null }] as any;
    assert.equal(liveLedger(rows, new Map([['TEST-ONLY-big', { result: 'lost', units: -1, settledAt: TIP, startsAt: TIP }]]), approval, '2027-01-01T00:00:00.000Z').stopped, true);
    const more = [5, 6].map(i => pick(i, { slate: '2027-01-01', at: '2026-12-31T22:00:00.000Z', startsAt: '2027-01-01T01:00:00.000Z' }));
    const lossy = graded.map(p => ({ ...p, result: 'lost', units: -1 }) as LabPick).concat(more);
    const big = { ...approval, stopLossPct: 5 };
    enqueueLiveAlerts(live, config, first, at(1), big, ON); await dispatchLiveAlerts(live, config, m.transport, at(2), big, ON);
    const before = m.sent.length;
    assert.deepEqual(enqueueLiveAlerts(live, config, lossy, '2026-12-31T22:05:00.000Z', big, ON), { queued: 0, skipped: 0, held: 'LIVE_STOP_LOSS_REACHED' });
    assert.deepEqual(enqueueLiveAlerts(live, config, lossy, '2026-12-31T22:06:00.000Z', big, ON), { queued: 0, skipped: 0, held: 'LIVE_STOP_LOSS_REACHED' });
    assert.deepEqual(await dispatchLiveAlerts(live, config, m.transport, '2026-12-31T22:07:00.000Z', big, ON), { accepted: 1, expired: 0, held: null });
    assert.match(m.sent[before], /live alerts stopped/); assert.equal(m.sent.length, before + 1, 'one notice only');
    assert.equal(live.db.prepare('SELECT count(*) n FROM live_stops').get()!.n, 1);
  } finally { live.close(); }
});

test('live alerts may go out until midnight (the 23:00 check); quiet 00:00–07:00 Melbourne, across daylight saving', () => {
  for (const date of ['2026-12-30', '2027-04-04', '2026-10-04']) for (const [time, quiet] of [['23:00', false], ['23:59', false], ['00:00', true], ['06:59', true], ['07:00', false]] as const)
    assert.equal(liveAlertWindow(melbourneInstant(date, time)).quiet, quiet, `${date} ${time}`);
});

test('the live service notices every new pick, including several registered at the same instant', async () => {
  const { pickSignature } = await import('../src/delivery/live-service');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'edgelab-live-sig-')), path = join(dir, 'TEST-ONLY-journal.sqlite');
  try {
    const now = '2027-01-02T00:15:00.000Z';
    assert.equal(pickSignature('agreement', now, join(dir, 'missing.sqlite')), null);
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE lab_picks(strategy TEXT, evaluation_id TEXT, slate TEXT, at_ms INTEGER)');
    db.close();
    const add = (id: string, atMs: number, strategy = 'agreement', slate = '2027-01-02') => { const d = new DatabaseSync(path); d.prepare('INSERT INTO lab_picks VALUES (?,?,?,?)').run(strategy, id, slate, atMs); d.close(); };
    const s0 = pickSignature('agreement', now, path);
    assert.equal(s0, '0:0');
    const t = Date.parse('2027-01-02T00:11:03.888Z');
    add('TEST-ONLY-a', t); add('TEST-ONLY-b', t);
    const s1 = pickSignature('agreement', now, path);
    add('TEST-ONLY-c', t); add('TEST-ONLY-d', t);  // same instant: the newest time is unchanged
    const s2 = pickSignature('agreement', now, path);
    assert.notEqual(s1, s0); assert.notEqual(s2, s1); assert.equal(s2, `4:${t}`);
    add('TEST-ONLY-x', t + 1, 'coin-flip');          // another strategy's pick changes nothing
    add('TEST-ONLY-old', t - 1, 'agreement', '2026-12-20');  // an old slate is outside the window
    assert.equal(pickSignature('agreement', now, path), s2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an owner amendment caps live odds from its time on without restarting the live record', async () => {
  const { liveMaxOdds, approvalHash } = await import('../src/delivery/live-alerts');
  const amended: LiveApproval = { ...approval, amendments: [{ at: at(30), maxOdds: 2.0, ownerInstruction: 'TEST-ONLY cap' }] };
  assert.equal(approvalHash(amended), approvalHash(approval), 'the live record carries on under the amended approval');
  assert.equal(liveMaxOdds(amended, at(29)), Infinity); assert.equal(liveMaxOdds(amended, at(30)), 2.0); assert.equal(liveMaxOdds(approval, at(60)), Infinity);
  const dir = mkdtempSync(join(tmpdir(), 'edgelab-live-cap-')), live = new Store(join(dir, 'TEST-ONLY-live.sqlite'));
  try {
    const picks = [pick(1, { at: at(31), odds: 1.95 }), pick(2, { at: at(31), odds: 2.0 }), pick(3, { at: at(31), odds: 2.05 }), pick(4, { at: at(10), odds: 2.3 })];
    const q = enqueueLiveAlerts(live, config, picks, at(32), amended, ON);
    const rows = live.db.prepare("SELECT evaluation_id e, skipped, stake_aud s, text FROM live_alerts WHERE kind='bet' ORDER BY evaluation_id").all() as any[];
    const by = Object.fromEntries(rows.map(r => [r.e, r]));
    assert.equal(by['TEST-ONLY-e1'].skipped, 0); assert.equal(by['TEST-ONLY-e2'].skipped, 0, '2.00 itself is allowed');
    assert.equal(by['TEST-ONLY-e3'].skipped, 1); assert.equal(by['TEST-ONLY-e3'].s, 0); assert.equal(by['TEST-ONLY-e3'].text, 'ODDS_ABOVE_LIVE_CAP:2');
    assert.equal(q.skipped >= 1, true);
    assert.throws(() => { writeFileSync(join(dir, 'a.json'), JSON.stringify({ ...approval, amendments: [{ at: '2026-12-01T00:00:00.000Z', maxOdds: 2, ownerInstruction: 'x' }] })); liveApproval(join(dir, 'a.json'), at(60)); }, /LIVE_AMENDMENT_TIME_INVALID/);
  } finally { live.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a later amendment lifts the live price limit; the earlier one is kept', async () => {
  const { liveMaxOdds, approvalHash } = await import('../src/delivery/live-alerts');
  const a: LiveApproval = { ...approval, amendments: [{ at: at(30), maxOdds: 2.0, ownerInstruction: 'TEST-ONLY cap' }, { at: at(90), maxOdds: null, ownerInstruction: 'TEST-ONLY uncap' }] };
  assert.equal(approvalHash(a), approvalHash(approval));
  assert.equal(liveMaxOdds(a, at(29)), Infinity); assert.equal(liveMaxOdds(a, at(60)), 2.0); assert.equal(liveMaxOdds(a, at(90)), Infinity); assert.equal(liveMaxOdds(a, at(200)), Infinity);
  const dir = mkdtempSync(join(tmpdir(), 'edgelab-live-uncap-')), live = new Store(join(dir, 'TEST-ONLY-live.sqlite'));
  try {
    enqueueLiveAlerts(live, config, [pick(1, { at: at(70), odds: 2.3 }), pick(2, { at: at(91), odds: 2.3 })], at(92), a, ON);
    const by = Object.fromEntries((live.db.prepare("SELECT evaluation_id e, skipped FROM live_alerts WHERE kind='bet'").all() as any[]).map(r => [r.e, r.skipped]));
    assert.equal(by['TEST-ONLY-e1'], 1, 'registered while capped'); assert.equal(by['TEST-ONLY-e2'], 0, 'registered after the limit was lifted');
  } finally { live.close(); rmSync(dir, { recursive: true, force: true }); }
});
