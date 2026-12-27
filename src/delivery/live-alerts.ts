// Live bet alerts for a promoted Strategy Lab strategy (owner request of 27 December 2026). Built and tested, but OFF:
// nothing here runs on a schedule yet, and it sends nothing unless ALL of these hold:
//   1. the owner's signed approval file names the strategy (after its §4 review; resuming live issuance needs the owner);
//   2. live issuance is not paused (src/strategy-lab/pause.ts);
//   3. config telegram.liveAlertsEnabled is true and the Telegram chat is freshly verified (verify-telegram, run by the owner).
// Each alert is one message: the bet, the game, the bookmaker and price, the Aggressive stake under the daily limit, and
// a one-line reason (src/delivery/alert.ts). A pick is alerted at most once (its evaluation ID is the outbox key), only
// if it was registered in the last 30 minutes and its game starts more than 5 minutes later. Skipped picks (the day's
// limit used) are never alerted. Records are append-only; an uncertain send is never blindly retried.
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { hash, ms } from '../core/domain';
import type { Config } from '../core/config';
import type { Store } from '../core/store';
import { Telegram, TelegramFailure } from '../core/telegram';
import { livePause } from '../strategy-lab/pause';
import { LAB_STRATEGIES, type LabStrategyId } from '../strategy-lab/policy';
import type { LabPick } from '../strategy-lab/read';
import { alertText, type AlertInput } from './alert';

export const LIVE_ALERTS = Object.freeze({
  version: 'edgelab-live-alerts/1',
  approvalPath: '.local/live-approval.json',
  maxDailyLimitAUD: 500,
  freshMinutes: 30,
  minMinutesBeforeTip: 5,
  maxAttempts: 3,
  sizing: 'the Aggressive earned stake under the daily limit (lab-capped-daily/3), as the Lab shows it',
});

const approvalSchema = z.object({
  version: z.literal('owner-live-approval/1'),
  strategy: z.string().refine(id => LAB_STRATEGIES.some(s => s.id === id), 'UNKNOWN_STRATEGY'),
  approvedAt: z.string().refine(x => Number.isFinite(Date.parse(x))),
  dailyLimitAUD: z.number().positive().max(LIVE_ALERTS.maxDailyLimitAUD),
  reviewEvidence: z.string().min(1),
}).strict();
export type LiveApproval = z.infer<typeof approvalSchema>;

/** The owner's approval, or null when there is none (the default). A malformed file is refused, never guessed. */
export function liveApproval(path: string = LIVE_ALERTS.approvalPath, at = new Date().toISOString()): LiveApproval | null {
  if (!existsSync(path)) return null;
  const a = approvalSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  if (ms(a.approvedAt) > ms(at)) throw new Error('LIVE_APPROVAL_IN_THE_FUTURE');
  return a;
}

/** Each strategy's reason in a few words; the projection and win chance are added after it. */
export const STRATEGY_LEADS: Partial<Record<LabStrategyId, string>> = {
  agreement: 'Both models agree', 'opus-agreement': 'Both models agree',
  'unders-only': 'Model edge on the under', 'no-injury-holds': 'Model edge, no injury doubt', strict: 'Clears every check',
  'legacy-a-v2': 'Morning full-slate value', 'opus-legacy-a-v2': 'Morning full-slate value', 'price-model': 'Best price and model agree',
  'price-edge': 'Beats the market price', 'sharp-consensus': 'Sharp books agree', 'big-edge': 'Large model edge', 'late-price': 'Late value',
};

const PROPS = ['points', 'rebounds', 'assists', 'threes'] as const;
/** The alert for one Lab pick. */
export function labPickAlert(p: LabPick, strategyName: string): AlertInput {
  if (!PROPS.includes(p.prop as typeof PROPS[number])) throw new Error('ALERT_UNKNOWN_PROP');
  if (!p.away || !p.home) throw new Error('ALERT_FIXTURE_TEAMS_REQUIRED');
  return {
    source: strategyName, lead: STRATEGY_LEADS[p.strategy] ?? 'Model edge', player: p.player, team: p.team ?? null, side: p.side, line: p.line,
    alternate: p.market.endsWith('_alternate'), prop: p.prop as AlertInput['prop'], away: p.away, home: p.home, startsAt: p.startsAt,
    bookmaker: p.bookmaker, odds: p.odds, stakeAUD: p.aggressiveAUD ?? null, probability: p.claimed ?? null,
    projectionMean: p.projection?.mean ?? null, last10: p.projection?.last10 ?? null,
  };
}

const install = (s: Store) => s.db.exec(`CREATE TABLE IF NOT EXISTS live_alert_outbox(id TEXT PRIMARY KEY,strategy TEXT NOT NULL,at TEXT NOT NULL,text TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,message_id TEXT,error TEXT);
CREATE TRIGGER IF NOT EXISTS live_alert_outbox_text_immutable BEFORE UPDATE OF id,strategy,at,text ON live_alert_outbox BEGIN SELECT RAISE(ABORT,'live alert records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_alert_outbox_no_delete BEFORE DELETE ON live_alert_outbox BEGIN SELECT RAISE(ABORT,'live alert records are immutable'); END;`);

/** Why no alerts can go out right now, or null when every switch is on. */
export function liveAlertsHeld(config: Config, approval: LiveApproval | null, at: string) {
  if (!approval) return 'NO_OWNER_LIVE_APPROVAL';
  if (livePause()) return 'LIVE_ISSUANCE_PAUSED';
  if (!config.telegram.liveAlertsEnabled || !config.networkEnabled || config.operatingMode === 'disabled') return 'LIVE_ALERTS_SWITCHED_OFF';
  return null;
}

/** Queue the approved strategy's new, staked picks. The table is created only once every switch is on. */
export function enqueueLiveAlerts(store: Store, config: Config, picks: readonly LabPick[], at: string, approval = liveApproval(LIVE_ALERTS.approvalPath, at)) {
  const held = liveAlertsHeld(config, approval, at); if (held) return { queued: 0, held };
  const s = LAB_STRATEGIES.find(x => x.id === approval!.strategy)!, now = ms(at);
  install(store);
  const insert = store.db.prepare("INSERT OR IGNORE INTO live_alert_outbox(id,strategy,at,text,state) VALUES (?,?,?,?,'pending')");
  let queued = 0;
  for (const p of picks) {
    if (p.strategy !== s.id || p.aggressiveSkipped || !(p.aggressiveAUD! > 0)) continue;
    if (now - ms(p.at) > LIVE_ALERTS.freshMinutes * 60000 || ms(p.startsAt) - now < LIVE_ALERTS.minMinutesBeforeTip * 60000) continue;
    queued += Number(insert.run(hash(['live-alert', s.id, p.evaluationId]), s.id, at, alertText(labPickAlert(p, s.name))).changes);
  }
  return { queued, held: null };
}

/** Send what is queued. Quiet hours, the pause and the switch are checked again at the moment of sending. */
export async function dispatchLiveAlerts(store: Store, config: Config, transport: Pick<Telegram, 'sendAlert' | 'verified'> = new Telegram(config, store), at = new Date().toISOString(), approval = liveApproval(LIVE_ALERTS.approvalPath, at)) {
  const held = liveAlertsHeld(config, approval, at); if (held) return { accepted: 0, held };
  if (!transport.verified(at)) return { accepted: 0, held: 'TELEGRAM_NOT_VERIFIED' };
  install(store);
  store.db.prepare("UPDATE live_alert_outbox SET state='uncertain',error='Interrupted send; no blind resend' WHERE state='sending'").run();
  const rows = store.db.prepare("SELECT id,text,attempts FROM live_alert_outbox WHERE state IN ('pending','retryable_failed') ORDER BY at,id LIMIT 20").all() as { id: string; text: string; attempts: number }[];
  let accepted = 0;
  for (const r of rows) {
    if (r.attempts >= LIVE_ALERTS.maxAttempts) continue;
    if (!store.db.prepare("UPDATE live_alert_outbox SET state='sending',attempts=attempts+1 WHERE id=? AND state IN ('pending','retryable_failed')").run(r.id).changes) continue;
    try { const res = await transport.sendAlert(r.text); store.db.prepare("UPDATE live_alert_outbox SET state='accepted',message_id=?,error=NULL WHERE id=?").run(res.guid, r.id); accepted++; }
    catch (e) {
      const f = e instanceof TelegramFailure ? e : new TelegramFailure('telegram_unknown_failure', true);
      const state = f.uncertain ? 'uncertain' : f.retryAfter !== null ? 'retryable_failed' : 'rejected';
      store.db.prepare('UPDATE live_alert_outbox SET state=?,error=? WHERE id=?').run(state, f.kind, r.id);
    }
  }
  return { accepted, held: null };
}
