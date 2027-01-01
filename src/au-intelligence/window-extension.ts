import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { isLabCheckpoint, stageDeadline, LEGACY_CHECKPOINT_WINDOW_MINUTES, LAB_CHECKPOINTS } from './policy';

/**
 * Lab amendment 17 follow-up (owner, 31 Dec 2026: "increase check allowed time so it does not expire").
 * Slate checks planned before amendment 17 kept their stored 20-minute deadline. This extends
 * a queued, not-yet-started check's stored deadline to the amendment 17 window. Each change is kept,
 * with the original row, under its own key in the existing meta table. Nothing else about the check changes.
 */
export const WINDOW_EXTENSION_VERSION = 'lab-checkpoint-window-extension/1';
const MIN_LEAD_MS = 10 * 60000;
const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Job = { id: string; event_id: string; stage: string; due_at: string; deadline: string; state: string; body: string; error: string | null };

/** Records go in the existing meta table, one key per job: a new table would change the production schema that the
 * deployment recovery proof checks against its verified catalogue (found on 1 Jan 2027). */
export const WINDOW_EXTENSION_KEY = 'lab:checkpoint-window-extension:';

/** Which queued checks would be extended, and to what. */
export function windowExtensionPlan(db: DatabaseSync, at: string, stages?: string[]) {
  const rows = db.prepare("SELECT * FROM recurring_market_jobs WHERE state='queued' AND error IS NULL ORDER BY due_at,id").all() as unknown as Job[];
  const plan: { job: Job; startsAt: string; from: string; to: string }[] = [];
  for (const job of rows) {
    if (!isLabCheckpoint(job.stage) || (stages && !stages.includes(job.stage))) continue;
    if (Date.parse(job.due_at) - Date.parse(at) < MIN_LEAD_MS) continue;
    let startsAt: string; try { startsAt = String(JSON.parse(job.body).event.startsAt); } catch { continue; }
    const legacy = new Date(stageDeadline(startsAt, job.stage, LEGACY_CHECKPOINT_WINDOW_MINUTES)).toISOString(), to = new Date(stageDeadline(startsAt, job.stage)).toISOString();
    if (job.deadline !== legacy || Date.parse(to) <= Date.parse(job.deadline)) continue;
    plan.push({ job, startsAt, from: job.deadline, to });
  }
  return plan;
}

/** Extends the planned checks in one write transaction; a check claimed meanwhile is left alone. */
export function extendCheckpointWindows(db: DatabaseSync, at: string, owner: { reference: string; instruction: string }, stages?: string[]) {
  if (owner.reference.length < 8 || owner.instruction.length < 8) throw Error('OWNER_REFERENCE_REQUIRED');
  db.exec('BEGIN IMMEDIATE');
  try {
    const done: { jobId: string; stage: string; eventId: string; from: string; to: string }[] = [], skipped: string[] = [];
    for (const { job, from, to } of windowExtensionPlan(db, at, stages)) {
      const changed = Number(db.prepare("UPDATE recurring_market_jobs SET deadline=? WHERE id=? AND state='queued' AND error IS NULL AND deadline=? AND body=?").run(to, job.id, from, job.body).changes);
      if (changed !== 1) { skipped.push(job.id); continue; }
      const body = { version: WINDOW_EXTENSION_VERSION, at, policy: LAB_CHECKPOINTS.version, windowMinutes: LAB_CHECKPOINTS.windowMinutes, legacyWindowMinutes: LEGACY_CHECKPOINT_WINDOW_MINUTES, ownerReference: owner.reference, ownerInstruction: owner.instruction, original: job, newDeadline: to };
      db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(WINDOW_EXTENSION_KEY + job.id, JSON.stringify({ version: 'lab-checkpoint-window-extension-record/1', id: sha(body), jobId: job.id, at, body }));
      done.push({ jobId: job.id, stage: job.stage, eventId: job.event_id, from, to });
    }
    db.exec('COMMIT');
    return { at, extended: done, skipped };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
