// Prospective forecast-shadow worker (Phase 3, P9): one bounded, guarded cycle.
// - Reads the source database through a read-only handle with a read-only authorizer.
// - Computes the incumbent M1 and the EWA / season-shrunk controls with the frozen
//   statistical code (loaded from the pinned frozen M1 release), and projection-first's
//   count distribution with production's own projection code and M1 minutes.
// - Registers one immutable compact record per model and target, pregame only,
//   in its own journal; grades from official finals; stops writing at the cap.
// No provider, messaging or market module is imported; it makes no network calls.
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash, ms, gameLogSchema, type Event, type Prop } from '../core/domain';
import { Store } from '../core/store';
import { shadowIdle } from '../model-engineering/runtime';
import { upcomingFixtures, fixtureProof, rosterProof } from '../suggestions/forecasts';
import { alternateHistory } from '../alternate-policy/policy';
import { projectOutput } from '../alternate-policy/projection';
import { scoreCount } from '../forecast-eval/scoring';
import { readOnlyAuthorizer } from '../../scripts/forecasting-review/ro';
import { registryEntry, type ShadowPlan, type ShadowModel } from './plan';
import { ShadowJournal, CapReached } from './journal';
import { quantisePMF, expandPMF, type ShadowRecord } from './record';

/** Source database opened read-only (SQLite readOnly flag plus a read-only authorizer). */
export function openSource(path: string) {
  const s = new Store(path, true);
  (s.db as unknown as { setAuthorizer(f: typeof readOnlyAuthorizer): void }).setAuthorizer(readOnlyAuthorizer);
  return s;
}

export interface FrozenEngine {
  modelId: string;
  artifact: any;
  retainedRows(s: Store, at: string): any[];
  generationFeatures(rows: any[], at: string): (target: { event: Event; playerId: string; teamId: string }, prop: Prop) => any;
  predictM1(f: any, a: any): { pmf: number[]; minutesPMF: number[]; minutesMean: number } | null;
  predict(f: any, spec: any): { pmf: number[] } | null;
  modelSpec(c: string): any;
}

/** Loads M1, its features and the controls from the pinned frozen release; refuses any code drift. */
export async function loadFrozenEngine(plan: ShadowPlan): Promise<FrozenEngine> {
  const root = resolve(plan.frozenM1.root), load = (p: string) => import(pathToFileURL(resolve(root, p)).href);
  const [code, m1, models, data, cycle] = await Promise.all([load('src/m1-trial/code.ts'), load('src/model-engineering/m1.ts'), load('src/research/models.ts'), load('src/model-engineering/data.ts'), load('src/m1-trial/cycle.ts')]);
  const artifact = JSON.parse(readFileSync(plan.frozenM1.modelPath, 'utf8'));
  m1.assertArtifact(artifact);
  if (artifact.id !== plan.frozenM1.modelId || artifact.sourceHash !== plan.frozenM1.sourceHash || code.statisticalHash() !== artifact.sourceHash) throw Error('FROZEN_M1_ARTIFACT_OR_CODE_REQUIRED');
  return { modelId: artifact.id, artifact, retainedRows: data.retainedRows, generationFeatures: cycle.generationFeatures, predictM1: m1.predictM1, predict: models.predict, modelSpec: models.modelSpec };
}

export interface CycleDeps { plan: ShadowPlan; source: Store; journal: ShadowJournal; engine: FrozenEngine; clock?: () => string; guard?: (s: Store, at: string) => { safe: boolean; blocks: string[] } }
export interface CycleResult { state: 'CAPPED' | 'YIELDED' | 'COMPLETE' | 'BUDGET'; at: string; registered: number; examined: number; graded: number; holds: Record<string, number>; blocks?: string[]; networkRequests: 0 }

export function registerModels(plan: ShadowPlan, journal: ShadowJournal) { for (const m of plan.models) journal.register(registryEntry(plan, m)); }

const sd = (pmf: readonly number[], mean: number) => Math.sqrt(pmf.reduce((n, w, m) => n + w * (m - mean) ** 2, 0));
function mixture(parts: number[][], weights: readonly number[]) {
  const out = Array(Math.max(...parts.map(p => p.length))).fill(0);
  parts.forEach((p, i) => p.forEach((x, k) => { out[k] += weights[i] * x; }));
  return out;
}

const epochCache = new WeakMap<Store, { key: string; get: ReturnType<FrozenEngine['generationFeatures']> }>();

/** One bounded cycle. Every source read happens inside one short read transaction. */
export function shadowCycle(d: CycleDeps): CycleResult {
  const clock = d.clock ?? (() => new Date().toISOString()), at = clock(), holds: Record<string, number> = {}, hold = (r: string) => { holds[r] = (holds[r] ?? 0) + 1; };
  const result = (state: CycleResult['state'], extra: Partial<CycleResult> = {}): CycleResult => ({ state, at, registered, examined, graded, holds, networkRequests: 0, ...extra });
  let registered = 0, examined = 0, graded = 0;
  if (d.journal.capped()) return result('CAPPED');
  const g = (d.guard ?? ((s, t) => shadowIdle(s, t)))(d.source, at);
  if (!g.safe) return result('YIELDED', { blocks: g.blocks });
  const began = performance.now(), byKind = new Map<string, ShadowModel[]>();
  for (const m of d.plan.models) (byKind.get(m.kind) ?? byKind.set(m.kind, []).get(m.kind)!).push(m);
  const db = d.source.db;
  db.exec('BEGIN DEFERRED');
  try {
    // The full log load (~17 s for 32k logs) runs only when new logs arrive, as in the M1 trial worker.
    const epoch = hash([d.engine.modelId, db.prepare('SELECT rowid,id FROM logs ORDER BY rowid DESC LIMIT 1').get() ?? null]);
    let cached = epochCache.get(d.source);
    if (cached?.key !== epoch) { cached = { key: epoch, get: d.engine.generationFeatures(d.engine.retainedRows(d.source, at), at) }; epochCache.set(d.source, cached); }
    const get = cached.get, lead = d.plan.registrationLeadMinutes * 60000, minimum = d.plan.minimumLeadMinutes * 60000;
    const fixtures = upcomingFixtures(d.source, at).filter(f => ms(f.event.startsAt) - ms(at) <= lead && ms(f.event.startsAt) - ms(at) > minimum);
    for (const fixture of fixtures) {
      try { fixtureProof(d.source, fixture.event, fixture.source, at); } catch { hold('FIXTURE_PROOF'); continue; }
      const roster = (db.prepare("SELECT value FROM meta WHERE key LIKE 'live:roster:%' AND json_extract(value,'$.teamId') IN (?,?) ORDER BY key").all(fixture.event.homeId, fixture.event.awayId) as { value: string }[]).map(r => JSON.parse(r.value));
      for (const player of roster) {
        try { rosterProof(d.source, player, at); } catch { hold('ROSTER_PROOF'); continue; }
        for (const prop of ['points', 'rebounds', 'assists', 'threes'] as Prop[]) {
          const due = d.plan.models.filter(m => m.props.includes(prop) && !d.journal.has(m.id, fixture.event.id, player.playerId, prop));
          if (!due.length) continue;
          if (performance.now() - began >= d.plan.budgetMs || examined >= d.plan.maxTargetsPerCycle) return result('BUDGET');
          examined++;
          const f = get({ event: fixture.event, playerId: player.playerId, teamId: player.teamId }, prop);
          if (!f) { hold('INSUFFICIENT_HISTORY'); continue; }
          f.cutoff = at;
          const m1 = d.engine.predictM1(f, d.engine.artifact); if (!m1) { hold('M1_UNAVAILABLE'); continue; }
          const inputHash = hash({ names: f.names, values: f.values, history: f.history.length, cutoff: at }).slice(0, 32), pmfs = new Map<string, number[]>();
          const compute = (m: ShadowModel): number[] | null => {
            if (pmfs.has(m.id)) return pmfs.get(m.id)!;
            let p: number[] | null = null;
            if (m.kind === 'M1') p = m1.pmf;
            else if (m.kind === 'EWA') p = d.engine.predict(f, d.engine.modelSpec('ewa'))?.pmf ?? null;
            else if (m.kind === 'SEASON_SHRUNK') p = d.engine.predict(f, d.engine.modelSpec('season-shrunk'))?.pmf ?? null;
            else if (m.kind === 'PROJECTION_FIRST') {
              const fl: any = { id: hash(['forecast-shadow', fixture.event.id, player.playerId, prop, inputHash]), at, inputHash, event: fixture.event, playerId: player.playerId, teamId: player.teamId, prop, expectedMinutes: m1.minutesMean, minutesSD: sd(m1.minutesPMF, m1.minutesMean), inputs: { cutoff: at } };
              try { p = projectOutput(alternateHistory(d.source, fl), fl).report.distribution as number[]; } catch { p = null; }
            } else if (m.kind === 'MIXTURE') {
              const parts = m.components!.map(c => compute(d.plan.models.find(x => x.id === c)!));
              p = parts.every(Boolean) ? mixture(parts as number[][], m.weights!) : null;
            }
            if (p) pmfs.set(m.id, p);
            return p;
          };
          for (const m of due) {
            const p = compute(m); if (!p) { hold(m.kind + '_UNAVAILABLE'); continue; }
            const rec: ShadowRecord = { v: 1, model: m.id, artifact: registryEntry(d.plan, m).artifactHash, event: fixture.event.id, player: player.playerId, team: player.teamId, prop, startsAt: fixture.event.startsAt, registeredAt: clock(), cutoff: at, inputHash, pmf: quantisePMF(p), minutesMean: Math.round(m1.minutesMean * 100) / 100 };
            try { if (d.journal.addForecast(rec)) registered++; } catch (e) { if (e instanceof CapReached) return result('CAPPED'); if ((e as Error).message === 'NOT_PREGAME') { hold('NOT_PREGAME'); continue; } throw e; }
          }
        }
      }
    }
  } finally { if (db.isTransaction) db.exec('COMMIT'); }
  graded = gradeCycle(d, at);
  return result('COMPLETE');
}

/** Grades registered forecasts from official finals (latest final revision); one short read transaction. */
export function gradeCycle(d: CycleDeps, at: string, limit = 100) {
  const before = new Date(ms(at) - d.plan.gradeAfterHours * 3600000).toISOString(), due = d.journal.ungraded(before, limit);
  if (!due.length) return 0;
  const db = d.source.db, byPlayer = new Map<string, { id: string; log: any }[]>();
  let n = 0;
  db.exec('BEGIN DEFERRED');
  try {
    for (const f of due) {
      let logs = byPlayer.get(f.record.player);
      if (!logs) { logs = (db.prepare('SELECT id,body FROM logs WHERE player_id=? ORDER BY observed_at DESC,id DESC LIMIT 200').all(f.record.player) as { id: string; body: string }[]).flatMap(r => { try { return [{ id: String(r.id), log: gameLogSchema.parse(JSON.parse(String(r.body))) }]; } catch { return []; } }); byPlayer.set(f.record.player, logs); }
      const final = logs.find(l => l.log.event.id === f.record.event && l.log.final && !l.log.source.simulated);
      if (!final) continue;
      const y = final.log.stats?.[f.record.prop as Prop], played = final.log.participated === true && (final.log.minutes ?? 0) > 0;
      try {
        const body = played && Number.isInteger(y) && y! >= 0 ? { state: 'GRADED', y, ...scoreCount(expandPMF(f.record.pmf), y!), outcomeRef: final.id, observedAt: final.log.observedAt } : { state: 'VOID_DID_NOT_PLAY', outcomeRef: final.id, observedAt: final.log.observedAt };
        if (d.journal.addGrade(f.id, at, body)) n++;
      } catch (e) { if (e instanceof CapReached) break; throw e; }
    }
  } finally { if (db.isTransaction) db.exec('COMMIT'); }
  return n;
}
