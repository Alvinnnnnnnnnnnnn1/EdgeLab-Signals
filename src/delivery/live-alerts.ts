// Live bet alerts for one owner-approved Strategy Lab strategy (owner decisions of 27 and 29 December 2026).
//
// The owner placed Agreement live from the 31 December 2026 slate, ahead of its 250-bet review: the Aggressive earned
// stake under an A$500 daily limit on its own live bankroll of A$5,000, a 15% stop-loss, and alerts allowed until
// midnight (so the 23:00 check alerts). Every other Lab strategy stays paper, and M2 issuance stays paused.
//
// Nothing is sent unless ALL of these hold:
//   1. the owner's approval file (.local/live-approval.json) names the strategy, first slate, bankroll, limit and stop-loss;
//   2. the live-alerts service runs with EDGELAB_LIVE_ALERTS=on, and the network is on;
//   3. the Telegram chat is freshly verified (verify-telegram, run by the owner);
//   4. the live bankroll is above its stop-loss;
//   5. it is not 00:00–07:00 Melbourne at the moment of sending.
// A pick is alerted at most once, only from the approved first slate on, within 30 minutes of being registered and
// more than 5 minutes before tip. Its stake is fixed when it is queued and stored with it: the live record is what was
// alerted, never recomputed. Records are append-only; an uncertain send is never blindly retried.
//
// Two stakes (owner request of 3 Jan 2027): every bet alert carries the Lab's suggested stake beside the Aggressive one,
// and each has its own record on the approved bankroll. The owner chooses which to place; nothing here depends on that
// choice. Each stake has the approved daily limit on its own; a pick is alerted when either stake fits (the other then
// shows its limit as reached) and skipped only when neither does. The stop-loss stays on the Aggressive record, as
// approved, and stops all alerts.
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { hash, ms } from '../core/domain';
import type { Config } from '../core/config';
import type { Store } from '../core/store';
import { Telegram, TelegramFailure } from '../core/telegram';
import { LAB_STRATEGIES, type LabStrategyId } from '../strategy-lab/policy';
import type { LabPick } from '../strategy-lab/read';
import { LAB_STAKE_VARIANTS, earnedMultiplier, earnedStake, type VariantPick } from '../strategy-lab/stake-variants';
import { labStakeAUD, LAB_STAKE_POLICY } from '../strategy-lab/stake';
import { alertText, type AlertInput } from './alert';
import { LIVE_SWITCH_VARIABLE, liveSwitchOn } from './switch';
export { liveSwitchOn };

export const LIVE_ALERTS = Object.freeze({
  version: 'edgelab-live-alerts/3',
  approvalPath: '.local/live-approval.json',
  databasePath: '.local/live/live-alerts.sqlite',
  switchVariable: LIVE_SWITCH_VARIABLE,
  maxDailyLimitAUD: 500,
  maxStopLossPct: 50,
  freshMinutes: 30,
  minMinutesBeforeTip: 5,
  maxAttempts: 3,
  quietHours: '00:00–07:00 Melbourne (owner decision of 29 Dec 2026: the 23:00 check may alert)',
  settleFallbackHours: 3,
  sizing: 'lab-stake-variants/1 Aggressive earned on the live bankroll: ½ Kelly on conservative EV × the multiplier earned from the live record against the close (1× until 30 live bets), at most 3% of the balance a bet and 10% a slate, halved more than 20% below peak, $10 minimum, rounded to $5; then the daily limit, best value first within a check',
  suggestedSizing: 'lab-suggested-stake/2: ¼ Kelly on conservative EV at a fixed $2,000, $10–$150 a pick, rounded to $5; then its own daily limit',
  stakes: 'both on every alert; each with its own record and daily limit; the stop-loss on the Aggressive record',
});

const approvalSchema = z.object({
  version: z.literal('owner-live-approval/2'),
  strategy: z.string().refine(id => LAB_STRATEGIES.some(s => s.id === id), 'UNKNOWN_STRATEGY'),
  approvedAt: z.string().refine(x => Number.isFinite(Date.parse(x))),
  firstSlate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startingBankrollAUD: z.number().positive(),
  dailyLimitAUD: z.number().positive().max(LIVE_ALERTS.maxDailyLimitAUD),
  stopLossPct: z.number().positive().max(LIVE_ALERTS.maxStopLossPct),
  ownerInstruction: z.string().min(1),
  /** Owner amendments to the live price limit from their time on, without restarting the live record (owner decisions
   *  of 2 Jan 2027: an upper limit of 2.00, then back to no limit). They are not part of the approval hash, so the
   *  bankroll, the stop-loss, the earned stake and every alert already recorded carry on unchanged. The latest
   *  amendment in force sets the limit; maxOdds null means no limit. Amendments are kept, never deleted. */
  amendments: z.array(z.object({
    at: z.string().refine(x => Number.isFinite(Date.parse(x))),
    maxOdds: z.number().gt(1).nullable(),
    ownerInstruction: z.string().min(1),
  }).strict()).optional(),
}).strict();
export type LiveApproval = z.infer<typeof approvalSchema>;

/** The upper price limit in force for a pick registered at `at`: the latest amendment's, or Infinity when none applies
 *  or the latest lifts the limit (maxOdds null). */
export const liveMaxOdds = (a: LiveApproval, at: string) => {
  const inForce = (a.amendments ?? []).filter(x => ms(x.at) <= ms(at)).sort((x, y) => ms(x.at) - ms(y.at)).at(-1);
  return inForce?.maxOdds ?? Infinity;
};

/** The owner's approval, or null when there is none (the default). A malformed file is refused, never guessed. */
export function liveApproval(path: string = LIVE_ALERTS.approvalPath, at = new Date().toISOString()): LiveApproval | null {
  if (!existsSync(path)) return null;
  const a = approvalSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  if (ms(a.approvedAt) > ms(at)) throw new Error('LIVE_APPROVAL_IN_THE_FUTURE');
  for (const x of a.amendments ?? []) if (ms(x.at) < ms(a.approvedAt) || ms(x.at) > ms(at)) throw new Error('LIVE_AMENDMENT_TIME_INVALID');
  return a;
}
/** The approval's identity: everything except later amendments, which narrow it without starting a new live record. */
export const approvalHash = (a: LiveApproval) => { const { amendments: _, ...base } = a; return hash(base); };

/** Each strategy's reason in a few words; the projection and win chance are added after it. */
export const STRATEGY_LEADS: Partial<Record<LabStrategyId, string>> = {
  agreement: 'Both models agree', 'opus-agreement': 'Both models agree', 'agreement-clear-unders': 'Both models agree, clear under', 'agreement-capped': 'Both models agree',
  'unders-only': 'Model edge on the under', 'no-injury-holds': 'Model edge, no injury doubt', strict: 'Clears every check',
  'legacy-a-v2': 'Morning full-slate value', 'opus-legacy-a-v2': 'Morning full-slate value', 'price-model': 'Best price and model agree',
  'price-edge': 'Beats the market price', 'sharp-consensus': 'Sharp books agree', 'big-edge': 'Large model edge', 'late-price': 'Late value',
};

const PROPS = ['points', 'rebounds', 'assists', 'threes'] as const;
/** The alert for one Lab pick; the stake is the one passed in (the live stake), else the Lab's Aggressive stake. */
export function labPickAlert(p: LabPick, strategyName: string, stakeAUD: number | null = p.aggressiveAUD ?? null, suggestedAUD?: number | null): AlertInput {
  if (!PROPS.includes(p.prop as typeof PROPS[number])) throw new Error('ALERT_UNKNOWN_PROP');
  if (!p.away || !p.home) throw new Error('ALERT_FIXTURE_TEAMS_REQUIRED');
  return {
    source: strategyName, lead: STRATEGY_LEADS[p.strategy] ?? 'Model edge', player: p.player, team: p.team ?? null, side: p.side, line: p.line,
    alternate: p.market.endsWith('_alternate'), prop: p.prop as AlertInput['prop'], away: p.away, home: p.home, startsAt: p.startsAt,
    bookmaker: p.bookmaker, odds: p.odds, stakeAUD, probability: p.claimed ?? null,
    projectionMean: p.projection?.mean ?? null, last10: p.projection?.last10 ?? null,
    ...(suggestedAUD !== undefined ? { suggestedAUD } : {}),
  };
}

export const installLive = (s: Store) => s.db.exec(`CREATE TABLE IF NOT EXISTS live_alerts(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN('bet','notice')),strategy TEXT NOT NULL,evaluation_id TEXT,slate TEXT,registered_at TEXT,starts_at TEXT,odds REAL,conservative_ev REAL,stake_aud REAL NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,rank INTEGER,queued_at TEXT NOT NULL,approval_hash TEXT NOT NULL,text TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,message_id TEXT,error TEXT);
CREATE TRIGGER IF NOT EXISTS live_alerts_immutable BEFORE UPDATE OF id,kind,strategy,evaluation_id,slate,registered_at,starts_at,odds,conservative_ev,stake_aud,skipped,rank,queued_at,approval_hash,text ON live_alerts BEGIN SELECT RAISE(ABORT,'live alert records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_alerts_no_delete BEFORE DELETE ON live_alerts BEGIN SELECT RAISE(ABORT,'live alert records are immutable'); END;
CREATE TABLE IF NOT EXISTS live_stops(id TEXT PRIMARY KEY,at TEXT NOT NULL,approval_hash TEXT NOT NULL,balance_aud REAL NOT NULL,threshold_aud REAL NOT NULL);
CREATE TRIGGER IF NOT EXISTS live_stops_immutable BEFORE UPDATE ON live_stops BEGIN SELECT RAISE(ABORT,'live stop records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_stops_no_delete BEFORE DELETE ON live_stops BEGIN SELECT RAISE(ABORT,'live stop records are immutable'); END;
CREATE TABLE IF NOT EXISTS live_alert_stakes(alert_id TEXT PRIMARY KEY REFERENCES live_alerts(id),suggested_aud REAL NOT NULL CHECK(suggested_aud>=0),rule TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS live_alert_stakes_immutable BEFORE UPDATE ON live_alert_stakes BEGIN SELECT RAISE(ABORT,'live alert stakes are immutable'); END;
CREATE TRIGGER IF NOT EXISTS live_alert_stakes_no_delete BEFORE DELETE ON live_alert_stakes BEGIN SELECT RAISE(ABORT,'live alert stakes are immutable'); END;`);

export interface LiveRow { id: string; kind: 'bet' | 'notice'; strategy: string; evaluation_id: string | null; slate: string | null; registered_at: string | null; starts_at: string | null; odds: number | null; conservative_ev: number | null; stake_aud: number; skipped: number; rank: number | null; queued_at: string; approval_hash: string; text: string; state: string; attempts: number; message_id: string | null; error: string | null }
export interface LiveResult { result: string | null; units: number | null; settledAt: string | null; startsAt: string; marketCLV?: number | null }
export interface LiveBet { id: string; evaluationId: string; slate: string; registeredAt: string; startsAt: string; odds: number; stakeAUD: number; suggestedAUD?: number | null; state: string; result: string | null; profitAUD: number | null; settled: boolean; text: string }
export interface LiveDay { slate: string; bets: number; skipped: number; stakedAUD: number; won: number; lost: number; pending: number; profitAUD: number; balanceAUD: number }
export interface LiveLedger { bankrollAUD: number; balanceAUD: number; profitAUD: number; peakAUD: number; stakedAUD: number; openAUD: number; bets: number; won: number; lost: number; pending: number; skipped: number; roiPct: number | null; stopLossAUD: number; stopped: boolean; days: LiveDay[]; list: LiveBet[] }

const round2 = (x: number) => Math.round(x * 100) / 100;
/** Bets that count: alerted (or possibly alerted) and not refused or expired before sending. */
const isLive = (r: LiveRow) => r.kind === 'bet' && !r.skipped && !['rejected', 'expired'].includes(r.state);
const counts = (r: LiveRow) => isLive(r) && r.stake_aud > 0;
/** Which stake a record follows: the Aggressive stake (stored on the alert) or the suggested one (live_alert_stakes). */
export type StakeOf = (r: LiveRow) => number;
type OtherOf = (r: LiveRow) => number | null;
const aggressiveOf: StakeOf = r => r.stake_aud;
const settledAt = (x: LiveResult) => x.settledAt ?? new Date(ms(x.startsAt) + LIVE_ALERTS.settleFallbackHours * 3600000).toISOString();

/** The live record from the stored alerts and the Lab's grading, as of `at`. Stakes are the stored ones. */
export function liveLedger(rows: readonly LiveRow[], results: ReadonlyMap<string, LiveResult>, approval: Pick<LiveApproval, 'startingBankrollAUD' | 'stopLossPct'>, at: string, stops = 0, stakeOf: StakeOf = aggressiveOf, other?: OtherOf): LiveLedger {
  const bank = approval.startingBankrollAUD, list: LiveBet[] = [], day = new Map<string, LiveDay>();
  const bets = rows.filter(r => r.kind === 'bet').sort((a, b) => a.queued_at.localeCompare(b.queued_at) || (a.rank ?? 0) - (b.rank ?? 0));
  const timeline: { t: number; pl: number }[] = [];
  for (const r of bets) {
    const d = day.get(r.slate!) ?? day.set(r.slate!, { slate: r.slate!, bets: 0, skipped: 0, stakedAUD: 0, won: 0, lost: 0, pending: 0, profitAUD: 0, balanceAUD: 0 }).get(r.slate!)!;
    if (r.skipped) { d.skipped++; continue; }
    if (!isLive(r)) continue;
    const stake = stakeOf(r); if (!(stake > 0)) { d.skipped++; continue; }
    const x = results.get(r.evaluation_id!), done = !!x?.result && x.units !== null && ms(settledAt(x)) <= ms(at), pl = done ? round2(stake * x!.units!) : null;
    d.bets++; d.stakedAUD += stake;
    if (done) { d.profitAUD = round2(d.profitAUD + pl!); if (pl! > 0) d.won++; else if (pl! < 0) d.lost++; timeline.push({ t: ms(settledAt(x!)), pl: pl! }); } else d.pending++;
    list.push({ id: r.id, evaluationId: r.evaluation_id!, slate: r.slate!, registeredAt: r.registered_at!, startsAt: r.starts_at!, odds: r.odds!, stakeAUD: stake, suggestedAUD: other ? other(r) : null, state: r.state, result: done ? x!.result : null, profitAUD: pl, settled: done, text: r.text });
  }
  let balance = bank, peak = bank;
  for (const e of timeline.sort((a, b) => a.t - b.t)) { balance = round2(balance + e.pl); peak = Math.max(peak, balance); }
  let running = bank; const days = [...day.values()].sort((a, b) => a.slate.localeCompare(b.slate)).map(d => { running = round2(running + d.profitAUD); return { ...d, balanceAUD: running }; }).reverse();
  const settled = list.filter(b => b.settled), staked = list.reduce((n, b) => n + b.stakeAUD, 0), settledStake = settled.reduce((n, b) => n + b.stakeAUD, 0);
  const stopLossAUD = round2(bank * (1 - approval.stopLossPct / 100));
  return {
    bankrollAUD: bank, balanceAUD: balance, profitAUD: round2(balance - bank), peakAUD: peak, stakedAUD: round2(staked), openAUD: round2(list.filter(b => !b.settled).reduce((n, b) => n + b.stakeAUD, 0)),
    bets: list.length, won: settled.filter(b => b.profitAUD! > 0).length, lost: settled.filter(b => b.profitAUD! < 0).length, pending: list.length - settled.length,
    skipped: [...day.values()].reduce((n, d) => n + d.skipped, 0), roiPct: settledStake > 0 ? round2((balance - bank) / settledStake * 100) : null,
    stopLossAUD, stopped: stops > 0 || balance <= stopLossAUD, days, list: list.reverse(),
  };
}

/** Each alert's suggested stake, for alerts queued with both stakes (from 3 Jan 2027). */
const suggestedStakes = (s: Store) => {
  if (!s.db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_alert_stakes'").get()) return new Map<string, number>();
  return new Map((s.db.prepare('SELECT alert_id,suggested_aud FROM live_alert_stakes').all() as { alert_id: string; suggested_aud: number }[]).map(r => [r.alert_id, r.suggested_aud]));
};
const readRows = (s: Store) => s.db.prepare('SELECT * FROM live_alerts ORDER BY queued_at,id').all() as unknown as LiveRow[];
const stopCount = (s: Store, a: LiveApproval) => Number((s.db.prepare('SELECT count(*) n FROM live_stops WHERE approval_hash=?').get(approvalHash(a)) as { n: number }).n);

/** Why nothing can be queued or sent right now, or null. Telegram verification is checked again at sending. */
export function liveAlertsHeld(config: Config, approval: LiveApproval | null, env: NodeJS.ProcessEnv = process.env) {
  if (!approval) return 'NO_OWNER_LIVE_APPROVAL';
  if (!liveSwitchOn(env) || !config.networkEnabled || config.operatingMode === 'disabled') return 'LIVE_ALERTS_SWITCHED_OFF';
  return null;
}

/** The live record for the approval in force: the stored alerts and the Lab's grades. Read-only stores are not altered. */
export function readLiveLedger(live: Store, picks: readonly LabPick[], approval: LiveApproval, at: string, write = true) {
  if (write) installLive(live);
  else if (!live.db.prepare("SELECT 1 FROM sqlite_master WHERE name='live_alerts'").get()) { const results = new Map<string, LiveResult>(), empty = liveLedger([], results, approval, at); return { rows: [] as LiveRow[], results, stakes: new Map<string, number>(), ledger: empty, suggested: empty, dual: false }; }
  const h = approvalHash(approval), rows = readRows(live).filter(r => r.approval_hash === h);
  const results = new Map<string, LiveResult>(picks.map(p => [p.evaluationId, { result: p.result, units: p.units, settledAt: p.settledAt, startsAt: p.startsAt, marketCLV: p.marketCLV ?? null }]));
  const stakes = suggestedStakes(live), suggestedOf: StakeOf = r => stakes.get(r.id) ?? 0, stops = stopCount(live, approval);
  return { rows, results, stakes, ledger: liveLedger(rows, results, approval, at, stops, aggressiveOf, r => stakes.get(r.id) ?? null),
    suggested: liveLedger(rows, results, approval, at, 0, suggestedOf, aggressiveOf), dual: rows.some(r => stakes.has(r.id)) };
}

const value = (p: LabPick) => typeof p.conservativeEV === 'number' && Number.isFinite(p.conservativeEV) ? p.conservativeEV : -Infinity;

/** Queue the approved strategy's new picks with their live stakes, or record them as skipped at the daily limit. */
export function enqueueLiveAlerts(live: Store, config: Config, picks: readonly LabPick[], at: string, approval = liveApproval(LIVE_ALERTS.approvalPath, at), env: NodeJS.ProcessEnv = process.env) {
  const held = liveAlertsHeld(config, approval, env); if (held) return { queued: 0, skipped: 0, held };
  const a = approval!, s = LAB_STRATEGIES.find(x => x.id === a.strategy)!, now = ms(at), h = approvalHash(a);
  const own = picks.filter(p => p.strategy === s.id);
  const { rows, results, ledger, stakes } = readLiveLedger(live, own, a, at);
  if (ledger.stopped) {
    if (live.db.prepare('INSERT OR IGNORE INTO live_stops(id,at,approval_hash,balance_aud,threshold_aud) VALUES (?,?,?,?,?)').run(hash(['live-stop', h]), at, h, ledger.balanceAUD, ledger.stopLossAUD).changes)
      live.db.prepare("INSERT OR IGNORE INTO live_alerts(id,kind,strategy,queued_at,approval_hash,text,state) VALUES (?,'notice',?,?,?,?,'pending')").run(hash(['live-stop-notice', h]), s.id, at, h, `⛔ <b>EdgeLab live alerts stopped</b> · ${s.name}\nThe live bankroll is $${ledger.balanceAUD.toFixed(2)}, at or below the ${a.stopLossPct}% stop-loss ($${ledger.stopLossAUD.toFixed(2)}). No more bets until the owner approves again.`);
    return { queued: 0, skipped: 0, held: 'LIVE_STOP_LOSS_REACHED' };
  }
  const seen = new Set(rows.map(r => r.evaluation_id));
  const fresh = own.filter(p => !seen.has(p.evaluationId) && p.slate >= a.firstSlate && now >= ms(p.at) && now - ms(p.at) <= LIVE_ALERTS.freshMinutes * 60000 && ms(p.startsAt) - now > LIVE_ALERTS.minMinutesBeforeTip * 60000)
    .sort((x, y) => ms(x.at) - ms(y.at) || value(y) - value(x) || x.evaluationId.localeCompare(y.evaluationId));
  if (!fresh.length) return { queued: 0, skipped: 0, held: null };
  // Running state from the stored record: the settled balance and peak, and the stakes already open or used on each slate.
  const E = LAB_STAKE_VARIANTS.earned, counted = rows.filter(counts), settledIds = new Set(ledger.list.filter(b => b.settled).map(b => b.id));
  const open = new Map<string, number>(), used = new Map<string, number>();
  for (const r of counted) { used.set(r.slate!, (used.get(r.slate!) ?? 0) + r.stake_aud); if (!settledIds.has(r.id)) open.set(r.slate!, (open.get(r.slate!) ?? 0) + r.stake_aud); }
  const usedSuggested = new Map<string, number>();
  for (const r of rows) if (isLive(r) && stakes.has(r.id)) usedSuggested.set(r.slate!, (usedSuggested.get(r.slate!) ?? 0) + stakes.get(r.id)!);
  const addStake = live.db.prepare('INSERT OR IGNORE INTO live_alert_stakes(alert_id,suggested_aud,rule) VALUES (?,?,?)');
  const history: VariantPick[] = counted.map(r => { const x = results.get(r.evaluation_id!); return { id: r.id, at: r.registered_at!, slate: r.slate!, startsAt: r.starts_at!, odds: r.odds!, conservativeEV: r.conservative_ev, units: x?.units ?? null, result: x?.result ?? null, settledAt: x?.settledAt ?? null, stakeAUD: r.stake_aud, marketCLV: x?.marketCLV ?? null }; });
  const insert = live.db.prepare("INSERT OR IGNORE INTO live_alerts(id,kind,strategy,evaluation_id,slate,registered_at,starts_at,odds,conservative_ev,stake_aud,skipped,rank,queued_at,approval_hash,text,state) VALUES (?,'bet',?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  let queued = 0, skipped = 0, rank = 0, lastAt = '';
  for (const p of fresh) {
    rank = p.at === lastAt ? rank + 1 : 1; lastAt = p.at;
    const vp: VariantPick = { id: p.id, at: p.at, slate: p.slate, startsAt: p.startsAt, odds: p.odds, conservativeEV: p.conservativeEV, units: null, result: null, settledAt: null, stakeAUD: null };
    let stake = earnedStake(vp, { balance: ledger.balanceAUD, peak: ledger.peakAUD, openOnSlate: open.get(p.slate) ?? 0 }, earnedMultiplier(history, now));
    const left = a.dailyLimitAUD - (used.get(p.slate) ?? 0);
    if (stake > left) stake = Math.floor(left / E.roundToAUD) * E.roundToAUD;
    if (stake < E.minimumAUD) stake = 0;
    let suggested = labStakeAUD(p.conservativeEV, p.odds) ?? 0;
    const leftSuggested = a.dailyLimitAUD - (usedSuggested.get(p.slate) ?? 0);
    if (suggested > leftSuggested) suggested = Math.floor(leftSuggested / LAB_STAKE_POLICY.roundToAUD) * LAB_STAKE_POLICY.roundToAUD;
    if (suggested < LAB_STAKE_POLICY.minimumAUD) suggested = 0;
    const id = hash(['live-alert', h, p.evaluationId]), cap = liveMaxOdds(a, p.at);
    if (p.odds > cap) { skipped += Number(insert.run(id, s.id, p.evaluationId, p.slate, p.at, p.startsAt, p.odds, p.conservativeEV, 0, 1, rank, at, h, `ODDS_ABOVE_LIVE_CAP:${cap}`, 'skipped').changes); continue; }
    if (!stake && !suggested) { skipped += Number(insert.run(id, s.id, p.evaluationId, p.slate, p.at, p.startsAt, p.odds, p.conservativeEV, 0, 1, rank, at, h, '', 'skipped').changes); continue; }
    const text = alertText(labPickAlert(p, s.name, stake, suggested));
    live.db.exec('BEGIN');
    try {
      if (insert.run(id, s.id, p.evaluationId, p.slate, p.at, p.startsAt, p.odds, p.conservativeEV, stake, 0, rank, at, h, text, 'pending').changes) {
        addStake.run(id, suggested, LAB_STAKE_POLICY.version);
        queued++;
        if (stake) { used.set(p.slate, (used.get(p.slate) ?? 0) + stake); open.set(p.slate, (open.get(p.slate) ?? 0) + stake); history.push({ ...vp, stakeAUD: stake }); }
        if (suggested) usedSuggested.set(p.slate, (usedSuggested.get(p.slate) ?? 0) + suggested);
      }
      live.db.exec('COMMIT');
    } catch (e) { live.db.exec('ROLLBACK'); throw e; }
  }
  return { queued, skipped, held: null };
}

/** Send what is queued. A bet older than 30 minutes or within 5 minutes of tip is expired, never sent late. */
export async function dispatchLiveAlerts(live: Store, config: Config, transport: Pick<Telegram, 'sendAlert' | 'verified'>, at = new Date().toISOString(), approval = liveApproval(LIVE_ALERTS.approvalPath, at), env: NodeJS.ProcessEnv = process.env) {
  const held = liveAlertsHeld(config, approval, env); if (held) return { accepted: 0, expired: 0, held };
  if (!transport.verified(at)) return { accepted: 0, expired: 0, held: 'TELEGRAM_NOT_VERIFIED' };
  installLive(live);
  live.db.prepare("UPDATE live_alerts SET state='uncertain',error='Interrupted send; no blind resend' WHERE state='sending'").run();
  const rows = live.db.prepare("SELECT id,kind,registered_at,starts_at,text,attempts FROM live_alerts WHERE state IN ('pending','retryable_failed') ORDER BY queued_at,rank,id LIMIT 20").all() as { id: string; kind: string; registered_at: string | null; starts_at: string | null; text: string; attempts: number }[];
  let accepted = 0, expired = 0; const now = ms(at);
  for (const r of rows) {
    if (r.kind === 'bet' && (now - ms(r.registered_at!) > LIVE_ALERTS.freshMinutes * 60000 || ms(r.starts_at!) - now <= LIVE_ALERTS.minMinutesBeforeTip * 60000)) { expired += Number(live.db.prepare("UPDATE live_alerts SET state='expired',error='Not sent in time' WHERE id=? AND state IN ('pending','retryable_failed')").run(r.id).changes); continue; }
    if (r.attempts >= LIVE_ALERTS.maxAttempts) { live.db.prepare("UPDATE live_alerts SET state='rejected',error=coalesce(error,'Attempts exhausted') WHERE id=?").run(r.id); continue; }
    if (!live.db.prepare("UPDATE live_alerts SET state='sending',attempts=attempts+1 WHERE id=? AND state IN ('pending','retryable_failed')").run(r.id).changes) continue;
    try { const res = await transport.sendAlert(r.text); live.db.prepare("UPDATE live_alerts SET state='accepted',message_id=?,error=NULL WHERE id=?").run(res.guid, r.id); accepted++; }
    catch (e) {
      const f = e instanceof TelegramFailure ? e : new TelegramFailure('telegram_unknown_failure', true);
      const quiet = f.kind === 'telegram_quiet_hours', state = quiet ? 'pending' : f.uncertain ? 'uncertain' : f.retryAfter !== null ? 'retryable_failed' : 'rejected';
      live.db.prepare('UPDATE live_alerts SET state=?,error=?,attempts=attempts-? WHERE id=?').run(state, f.kind, quiet ? 1 : 0, r.id);
    }
  }
  return { accepted, expired, held: null };
}
