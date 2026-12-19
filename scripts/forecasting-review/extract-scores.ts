// Extracts per-player-game scores for the frozen M1 shadow journal.
//   node --import tsx scripts/forecasting-review/extract-scores.ts
//
// Read-only and guarded: every batch first waits for production's own idle
// check (guard.ts), then runs as one short read transaction (ro.ts). Output is
// derived scores and segment tags only (no PMFs, no raw rows, player and
// fixture identities hashed), written to
// .local/forecasting-review/scores.jsonl.gz and hard-capped at 100 MB.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { openReadOnly, type ReadOnlyDb } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';
import { scoreCount } from './scoring';

const JOURNAL = '.local/trial-20261124/production-v4/engineering-shadow.sqlite', SIGNALS = '.local/signals.sqlite';
const OUT_DIR = '.local/forecasting-review', OUT = `${OUT_DIR}/scores.jsonl.gz`, CAP_BYTES = 100 * 1024 * 1024, BATCH = 1000;
const anon = (s: string) => createHash('sha256').update('fr1:' + s).digest('hex').slice(0, 16);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

async function guarded<T>(guard: ReadOnlyDb, dbs: ReadOnlyDb[], fn: () => T): Promise<T> {
  const r = await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: dbs, log: x => log('guard wait', x.blocks.join(',')) });
  if (!r.safe) throw Error('GUARD_NEVER_CLEARED: ' + r.blocks.join(','));
  return fn();
}

interface Grade { at: string; actual: number; minutes: number | null; date: string; fixture: string; storedCrps: number | null }

export async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const guard = openGuard(SIGNALS), j = openReadOnly(JOURNAL), s = openReadOnly(SIGNALS), objects = new ObjectReader(j);
  const started = Date.now();

  // 1. Latest grade revision per prediction (grades are append-only corrections).
  const grades = new Map<string, Grade>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [j, s], () => j.batch(() => j.all<{ rowid: number; prediction_id: string; at: string; body: string }>('SELECT rowid, prediction_id, at, body FROM engineering_grades WHERE rowid > ? ORDER BY rowid LIMIT ?', after, BATCH)));
    if (!rows.length) break;
    for (const r of rows) {
      const g = JSON.parse(r.body), prev = grades.get(r.prediction_id);
      if (prev && prev.at > r.at) continue;
      grades.set(r.prediction_id, { at: r.at, actual: g.actual, minutes: g.minutes ?? null, date: g.date, fixture: g.fixture, storedCrps: g.scores?.M1?.crps ?? null });
    }
    after = rows.at(-1)!.rowid;
  }
  log('graded predictions', grades.size);

  // 2. Identity of each graded prediction (no bodies), then the latest graded pregame revision per target.
  const ids = [...grades.keys()], meta = new Map<string, { id: string; registered: string; revisions: number }>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = await guarded(guard, [j, s], () => j.batch(() => j.all<{ id: string; event_id: string; player_id: string; prop: string; registered_at: string }>(`SELECT id, event_id, player_id, prop, registered_at FROM engineering_predictions WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk)));
    for (const r of rows) {
      const key = `${r.event_id}|${r.player_id}|${r.prop}`, prev = meta.get(key);
      if (!prev) meta.set(key, { id: r.id, registered: r.registered_at, revisions: 1 });
      else { prev.revisions++; if (r.registered_at > prev.registered) { prev.id = r.id; prev.registered = r.registered_at; } }
    }
  }
  log('targets', meta.size);

  // 3. Player game clocks from final box scores, for rest days (only games actually played).
  const played = new Map<string, number[]>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [j, s], () => s.batch(() => s.all<{ rowid: number; player_id: string; startsAt: string; participated: number | null; minutes: number | null; final: number | null }>("SELECT rowid, player_id, json_extract(body,'$.event.startsAt') AS startsAt, json_extract(body,'$.participated') AS participated, json_extract(body,'$.minutes') AS minutes, json_extract(body,'$.final') AS final FROM logs WHERE rowid > ? ORDER BY rowid LIMIT 2000", after)));
    if (!rows.length) break;
    for (const r of rows) if (r.participated && r.final && (r.minutes ?? 0) > 0) { const a = played.get(r.player_id) ?? []; a.push(Date.parse(r.startsAt)); played.set(r.player_id, a); }
    after = rows.at(-1)!.rowid;
  }
  for (const a of played.values()) a.sort((x, y) => x - y);
  log('players with logs', played.size);

  // 4. Score each chosen revision.
  const gzip = createGzip(), file = createWriteStream(OUT); gzip.pipe(file);
  let written = 0, rawBytes = 0, skipped: Record<string, number> = {};
  const skip = (k: string) => { skipped[k] = (skipped[k] ?? 0) + 1; };
  const targets = [...meta.entries()];
  for (let i = 0; i < targets.length; i += 200) {
    const chunk = targets.slice(i, i + 200);
    const bodies = await guarded(guard, [j, s], () => j.batch(() => {
      const rows = j.all<{ id: string; body: string }>(`SELECT id, body FROM engineering_predictions WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk.map(([, m]) => m.id));
      return rows.map(r => ({ id: r.id, body: objects.decode(r.body) }));
    }));
    const byId = new Map(bodies.map(b => [b.id, b.body]));
    for (const [key, m] of chunk) {
      const b = byId.get(m.id), g = grades.get(m.id)!;
      if (!b) { skip('BODY_MISSING'); continue; }
      if (!Number.isInteger(g.actual) || g.actual < 0) { skip('GRADE_NOT_INTEGER'); continue; }
      const start = Date.parse(b.state.event.startsAt), asOf = Date.parse(b.asOf);
      if (!(asOf < start)) { skip('NOT_PREGAME'); continue; }
      if (!(g.minutes !== null && g.minutes > 0)) { skip('DID_NOT_PLAY_OR_MINUTES_UNKNOWN'); continue; }
      const minutesPMF: number[] = b.minutesDistribution, mPred = minutesPMF.reduce((n, p, k) => n + p * k, 0), mSD = Math.sqrt(minutesPMF.reduce((n, p, k) => n + p * (k - mPred) ** 2, 0));
      const models: Record<string, number[]> = { M1: b.distribution, original: b.originalControl?.distribution, production: b.frozenProduction?.distribution, ...Object.fromEntries(Object.entries(b.controls ?? {}).map(([k, v]) => [k, v as number[]])) };
      const scores: Record<string, unknown> = {};
      for (const [name, pmf] of Object.entries(models)) {
        if (!Array.isArray(pmf)) continue;
        const c = scoreCount(pmf, g.actual);
        scores[name] = { m: +c.mean.toFixed(4), v: +c.variance.toFixed(4), crps: +c.crps.toFixed(5), ls: +c.logScore.toFixed(5), lo: +c.pitLow.toFixed(6), hi: +c.pitHigh.toFixed(6), c50: +c.cover50.toFixed(4), c80: +c.cover80.toFixed(4), c95: +c.cover95.toFixed(4), l80: c.legacyCover80 };
      }
      const team = b.state.teamId, mates = (b.state.teammates ?? []) as { status: { value: string } | null }[];
      const status = (x: { value: string } | null | undefined) => (x?.value ?? 'unknown').toLowerCase();
      const prior = (played.get(b.state.playerId) ?? []).filter(t => t < start - 3600_000);
      const row = {
        t: anon(key), d: g.date, fx: anon(g.fixture), pl: anon(b.state.playerId), tm: anon(team), prop: b.prop,
        reg: m.registered, h: +((start - asOf) / 3600_000).toFixed(2), revs: m.revisions,
        home: team === b.state.event.homeId ? 1 : 0, own: status(b.state.injury), starter: b.state.starter ?? null,
        out: mates.filter(x => ['out', 'late scratch'].includes(status(x.status))).length,
        doubt: mates.filter(x => ['doubtful', 'questionable', 'day-to-day', 'probable'].includes(status(x.status))).length,
        fresh: b.freshness?.flags ?? [], rest: prior.length ? +((start - prior.at(-1)!) / 86400_000).toFixed(2) : null, priorGames: prior.length,
        mPred: +mPred.toFixed(3), mSD: +mSD.toFixed(3), mAct: +g.minutes.toFixed(3), y: g.actual,
        storedCrps: g.storedCrps, s: scores,
      };
      const line = JSON.stringify(row) + '\n'; rawBytes += line.length;
      if (!gzip.write(line)) await new Promise(r => gzip.once('drain', r));
      written++;
    }
    if (statSync(OUT).size > CAP_BYTES) throw Error('SCORE_FILE_CAP_EXCEEDED');
    if (i % 2000 === 0) log('scored', written, 'of', targets.length, 'object reads', objects.reads);
  }
  await new Promise<void>(r => { file.once('close', () => r()); gzip.end(); });
  const size = statSync(OUT).size;
  if (size > CAP_BYTES) throw Error('SCORE_FILE_CAP_EXCEEDED');
  const summary = { at: new Date().toISOString(), journal: JOURNAL, gradedPredictions: grades.size, targets: meta.size, written, skipped, outBytes: size, rawBytes, objectReads: objects.reads, elapsedSeconds: Math.round((Date.now() - started) / 1000) };
  writeFileSync(`${OUT_DIR}/extract-summary.json`, JSON.stringify(summary, null, 1));
  log(JSON.stringify(summary));
  guard.close(); j.close(); s.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
