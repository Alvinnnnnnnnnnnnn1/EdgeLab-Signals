import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../src/core/store'; import type { Event } from '../src/core/domain';
import { opusProject, opusHistory, absenceFactor, opusInputs, OPUS_ENGINE } from '../src/opus-v2/engine';
import { labVerdicts, type LabInputs, type P } from '../src/strategy-lab/verdicts';
import { LAB_STRATEGIES, OPUS_HOLM_FAMILY, HOLM_FAMILY, LAB_POLICY_HASHES } from '../src/strategy-lab/policy';
import { labMulti, MULTI_POLICY, MULTI_POLICY_HASH, OPUS_MULTI_POLICY, type LegInput } from '../src/strategy-lab/multi';
import { shrinkProbabilities } from '../src/alternate-policy/shrinkage';

// TEST-ONLY synthetic histories.
const DAY = 864e5, AT = Date.parse('2026-12-25T00:00:00.000Z');
const games = (n: number, value: (i: number) => number, minutes = 30, gapDays = 2) => Array.from({ length: n }, (_, i) => ({ value: value(i), minutes, t: AT - (n - i) * gapDays * DAY }));

test('engine: deterministic, centred on rate × expected minutes, needs five games, ignores games at or after tip', () => {
  const h = games(30, i => 18 + (i % 5) - 2), a = opusProject(h, { em: 30, msd: 5, at: AT, prop: 'points' })!, b = opusProject(h, { em: 30, msd: 5, at: AT, prop: 'points' })!;
  assert.deepEqual(a.distribution, b.distribution, 'no random draws');
  assert.ok(Math.abs(a.distribution.reduce((s, p) => s + p, 0) - 1) < 1e-9);
  assert.ok(Math.abs(a.mean - 18.5) < 1.2, `mean ${a.mean}`); assert.equal(a.conditionalPMFs.length, OPUS_ENGINE.rateQuantiles);
  assert.ok(opusProject(h, { em: 36, msd: 5, at: AT, prop: 'points' })!.mean > a.mean + 2, 'more minutes, more points');
  assert.equal(opusProject(games(4, () => 10), { em: 30, msd: 5, at: AT, prop: 'points' }), null, 'fewer than 5 games');
  assert.equal(opusProject([...games(4, () => 10), { value: 50, minutes: 30, t: AT }], { em: 30, msd: 5, at: AT, prop: 'points' }), null, 'a game at tip is not history');
  assert.ok(Math.abs(a.minutesSD - 5 * OPUS_ENGINE.minutesSDScale) < 1e-9, 'spread widened ×1.4 when the stated spread exceeds the own spread');
});

test('engine: recent games weigh more by age in days; old seasons still count', () => {
  const old = games(40, () => 10, 30, 7).map(g => ({ ...g, t: g.t - 400 * DAY })), recent = games(10, () => 25);
  const p = opusProject([...old, ...recent], { em: 30, msd: 4, at: AT, prop: 'points' })!;
  assert.ok(p.mean > 15 && p.mean < 18, `40 old games at weight ~0.35 and 10 recent at ~1: about 16, not the unweighted 13: ${p.mean}`); assert.equal(p.games, 50);
});

const ev = (id: string, startsAt: string): Event => ({ id, league: 'NBA', season: '2026', homeId: 'TEST-T', awayId: 'TEST-U', home: 'Home', away: 'Away', startsAt });
test('history and absence read the store as of the evaluation; Out teammates raise the factor within bounds', () => {
  const s = new Store(':memory:');
  try {
    const log = (i: number, observed: string, final = true) => s.db.prepare('INSERT INTO logs VALUES(?,?,?,?,?)').run('TEST-L' + i + observed, 'TEST-G' + i, 'TEST-P1', observed, JSON.stringify({ event: ev('TEST-G' + i, `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`), playerId: 'TEST-P1', teamId: 'TEST-T', minutes: 30, final, stats: { points: 20 + i, rebounds: 5, assists: 3, threes: 1 } }));
    for (let i = 0; i < 6; i++) log(i, `2026-12-${String(i + 1).padStart(2, '0')}T04:00:00.000Z`);
    log(5, '2026-12-06T05:00:00.000Z'); // a later revision of game 5 replaces the first
    assert.equal(opusHistory(s, 'TEST-P1', 'points', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z').length, 6);
    assert.equal(opusHistory(s, 'TEST-P1', 'points', '2026-12-04T00:00:00.000Z', '2026-12-10T00:00:00.000Z').length, 3, 'only box scores observed before the evaluation');
    const game = ev('TEST-NEXT', '2026-12-26T00:00:00.000Z'), put = (p: string, em: number) => s.db.prepare('INSERT INTO experimental_forecasts VALUES(?,?,?,?,?,?)').run('TEST-F' + p, '2026-12-25T00:00:00.000Z', game.id, p, 'points', JSON.stringify({ teamId: 'TEST-T', expectedMinutes: em }));
    const team = ['TEST-P1', 'TEST-P2', 'TEST-P3', 'TEST-P4', 'TEST-P5', 'TEST-P6', 'TEST-P7', 'TEST-P8', 'TEST-P9'];
    team.forEach((p, i) => put(p, i < 5 ? 32 : 16)); // 5×32 + 4×16 = 224
    const f = { event: game, playerId: 'TEST-P1', teamId: 'TEST-T', expectedMinutes: 32 }, at = '2026-12-25T06:00:00.000Z';
    assert.equal(absenceFactor(s, f, at), 1, 'nobody out: no adjustment');
    s.set('live:injury:TEST-P2', { status: 'Out' });
    const out = absenceFactor(s, f, '2026-12-25T06:01:00.000Z'); assert.ok(Math.abs(out - (224 / 192) ** 0.75) < 1e-9, 'a starter out frees his minutes');
    for (const p of ['TEST-P3', 'TEST-P4', 'TEST-P5']) s.set('live:injury:' + p, { status: 'Out' });
    assert.equal(absenceFactor(s, f, '2026-12-25T06:02:00.000Z'), 1.25, 'bounded at 1.25');
  } finally { s.close(); }
});

const p = (win: number, push = 0): P => ({ win, push, loss: 1 - win - push });
const gates = ['CORE_MINIMUM_PRICE', 'PROJECTION_CURRENT_HISTORY', 'PROJECTION_TEAM_CONTINUITY', 'PROJECTION_ACTUAL_PRICE', 'PROJECTION_ACHIEVABLE_THRESHOLD', 'ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE'].map(code => ({ code, pass: code !== 'PROJECTION_ACHIEVABLE_THRESHOLD' }));
const inputs = (x: Partial<LabInputs>): LabInputs => ({ odds: 1.9, side: 'over', alternate: false, gates, raw: p(0.4), rawScenarios: Array(64).fill(p(0.4)), legacy: p(0.4), applyWith: (v, w) => shrinkProbabilities(v, 0.5, w), ...x });

test('verdicts: Opus strategies decide on the v2 probability and v2 median; current strategies are untouched', () => {
  const opus = { raw: p(0.8), scenarios: Array(32).fill(p(0.8)), achievable: true }, v = labVerdicts(inputs({ opus }));
  assert.equal(v['opus-no-pessimistic']!.pass, true, 'v2 sees value where the current engine does not');
  assert.equal(v['no-pessimistic']!.pass, false); assert.equal(v['no-pessimistic']!.gate, 'PROJECTION_ACHIEVABLE_THRESHOLD');
  assert.equal(v['opus-unders-only']!.gate, 'LAB_SIDE_UNDER');
  assert.deepEqual(labVerdicts(inputs({ opus })).strict, labVerdicts(inputs({})).strict, 'current verdicts do not depend on the Opus input');
  assert.equal(labVerdicts(inputs({ opus: null }))['opus-model-30']!.gate, 'OPUS_PROJECTION_UNAVAILABLE');
  assert.equal(labVerdicts(inputs({ opus, alternate: true }))['opus-model-30']!.gate, 'LAB_STANDARD_ONLY');
  assert.equal(labVerdicts(inputs({ opus: { ...opus, achievable: false } }))['opus-legacy-a-v2']!.gate, 'PROJECTION_ACHIEVABLE_THRESHOLD');
  assert.deepEqual(opusInputs({ distribution: [0, 0, 1], conditionalPMFs: [[0, 0, 1]], median: 2 } as any, { line: 1.5, side: 'over' }).achievable, true);
});

test('policy: five Opus strategies mirror the five best current ones, with their own Holm family and multi', () => {
  const all = LAB_STRATEGIES.filter(s => s.group === 'opus'), opus = all.filter(s => s.probability === 'opus');
  assert.deepEqual(opus.map(s => s.mirrors), ['no-injury-holds', 'unders-only', 'legacy-a-v2', 'no-pessimistic', 'model-30']);
  assert.deepEqual(all.filter(s => s.probability === 'opus-consensus').map(s => [s.id, s.mirrors ?? null]), [['opus-price-model', 'price-model'], ['opus-steady', null], ['opus-price-model-150', null]], 'amendment 8 and 21');
  for (const o of opus) { const m = LAB_STRATEGIES.find(s => s.id === o.mirrors)!; assert.deepEqual([o.weight, o.conservativeGate, o.side, o.ignoreInjuryHolds, o.sizing, o.alternates], [m.weight, m.conservativeGate, m.side, m.ignoreInjuryHolds, m.sizing, false], o.id); assert.ok(o.engine); }
  assert.deepEqual(OPUS_HOLM_FAMILY, all.map(s => s.id)); assert.ok(HOLM_FAMILY.every(id => !id.startsWith('opus-')));
  assert.equal(LAB_POLICY_HASHES.strict.length, 64);
  assert.equal(MULTI_POLICY.version, 'lab-multi/2'); assert.equal(MULTI_POLICY_HASH.length, 64);
  const leg = (i: number, strategy: string): LegInput => ({ id: 'TEST-' + strategy + i, strategy, at: '2026-12-25T22:00:00.000Z', slate: '2026-12-26', fixture: 'TEST-G' + i, startsAt: '2026-12-26T01:00:00.000Z', odds: 1.9, claimed: 0.6, shrunkEV: 0.05, result: 'won', settledAt: '2026-12-26T04:00:00.000Z', player: 'P' + i, prop: 'points', line: 10.5, side: 'over', bookmaker: 'sportsbet' });
  const legs = [0, 1, 2].map(i => leg(i, 'opus-model-30'));
  assert.equal(labMulti(legs, ['2026-12-26']).summary.multis, 0, 'the current multi ignores Opus legs');
  const m = labMulti(legs, ['2026-12-26'], OPUS_MULTI_POLICY); assert.equal(m.summary.multis, 1); assert.equal(m.policy.name, 'Opus 3-leg multi'); assert.equal(m.summary.won, 1);
});
