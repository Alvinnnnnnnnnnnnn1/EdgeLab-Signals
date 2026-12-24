// Opus forecaster v2 (Strategy Lab amendment 6, owner request of 24 December 2026). A challenger to the projection engine
// (projection-first-rate-minutes/1.0.1), built from the changes that helped on held-back games in the forecaster review
// (docs/forecasting-review/forecaster-review-2026-12-24.md, section 4):
//   1. history from every season and team, weighted by age in days (half-life 365) instead of the current season and team
//      weighted by game count, and read as of the evaluation (every box score observed before it), not the forecast cutoff;
//   2. M1's expected minutes adjusted for teammates listed Out: em × (240 / Σ M1 em of the team's other available rotation)^0.75;
//   3. the minutes spread widened ×1.4 (M1's stated spread was 5.0 minutes against 6.1 actual);
//   4. each player's extra dispersion shrunk towards the league value for the stat, with the strength of 20 games.
// The per-minute rate model is otherwise the same (Gamma posterior, negative binomial counts). Paper only: it decides
// nothing live and changes no recorded forecast. Deterministic: 32 fixed rate quantiles, no random draws.
import { hash, ms, type Quote } from '../core/domain';
import type { Store } from '../core/store';
import type { ExperimentalForecast } from '../suggestions/forecasts';
import { probabilities } from '../core/models';

import { OPUS_ENGINE, OPUS_ENGINE_HASH } from './engine-policy';
export { OPUS_ENGINE, OPUS_ENGINE_HASH };

interface Game { value: number; minutes: number; t: number }
export interface OpusProjection { distribution: number[]; conditionalPMFs: number[][]; median: number; mean: number; games: number; expectedMinutes: number; absenceFactor: number; minutesSD: number; phi: number }

function nbPMF(mu: number, phi: number, K: number) {
  const p = new Array<number>(K + 1).fill(0); if (mu <= 0) { p[0] = 1; return p; }
  if (phi <= 1e-9) { p[0] = Math.exp(-mu); for (let k = 1; k <= K; k++) p[k] = p[k - 1] * mu / k; }
  else { const r = 1 / phi, q = r / (r + mu); p[0] = Math.exp(r * Math.log(q)); for (let k = 1; k <= K; k++) p[k] = p[k - 1] * (k - 1 + r) / k * (1 - q); }
  const s = p.reduce((a, b) => a + b, 0); return p.map(x => x / s);
}
function invNorm(p: number) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-.007784894002430293, -.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [.007784695709041462, .3224671290700398, 2.445134137142996, 3.754408661907416], pl = .02425;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - .5, r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
const Z = Array.from({ length: OPUS_ENGINE.rateQuantiles }, (_, i) => invNorm((i + .5) / OPUS_ENGINE.rateQuantiles));
/** Mean-one Gamma(shape) quantile multipliers (Wilson–Hilferty). */
function gammaMultipliers(shape: number) { const xs = Z.map(z => { const t = 1 - 1 / (9 * shape) + z / (3 * Math.sqrt(shape)); return Math.max(1e-6, shape * t * t * t); }), m = xs.reduce((a, b) => a + b, 0) / xs.length; return xs.map(x => x / m); }

/** The projection from a player's games (any order) and the minutes inputs. Exported for tests. */
export function opusProject(games: readonly Game[], o: { em: number; msd: number; at: number; prop: Quote['prop'] }): OpusProjection | null {
  const rows = games.filter(r => r.minutes > 0 && Number.isInteger(r.value) && r.value >= 0 && r.t < o.at).sort((a, b) => a.t - b.t);
  if (rows.length < OPUS_ENGINE.minGames || !(o.em > 0) || o.em > 75 || !(o.msd >= 0)) return null;
  const w = rows.map(r => 2 ** (-((o.at - r.t) / 864e5) / OPUS_ENGINE.halfLifeDays)), W = w.reduce((a, b) => a + b, 0), eff = W * W / w.reduce((a, b) => a + b * b, 0);
  const total = rows.reduce((s, r, i) => s + w[i] * r.value, 0), exposure = rows.reduce((s, r, i) => s + w[i] * r.minutes, 0), alpha = total + .5, rate = alpha / exposure;
  const muM = exposure / W, sdM = Math.sqrt(rows.reduce((s, r, i) => s + w[i] * (r.minutes - muM) ** 2, 0) / W), minutesSD = Math.max(sdM, o.msd) * OPUS_ENGINE.minutesSDScale;
  const denom = rows.reduce((s, r, i) => s + w[i] * (rate * r.minutes) ** 2, 0), own = denom ? Math.max(0, rows.reduce((s, r, i) => s + w[i] * ((r.value - rate * r.minutes) ** 2 - rate * r.minutes), 0) / denom) : 0;
  const k = OPUS_ENGINE.dispersion.shrinkGames, phi = (eff * own + k * OPUS_ENGINE.dispersion.league[o.prop]) / (eff + k), shape = 1 / (1 / alpha + phi / eff);
  const mp = new Array<number>(76).fill(0), add = (m: number, x: number) => { m = Math.max(0, Math.min(75, m)); const lo = Math.floor(m), hi = Math.ceil(m); mp[lo] += x * (hi === lo ? 1 : hi - m); if (hi !== lo) mp[hi] += x * (m - lo); };
  if (sdM > 0) rows.forEach((r, i) => add(o.em + (r.minutes - muM) * minutesSD / sdM, w[i] / W));
  else if (minutesSD > 0) { add(o.em - Math.SQRT2 * minutesSD, .25); add(o.em, .5); add(o.em + Math.SQRT2 * minutesSD, .25); } else add(o.em, 1);
  const rel = gammaMultipliers(shape), maxMu = rate * Math.max(...rel) * 75, K = Math.min(500, Math.ceil(maxMu + 12 * Math.sqrt(maxMu + phi * maxMu * maxMu) + 25));
  const conditionalPMFs = rel.map(f => { const pmf = new Array<number>(K + 1).fill(0); for (let m = 0; m < 76; m++) { if (!mp[m]) continue; const d = nbPMF(rate * f * m, phi, K); for (let j = 0; j <= K; j++) pmf[j] += mp[m] * d[j]; } const s = pmf.reduce((a, b) => a + b, 0); return pmf.map(x => x / s); });
  const distribution = new Array<number>(K + 1).fill(0); for (const p of conditionalPMFs) for (let j = 0; j <= K; j++) distribution[j] += p[j] / conditionalPMFs.length;
  let c = 0, median = 0; for (; median < K; median++) { c += distribution[median]; if (c >= .5) break; }
  return { distribution, conditionalPMFs, median, mean: distribution.reduce((s, p, j) => s + p * j, 0), games: rows.length, expectedMinutes: o.em, absenceFactor: 1, minutesSD, phi };
}

const teamCache = new WeakMap<Store, Map<string, Map<string, number>>>();
/** M1 expected minutes of the team's forecast players for this game, as of `at`. */
function teamMinutes(store: Store, eventId: string, teamId: string, at: string) {
  let memo = teamCache.get(store); if (!memo) teamCache.set(store, memo = new Map());
  const key = eventId + '|' + teamId + '|' + at.slice(0, 16), hit = memo.get(key); if (hit) return hit;
  const em = new Map<string, number>();
  for (const r of store.db.prepare("SELECT player_id,json_extract(body,'$.teamId') team,json_extract(body,'$.expectedMinutes') em FROM experimental_forecasts WHERE event_id=? AND at<=? ORDER BY at").all(eventId, at) as { player_id: string; team: string; em: number }[])
    if (r.team === teamId && Number.isFinite(r.em) && r.em > 0) em.set(String(r.player_id), r.em);
  if (memo.size >= 64) memo.delete(memo.keys().next().value!);
  memo.set(key, em); return em;
}

/** Teammate-absence factor: (Σ M1 em of the team's forecast players / Σ of those not listed Out)^β, bounded. Exactly 1 when
 * nobody is out. (M1 forecasts cover deep-bench players, so a fixed 240-minute total would shrink everyone: found in replay.) */
export function absenceFactor(store: Store, f: Pick<ExperimentalForecast, 'event' | 'playerId' | 'teamId' | 'expectedMinutes'>, at: string) {
  const em = new Map(teamMinutes(store, f.event.id, f.teamId, at)); em.set(f.playerId, f.expectedMinutes);
  if (em.size < OPUS_ENGINE.absence.minTeammates) return 1;
  const out = (id: string) => id !== f.playerId && store.get<{ status?: string }>('live:injury:' + id.split(':').at(-1))?.status === 'Out';
  const all = [...em.values()].reduce((a, b) => a + b, 0), available = [...em.entries()].filter(([id]) => !out(id)).reduce((a, [, m]) => a + m, 0);
  return available > 0 ? Math.min(OPUS_ENGINE.absence.factorMax, Math.max(1, (all / available) ** OPUS_ENGINE.absence.beta)) : 1;
}

/** The player's games for a stat: latest revision per game, final and participating, observed before `at`. */
export function opusHistory(store: Store, playerId: string, prop: Quote['prop'], at: string, before: string): Game[] {
  const latest = new Map<string, { observed: string; b: any }>();
  for (const r of store.db.prepare('SELECT event_id,observed_at,body FROM logs WHERE player_id=? AND observed_at<=?').iterate(playerId, at) as Iterable<{ event_id: string; observed_at: string; body: string }>) {
    const prior = latest.get(r.event_id); if (prior && prior.observed >= r.observed_at) continue;
    let b: any; try { b = JSON.parse(r.body); } catch { continue; } latest.set(r.event_id, { observed: r.observed_at, b });
  }
  const games: Game[] = [];
  for (const { b } of latest.values()) {
    const v = b?.stats?.[prop], t = ms(b?.event?.startsAt);
    if (b?.final !== true || b?.event?.league !== 'NBA' || !(b.minutes > 0) || !Number.isInteger(v) || !Number.isFinite(t) || t >= ms(before)) continue;
    games.push({ value: v, minutes: b.minutes, t });
  }
  return games;
}

const cache = new WeakMap<Store, Map<string, OpusProjection | null>>();
/** The v2 projection for a quote's player and stat, or null when it cannot be formed. Memoised per evaluation batch. */
export function opusProjection(store: Store, q: Quote, f: ExperimentalForecast, at: string): OpusProjection | null {
  let memo = cache.get(store); if (!memo) cache.set(store, memo = new Map());
  const key = hash([f.id, f.inputHash, q.event.id, q.playerId, q.prop, at.slice(0, 16)]);
  if (memo.has(key)) return memo.get(key)!;
  const factor = absenceFactor(store, f, at), em = Math.min(OPUS_ENGINE.absence.capMinutes, f.expectedMinutes * factor);
  const p = opusProject(opusHistory(store, q.playerId, q.prop, at, q.event.startsAt), { em, msd: f.minutesSD, at: ms(q.event.startsAt), prop: q.prop });
  const value = p ? { ...p, absenceFactor: factor } : null;
  if (memo.size >= 256) memo.delete(memo.keys().next().value!); memo.set(key, value); return value;
}

/** The inputs a Lab verdict needs for one quote side. */
export function opusInputs(p: OpusProjection, q: Pick<Quote, 'line' | 'side'>) {
  return { raw: probabilities(p.distribution, q.line, q.side), scenarios: p.conditionalPMFs.map(d => probabilities(d, q.line, q.side)), achievable: q.side === 'over' ? p.median > q.line : p.median < q.line };
}
