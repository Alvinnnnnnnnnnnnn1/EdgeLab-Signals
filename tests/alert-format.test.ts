import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alertText, bookmakerName, selection, why, type AlertInput } from '../src/delivery/alert';
import { compactExistingBatch, compactMessages } from '../src/suggestions/compact-message';
import { enqueueLiveAlerts, dispatchLiveAlerts, labPickAlert, liveApproval, liveAlertsHeld } from '../src/delivery/live-alerts';
import { configSchema } from '../src/core/config';
import { Store } from '../src/core/store';
import { hash } from '../src/core/domain';
import type { Suggestion } from '../src/suggestions/engine';
import type { LabPick } from '../src/strategy-lab/read';

// TEST-ONLY inputs throughout; nothing is sent.
const base: AlertInput = { source: 'Agreement', lead: 'Both models agree', player: 'Nikola Jokic', team: 'Denver Nuggets', side: 'over', line: 11.5, alternate: false, prop: 'rebounds', away: 'Denver Nuggets', home: 'Utah Jazz', startsAt: '2026-12-28T02:00:00.000Z', bookmaker: 'sportsbet', odds: 1.91, stakeAUD: 35, probability: 0.61, projectionMean: 13.24, last10: { games: 10, average: 12.4 } };

test('the alert: header, bet with team, game and tip, bookmaker and price with stake, one-line reason', () => {
  assert.equal(alertText(base), [
    '🏀 <b>BET</b> · Agreement',
    '<b>Nikola Jokic (Nuggets) — OVER 11.5 Rebounds</b>',
    'Nuggets @ Jazz · Mon 28 Dec, 1:00pm',
    '<b>Sportsbet @ 1.91</b> · stake $35',
    '💡 Both models agree · projects 13.2 reb (last 10: 12.4) · 61% to win, 52% needed',
  ].join('\n'));
  assert.ok(alertText(base).length < 300, 'short enough to read at a glance');
});

test('alternate half-line overs read as X+; unders and integer lines stay exact; unknown values are left out, never invented', () => {
  assert.equal(selection({ ...base, alternate: true }), '12+ Rebounds');
  assert.equal(selection({ ...base, alternate: true, side: 'under' }), 'UNDER 11.5 Rebounds');
  assert.equal(selection({ ...base, line: 12 }), 'OVER 12 Rebounds');
  const bare = alertText({ ...base, team: null, stakeAUD: null, probability: null, projectionMean: null, last10: null });
  assert.match(bare, /<b>Nikola Jokic — OVER 11\.5 Rebounds<\/b>/); assert.doesNotMatch(bare, /stake|projects|to win/); assert.match(bare, /💡 Both models agree$/);
  assert.equal(why({ ...base, last10: { games: 0, average: 3 } }), 'Both models agree · projects 13.2 reb · 61% to win, 52% needed');
});

test('bookmaker keys become names; every text field is HTML-escaped', () => {
  assert.deepEqual(['sportsbet', 'dabble_au', 'ladbrokes_au', 'pointsbetau', 'betr_au', 'newbook_au'].map(bookmakerName), ['Sportsbet', 'Dabble', 'Ladbrokes', 'PointsBet', 'Betr', 'Newbook']);
  const t = alertText({ ...base, player: 'TEST <b>A&B</b>', away: 'X<&>', source: 'S<1>' });
  assert.ok(t.includes('TEST &lt;b&gt;A&amp;B&lt;/b&gt;') && t.includes('X&lt;&amp;&gt;') && t.includes('S&lt;1&gt;'));
  assert.equal((t.match(/<b>/g) ?? []).length, 3, 'only the format’s own bold tags');
  assert.throws(() => alertText({ ...base, odds: 1 }), /ALERT_INVALID_PRICE/);
});

const suggestion = () => ({ id: 'TEST-ONLY-m2', forecastId: 'TEST-ONLY-f', forecast: { inputHash: hash('TEST-ONLY in') }, win: 0.576, estimatedEV: 0.08, strategy: { name: 'M2', strategyVersion: 'M2/2.2.2' }, suggestedStake: { stakeAUD: 20 }, recommendationExperiment: { mode: 'UNIFIED_PAPER', paperOnly: true }, alternatePolicy: { pass: true, paperOnly: true, classification: 'CORE_UNIFIED', history: { hash: hash('TEST-ONLY h') }, projection: { forecastId: 'TEST-ONLY-f', forecastInputHash: hash('TEST-ONLY in'), historyHash: hash('TEST-ONLY h'), projection: { mean: 5.5 }, last10: { games: 10, average: 3.6 } } }, quote: { event: { id: 'TEST-ONLY-g', away: 'Indiana Pacers', home: 'LA Clippers', homeId: 'H', awayId: 'A', startsAt: '2026-12-21T03:00:00.000Z' }, teamId: 'A', player: 'Kobe Sanders', playerId: 'TEST-ONLY-p', prop: 'points', side: 'under', line: 9.5, bookmaker: 'dabble_au', decimalOdds: 1.88 } }) as unknown as Suggestion;

test('M2 outbox text uses the same alert, one per recommendation, with IDs and inputs unchanged', () => {
  const r = suggestion(), before = hash(r), m = compactExistingBatch([r], [r.id]);
  assert.equal(m.text, ['🏀 <b>BET</b> · M2', '<b>Kobe Sanders (Pacers) — UNDER 9.5 Points</b>', 'Pacers @ Clippers · Mon 21 Dec, 2:00pm', '<b>Dabble @ 1.88</b> · stake $20', '💡 CORE criteria passed · projects 5.5 pts (last 10: 3.6) · 58% to win, 53% needed'].join('\n'));
  assert.equal(hash(r), before); assert.deepEqual(m.ids, [r.id]); assert.equal(m.id, hash(['suggestion-batch', [r.id]]));
  const other = { ...suggestion(), id: 'TEST-ONLY-2', quote: { ...suggestion().quote, playerId: 'TEST-ONLY-q', player: 'Other' } } as Suggestion;
  assert.equal(compactMessages([r, other]).length, 2, 'one message per bet');
  const wrong = suggestion(); (wrong.alternatePolicy as any).projection.forecastInputHash = hash('TEST-ONLY other');
  assert.doesNotMatch(compactExistingBatch([wrong], [wrong.id]).text, /projects/, 'a projection from another forecast is never shown');
  assert.throws(() => compactMessages([r, r]), /DUPLICATE_RECOMMENDATION_FAMILY/);
});

const pick = (x: Partial<LabPick> = {}): LabPick => ({ id: 'TEST-ONLY-e1', strategy: 'agreement', evaluationId: 'TEST-ONLY-e1', at: '2026-12-28T00:00:00.000Z', date: '2026-12-28', slate: '2026-12-28', fixture: 'TEST-ONLY-g', startsAt: '2026-12-28T02:00:00.000Z', odds: 1.91, side: 'over', claimed: 0.61, shrunkEV: 0.1, conservativeEV: 0.06, result: null, clv: null, stakeAUD: 10, player: 'Nikola Jokic', prop: 'rebounds', line: 11.5, bookmaker: 'sportsbet', market: 'player_rebounds', settledAt: null, units: null, stakeProfitAUD: null, aggressiveAUD: 35, aggressiveSkipped: false, away: 'Denver Nuggets', home: 'Utah Jazz', team: 'Denver Nuggets', projection: { mean: 13.24, last10: { games: 10, average: 12.4 } }, ...x }) as LabPick;

test('a Lab pick renders as the same alert, with its Aggressive stake under the daily limit', () => {
  assert.equal(alertText(labPickAlert(pick(), 'Agreement')), alertText(base));
});

test('live alerts: off without the owner approval, while paused, or with the switch off; then one alert per fresh staked pick, sent once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'edgelab-test-')), path = join(dir, 'approval.json'), pause = process.env.EDGELAB_LIVE_PAUSE;
  const on = configSchema.parse({ networkEnabled: true, operatingMode: 'shadow', telegram: { allowlist: ['123'], liveAlertsEnabled: true } }), store = new Store(':memory:');
  try {
    delete process.env.EDGELAB_LIVE_PAUSE;
    assert.equal(liveApproval(path), null); assert.equal(liveAlertsHeld(on, null, pick().at), 'NO_OWNER_LIVE_APPROVAL');
    writeFileSync(path, JSON.stringify({ version: 'owner-live-approval/1', strategy: 'agreement', approvedAt: '2026-12-27T00:00:00.000Z', dailyLimitAUD: 500, reviewEvidence: 'TEST ONLY' }));
    const approval = liveApproval(path, pick().at)!;
    assert.equal(liveAlertsHeld(configSchema.parse({ networkEnabled: true, operatingMode: 'shadow' }), approval, pick().at), 'LIVE_ALERTS_SWITCHED_OFF', 'off by default');
    process.env.EDGELAB_LIVE_PAUSE = '1'; assert.equal(liveAlertsHeld(on, approval, pick().at), 'LIVE_ISSUANCE_PAUSED'); delete process.env.EDGELAB_LIVE_PAUSE;
    const at = '2026-12-28T00:10:00.000Z', picks = [pick(), pick({ id: 'TEST-ONLY-e2', evaluationId: 'TEST-ONLY-e2', aggressiveAUD: null, aggressiveSkipped: true }), pick({ id: 'TEST-ONLY-e3', evaluationId: 'TEST-ONLY-e3', at: '2026-12-27T22:00:00.000Z' }), pick({ id: 'TEST-ONLY-e4', evaluationId: 'TEST-ONLY-e4', strategy: 'strict' })];
    assert.deepEqual(enqueueLiveAlerts(store, on, picks, at, approval), { queued: 1, held: null }, 'skipped, stale and other strategies are not alerted');
    assert.deepEqual(enqueueLiveAlerts(store, on, picks, at, approval), { queued: 0, held: null }, 'never twice');
    const sent: string[] = [], transport = { verified: () => true, sendAlert: async (t: string) => { sent.push(t); return { guid: '1', deliveredAt: null }; } };
    assert.deepEqual(await dispatchLiveAlerts(store, on, transport, at, approval), { accepted: 1, held: null });
    assert.deepEqual(await dispatchLiveAlerts(store, on, transport, at, approval), { accepted: 0, held: null });
    assert.deepEqual(sent, [alertText(base)]);
    assert.throws(() => store.db.prepare('UPDATE live_alert_outbox SET text=?').run('x'), /immutable/);
    assert.deepEqual(await dispatchLiveAlerts(store, on, { ...transport, verified: () => false }, at, approval), { accepted: 0, held: 'TELEGRAM_NOT_VERIFIED' });
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); if (pause === undefined) delete process.env.EDGELAB_LIVE_PAUSE; else process.env.EDGELAB_LIVE_PAUSE = pause; }
});
