// Extracts market-benchmark and selection-effect rows from .local/signals.sqlite.
//   node --import tsx scripts/forecasting-review/extract-market.ts
//
// Read-only and guarded exactly like extract-scores.ts. Writes derived rows
// only (hashed identities, probabilities, prices, outcomes) to
// .local/forecasting-review/market.jsonl.gz, capped at 100 MB.
//  - "issued": every issued recommendation with its latest grade, the
//    selection (projection) probability, the production-forecast probability
//    and, where a decision offer recorded it, the opposite-side price.
//  - "pair": the last pregame two-sided price pair per
//    (event, player, prop, market, line, bookmaker) among stored candidates,
//    with the production-forecast probability and the final outcome.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { openReadOnly, type ReadOnlyDb } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';

const SIGNALS = '.local/signals.sqlite', OUT_DIR = '.local/forecasting-review', OUT = `${OUT_DIR}/market.jsonl.gz`, CAP = 100 * 1024 * 1024;
const anon = (s: string) => createHash('sha256').update('fr1:' + s).digest('hex').slice(0, 16);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
async function guarded<T>(guard: ReadOnlyDb, dbs: ReadOnlyDb[], fn: () => T): Promise<T> {
  const r = await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: dbs, log: x => log('guard wait', x.blocks.join(',')) });
  if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
  return fn();
}
const quoteKey = (q: any) => [q.event?.id, q.playerId, q.prop, q.marketKey ?? 'standard', q.line, q.bookmaker].join('|');

export async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const guard = openGuard(SIGNALS), s = openReadOnly(SIGNALS), objects = new ObjectReader(s), started = Date.now();
  const gzip = createGzip(), file = createWriteStream(OUT); gzip.pipe(file);
  const write = async (row: unknown) => { if (!gzip.write(JSON.stringify(row) + '\n')) await new Promise(r => gzip.once('drain', r)); };

  // Final outcomes per (event, player).
  const outcomes = new Map<string, { minutes: number | null; participated: boolean | null; stats: Record<string, number | null> }>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; event_id: string; player_id: string; observed_at: string; body: string }>('SELECT rowid, event_id, player_id, observed_at, body FROM logs WHERE rowid > ? ORDER BY rowid LIMIT 2000', after)));
    if (!rows.length) break;
    for (const r of rows) { const b = JSON.parse(r.body); if (b.final) outcomes.set(`${b.event.id}|${b.playerId}`, { minutes: b.minutes ?? null, participated: b.participated ?? null, stats: b.stats ?? {} }); }
    after = rows.at(-1)!.rowid;
  }
  log('final outcomes', outcomes.size);

  // Opposite-side prices recorded with selected offers.
  const opposite = new Map<string, number>();
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; body: string }>('SELECT rowid, body FROM v16_market_decisions WHERE rowid > ? ORDER BY rowid LIMIT 20', after).map(r => ({ rowid: r.rowid, d: objects.decode(r.body) }))));
    if (!rows.length) break;
    for (const { d } of rows) for (const sel of [...(d.decision?.selected ?? []), ...(d.decision?.offers ?? [])]) if (sel?.quote && sel?.opposite?.decimalOdds) opposite.set(quoteKey(sel.quote) + '|' + sel.quote.side + '|' + sel.quote.quotedAt, sel.opposite.decimalOdds);
    after = rows.at(-1)!.rowid;
  }
  log('opposite prices', opposite.size);

  // Issued recommendations.
  let issued = 0;
  const sug = await guarded(guard, [s], () => s.batch(() => s.all<{ id: string; at: string; body: string }>('SELECT id, at, body FROM experimental_suggestions ORDER BY rowid LIMIT 2000').map(r => ({ id: r.id, at: r.at, b: objects.decode(r.body) }))));
  const gradeRows = await guarded(guard, [s], () => s.batch(() => s.all<{ signal_id: string; at: string; body: string }>('SELECT signal_id, at, body FROM experimental_grades ORDER BY rowid LIMIT 2000')));
  const grades = new Map<string, any>(); for (const g of gradeRows) { const prev = grades.get(g.signal_id); if (!prev || prev.at <= g.at) grades.set(g.signal_id, { at: g.at, ...JSON.parse(g.body) }); }
  for (const { id, at, b } of sug) {
    const q = b.quote, g = grades.get(id), alt = b.alternatePolicy?.metrics, opp = opposite.get(quoteKey(q) + '|' + q.side + '|' + q.quotedAt) ?? null;
    const legacyWin = alt?.legacyModelWin ?? null;
    await write({ kind: 'issued', strategy: b.strategy?.name ?? 'pre-M2', version: b.strategy?.strategyVersion ?? null, at, d: q.event.startsAt.slice(0, 10), fx: anon(q.event.id), pl: anon(q.playerId), prop: q.prop, market: q.marketKey ?? 'standard', side: q.side, line: q.line, odds: q.decimalOdds, oppOdds: opp,
      selWin: b.win ?? null, selPush: b.push ?? null, modelEV: alt?.modelEV ?? b.estimatedEV ?? null, conservativeEV: alt?.robustEV ?? b.conservativeEV ?? null, legacyWin, marketConditional: alt?.marketConditional ?? null,
      expMin: alt?.minutesSD !== undefined ? b.alternatePolicy?.projection?.expectedMinutes ?? b.forecast?.expectedMinutes ?? null : b.forecast?.expectedMinutes ?? null,
      result: g?.result ?? null, value: g?.value ?? null, actMin: g?.evidence?.minutes ?? null, marketComparison: b.marketComparison ? Object.keys(b.marketComparison).slice(0, 12) : null });
    issued++;
  }
  log('issued', issued);

  // Candidate price pairs: keep the last pregame snapshot per key with both sides at the same retrieval.
  interface Side { t: string; odds: number; p: number; push: number; prodWin: number }
  const snaps = new Map<string, Map<string, { over?: Side; under?: Side; startsAt: string; prop: string; line: number; event: string; player: string; market: string; book: string }>>();
  let scanned = 0;
  for (let after = 0; ;) {
    const rows = await guarded(guard, [s], () => s.batch(() => s.all<{ rowid: number; body: string }>('SELECT rowid, body FROM experimental_candidates WHERE rowid > ? ORDER BY rowid LIMIT 2000', after)));
    if (!rows.length) break;
    for (const r of rows) {
      scanned++;
      let b: any; try { b = JSON.parse(r.body); } catch { continue; }
      const q = b.quote; if (!q?.event?.startsAt || !b.probability || !['over', 'under'].includes(q.side)) continue;
      if (Date.parse(q.retrievedAt) >= Date.parse(q.event.startsAt)) continue;
      const key = quoteKey(q), t = q.retrievedAt;
      let byTime = snaps.get(key); if (!byTime) { byTime = new Map(); snaps.set(key, byTime); }
      let snap = byTime.get(t); if (!snap) { snap = { startsAt: q.event.startsAt, prop: q.prop, line: q.line, event: q.event.id, player: q.playerId, market: q.marketKey ?? 'standard', book: q.bookmaker }; byTime.set(t, snap); }
      snap[q.side as 'over' | 'under'] = { t, odds: q.decimalOdds, p: b.probability.win, push: b.probability.push ?? 0, prodWin: b.probability.win };
      // Bound memory: keep only the latest two-sided snapshot plus newer one-sided ones.
      if (byTime.size > 4) { const times = [...byTime.keys()].sort(); const latestPair = times.filter(x => byTime!.get(x)!.over && byTime!.get(x)!.under).at(-1); for (const x of times) if (x !== latestPair && x < times.at(-1)!) byTime.delete(x); }
    }
    after = rows.at(-1)!.rowid;
    if (scanned % 100000 < 2000) log('candidates scanned', scanned, 'keys', snaps.size);
  }
  let pairs = 0, unmatched = 0;
  for (const byTime of snaps.values()) {
    const latest = [...byTime.entries()].filter(([, v]) => v.over && v.under).sort(([a], [b]) => a < b ? -1 : 1).at(-1);
    if (!latest) continue;
    const [, v] = latest, o = outcomes.get(`${v.event}|${v.player}`);
    const y = o?.stats?.[v.prop];
    if (!o || o.participated !== true || !(o.minutes! > 0) || !Number.isInteger(y)) { unmatched++; continue; }
    await write({ kind: 'pair', d: v.startsAt.slice(0, 10), fx: anon(v.event), pl: anon(v.player), prop: v.prop, market: v.market, book: v.book, line: v.line,
      hoursBefore: +((Date.parse(v.startsAt) - Date.parse(v.over!.t)) / 3600_000).toFixed(2), overOdds: v.over!.odds, underOdds: v.under!.odds,
      pOver: v.over!.p, pushOver: v.over!.push, pUnder: v.under!.p, y, minutes: o.minutes });
    pairs++;
  }
  await new Promise<void>(r => { file.once('close', () => r()); gzip.end(); });
  const size = statSync(OUT).size; if (size > CAP) throw Error('MARKET_FILE_CAP_EXCEEDED');
  const summary = { at: new Date().toISOString(), outcomes: outcomes.size, opposite: opposite.size, issued, candidatesScanned: scanned, priceKeys: snaps.size, pairs, pairsWithoutPlayedOutcome: unmatched, outBytes: size, objectReads: objects.reads, elapsedSeconds: Math.round((Date.now() - started) / 1000) };
  writeFileSync(`${OUT_DIR}/market-summary.json`, JSON.stringify(summary, null, 1)); log(JSON.stringify(summary));
  guard.close(); s.close();
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
