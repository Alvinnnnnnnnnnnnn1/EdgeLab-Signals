import { readFileSync } from 'node:fs';

/** Owner decision of 21 December 2026: live issuance is paused. No new issued recommendations and no Telegram
 * pick delivery; every past recommendation, grade and record is kept unchanged; the live rollback trigger is
 * suspended while paused. The markets service keeps acquiring and evaluating on its existing schedule.
 *
 * The pause is a private decision file named by EDGELAB_LIVE_PAUSE on the service. config/local.json cannot carry
 * it: that file is hash-pinned by the running M1 trial protocol and its schema is strict in earlier releases.
 * Fail closed: once the variable is set, an unreadable or malformed file still means paused. */
export const LIVE_PAUSE_DECISION = Object.freeze({
  version: 'live-issuance-pause/1',
  ownerDecision: '2026-12-21',
  paused: true,
  scope: 'no new issued recommendations; no Telegram pick delivery; no test sends',
  kept: 'every past issued recommendation, grade, outbox record and cohort',
  rollbackTrigger: 'suspended while paused',
  evaluation: 'the markets service keeps acquiring prices on its existing schedule and allowance and evaluates every quote for the Strategy Lab',
  resume: 'owner approval only',
});
export interface LivePause { paused: true; ownerDecision: string; reason: string; source: 'decision-file' | 'decision-file-unreadable' }

export function livePause(env: NodeJS.ProcessEnv = process.env): LivePause | null {
  const path = env.EDGELAB_LIVE_PAUSE; if (!path) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    if (v?.version !== LIVE_PAUSE_DECISION.version || v.paused !== true) throw Error('LIVE_PAUSE_FILE_INVALID');
    return { paused: true, ownerDecision: String(v.ownerDecision ?? LIVE_PAUSE_DECISION.ownerDecision), reason: String(v.scope ?? LIVE_PAUSE_DECISION.scope), source: 'decision-file' };
  } catch { return { paused: true, ownerDecision: LIVE_PAUSE_DECISION.ownerDecision, reason: 'pause file unreadable: failing closed', source: 'decision-file-unreadable' }; }
}
export const liveIssuancePaused = (env: NodeJS.ProcessEnv = process.env) => livePause(env) !== null;
