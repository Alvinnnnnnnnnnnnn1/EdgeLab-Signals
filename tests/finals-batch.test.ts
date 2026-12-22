import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { JsonHTTP } from '../src/providers/http';
import { configSchema } from '../src/core/config';
import { bdlEvent } from '../src/providers/balldontlie';
import { finalSchedule, finalStep, FINAL_BATCH } from '../src/research/reliability/finals';

const START = '2026-12-22T00:00:00.000Z';
const game = (id: number, status: string) => ({ id, date: '2026-12-21', season: 2026, datetime: START, status, postseason: false, home_team: { id: id * 10 + 1, full_name: `TEST-ONLY Home ${id}` }, visitor_team: { id: id * 10 + 2, full_name: `TEST-ONLY Away ${id}` } });
const row = (g: ReturnType<typeof game>, player: number) => ({ id: g.id * 1000 + player, player: { id: g.id * 100 + player, first_name: 'TEST-ONLY', last_name: 'P' + player }, team: g.home_team, game: { id: g.id, season: g.season, status: 'Final', home_team_id: g.home_team.id, visitor_team_id: g.visitor_team.id }, min: '30', pts: 10 + player, reb: 4, ast: 3, fg3m: 1, fg3a: 3 });

test('finals/2: several due games use one fixture request and shared statistics pages; one request per step', async () => {
  const previous = process.env.BALLDONTLIE_API_KEY; process.env.BALLDONTLIE_API_KEY = 'TEST-ONLY';
  const s = new Store(':memory:');
  try {
    const ids = [101, 102, 103], status: Record<number, string> = { 101: 'Final', 102: 'Final', 103: '4th Qtr' };
    for (const id of ids) { const e = bdlEvent(game(id, 'Scheduled')); s.db.prepare('INSERT INTO experimental_forecasts VALUES (?,?,?,?,?,?)').run('f' + id, '2026-12-21', e.id, 'p', 'points', JSON.stringify({ event: e })); }
    let at = '2026-12-22T02:00:00.000Z'; const calls: URL[] = [];
    const http = new JsonHTTP(s, configSchema.parse({ networkEnabled: true, providers: { balldontlie: { enabled: true, tier: 'all-star', dailyLimit: 100, minIntervalSeconds: 1 } } }), async input => {
      const u = new URL(input); calls.push(u);
      if (u.pathname.endsWith('/games')) { assert.equal(u.searchParams.get('start_date'), '2026-12-21'); assert.equal(u.searchParams.get('end_date'), '2026-12-22'); return Response.json({ data: ids.map(id => game(id, status[id])), meta: {} }); }
      const wanted = u.searchParams.getAll('game_ids[]').map(Number); assert.ok(wanted.length >= 2, 'statistics are requested for several games at once');
      const rows = wanted.flatMap(id => [row(game(id, 'Final'), 1), row(game(id, 'Final'), 2)]), page = u.searchParams.has('cursor') ? rows.slice(2) : rows.slice(0, 2);
      return Response.json({ data: page, meta: { next_cursor: u.searchParams.has('cursor') ? null : 500 } });
    }, () => at);
    const step = async () => { const r = await finalStep(s, http, at); at = new Date(Date.parse(at) + 2000).toISOString(); return r; };
    await step(); assert.equal(calls.length, 1, 'one request checked all three fixtures');
    const phase = (id: number) => finalSchedule(s, at).find(t => t.event.id.endsWith(':' + id))?.progress?.phase;
    assert.equal(phase(101), 'stats'); assert.equal(phase(102), 'stats'); assert.equal(phase(103), 'fixture');
    await step(); assert.equal(calls.length, 2); assert.ok(s.get(FINAL_BATCH.key), 'batch cursor saved after the first page');
    await step(); assert.equal(calls.length, 3); assert.equal(s.get(FINAL_BATCH.key), null);
    const logs = s.logs(); assert.equal(logs.length, 4, 'two players for each of the two final games');
    for (const id of [101, 102]) assert.ok(s.get<{ lastCompleteAt: string }>(`reliable:final:bdl:nba:game:${id}`)?.lastCompleteAt);
    assert.equal(logs.filter(l => l.event.id.endsWith(':103')).length, 0, 'unfinished game is not graded');
  } finally { s.close(); if (previous === undefined) delete process.env.BALLDONTLIE_API_KEY; else process.env.BALLDONTLIE_API_KEY = previous; }
});

test('finals/2: statistics outside the batch fail before anything is stored', async () => {
  const previous = process.env.BALLDONTLIE_API_KEY; process.env.BALLDONTLIE_API_KEY = 'TEST-ONLY';
  const s = new Store(':memory:');
  try {
    for (const id of [201, 202]) { const e = bdlEvent(game(id, 'Scheduled')); s.db.prepare('INSERT INTO experimental_forecasts VALUES (?,?,?,?,?,?)').run('f' + id, '2026-12-21', e.id, 'p', 'points', JSON.stringify({ event: e })); }
    let at = '2026-12-22T02:00:00.000Z';
    const http = new JsonHTTP(s, configSchema.parse({ networkEnabled: true, providers: { balldontlie: { enabled: true, tier: 'all-star', dailyLimit: 100, minIntervalSeconds: 1 } } }), async input => {
      const u = new URL(input); if (u.pathname.endsWith('/games')) return Response.json({ data: [game(201, 'Final'), game(202, 'Final')], meta: {} });
      return Response.json({ data: [row(game(999, 'Final'), 1)], meta: {} });
    }, () => at);
    await finalStep(s, http, at); at = '2026-12-22T02:00:05.000Z';
    await assert.rejects(finalStep(s, http, at), /OUTSIDE_EXACT_FIXTURE/); assert.equal(s.logs().length, 0);
  } finally { s.close(); if (previous === undefined) delete process.env.BALLDONTLIE_API_KEY; else process.env.BALLDONTLIE_API_KEY = previous; }
});

test('finals job wakes at the earliest due game, not at the highest-priority one', async () => {
  const { ensureFinalJob, earliestFinalAt } = await import('../src/research/reliability/finals');
  const s = new Store(':memory:');
  try {
    const pendingEvent = bdlEvent(game(301, 'Scheduled')), labEvent = bdlEvent(game(302, 'Scheduled'));
    // An ungraded issued pick (scheduled first by priority) whose re-check is far away...
    s.db.prepare('INSERT INTO experimental_suggestions VALUES (?,?,?,?)').run('TEST-ONLY-s', START, 'TEST-ONLY', JSON.stringify({ quote: { event: pendingEvent } }));
    s.set(`reliable:final:${pendingEvent.id}`, { phase: 'fixture', nextAt: '2026-12-22T12:53:41.754Z', lastCompleteAt: '2026-12-21T12:53:41.754Z' });
    // ...and another registered game that has been due since tip + 105 minutes.
    s.db.prepare('INSERT INTO experimental_forecasts VALUES (?,?,?,?,?,?)').run('f302', '2026-12-21', labEvent.id, 'p', 'points', JSON.stringify({ event: labEvent }));
    s.db.prepare("INSERT INTO research_jobs(id,kind,next_at,state,body) VALUES ('finals','finals','2026-12-22T12:53:41.754Z','queued','{}')").run();
    const at = '2026-12-22T05:35:00.000Z', schedule = finalSchedule(s, at);
    assert.equal(schedule[0].event.id, pendingEvent.id, 'the pending pick keeps its priority');
    assert.equal(earliestFinalAt(schedule), '2026-12-22T01:45:00.000Z');
    ensureFinalJob(s, at);
    assert.equal((s.db.prepare("SELECT next_at FROM research_jobs WHERE id='finals'").get() as { next_at: string }).next_at, '2026-12-22T01:45:00.000Z');
  } finally { s.close(); }
});

test('finals/2: a saved statistics batch resumes when more games are due than one batch holds', async () => {
  const previous = process.env.BALLDONTLIE_API_KEY; process.env.BALLDONTLIE_API_KEY = 'TEST-ONLY';
  const s = new Store(':memory:');
  try {
    const ids = Array.from({ length: 12 }, (_, i) => 401 + i);
    for (const id of ids) { const e = bdlEvent(game(id, 'Scheduled')); s.db.prepare('INSERT INTO experimental_forecasts VALUES (?,?,?,?,?,?)').run('f' + id, '2026-12-21', e.id, 'p', 'points', JSON.stringify({ event: e })); }
    let at = '2026-12-22T02:00:00.000Z'; const calls: URL[] = [];
    const http = new JsonHTTP(s, configSchema.parse({ networkEnabled: true, providers: { balldontlie: { enabled: true, tier: 'all-star', dailyLimit: 100, minIntervalSeconds: 1 } } }), async input => {
      const u = new URL(input); calls.push(u);
      if (u.pathname.endsWith('/games')) return Response.json({ data: ids.map(id => game(id, 'Final')), meta: {} });
      const wanted = u.searchParams.getAll('game_ids[]').map(Number); assert.ok(wanted.length <= FINAL_BATCH.maxStatsGames);
      const rows = wanted.flatMap(id => [row(game(id, 'Final'), 1), row(game(id, 'Final'), 2)]), half = rows.length / 2;
      return Response.json({ data: u.searchParams.has('cursor') ? rows.slice(half) : rows.slice(0, half), meta: { next_cursor: u.searchParams.has('cursor') ? null : 700 } });
    }, () => at);
    for (let i = 0; i < 12 && ids.some(id => !s.get<{ lastCompleteAt?: string }>(`reliable:final:bdl:nba:game:${id}`)?.lastCompleteAt); i++) { await finalStep(s, http, at); at = new Date(Date.parse(at) + 2000).toISOString(); }
    for (const id of ids) assert.ok(s.get<{ lastCompleteAt: string }>(`reliable:final:bdl:nba:game:${id}`)?.lastCompleteAt, 'game ' + id + ' completed');
    assert.equal(calls.length, 5, 'one fixture request, then two pages for each of the two batches: no restart at page 1');
    assert.equal(s.logs().length, 24);
  } finally { s.close(); if (previous === undefined) delete process.env.BALLDONTLIE_API_KEY; else process.env.BALLDONTLIE_API_KEY = previous; }
});
