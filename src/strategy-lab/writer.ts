import type { DatabaseSync } from 'node:sqlite';
import { blowoutHeld, LAB_BLOWOUT_GUARD } from './blowout';
import { LAB_TRADE_HOLD, LAB_TEAMMATE_TRADE, tradeSettling, type RosterContext } from './roster';
import { hash, ms, type Quote } from '../core/domain';
import { LAB_STRATEGIES, LAB_POLICY_HASHES, LAB_COMMON, MORNING_WINDOW, type LabStrategyId } from './policy';
import type { LabVerdict, LabVerdicts } from './verdicts';

/** Melbourne calendar date of an instant (the slate of a game is the date of its start). */
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: MORNING_WINDOW.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('en-AU', { timeZone: MORNING_WINDOW.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const melbourneDay = (at: string | number) => dayFormat.format(new Date(typeof at === 'number' ? at : ms(at)));
export const melbourneMinutes = (at: string | number) => { const [h, m] = clockFormat.format(new Date(typeof at === 'number' ? at : ms(at))).split(':').map(Number); return h * 60 + m; };
export const inWindows = (at: string | number, windows: readonly { fromMinutes: number; toMinutes: number }[]) => { const m = melbourneMinutes(at); return windows.some(w => m >= w.fromMinutes && m < w.toMinutes); };
export const inMorningWindow = (at: string | number) => { const m = melbourneMinutes(at); return m >= MORNING_WINDOW.fromMinutes && m < MORNING_WINDOW.toMinutes; };
export const familyKey = (q: Pick<Quote, 'playerId' | 'prop'> & { event: { id: string } }) => hash([q.event.id, q.playerId, q.prop]);
/** The coin-flip control's fixed draw for a family on a slate: a rank in [0, 1) and a side. */
export function coinDraw(slate: string, family: string) { const h = hash(['strategy-lab/coin-flip', slate, family]); return { rank: parseInt(h.slice(0, 12), 16) / 2 ** 48, side: (parseInt(h.slice(12, 13), 16) & 1 ? 'over' : 'under') as 'over' | 'under' }; }

/** One evaluation as the paper study records it. */
export interface LabRecord {
  evaluationId: string;
  at: string;
  quote: Quote;
  /** Data freshness and identity gates passed (the live writer's sourceReady). */
  sourceReady: boolean;
  dataGate: string | null;
  /** The only failing context check was an injury or context hold (see currentPlayerEvidence). */
  holdOnly: boolean;
  /** Stale-history guard (lab-previous-game/1): the id of the team's most recent finished game when its box score
   * has not loaded yet. Holds every strategy, including those that ignore injury holds. */
  staleHistory?: string | null;
  /** Blowout guard (lab-blowout-guard/1): the game's expected margin from stored spreads, null when unknown. */
  expectedMargin?: { margin: number; books: number } | null;
  /** Trade holds (lab-trade-hold/1, lab-teammate-trade/1): from stored box scores, null when unknown. */
  roster?: RosterContext | null;
  lab: LabVerdicts | undefined;
}
export interface GateCounts { evaluations: number; passes: number; newPicks: number; gates: Record<string, number>; nearMiss: Record<string, number>; bytes: number; firstStartMs: number | null; lastAt: string | null }
const emptyCounts = (): GateCounts => ({ evaluations: 0, passes: 0, newPicks: 0, gates: {}, nearMiss: {}, bytes: 0, firstStartMs: null, lastAt: null });

const tables = ['lab_policies', 'lab_picks'];
const installed = new WeakSet<object>();
export function installLab(db: DatabaseSync, at: string) {
  if (installed.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS lab_policies(id TEXT PRIMARY KEY,strategy TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lab_picks(strategy TEXT NOT NULL,family_key TEXT NOT NULL,evaluation_id TEXT NOT NULL,event_id TEXT NOT NULL,slate TEXT NOT NULL,at_ms INTEGER NOT NULL,starts_ms INTEGER NOT NULL,odds REAL NOT NULL,side TEXT NOT NULL CHECK(side IN('over','under')),shrunk_ev REAL,conservative_ev REAL,claimed REAL,policy_hash TEXT NOT NULL,PRIMARY KEY(strategy,family_key))WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS lab_picks_slate ON lab_picks(slate,strategy);
CREATE TABLE IF NOT EXISTS lab_gate_counts(slate TEXT NOT NULL,strategy TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(slate,strategy))WITHOUT ROWID;`);
  // Picks and policies are append-only evidence. Gate counts are a running aggregate per slate and strategy.
  for (const t of tables) for (const op of ['UPDATE', 'DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${t}_${op} BEFORE ${op} ON ${t} BEGIN SELECT RAISE(ABORT,'Strategy Lab evidence is immutable');END;`);
  db.exec('CREATE TRIGGER IF NOT EXISTS lab_gate_counts_no_delete BEFORE DELETE ON lab_gate_counts BEGIN SELECT RAISE(ABORT,\'Strategy Lab gate counts are kept\');END;');
  const policy = db.prepare('INSERT OR IGNORE INTO lab_policies VALUES(?,?,?,?)');
  for (const s of LAB_STRATEGIES) policy.run(LAB_POLICY_HASHES[s.id], s.id, at, JSON.stringify({ strategy: s, common: LAB_COMMON, policyHash: LAB_POLICY_HASHES[s.id] }));
  installed.add(db);
}

/** Collects Strategy Lab decisions for one batch of evaluations: writes a pick only when a strategy passes and has no
 * pick yet for the family; counts gates in memory and folds them into one aggregate row per slate and strategy on flush. */
export function labWriter(db: DatabaseSync, at: string) {
  installLab(db, at);
  const insert = db.prepare('INSERT OR IGNORE INTO lab_picks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'), counts = new Map<string, GateCounts>();
  const bump = (slate: string, id: LabStrategyId) => { const k = slate + '|' + id; let c = counts.get(k); if (!c) counts.set(k, c = emptyCounts()); return c; };
  return {
    add(r: LabRecord) {
      if (!r.lab) return;
      const q = r.quote, alternate = !!q.marketKey, atMs = ms(r.at), startsMs = ms(q.event.startsAt), slate = melbourneDay(startsMs), family = familyKey(q), preTip = atMs < startsMs;
      for (const s of LAB_STRATEGIES) {
        const v: LabVerdict | undefined = r.lab[s.id]; if (!v || alternate && !s.alternates) continue;
        const ready = r.sourceReady || s.ignoreInjuryHolds && r.holdOnly;
        const timing = !preTip ? 'LAB_PRE_TIP' : s.morningWindow && !inMorningWindow(atMs) ? 'LAB_MORNING_WINDOW' : s.checkpointWindows && !inWindows(atMs, s.checkpointWindows) ? 'LAB_CHECKPOINT_WINDOW' : s.lateMinutes !== null && startsMs - atMs > s.lateMinutes * 60000 ? 'LAB_LATE_WINDOW' : null;
        const context = r.staleHistory ? 'LAB_PREVIOUS_GAME_NOT_LOADED' : tradeSettling(r.roster) ? LAB_TRADE_HOLD.gate : s.teammateTradeHold && r.roster?.teammateTrade ? LAB_TEAMMATE_TRADE.gate : blowoutHeld(q.side, r.expectedMargin) ? LAB_BLOWOUT_GUARD.gate : ready ? null : (r.dataGate ?? 'DATA_NOT_READY'), side = s.control && coinDraw(slate, family).side !== q.side ? 'LAB_COIN_SIDE' : null;
        const gate = timing ?? context ?? side ?? v.gate, c = bump(slate, s.id);
        c.evaluations++; c.lastAt = r.at; c.firstStartMs = c.firstStartMs === null ? startsMs : Math.min(c.firstStartMs, startsMs);
        if (gate) { c.gates[gate] = (c.gates[gate] ?? 0) + 1; if (!timing && !context && !side && v.single) c.nearMiss[v.single] = (c.nearMiss[v.single] ?? 0) + 1; continue; }
        c.passes++;
        const row = [s.id, family, r.evaluationId, q.event.id, slate, atMs, startsMs, q.decimalOdds, q.side, finite(v.shrunkEV), finite(v.conservativeEV), finite(v.claimed), LAB_POLICY_HASHES[s.id]] as const;
        if (insert.run(...row).changes) { c.newPicks++; c.bytes += rowBytes(row); }
      }
    },
    /** Folds this batch's counts into the per-slate aggregates. Returns the keys touched. */
    flush() {
      const read = db.prepare('SELECT body FROM lab_gate_counts WHERE slate=? AND strategy=?'), write = db.prepare('INSERT INTO lab_gate_counts VALUES(?,?,?) ON CONFLICT(slate,strategy) DO UPDATE SET body=excluded.body');
      for (const [k, c] of counts) {
        const [slate, strategy] = k.split('|'), old = read.get(slate, strategy) as { body: string } | undefined, prior: GateCounts = old ? JSON.parse(old.body) : emptyCounts();
        write.run(slate, strategy, JSON.stringify(mergeCounts(prior, c)));
      }
      const touched = counts.size; counts.clear(); return touched;
    },
  };
}
const finite = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : null;
/** Approximate stored bytes of one pick row and its slate index entry (text lengths, 8 per number, fixed record overhead). */
export const rowBytes = (row: readonly unknown[]) => row.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length : 8), 0) + 2 + 4 + 10 + 24 + 32;
export function mergeCounts(a: GateCounts, b: GateCounts): GateCounts {
  const add = (x: Record<string, number>, y: Record<string, number>) => { const o = { ...x }; for (const [k, v] of Object.entries(y)) o[k] = (o[k] ?? 0) + v; return o; };
  return {
    evaluations: a.evaluations + b.evaluations, passes: a.passes + b.passes, newPicks: a.newPicks + b.newPicks, gates: add(a.gates, b.gates), nearMiss: add(a.nearMiss, b.nearMiss), bytes: a.bytes + b.bytes,
    firstStartMs: a.firstStartMs === null ? b.firstStartMs : b.firstStartMs === null ? a.firstStartMs : Math.min(a.firstStartMs, b.firstStartMs), lastAt: [a.lastAt, b.lastAt].filter(Boolean).sort().at(-1) ?? null,
  };
}
