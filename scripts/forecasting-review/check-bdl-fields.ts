// Phase 3, P0: do the stored BALLDONTLIE /nba/v1/stats responses already carry
// the possession fields (FGA, FTA, OREB, TOV) that the parser ignores today?
//   node --import tsx scripts/forecasting-review/check-bdl-fields.ts
//
// Read-only and guarded like the other forecasting-review extractors: each
// batch is its own short read transaction, and nothing is read while
// production's shadowIdle / deploymentSafety checks block. Prints and writes
// aggregates only (field presence counts by season); no identities, names or
// values leave the process.
import { mkdirSync, writeFileSync } from 'node:fs';
import { openReadOnly, type ReadOnlyDb } from './ro';
import { ObjectReader } from './objects';
import { openGuard, waitForClear } from './guard';

/** Fields of interest; the first group is what possession / pace / usage work needs. */
export const POSSESSION_FIELDS = ['fga', 'fgm', 'fta', 'ftm', 'oreb', 'dreb', 'turnover', 'pf', 'stl', 'blk', 'fg3a', 'fg_pct', 'plus_minus'] as const;

export interface FieldPresence {
  pages: number; rows: number;
  bySeason: Record<string, { rows: number; uniqueRows: number; present: Record<string, number>; nonNull: Record<string, number> }>;
  unparsedPages: number;
}

/** Counts, per game season, how many stat rows have each field as a key and as a non-null value. */
export function fieldPresence(pages: unknown[], fields: readonly string[] = POSSESSION_FIELDS): FieldPresence {
  const out: FieldPresence = { pages: 0, rows: 0, bySeason: {}, unparsedPages: 0 }, seen = new Map<string, Set<string>>();
  for (const page of pages) {
    const data = (page as { data?: unknown })?.data;
    if (!Array.isArray(data)) { out.unparsedPages++; continue; }
    out.pages++;
    for (const row of data) {
      if (!row || typeof row !== 'object') continue;
      const season = String((row as any).game?.season ?? 'unknown');
      const s = out.bySeason[season] ??= { rows: 0, uniqueRows: 0, present: Object.fromEntries(fields.map(f => [f, 0])), nonNull: Object.fromEntries(fields.map(f => [f, 0])) };
      s.rows++; out.rows++;
      const ids = seen.get(season) ?? new Set<string>(); seen.set(season, ids);
      const rowId = (row as any).id; if (rowId !== undefined && !ids.has(String(rowId))) { ids.add(String(rowId)); s.uniqueRows++; }
      for (const f of fields) if (f in (row as object)) { s.present[f]++; if ((row as any)[f] !== null && (row as any)[f] !== undefined) s.nonNull[f]++; }
    }
  }
  return out;
}

const SIGNALS = '.local/signals.sqlite', OUT_DIR = '.local/forecasting-review', BATCH = 25;
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

async function main() {
  const guard = openGuard(), db: ReadOnlyDb = openReadOnly(SIGNALS), objects = new ObjectReader(db);
  const pages: unknown[] = [];
  let after = 0, scanned = 0, storedLogs = 0;
  try {
    for (;;) {
      const r = await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: [db], log: x => log('guard wait', x.blocks.join(',')) });
      if (!r.safe) throw Error('GUARD_NEVER_CLEARED');
      const rows = db.batch(() => db.all<{ rid: number; body: string }>(
        "SELECT rowid rid, body FROM receipts WHERE rowid > ? AND json_extract(receipt,'$.provider')='balldontlie' AND json_extract(receipt,'$.endpoint') LIKE '%/nba/v1/stats?%' ORDER BY rowid LIMIT ?", after, BATCH));
      if (!rows.length) break;
      for (const row of rows) { scanned++; try { pages.push(objects.expand(JSON.parse(row.body))); } catch { pages.push(null); } }
      after = rows.at(-1)!.rid;
    }
    await waitForClear(guard, { pollMs: 30_000, maxWaitMs: 6 * 3600_000, others: [db] });
    storedLogs = db.batch(() => db.get<{ n: number }>('SELECT count(*) n FROM logs'))!.n;
  } finally { db.close(); guard.close(); }
  const result = { at: new Date().toISOString(), source: 'signals.sqlite receipts, BDL /nba/v1/stats', receiptsScanned: scanned, storedLogs, ...fieldPresence(pages) };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(`${OUT_DIR}/p0-bdl-fields.json`, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
