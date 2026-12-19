// Scores the archived prospective V1.5 shadow forecasts (E3, first step).
//   node --max-old-space-size=4096 --import tsx scripts/forecasting-review/extract-v15.ts
//
// Reads .local/historical-evidence/retired-models.sqlite (source 12 = the retired .local/v15/candidates.sqlite)
// through the read-only wrapper and ArchiveReader in short guarded batches, and final outcomes from
// .local/signals.sqlite. For each (artifact, event, player, prop) it keeps the last forecast registered
// before tip and scores the V1.5 distribution and the stored same-input M1 control against the outcome.
// Writes identity-hashed rows to .local/forecasting-review/v15-scores.jsonl.gz and v15-summary.json.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { openReadOnly, type ReadOnlyDb } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';
import { ArchiveReader } from './archive';
import { scoreCount } from './scoring';

const SIGNALS = '.local/signals.sqlite', ARCHIVE = '.local/historical-evidence/retired-models.sqlite', SOURCE_ID = 12;
const OUT_DIR = '.local/forecasting-review', OUT = `${OUT_DIR}/v15-scores.jsonl.gz`;
const anon = (s: string) => createHash('sha256').update('fr1:' + s).digest('hex').slice(0, 16);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const r5 = (x: number) => +x.toFixed(5);
async function guarded<T>(guard: ReadOnlyDb, dbs: ReadOnlyDb[], fn: () => T): Promise<T> {
  const r = await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: dbs, log: x => log('guard wait', x.blocks.join(',')) });
  if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
  return fn();
}
const pick = (x: ReturnType<typeof scoreCount>) => ({ m: r5(x.mean), v: r5(x.variance), crps: r5(x.crps), ls: r5(x.logScore), lo: r5(x.pitLow), hi: r5(x.pitHigh), c50: x.cover50, c80: x.cover80, c95: x.cover95 });

export async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const guard = openGuard(SIGNALS), s = openReadOnly(SIGNALS), objects = new ObjectReader(s), a = openReadOnly(ARCHIVE), archive = new ArchiveReader(a), started = Date.now();

  // Final outcomes per (event, player).
  const outcomes = new Map<string, { minutes: number | null; participated: boolean | null; stats: Record<string, number | null> }>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s, a], () => s.batch(() => s.all<{ rowid: number; body: string }>('SELECT rowid, body FROM logs WHERE rowid > ? ORDER BY rowid LIMIT 500', after).map(r => ({ rowid: r.rowid, b: objects.decode(r.body) }))));
    if (!rows.length) break;
    for (const { b } of rows) if (b.final) outcomes.set(`${b.event.id}|${b.playerId}`, { minutes: b.minutes ?? null, participated: b.participated ?? null, stats: b.stats ?? {} });
    after = rows.at(-1)!.rowid;
  }
  log('final outcomes', outcomes.size);

  // Artifacts and their freeze times.
  const artifacts = new Map<string, { prop: string; kind: string; calibration: string; trainedAt: string; trainingCutoff: string; calibrationCutoff: string }>();
  await guarded(guard, [s, a], () => a.batch(() => {
    const src = archive.source(SOURCE_ID, 'v15_artifacts');
    for (let cur: any = null; ;) { const b = archive.batch(src, 'v15_artifacts', cur, 50); for (const r of b.rows) { const x = JSON.parse(r.values.body!); artifacts.set(x.id, { prop: x.prop, kind: x.base.kind, calibration: x.calibration.method, trainedAt: x.trainedAt, trainingCutoff: x.trainingCutoff, calibrationCutoff: x.calibrationCutoff }); } if (!b.next || b.scanned < 50) break; cur = b.next; }
  }));
  log('artifacts', artifacts.size);

  // Forecasts: keep the last pregame registration per (artifact, event, player, prop).
  interface Kept { at: string; row: Record<string, unknown> }
  const kept = new Map<string, Kept>(), counts: Record<string, number> = {};
  const bump = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };
  const src = await guarded(guard, [s, a], () => a.batch(() => archive.source(SOURCE_ID, 'v15_forecasts')));
  let cursor: { ordinal: string; rowHash: Buffer } | null = null, forecasts = 0;
  for (;;) {
    const b = await guarded(guard, [s, a], () => a.batch(() => archive.batch(src, 'v15_forecasts', cursor, 100)));
    for (const r of b.rows) {
      forecasts++;
      const v = r.values, body = JSON.parse(v.body!), f = body.forecast, art = artifacts.get(v.artifact_id!);
      if (!art) { bump('unknownArtifact'); continue; }
      const startsAt = f.event.startsAt, registeredAt = body.registeredAt ?? v.at;
      if (!(Date.parse(registeredAt) < Date.parse(startsAt))) { bump('registeredAfterTip'); continue; }
      if (Date.parse(registeredAt) < Date.parse(art.trainedAt)) { bump('registeredBeforeFreeze'); continue; }
      const key = `${v.artifact_id}|${v.event_id}|${v.player_id}|${v.prop}`, prev = kept.get(key);
      if (prev && prev.at >= registeredAt) { bump('supersededEarlier'); continue; }
      const o = outcomes.get(`${v.event_id}|${v.player_id}`), y = o?.stats?.[v.prop!];
      if (!o || o.participated !== true || !((o.minutes ?? 0) > 0) || !Number.isInteger(y)) { kept.set(key, { at: registeredAt, row: { noOutcome: true } }); continue; }
      const control = body.sameInputControl?.distribution;
      kept.set(key, { at: registeredAt, row: {
        d: startsAt.slice(0, 10), fx: anon(v.event_id!), pl: anon(v.player_id!), prop: v.prop, artifact: v.artifact_id!.slice(0, 8), kind: art.kind, calibration: art.calibration,
        freeze: art.trainedAt, registeredAt, hoursBefore: r5((Date.parse(startsAt) - Date.parse(registeredAt)) / 3600_000), y, minutes: o.minutes, expMin: f.expectedMinutes,
        v15: pick(scoreCount(f.distribution, y!)), control: Array.isArray(control) ? pick(scoreCount(control, y!)) : null,
      } });
    }
    if (!b.next || b.scanned < 100) break;
    cursor = b.next;
    if (forecasts % 5000 < 100) log('forecasts read', forecasts, 'keys', kept.size, 'nodeReads', archive.nodeReads);
  }

  const gzip = createGzip(), file = createWriteStream(OUT); gzip.pipe(file);
  let written = 0, noOutcome = 0;
  for (const { row } of kept.values()) { if (row.noOutcome) { noOutcome++; continue; } gzip.write(JSON.stringify(row) + '\n'); written++; }
  await new Promise<void>(r => { file.once('close', () => r()); gzip.end(); });
  const summary = { at: new Date().toISOString(), forecastsRead: forecasts, artifacts: artifacts.size, keys: kept.size, scored: written, noPlayedOutcome: noOutcome, counts, nodeReads: archive.nodeReads, outBytes: statSync(OUT).size, elapsedSeconds: Math.round((Date.now() - started) / 1000), freezeTimes: [...new Set([...artifacts.values()].map(x => x.trainedAt))] };
  writeFileSync(`${OUT_DIR}/v15-summary.json`, JSON.stringify(summary, null, 1)); log(JSON.stringify(summary));
  a.close(); s.close(); guard.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
