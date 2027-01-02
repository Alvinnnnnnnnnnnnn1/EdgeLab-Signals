import test from 'node:test'; import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { GameLog, Quote } from '../src/core/domain';
import { seasonGames, tradeContext, tradeSettling, rotationMove, teammateTrade, rosterReader, LAB_TRADE_HOLD, LAB_TEAMMATE_TRADE } from '../src/strategy-lab/roster';
import { labWriter, type LabRecord } from '../src/strategy-lab/writer';
import { PER_EVALUATION_IDS, LAB_STRATEGIES } from '../src/strategy-lab/policy';

// TEST-ONLY box scores: player P, teams OLD and NEW, games a day apart in the 2026 NBA season.
const day = (d: number) => new Date(Date.UTC(2026, 11, 1 + d)).toISOString();
const game = (d: number, player: string, team: string, minutes = 30, x: Partial<GameLog> = {}): GameLog => ({
  event: { id: `TEST-ONLY-G${d}-${team}`, league: 'NBA', season: '2026', homeId: team, awayId: 'OPP', home: team, away: 'OPP', startsAt: day(d) },
  playerId: player, teamId: team, player, completedAt: day(d), observedAt: day(d), minutes, participated: true, stats: { points: 10 } as any, final: true, source: {} as any, ...x,
});
const target = { playerId: 'P', teamId: 'NEW', event: { id: 'TEST-ONLY-NEXT', league: 'NBA', season: '2026', startsAt: day(30) } };

test('a traded player is held until his 5th game for his new team; a player who never moved is not', () => {
  const traded = [...[1, 2, 3, 4, 5].map(d => game(d, 'P', 'OLD')), ...[6, 7, 8].map(d => game(d, 'P', 'NEW'))];
  const g = seasonGames(traded, target, day(31)); assert.equal(g.length, 8);
  assert.deepEqual(tradeContext(g, 'NEW'), { traded: true, gamesWithTeam: 3 });
  assert.equal(tradeSettling({ ...tradeContext(g, 'NEW'), teammateTrade: false }), true);
  const five = [...traded, game(9, 'P', 'NEW'), game(10, 'P', 'NEW')];
  assert.equal(tradeSettling({ ...tradeContext(seasonGames(five, target, day(31)), 'NEW'), teammateTrade: false }), false, 'five games with the new team');
  assert.deepEqual(tradeContext(seasonGames([1, 2].map(d => game(d, 'P', 'NEW')), target, day(31)), 'NEW'), { traded: false, gamesWithTeam: 2 });
  const glitch = [...[1, 2, 3, 4, 5].map(d => game(d, 'P', 'NEW')), game(6, 'P', 'OLD'), game(7, 'P', 'NEW')];
  assert.deepEqual(tradeContext(seasonGames(glitch, target, day(31)), 'NEW'), { traded: false, gamesWithTeam: 7 }, 'one stray game for another team is a data error, not a trade');
  assert.equal(rotationMove(glitch.map(g => ({ ...g, playerId: 'M' })), 'NEW'), null);
    assert.equal(tradeSettling(null), false, 'unknown does not act'); assert.equal(LAB_TRADE_HOLD.minGamesWithTeam, 5);
  // Only final, played games of this league and season, before the game and observed before the evaluation.
  const noise = [game(6, 'P', 'NEW', 0, { participated: false }), game(7, 'P', 'NEW', 30, { final: false }), game(8, 'P', 'NEW', 30, { event: { ...game(8, 'P', 'NEW').event, season: '2025' } }), game(40, 'P', 'NEW')];
  assert.equal(seasonGames([...traded.slice(0, 5), ...noise], target, day(31)).length, 5);
  assert.equal(seasonGames(traded, target, day(6)).length, 6, 'box scores observed later are unseen');
});

test('a rotation player joining or leaving within the team’s last 3 games holds his teammates (strategy 30)', () => {
  const mover = [...[1, 2, 3, 4, 5, 6].map(d => game(d, 'M', 'OLD', 32)), game(8, 'M', 'NEW', 30)];
  assert.equal(rotationMove(mover, 'NEW'), day(8)); assert.equal(rotationMove(mover, 'OLD'), day(8), 'the team he left');
  assert.equal(rotationMove(mover, 'THIRD'), null);
  assert.equal(rotationMove([...[1, 2, 3].map(d => game(d, 'B', 'OLD', 6)), game(8, 'B', 'NEW', 5)], 'NEW'), null, 'not a rotation player');
  const starts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(day);
  assert.equal(teammateTrade([day(8)], starts), true, '3 team games since'); assert.equal(teammateTrade([day(7)], starts), false, '4 team games since');
  assert.equal(teammateTrade([null], starts), false); assert.equal(LAB_TEAMMATE_TRADE.teamGames, 3);
});

test('reader over stored box scores', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE logs(id TEXT PRIMARY KEY, event_id TEXT NOT NULL, player_id TEXT NOT NULL, observed_at TEXT NOT NULL, body TEXT NOT NULL)');
  const put = (l: GameLog) => db.prepare('INSERT INTO logs VALUES (?,?,?,?,?)').run(l.playerId + l.event.id, l.event.id, l.playerId, l.observedAt, JSON.stringify(l));
  // P has always been on NEW; M (a starter) arrived from OLD two NEW games ago.
  for (const d of [1, 2, 3, 4, 5, 6, 7, 8]) put(game(d, 'P', 'NEW'));
  for (const d of [1, 2, 3, 4, 5, 6]) put({ ...game(d, 'M', 'OLD', 32), event: { ...game(d, 'M', 'OLD').event, id: `TEST-ONLY-G${d}-OLD` } });
  for (const d of [7, 8]) put(game(d, 'M', 'NEW', 30));
  const read = rosterReader(db);
  assert.deepEqual(read(target, day(31)), { traded: false, gamesWithTeam: 8, teammateTrade: true });
  assert.deepEqual(read({ ...target, playerId: 'M' }, day(31)), { traded: true, gamesWithTeam: 2, teammateTrade: true }, 'team-wide: the same for every player on the team');
  assert.deepEqual(rosterReader(db)({ ...target, playerId: 'M' }, day(31)), { traded: true, gamesWithTeam: 2, teammateTrade: true }, 'whichever player is read first');
  assert.equal(rosterReader({ prepare() { throw Error('TEST-ONLY'); } })(target, day(31)), null, 'a read failure is unknown');
  db.close();
});

const allPass = () => Object.fromEntries(PER_EVALUATION_IDS.map(id => [id, { pass: true, gate: null, single: null, shrunkEV: 0.05, conservativeEV: 0.01, claimed: 0.56 }]));
const quote = (i: number): Quote => ({ event: { id: 'TEST-ONLY-G', league: 'NBA', season: '2026', homeId: 'H', awayId: 'A', home: 'H', away: 'A', startsAt: '2027-01-03T00:00:00.000Z' }, playerId: 'TEST-ONLY-P' + i, teamId: 'H', player: 'TEST ' + i, prop: 'points', line: 10.5, side: 'under', decimalOdds: 1.9, bookmaker: 'sportsbet' }) as unknown as Quote;
const rec = (i: number, roster: LabRecord['roster']): LabRecord => ({ evaluationId: 'TEST-ONLY-ev-' + i, at: '2027-01-02T09:00:00.000Z', quote: quote(i), sourceReady: true, dataGate: null, holdOnly: false, expectedMargin: null, roster, lab: allPass() as any });

test('Lab writer: a settling traded player is held at every strategy; a trade teammate only at strategy 30', () => {
  const db = new DatabaseSync(':memory:'), w = labWriter(db, '2027-01-02T09:00:00.000Z');
  w.add(rec(1, { traded: true, gamesWithTeam: 2, teammateTrade: false }));
  w.add(rec(2, { traded: false, gamesWithTeam: 30, teammateTrade: true }));
  w.add(rec(3, { traded: true, gamesWithTeam: 5, teammateTrade: false }));
  w.add(rec(4, null)); w.flush();
  const picks = (id: string) => (db.prepare('SELECT evaluation_id e FROM lab_picks WHERE strategy=? ORDER BY e').all(id) as { e: string }[]).map(r => r.e.slice(-1));
  assert.deepEqual(picks('agreement'), ['2', '3', '4'], 'the settling player is held; the teammate is not');
  assert.deepEqual(picks('coin-flip').includes('1'), false);
  assert.deepEqual(picks('agreement-trade-teammates'), ['3', '4'], 'strategy 30 also holds the teammate');
  const gates = (id: string) => JSON.parse((db.prepare('SELECT body FROM lab_gate_counts WHERE strategy=?').get(id) as { body: string }).body).gates;
  assert.equal(gates('agreement').LAB_TRADE_SETTLING, 1); assert.equal(gates('agreement-trade-teammates').LAB_TEAMMATE_TRADE, 1);
  assert.equal(LAB_STRATEGIES.filter(s => s.teammateTradeHold).map(s => s.id).join(), 'agreement-trade-teammates');
  db.close();
});
