// Identity of a launchd-owned service process during a guarded deployment.
// The process title is not part of the identity: Next.js renames `node …/next start <release>`
// to `next-server (vX)` a few seconds after launch, which is the same process. Identity rests on
// what cannot change for a running process: PID, start time, parent, launchd run count, and the
// LaunchAgent plist (whose program arguments name the pinned release folder).
import { execFileSync } from 'node:child_process';

export interface ServiceSnapshot {
  pid: number;
  runs: number;
  /** `ps -o lstart=,command=` output; only the start time is compared. */
  identity: string | null;
  plistHash: string;
  /** Parent PID (1 for a launchd agent), when known. */
  ppid?: number | null;
  /** LaunchAgent ProgramArguments, when known. */
  programArguments?: readonly string[];
}

const START = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}/;
/** Process start time from `ps -o lstart=,command=` output, or null when unparseable. */
export const processStart = (identity: string | null | undefined) => identity?.match(START)?.[0] ?? null;

export function processParent(pid: number) {
  try { const n = Number(execFileSync('ps', ['-p', String(pid), '-o', 'ppid='], { encoding: 'utf8' }).trim()); return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; }
}

/** Same running service process, ignoring its title. `release`, when given, must be named by the plist. */
export function sameServiceProcess(expected: ServiceSnapshot, actual: ServiceSnapshot, release?: string): { same: boolean; reason: string | null } {
  if (actual.pid !== expected.pid) return { same: false, reason: 'PID_CHANGED' };
  if (actual.runs !== expected.runs) return { same: false, reason: 'RUNS_CHANGED' };
  if (actual.plistHash !== expected.plistHash) return { same: false, reason: 'PLIST_CHANGED' };
  const a = processStart(actual.identity), e = processStart(expected.identity);
  if (!a || !e || a !== e) return { same: false, reason: 'START_TIME_CHANGED' };
  if (expected.ppid != null && actual.ppid != null && expected.ppid !== actual.ppid) return { same: false, reason: 'PARENT_CHANGED' };
  if (release !== undefined && !(actual.programArguments ?? []).some(x => x === release || x.startsWith(release.replace(/\/$/, '') + '/'))) return { same: false, reason: 'RELEASE_NOT_IN_PLIST' };
  return { same: true, reason: null };
}
