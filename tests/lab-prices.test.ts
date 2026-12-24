import test from 'node:test'; import assert from 'node:assert/strict';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { bestPrice, closingFair, priceKey, priceRowsReader, LAB_PRICE_EVIDENCE, type PriceRow } from '../src/strategy-lab/prices';
import { priceEvidence, dailyPerformance, type LabPick } from '../src/strategy-lab/read';
import { LAB_STRATEGIES, LAB_POLICY_HASHES, HOLM_FAMILY } from '../src/strategy-lab/policy';
import { DatabaseSync } from 'node:sqlite';

// TEST-ONLY synthetic prices.
const row = (book: string, side: string, odds: number, quoted: string, observed = quoted, line = 10.5): PriceRow => ({ book, side, line, odds, quoted_at: quoted, observed_at: observed });
const q = { side: 'over' as const, line: 10.5, decimalOdds: 1.87, bookmaker: 'sportsbet', event: { startsAt: '2026-12-26T01:00:00.000Z' } };

test('best price: each book’s latest price in the 15 minutes up to the moment; later, stale, other-line and Betfair prices ignored', () => {
  const rows = [row('tab', 'over', 1.95, '2026-12-26T00:00:00.000Z'), row('tab', 'over', 1.91, '2026-12-26T00:05:00.000Z'), row('neds', 'over', 1.93, '2026-12-26T00:04:00.000Z'),
    row('ladbrokes', 'over', 2.2, '2026-12-26T00:11:00.000Z'), row('pointsbet', 'over', 2.3, '2026-12-25T23:40:00.000Z'), row('betfair_ex_au', 'over', 2.5, '2026-12-26T00:05:00.000Z'),
    row('unibet', 'over', 2.4, '2026-12-26T00:05:00.000Z', '2026-12-26T00:05:00.000Z', 11.5), row('unibet', 'under', 2.4, '2026-12-26T00:05:00.000Z')];
  assert.deepEqual(bestPrice(rows, q, '2026-12-26T00:10:00.000Z'), { odds: 1.93, book: 'neds', books: 3 }, 'tab’s later 1.91 replaces its 1.95; ladbrokes is after the moment');
  assert.deepEqual(bestPrice([], q, '2026-12-26T00:10:00.000Z'), { odds: 1.87, book: 'sportsbet', books: 1 }, 'no other prices: the pick’s own');
  assert.equal(bestPrice([row('tab', 'over', 2.0, '2026-12-26T00:00:00.000Z', '2026-12-26T00:04:00.000Z')], q, '2026-12-26T00:10:00.000Z').book, 'sportsbet', 'observed more than 180 s after its quote: invalid');
});

test('closing fair: median over books of the latest pre-tip de-vigged pair; one-sided, ambiguous and post-tip snapshots ignored', () => {
  const pair = (book: string, o: number, u: number, at: string) => [row(book, 'over', o, at), row(book, 'under', u, at)];
  const rows = [...pair('tab', 1.8, 2.0, '2026-12-26T00:30:00.000Z'), ...pair('tab', 1.9, 1.9, '2026-12-26T00:55:00.000Z'), ...pair('neds', 1.85, 1.95, '2026-12-26T00:50:00.000Z'),
    ...pair('sportsbet', 1.5, 2.6, '2026-12-26T01:05:00.000Z'), row('unibet', 'over', 1.2, '2026-12-26T00:58:00.000Z')];
  const c = closingFair(rows, q)!; assert.equal(c.books, 2);
  const devig = (o: number, u: number) => { let lo = 1, hi = 50; for (let i = 0; i < 100; i++) { const k = (lo + hi) / 2; if ((1 / o) ** k + (1 / u) ** k > 1) lo = k; else hi = k; } return (1 / o) ** ((lo + hi) / 2); };
  assert.ok(Math.abs(c.fair - (0.5 + devig(1.85, 1.95)) / 2) < 1e-9, `${c.fair}`);
  assert.ok(Math.abs(closingFair(rows, { ...q, side: 'under' })!.fair - (1 - c.fair)) < 1e-12);
  assert.equal(closingFair(pair('tab', 1.9, 1.9, '2026-12-26T00:55:00.000Z'), q), null, 'one book is not a market');
  assert.equal(LAB_PRICE_EVIDENCE.closeMinimumBooks, 2);
});

test('price rows are read by the quote’s mapping proof, both sides of its line', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE au_prices(id TEXT PRIMARY KEY,event_id TEXT,player TEXT,book TEXT,market TEXT,side TEXT,line REAL,odds REAL,quoted_at TEXT,observed_at TEXT,starts_at TEXT,source_hash TEXT)');
  const ins = db.prepare('INSERT INTO au_prices VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('TEST-1', 'TEST-E', 'Test Player', 'tab', 'player_points', 'over', 10.5, 1.9, 'a', 'a', 's', 'h'); ins.run('TEST-2', 'TEST-E', 'Test Player', 'tab', 'player_points', 'under', 10.5, 1.9, 'a', 'a', 's', 'h'); ins.run('TEST-3', 'TEST-E', 'Test Player', 'tab', 'player_points', 'over', 11.5, 2.1, 'a', 'a', 's', 'h');
  const quote = { prop: 'points', line: 10.5, mappingProof: { event: { oddsId: 'TEST-E' }, player: { description: 'Test Player' } } } as any;
  assert.deepEqual(priceKey(quote), { eventId: 'TEST-E', player: 'Test Player', market: 'player_points' });
  assert.equal(priceRowsReader(db as any)(quote).length, 2); assert.equal(priceKey({ prop: 'points' } as any), null);
  db.close();
});

const p = (win: number): P => ({ win, push: 0, loss: 1 - win });
const gates = ['CORE_MINIMUM_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: true }));
const inputs = (x: Partial<LabInputs> = {}): LabInputs => ({ odds: 2.1, side: 'over', alternate: false, gates, raw: p(0.55), rawScenarios: Array(64).fill(p(0.55)), legacy: p(0.55), applyWith: v => v, consensus: 0.52, consensusBooks: 3, bestOdds: 2.1, ...x });

test('Sharp consensus: three other books, 4% edge at this price, and this price must be the best on offer; the model only vetoes', () => {
  const v = labVerdicts(inputs())['sharp-consensus']!; assert.equal(v.pass, true); assert.ok(Math.abs(v.shrunkEV - (0.52 * 2.1 - 1)) < 1e-12); assert.equal(v.claimed, 0.52);
  assert.equal(labVerdicts(inputs({ consensusBooks: 2 }))['sharp-consensus']!.gate, 'LAB_CONSENSUS_BOOKS');
  assert.equal(labVerdicts(inputs({ consensusBooks: 2 }))['price-edge']!.pass, true, 'Price edge keeps two books');
  assert.equal(labVerdicts(inputs({ consensus: 0.49 }))['sharp-consensus']!.gate, 'LAB_CONSENSUS_EDGE', '0.49 × 2.1 − 1 = 2.9% < 4%');
  assert.equal(labVerdicts(inputs({ bestOdds: 2.2 }))['sharp-consensus']!.gate, 'LAB_BEST_PRICE', 'another book pays more');
  assert.equal(labVerdicts(inputs({ bestOdds: null }))['sharp-consensus']!.gate, 'LAB_BEST_PRICE', 'no price evidence: not proven best');
  assert.equal(labVerdicts(inputs({ raw: p(0.46) }))['sharp-consensus']!.gate, 'LAB_MODEL_VETO');
  assert.equal(labVerdicts(inputs({ alternate: true }))['sharp-consensus']!.gate, 'LAB_STANDARD_ONLY');
  assert.equal(labVerdicts(inputs({ consensus: null }))['sharp-consensus']!.gate, 'LAB_CONSENSUS_PRICE');
  const s = LAB_STRATEGIES.find(x => x.id === 'sharp-consensus')!; assert.equal(s.n, 23); assert.ok(!s.group && HOLM_FAMILY.includes(s.id)); assert.equal(LAB_POLICY_HASHES['sharp-consensus'].length, 64);
});

const pick = (slate: string, result: LabPick['result'], odds: number, best: number | null, close: number | null): LabPick => ({ id: 'TEST-' + Math.random(), strategy: 'strict', evaluationId: 'x', at: slate + 'T00:00:00.000Z', date: slate, slate, fixture: 'f', startsAt: slate + 'T01:00:00.000Z', odds, side: 'over', claimed: 0.5, shrunkEV: 0, conservativeEV: 0, result, clv: null, settledAt: null, units: result === 'won' ? odds - 1 : result === 'lost' ? -1 : result ? 0 : null, stakeAUD: 10, stakeProfitAUD: result === 'won' ? 10 * (odds - 1) : result === 'lost' ? -10 : 0, player: 'P', prop: 'points', line: 10.5, bookmaker: 'tab', market: 'player_points', bestOdds: best, bestBook: best ? 'neds' : null, bestUnits: best === null ? null : result === 'won' ? best - 1 : result === 'lost' ? -1 : null, closeFair: close, marketCLV: close === null ? null : odds * close - 1 });

test('price evidence and daily performance per strategy', () => {
  const list = [pick('2026-12-25', 'won', 1.9, 2.0, 0.55), pick('2026-12-25', 'lost', 1.9, 1.9, 0.5), pick('2026-12-26', 'won', 2.0, 2.0, null), pick('2026-12-26', null, 1.8, null, null)];
  const e = priceEvidence(list);
  assert.equal(e.pricedPicks, 3); assert.equal(e.improvedPicks, 1); assert.ok(Math.abs(e.takenUnits - 0.9) < 1e-9); assert.ok(Math.abs(e.bestUnits - 1.0) < 1e-9);
  assert.equal(e.marketCLVN, 2); assert.equal(e.beatClosePct, 50); assert.ok(Math.abs(e.marketCLV! - ((1.9 * 0.55 - 1) + (1.9 * 0.5 - 1)) / 2) < 1e-12);
  const d = dailyPerformance(list);
  assert.deepEqual(d.map(x => [x.slate, x.picks, x.won, x.lost, x.pending, x.units]), [['2026-12-25', 2, 1, 1, 0, -0.1], ['2026-12-26', 2, 1, 0, 1, 1]]);
  assert.equal(d[0].bestUnits, 0); assert.equal(d[0].stakeProfitAUD, -1);
});
