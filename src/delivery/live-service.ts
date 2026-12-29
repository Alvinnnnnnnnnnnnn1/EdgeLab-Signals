// The live-alerts service (owner decision of 29 Dec 2026). Every minute it reads the Lab (read-only), queues the
// approved strategy's new picks with their live stakes and sends what is queued. It holds, sending nothing, while
// there is no owner approval, the switch is off, Telegram is unverified or the stop-loss is reached. Its records live
// in their own database (.local/live/live-alerts.sqlite); it only reads the signals database and the Lab journal.
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../core/config';
import { Store } from '../core/store';
import { Telegram } from '../core/telegram';
import { computeLab, type LabPick } from '../strategy-lab/read';
import { LIVE_ALERTS, liveApproval, liveAlertsHeld, enqueueLiveAlerts, dispatchLiveAlerts, readLiveLedger, type LiveApproval } from './live-alerts';

const TICK_MS = 60_000, RECOMPUTE_MS = 10 * 60_000;
const log = (x: object) => console.log(JSON.stringify({ at: new Date().toISOString(), service: 'live-alerts', ...x }));

/** The newest registration time of the strategy's picks in the Lab journal (one small read-only query). */
function newestPick(strategy: string) {
  const path = process.env.EDGELAB_V16_JOURNAL; if (!path || !existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Number((db.prepare('SELECT max(at_ms) m FROM lab_picks WHERE strategy=?').get(strategy) as { m: number | null }).m ?? 0); } finally { db.close(); }
}

export async function liveTick(live: Store, signals: Store, state: { seen: number; computedAt: number; picks: LabPick[] }, at = new Date().toISOString()) {
  const config = loadConfig();
  let approval: LiveApproval | null = null, error: string | null = null;
  try { approval = liveApproval(LIVE_ALERTS.approvalPath, at); } catch (e) { error = 'LIVE_APPROVAL_INVALID:' + String((e as Error).message).slice(0, 120); }
  const held = error ?? liveAlertsHeld(config, approval);
  if (held) { live.set('live:status', { at, held, version: LIVE_ALERTS.version }); return { held }; }
  const newest = newestPick(approval!.strategy) ?? 0, now = Date.parse(at);
  if (newest > state.seen || now - state.computedAt >= RECOMPUTE_MS) {
    const lab = computeLab(at) as { available: boolean; picksByStrategy?: Map<string, LabPick[]> };
    if (lab.available && lab.picksByStrategy) { state.picks = lab.picksByStrategy.get(approval!.strategy) ?? []; state.seen = newest; state.computedAt = now; }
  }
  const q = enqueueLiveAlerts(live, config, state.picks, at, approval);
  const d = await dispatchLiveAlerts(live, config, new Telegram(config, signals), at, approval);
  const { ledger } = readLiveLedger(live, state.picks, approval!, at);
  const status = { at, version: LIVE_ALERTS.version, strategy: approval!.strategy, held: q.held ?? d.held, queued: q.queued, skipped: q.skipped, accepted: d.accepted, expired: d.expired, balanceAUD: ledger.balanceAUD, stopped: ledger.stopped };
  live.set('live:status', status);
  if (q.queued || q.skipped || d.accepted || d.expired || status.held) log(status);
  return status;
}

export async function runLiveService() {
  const config = loadConfig(), livePath = process.env.EDGELAB_LIVE_DB ?? LIVE_ALERTS.databasePath, signalsPath = process.env.EDGELAB_DB ?? config.database;
  mkdirSync(dirname(livePath), { recursive: true, mode: 0o700 });
  const live = new Store(livePath), signals = new Store(signalsPath, true), state = { seen: 0, computedAt: 0, picks: [] as LabPick[] };
  log({ start: true, livePath, version: LIVE_ALERTS.version });
  let stopping = false; const stop = () => { stopping = true; }; process.on('SIGTERM', stop); process.on('SIGINT', stop);
  while (!stopping) {
    try { await liveTick(live, signals, state); } catch (e) { log({ error: String((e as Error).message).slice(0, 300) }); }
    for (let i = 0; i < TICK_MS / 1000 && !stopping; i++) await new Promise(r => setTimeout(r, 1000));
  }
  live.close(); signals.close(); log({ stopped: true });
}

if (process.argv[1]?.endsWith('live-service.ts')) await runLiveService();
