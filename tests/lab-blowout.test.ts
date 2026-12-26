import test from 'node:test'; import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/core/store'; import { hash, type Quote } from '../src/core/domain';
import { captureAU } from '../src/au-intelligence/evidence';
import { expectedMargin, blowoutHeld, gameLineReader, LAB_BLOWOUT_GUARD, LAB_BLOWOUT_GUARD_HASH, type GameLineRow } from '../src/strategy-lab/blowout';
import { labWriter, type LabRecord } from '../src/strategy-lab/writer';
import { PER_EVALUATION_IDS, LAB_PREREGISTRATION_PATH } from '../src/strategy-lab/policy';
import { requestPlan } from '../src/v16/planner';
import { ALL_MARKET_KEYS, REQUESTABLE_MARKET_KEYS } from '../src/v16/markets';
import { readFileSync } from 'node:fs';
import { v16GrantSchema } from '../src/v16/authority';
import { ACQUISITION_VERSION, AU_POLICY_HASH } from '../src/au-intelligence/policy';

// TEST-ONLY spreads: two books, favourite at −11.5 and −10.5.
const line = (book: string, team: string, point: number, quoted = '2026-12-26T08:00:00Z', observed = '2026-12-26T08:00:30Z'): GameLineRow => ({ book, team, point, odds: 1.9, quoted_at: quoted, observed_at: observed });
const two = [line('sportsbet', 'TEST-A', -11.5), line('sportsbet', 'TEST-B', 11.5), line('neds', 'TEST-A', -10.5), line('neds', 'TEST-B', 10.5)];

test('expected margin: median of each book’s latest favourite spread; at least two books; no future, stale, slow or exchange rows', () => {
  assert.deepEqual(expectedMargin(two, '2026-12-26T09:00:00Z'), { margin: 11, books: 2 });
  assert.equal(expectedMargin(two.slice(0, 2), '2026-12-26T09:00:00Z'), null, 'one book: unknown');
  assert.equal(expectedMargin(two, '2026-12-26T07:59:00Z'), null, 'quoted after the evaluation');
  assert.equal(expectedMargin(two, '2026-12-26T21:00:00Z'), null, 'older than 12 hours');
  assert.equal(expectedMargin([...two.slice(0, 2), line('betfair_ex_au', 'TEST-A', -10.5), line('betfair_ex_au', 'TEST-B', 10.5)], '2026-12-26T09:00:00Z'), null);
  assert.equal(expectedMargin([...two.slice(0, 2), line('neds', 'TEST-A', -10.5, '2026-12-26T08:00:00Z', '2026-12-26T08:05:00Z'), line('neds', 'TEST-B', 10.5, '2026-12-26T08:00:00Z', '2026-12-26T08:05:00Z')], '2026-12-26T09:00:00Z'), null, 'observed 5 minutes after quote');
  const moved = [...two, line('neds', 'TEST-A', -4.5, '2026-12-26T08:30:00Z', '2026-12-26T08:30:20Z'), line('neds', 'TEST-B', 4.5, '2026-12-26T08:30:00Z', '2026-12-26T08:30:20Z')];
  assert.deepEqual(expectedMargin(moved, '2026-12-26T09:00:00Z'), { margin: 8, books: 2 }, 'each book’s latest only');
});

test('the guard holds overs only, at 10 points or more, and never when unknown', () => {
  assert.equal(blowoutHeld('over', { margin: 10 }), true); assert.equal(blowoutHeld('over', { margin: 9.5 }), false);
  assert.equal(blowoutHeld('under', { margin: 20 }), false); assert.equal(blowoutHeld('over', null), false);
  assert.equal(LAB_BLOWOUT_GUARD.minExpectedMargin, 10);
  assert.ok(readFileSync(LAB_PREREGISTRATION_PATH, 'utf8').includes(LAB_BLOWOUT_GUARD_HASH), 'amendment 10 names the guard hash');
});

const allPass = () => Object.fromEntries(PER_EVALUATION_IDS.map(id => [id, { pass: true, gate: null, single: null, shrunkEV: 0.05, conservativeEV: 0.01, claimed: 0.56 }]));
const quote = (i: number, side: 'over' | 'under'): Quote => ({ event: { id: 'TEST-ONLY-G', league: 'NBA', season: '2026', homeId: 'H', awayId: 'A', home: 'H', away: 'A', startsAt: '2026-12-27T00:00:00.000Z' }, playerId: 'TEST-ONLY-P' + i, teamId: 'H', player: 'TEST ' + i, prop: 'points', line: 10.5, side, decimalOdds: 1.9, bookmaker: 'sportsbet' }) as unknown as Quote;
const rec = (i: number, side: 'over' | 'under', m: { margin: number; books: number } | null): LabRecord => ({ evaluationId: 'TEST-ONLY-ev-' + i, at: '2026-12-26T09:00:00.000Z', quote: quote(i, side), sourceReady: true, dataGate: null, holdOnly: false, expectedMargin: m, lab: allPass() as any });

test('Lab writer: overs in an expected blowout are held at every strategy (gate LAB_BLOWOUT_RISK); unders and unknown margins pass', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, '2026-12-26T09:00:00.000Z');
  w.add(rec(1, 'over', { margin: 12, books: 3 })); w.add(rec(2, 'under', { margin: 12, books: 3 })); w.add(rec(3, 'over', null)); w.add(rec(4, 'over', { margin: 6, books: 3 })); w.flush();
  const players = new Set((db.prepare('SELECT family_key FROM lab_picks').all() as { family_key: string }[]).map(r => r.family_key));
  assert.equal(players.size, 3, 'the held over never becomes a pick');
  for (const id of ['coin-flip', 'no-injury-holds', 'steady-leg']) { const row = db.prepare('SELECT body FROM lab_gate_counts WHERE strategy=?').get(id) as { body: string } | undefined; if (row) assert.equal(JSON.parse(row.body).gates.LAB_BLOWOUT_RISK, 1, id); }
  db.close();
});

test('spreads are stored append-only beside props, never as quotes; the reader finds them by odds event id', () => {
  const s = new Store(':memory:');
  try {
    const tip = '2026-12-27T00:00:00Z', q = '2026-12-26T08:00:00Z', o = '2026-12-26T08:00:30Z';
    const raw = { id: 'TEST-EVENT', sport_key: 'basketball_nba', commence_time: tip, bookmakers: ['sportsbet', 'neds'].map((key, i) => ({ key, markets: [{ key: 'spreads', last_update: q, outcomes: [{ name: 'TEST-A', point: -11.5 + i, price: 1.9 }, { name: 'TEST-B', point: 11.5 - i, price: 1.9 }] }, { key: 'player_points', last_update: q, outcomes: [{ name: 'Over', description: 'TEST-PLAYER', point: 20.5, price: 1.9 }] }] })) };
    const body = JSON.stringify(raw), source = { provider: 'odds', endpoint: 'https://example.invalid/TEST', retrievedAt: o, publishedAt: null, simulated: false, hash: hash(body) } as any;
    s.receipt(source, body);
    assert.equal(captureAU(s, raw, source, o).accepted, 2, 'only the two player prices count as accepted prices');
    assert.equal(s.db.prepare('SELECT count(*) n FROM au_game_lines').get()!.n, 4);
    captureAU(s, raw, source, o); assert.equal(s.db.prepare('SELECT count(*) n FROM au_game_lines').get()!.n, 4, 'deduplicated');
    assert.throws(() => s.db.exec('DELETE FROM au_game_lines'), /immutable/);
    assert.deepEqual(gameLineReader(s.db as any)('TEST-EVENT', '2026-12-26T09:00:00Z'), { margin: 11, books: 2 });
    assert.equal(gameLineReader(s.db as any)('OTHER', '2026-12-26T09:00:00Z'), null);
  } finally { s.close(); }
});

test('the planner accepts the spreads key alongside the eight player markets and reserves its credit', () => {
  assert.ok(REQUESTABLE_MARKET_KEYS.includes('spreads') && !ALL_MARKET_KEYS.includes('spreads' as any));
  const p = requestPlan({ budget: 600, primaryStages: 0, stage: 'C-1900', bookmakers: 10, keys: [...ALL_MARKET_KEYS, 'spreads'] });
  assert.equal(p.funded, true); assert.equal(p.maximumCredits, 9);
  assert.throws(() => requestPlan({ budget: 600, primaryStages: 0, stage: 'C-1900', bookmakers: 10, keys: ['totals'] }), /BOUNDED_MARKET_REQUEST/);
});

test('the grant accepts the eight player markets plus spreads, once; no other game market', () => {
  const g = { version: 'v16-existing-envelope/1', id: '30000000-0000-4000-8000-000000000910', ownerApproved: true, approvedAt: '2026-12-26T00:00:00Z', expiresAt: '2027-02-20T00:00:00Z', ownerReference: 'TEST-ONLY owner', instructionHash: 'a'.repeat(64), commit: 'a'.repeat(40), codeHash: 'a'.repeat(64), policyId: '20000000-0000-4000-8000-000000000910', policyBinding: 'a'.repeat(64), apiKeyFingerprint: 'a'.repeat(64), bookmakers: ['sportsbet', 'neds'], marketKeys: [...ALL_MARKET_KEYS, 'spreads'], stages: ['T-20'], eventIds: ['TEST-ONLY'], protectionPath: 'TEST-ONLY-private', protectionHash: 'a'.repeat(64), maxRequestsPerMonth: 3000, maxCreditsPerMonth: 18000, acquisition: { version: ACQUISITION_VERSION, policyHash: AU_POLICY_HASH, regions: 'au' } };
  assert.deepEqual(v16GrantSchema.parse(g).marketKeys.at(-1), 'spreads');
  assert.equal(v16GrantSchema.safeParse({ ...g, marketKeys: [...ALL_MARKET_KEYS.slice(0, 7), 'totals'] }).success, false);
  assert.equal(v16GrantSchema.safeParse({ ...g, marketKeys: [...ALL_MARKET_KEYS.slice(0, 4), 'spreads', 'spreads'] }).success, false);
});
