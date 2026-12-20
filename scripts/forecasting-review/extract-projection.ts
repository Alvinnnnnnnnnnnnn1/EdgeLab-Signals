// Recomputes the projection-first selection model (projection-first-rate-minutes/1.0.1) for every
// stored candidate quote and writes derived, identity-hashed rows for scoring.
//   node --max-old-space-size=4096 --import tsx scripts/forecasting-review/extract-projection.ts
//
// Read-only and guarded like extract-market.ts. For each quote (event, player, prop, market, line,
// book, side) it keeps the last pregame snapshot: the two sides of the latest two-sided retrieval
// when one exists, otherwise the latest one-sided snapshot (alternate lines). It resolves the
// snapshot's archived forecast as src/opportunities/journal.ts resolveArchivedForecast does, and
// runs production's own alternateHistory and projectOutput on an in-memory read-only adapter.
//
// Deliberate simplification: the adapter's hasReceipt checks that the receipt and its
// source_receipts row exist; it does not re-hash receipt bodies (they were verified on write).
// Output: .local/forecasting-review/projection.jsonl.gz (100 MB cap) and projection-summary.json.
//  - "quote": one side of one quote with projection and production probabilities, EV, the
//    numeric gates and the outcome.
//  - "target": one per forecast with an outcome: projection and production distribution scores.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { hash, ms } from '../../src/core/domain';
import { probabilities } from '../../src/core/models';
import { alternateHistory } from '../../src/alternate-policy/policy';
import { projectOutput } from '../../src/alternate-policy/projection';
import { unitReturn } from '../../src/alternate-policy/returns';
import { openReadOnly, type ReadOnlyDb } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';
import { scoreCount } from './scoring';

const SIGNALS = '.local/signals.sqlite', OUT_DIR = '.local/forecasting-review', OUT = `${OUT_DIR}/projection.jsonl.gz`, CAP = 100 * 1024 * 1024;
const LOGS_SQL = 'SELECT id,body FROM logs WHERE player_id=? AND observed_at<=? ORDER BY observed_at DESC,id DESC';
const anon = (s: string) => createHash('sha256').update('fr1:' + s).digest('hex').slice(0, 16);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const r5 = (x: number | null | undefined) => x !== null && x !== undefined && Number.isFinite(x) ? +x.toFixed(5) : null;
async function guarded<T>(guard: ReadOnlyDb, dbs: ReadOnlyDb[], fn: () => T): Promise<T> {
  const r = await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: dbs, log: x => log('guard wait', x.blocks.join(',')) });
  if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
  return fn();
}
const quoteKey = (q: any) => [q.event?.id, q.playerId, q.prop, q.marketKey ?? 'standard', q.line, q.bookmaker].join('|');

interface StoredLog { id: string; observedAt: string; body: string }
/** In-memory, read-only stand-in for the Store surface alternateHistory uses. */
export function historyAdapter(logsByPlayer: Map<string, StoredLog[]>, receiptHashes: Set<string>, sourceReceiptIds: Set<string>) {
  return {
    db: {
      prepare(sql: string) {
        if (sql !== LOGS_SQL) throw Error('ADAPTER_UNEXPECTED_SQL');
        return { all: (playerId: string, cutoff: string) => (logsByPlayer.get(playerId) ?? []).filter(l => l.observedAt <= cutoff).sort((a, b) => a.observedAt === b.observedAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.observedAt < b.observedAt ? 1 : -1).map(l => ({ id: l.id, body: l.body })) };
      },
    },
    hasReceipt: (r: { hash: string; [k: string]: unknown }) => receiptHashes.has(r.hash) && sourceReceiptIds.has(hash(r)),
  };
}

interface Side { t: string; odds: number; forecastId: string | null; prodWin: number | null; prodPush: number | null; trial: string | null }
interface Snap { over?: Side; under?: Side }
interface Key { event: string; player: string; prop: string; market: string; line: number; book: string; startsAt: string; byTime: Map<string, Snap> }

const DRAWS = process.argv.includes('--draws');
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

export async function main(limitRows = Infinity, startRowid = 0) {
  mkdirSync(OUT_DIR, { recursive: true });
  const guard = openGuard(SIGNALS), s = openReadOnly(SIGNALS), objects = new ObjectReader(s), started = Date.now();
  const gzip = createGzip(), file = createWriteStream(OUT); gzip.pipe(file);
  let written = 0;
  const write = async (row: unknown) => { written++; if (!gzip.write(JSON.stringify(row) + '\n')) await new Promise(r => gzip.once('drain', r)); if (written % 5000 === 0 && statSync(OUT).size > CAP) throw Error('OUTPUT_CAP_EXCEEDED'); };

  // 1. Logs (for as-of history and outcomes) and receipt identities.
  const logsByPlayer = new Map<string, StoredLog[]>(), outcomes = new Map<string, { minutes: number | null; participated: boolean | null; stats: Record<string, number | null> }>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; id: string; player_id: string; observed_at: string; body: string }>('SELECT rowid, id, player_id, observed_at, body FROM logs WHERE rowid > ? ORDER BY rowid LIMIT 500', after).map(r => ({ ...r, decoded: objects.decode(r.body) }))));
    if (!rows.length) break;
    for (const r of rows) {
      const text = JSON.stringify(r.decoded);
      (logsByPlayer.get(r.player_id) ?? logsByPlayer.set(r.player_id, []).get(r.player_id)!).push({ id: String(r.id), observedAt: r.observed_at, body: text });
      const b = r.decoded; if (b.final) outcomes.set(`${b.event.id}|${b.playerId}`, { minutes: b.minutes ?? null, participated: b.participated ?? null, stats: b.stats ?? {} });
    }
    after = rows.at(-1)!.rowid;
  }
  const receiptHashes = new Set<string>(), sourceReceiptIds = new Set<string>();
  await guarded(guard, [s], () => s.batch(() => { for (const r of s.all<{ hash: string }>('SELECT hash FROM receipts')) receiptHashes.add(r.hash); }));
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; id: string }>('SELECT rowid, id FROM source_receipts WHERE rowid > ? ORDER BY rowid LIMIT 2000', after)));
    if (!rows.length) break; for (const r of rows) sourceReceiptIds.add(r.id); after = rows.at(-1)!.rowid;
  }
  log('logs', [...logsByPlayer.values()].reduce((n, v) => n + v.length, 0), 'outcomes', outcomes.size, 'receipts', receiptHashes.size, 'sourceReceipts', sourceReceiptIds.size);
  const adapter = historyAdapter(logsByPlayer, receiptHashes, sourceReceiptIds);

  // 1b. Reproduction check: recompute the projection stored with each issued suggestion from its own forecast.
  const sug = await guarded(guard, [s], () => s.batch(() => s.all<{ body: string }>('SELECT body FROM experimental_suggestions ORDER BY rowid LIMIT 2000').map(r => objects.decode(r.body))));
  for (const b of sug) {
    const stored = b.alternatePolicy?.projection; if (!stored || !b.forecast) continue;
    let rep: any = null, error: string | null = null;
    try { rep = projectOutput(alternateHistory(adapter as any, b.forecast), b.forecast).report; } catch (e) { error = (e as Error).message.slice(0, 80); }
    const q = b.quote, win = rep ? probabilities(rep.distribution, q.line, q.side).win : null;
    await write({ kind: 'repro', strategy: b.strategy?.name ?? 'pre-M2', sameReportId: rep ? rep.id === stored.id : false, sameHistoryHash: rep ? rep.historyHash === stored.historyHash : false,
      storedWin: r5(b.alternatePolicy.metrics?.modelWin), recomputedWin: r5(win), storedMean: r5(stored.projection?.mean), recomputedMean: r5(rep?.projection?.mean), error });
  }

  // 2. Candidates: last pregame snapshot per quote and side.
  const keys = new Map<string, Key>();
  let scanned = 0;
  for (let after = startRowid; scanned < limitRows;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; body: string }>('SELECT rowid, body FROM experimental_candidates WHERE rowid > ? ORDER BY rowid LIMIT 2000', after)));
    if (!rows.length) break;
    for (const r of rows) {
      scanned++;
      let b: any; try { b = JSON.parse(r.body); } catch { continue; }
      const q = b.quote; if (!q?.event?.startsAt || !['over', 'under'].includes(q.side) || !(q.decimalOdds > 1)) continue;
      if (Date.parse(q.retrievedAt) >= Date.parse(q.event.startsAt)) continue;
      const k = quoteKey(q), t = q.retrievedAt;
      let key = keys.get(k); if (!key) { key = { event: q.event.id, player: q.playerId, prop: q.prop, market: q.marketKey ?? 'standard', line: q.line, book: q.bookmaker, startsAt: q.event.startsAt, byTime: new Map() }; keys.set(k, key); }
      let snap = key.byTime.get(t); if (!snap) { snap = {}; key.byTime.set(t, snap); }
      snap[q.side as 'over' | 'under'] = { t, odds: q.decimalOdds, forecastId: b.forecastId ?? null, prodWin: b.probability?.win ?? null, prodPush: b.probability?.push ?? null, trial: b.trialQualification?.state ?? null };
      if (key.byTime.size > 4) {
        const times = [...key.byTime.keys()].sort(), pair = times.filter(x => key!.byTime.get(x)!.over && key!.byTime.get(x)!.under).at(-1);
        const lastOver = times.filter(x => key!.byTime.get(x)!.over).at(-1), lastUnder = times.filter(x => key!.byTime.get(x)!.under).at(-1);
        for (const x of times) if (x !== pair && x !== lastOver && x !== lastUnder) key.byTime.delete(x);
      }
    }
    after = rows.at(-1)!.rowid;
    if (scanned % 100000 < 2000) log('candidates scanned', scanned, 'keys', keys.size);
  }

  // Resolve each key to the side rows to score.
  interface Job { k: Key; side: 'over' | 'under'; s: Side; opp: Side | null }
  const jobsByForecast = new Map<string, Job[]>(); let noForecast = 0;
  for (const key of keys.values()) {
    const times = [...key.byTime.keys()].sort(), pair = times.filter(x => key.byTime.get(x)!.over && key.byTime.get(x)!.under).at(-1);
    const sides: Job[] = [];
    if (pair) { const p = key.byTime.get(pair)!; sides.push({ k: key, side: 'over', s: p.over!, opp: p.under! }, { k: key, side: 'under', s: p.under!, opp: p.over! }); }
    else for (const side of ['over', 'under'] as const) { const t = times.filter(x => key.byTime.get(x)![side]).at(-1); if (t) sides.push({ k: key, side, s: key.byTime.get(t)![side]!, opp: null }); }
    for (const j of sides) { if (!j.s.forecastId) { noForecast++; continue; } (jobsByForecast.get(j.s.forecastId) ?? jobsByForecast.set(j.s.forecastId, []).get(j.s.forecastId)!).push(j); }
    key.byTime.clear();
  }
  log('quote sides', [...jobsByForecast.values()].reduce((n, v) => n + v.length, 0), 'forecasts', jobsByForecast.size, 'sides without forecast', noForecast);

  // 3. Forecasts in chunks: resolve, project, score.
  const journals: { name: string; db: ReadOnlyDb; objects: ObjectReader; sql: string; scope: string }[] = [];
  const markers = await guarded(guard, [s], () => s.batch(() => Object.fromEntries(['production:m1-trial', 'production:router'].map(k => [k, JSON.parse(s.get<{ value: string }>('SELECT value FROM meta WHERE key=?', k)?.value ?? 'null')]))));
  const trial = markers['production:m1-trial'], router = markers['production:router'];
  if (trial?.journalPath && trial?.protocol?.id) { const db = openReadOnly(trial.journalPath); journals.push({ name: 'm1_trial_ready', db, objects: new ObjectReader(db), scope: trial.protocol.id, sql: "SELECT body FROM m1_trial_ready WHERE protocol_id=? AND event_id=? AND player_id=? AND prop=? AND json_extract(body,'$.forecast.id')=? LIMIT 1" }); }
  if (router?.journalPath && router?.routeId) { const db = openReadOnly(router.journalPath); journals.push({ name: 'production_ready', db, objects: new ObjectReader(db), scope: router.routeId, sql: "SELECT body FROM production_ready WHERE route_id=? AND event_id=? AND player_id=? AND prop=? AND json_extract(body,'$.forecast.id')=? LIMIT 1" }); }
  const ids = [...jobsByForecast.keys()], counts: Record<string, number> = {};
  const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const found = await guarded(guard, [s], () => s.batch(() => {
      const out = new Map<string, any>();
      for (const t of ['injury_paper_forecasts', 'experimental_forecasts']) {
        const missing = chunk.filter(id => !out.has(id)); if (!missing.length) break;
        for (const r of s.all<{ id: string; body: string }>(`SELECT id, body FROM ${t} WHERE id IN (${missing.map(() => '?').join(',')})`, ...missing)) { try { out.set(r.id, { f: objects.decode(r.body), source: t }); } catch { bump('forecastDecodeError'); } }
      }
      return out;
    }));
    // Fallbacks used by resolveArchivedForecast: the M1 trial journal, then the production router journal.
    const unresolved = chunk.filter(id => !found.has(id));
    if (unresolved.length && journals.length) await guarded(guard, [s, ...journals.map(j => j.db)], () => {
      for (const j of journals) j.db.batch(() => {
        for (const id of unresolved) {
          if (found.has(id)) continue;
          const k = jobsByForecast.get(id)![0].k;
          const r = j.db.get<{ body: string }>(j.sql, j.scope, k.event, k.player, k.prop, id);
          if (r) { try { const x = j.objects.decode(r.body).forecast; if (x?.id === id) found.set(id, { f: x, source: j.name }); } catch { bump('forecastDecodeError'); } }
        }
      });
    });
    for (const id of chunk) {
      const jobs = jobsByForecast.get(id)!, hit = found.get(id);
      if (!hit) { bump('forecastNotFound', jobs.length); continue; }
      const f = hit.f;
      if (f.id !== id || f.inputHash !== hash(f.inputs)) { bump('forecastIdentityMismatch', jobs.length); continue; }
      // archivePricedCandidates attaches only forecasts with f.at <= the candidate's archive time.
      bump('source:' + hit.source, jobs.length);
      let projection: ReturnType<typeof projectOutput>;
      try { projection = projectOutput(alternateHistory(adapter as any, f), f); }
      catch (e) { bump('projectionError:' + (e as Error).message.slice(0, 60), jobs.length); continue; }
      const dist = projection.report.distribution, o = outcomes.get(`${f.event.id}|${f.playerId}`), y = o?.stats?.[f.prop];
      const played = !!o && o.participated === true && (o.minutes ?? 0) > 0 && Number.isInteger(y);
      if (played) {
        const ps = scoreCount(dist, y!), fs = scoreCount(f.distribution, y!);
        const pick = (x: ReturnType<typeof scoreCount>) => ({ m: r5(x.mean), v: r5(x.variance), crps: r5(x.crps), ls: r5(x.logScore), lo: r5(x.pitLow), hi: r5(x.pitHigh), c50: x.cover50, c80: x.cover80, c95: x.cover95 });
        await write({ kind: 'target', d: f.event.startsAt.slice(0, 10), at: f.at, fx: anon(f.event.id), pl: anon(f.playerId), prop: f.prop, art: f.inputs?.artifact?.version ?? (f.inputs?.artifact?.modelId ? 'm1' : f.model ?? null), y, minutes: o!.minutes, expMin: r5(f.expectedMinutes), proj: pick(ps), prod: pick(fs), histGames: projection.report.activeHistoryGames });
      }
      const ageOk = ms(f.at) - ms(f.lastGameAt) <= 30 * 86400000, teamOk = !f.teamChanged;
      for (const j of jobs) {
        const p = probabilities(dist, j.k.line, j.side), ev = unitReturn(j.s.odds, p).expected;
        const drawP = projection.conditionalPMFs.map(d => probabilities(d, j.k.line, j.side));
        const scen = drawP.map(v => unitReturn(j.s.odds, v).expected).sort((a, b) => a - b), cons = scen[Math.floor((scen.length - 1) * .25)];
        // With --draws, keep the 64 rate-posterior scenario probabilities for sides with positive central EV
        // (shrinking towards a de-vigged price can only lower EV, so no other side can qualify after shrinkage).
        const draws = DRAWS && ev > 0 ? { drawWin: drawP.map(v => r4(v.win)), ...(drawP.some(v => v.push > 0) ? { drawPush: drawP.map(v => r4(v.push)) } : {}) } : {};
        const medianOk = j.side === 'over' ? projection.report.median > j.k.line : projection.report.median < j.k.line;
        const result = played ? (j.side === 'over' ? (y! > j.k.line ? 'won' : y! === j.k.line ? 'push' : 'lost') : (y! < j.k.line ? 'won' : y! === j.k.line ? 'push' : 'lost')) : null;
        await write({
          kind: 'quote', d: j.k.startsAt.slice(0, 10), fx: anon(j.k.event), pl: anon(j.k.player), prop: j.k.prop, market: j.k.market, book: j.k.book, line: j.k.line, side: j.side,
          odds: j.s.odds, oppOdds: j.opp?.odds ?? null, hoursBefore: r5((Date.parse(j.k.startsAt) - Date.parse(j.s.t)) / 3600_000), trial: j.s.trial,
          projWin: r5(p.win), projPush: r5(p.push), projEV: r5(ev), projConsEV: r5(cons), prodWin: r5(j.s.prodWin), prodPush: r5(j.s.prodPush),
          gates: { price: j.s.odds >= 1.75, median: medianOk, ev: ev > 0, consEV: cons > 0, history: ageOk, team: teamOk }, result, minutes: played ? o!.minutes : null,
          retrievedAt: j.s.t, ...draws,
        });
      }
    }
    if ((i / 100) % 20 === 0) log('forecasts processed', Math.min(i + 100, ids.length), 'of', ids.length, JSON.stringify(counts));
  }
  await new Promise<void>(r => { file.once('close', () => r()); gzip.end(); });
  const summary = { at: new Date().toISOString(), candidatesScanned: scanned, quoteKeys: keys.size, forecasts: ids.length, sidesWithoutForecast: noForecast, counts, rowsWritten: written, outBytes: statSync(OUT).size, objectReads: objects.reads, elapsedSeconds: Math.round((Date.now() - started) / 1000) };
  writeFileSync(`${OUT_DIR}/projection-summary.json`, JSON.stringify(summary, null, 1)); log(JSON.stringify(summary));
  for (const j of journals) j.db.close();
  s.close(); guard.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv[2] && !process.argv[2].startsWith('--') ? Number(process.argv[2]) : Infinity, process.argv[3] && !process.argv[3].startsWith('--') ? Number(process.argv[3]) : 0).catch(e => { console.error(e); process.exit(1); });
