// The live-alerts service (owner decision of 29 Dec 2026). Every minute, and within seconds of the approved strategy
// recording a new pick, it reads the Lab (read-only), queues the strategy's new picks with their live stakes and sends
// what is queued. It holds, sending nothing, while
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

const TICK_MS = 60_000, RECOMPUTE_MS = 10 * 60_000, WATCH_MS = 5_000;
const log = (x: object) => console.log(JSON.stringify({ at: new Date().toISOString(), service: 'live-alerts', ...x }));

/** A small fingerprint of the strategy's recent picks in the Lab journal: their count and newest registration time
 *  on the slates of the last three days (one indexed read-only query). It changes when any new pick is recorded,
 *  including several picks registered at the same instant, which a newest-time check alone would miss after the
 *  first of them. */
export function pickSignature(strategy: string, at = new Date().toISOString(), path = process.env.EDGELAB_V16_JOURNAL) {
  if (!path || !existsSync(path)) return null;
  const since = new Date(Date.parse(at) - 3 * 86_400_000).toISOString().slice(0, 10);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const r = db.prepare('SELECT count(*) n, max(at_ms) m FROM lab_picks WHERE slate>=? AND strategy=?').get(since, strategy) as { n: number; m: number | null };
    return `${r.n}:${r.m ?? 0}`;
  } catch (e) { if (/no such table/.test(String((e as Error).message))) return '0:0'; throw e; } finally { db.close(); }
}

type LiveState = { seen: string | null; computedAt: number; picks: LabPick[]; strategy?: string };

export async function liveTick(live: Store, signals: Store, state: LiveState, at = new Date().toISOString()) {
  const config = loadConfig();
  let approval: LiveApproval | null = null, error: string | null = null;
  try { approval = liveApproval(LIVE_ALERTS.approvalPath, at); } catch (e) { error = 'LIVE_APPROVAL_INVALID:' + String((e as Error).message).slice(0, 120); }
  const held = error ?? liveAlertsHeld(config, approval);
  if (held) { live.set('live:status', { at, held, version: LIVE_ALERTS.version }); return { held }; }
  state.strategy = approval!.strategy;
  const signature = pickSignature(approval!.strategy, at), now = Date.parse(at);
  if (signature !== state.seen || now - state.computedAt >= RECOMPUTE_MS) {
    const lab = computeLab(at) as { available: boolean; picksByStrategy?: Map<string, LabPick[]> };
    if (lab.available && lab.picksByStrategy) { state.picks = lab.picksByStrategy.get(approval!.strategy) ?? []; state.seen = signature; state.computedAt = now; }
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
  const live = new Store(livePath), signals = new Store(signalsPath, true), state: LiveState = { seen: null, computedAt: 0, picks: [] };
  log({ start: true, livePath, version: LIVE_ALERTS.version });
  let stopping = false; const stop = () => { stopping = true; }; process.on('SIGTERM', stop); process.on('SIGINT', stop);
  while (!stopping) {
    try { await liveTick(live, signals, state); } catch (e) { log({ error: String((e as Error).message).slice(0, 300) }); }
    // Wait up to a minute, but tick at once when the strategy records a new pick (checked every five seconds).
    for (let i = 1; i <= TICK_MS / 1000 && !stopping; i++) {
      await new Promise(r => setTimeout(r, 1000));
      if (state.strategy && i % (WATCH_MS / 1000) === 0) {
        try { if (pickSignature(state.strategy) !== state.seen) break; } catch { /* the full tick reports errors */ }
      }
    }
  }
  live.close(); signals.close(); log({ stopped: true });
}

if (process.argv[1]?.endsWith('live-service.ts')) await runLiveService();
