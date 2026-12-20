// Evaluation library (Phase 3, P1; designed in Phase 2 §12): release gates with a real, testable path to a pass.
// Pure functions, no I/O, never promotes anything. Replaces candidateReleaseGate's hard-coded
// independentCalibration=false with a calibration verdict computed from the candidate's own untouched
// evidence. The separate selection (profitability) criterion is in selection-gate.ts.
//
// Statistics: means are ratio means over player-games; standard errors are date-cluster robust
// (sandwich form), so correlated player-games on one date never multiply the sample. Superiority is
// tested at pre-registered looks with O'Brien–Fleming-type boundaries c / sqrt(information fraction).

import type { EvidenceLabel } from './registry';
import { clusterMean } from './cluster';

export { clusterMean };

export interface ForecastPair {
  date: string; fixture: string; prop: string; label: EvidenceLabel; subgroups?: Record<string, string>;
  y: number; cand: { crps: number; ls: number; mean: number; variance: number; c50: number; c80: number; c95: number };
  incumbent: { crps: number; ls: number }; control: { crps: number; ls: number };
}
export interface ForecastPlan {
  id: string; claimedProps: string[]; allProps: string[]; plannedDates: number; looks: number[]; boundaryConstant: number;
  minFixtures: number; minDatesPerLook: number;
  crpsNonInferiorityPct: number; logScoreNonInferiority: number;
  calibration: { cover50: number; cover80: number; cover95: number; varianceRatio: [number, number]; relativeBias: number };
  subgroupKeys: string[]; subgroupMinN: number; subgroupMarginPct: number;
}
export const DEFAULT_PLAN: Omit<ForecastPlan, 'id' | 'claimedProps' | 'plannedDates'> = {
  allProps: ['points', 'rebounds', 'assists', 'threes'], looks: [0.25, 0.5, 0.75, 1], boundaryConstant: 2.024,
  minFixtures: 10, minDatesPerLook: 5, crpsNonInferiorityPct: 0.5, logScoreNonInferiority: 0.005,
  calibration: { cover50: 0.04, cover80: 0.03, cover95: 0.02, varianceRatio: [0.85, 1.15], relativeBias: 0.03 },
  subgroupKeys: ['minutesBand', 'horizon', 'ownStatus'], subgroupMinN: 200, subgroupMarginPct: 2,
};

export interface Check { name: string; pass: boolean; detail: Record<string, unknown> }

export function forecastGate(rows: readonly ForecastPair[], plan: ForecastPlan) {
  const checks: Check[] = [], add = (name: string, pass: boolean, detail: Record<string, unknown>) => checks.push({ name, pass, detail });
  const evidence = rows.filter(r => r.label === 'UNTOUCHED'), excluded = rows.length - evidence.length;
  const dates = new Set(evidence.map(r => r.date)), fixtures = new Set(evidence.map(r => r.fixture));
  const fraction = Math.min(1, dates.size / plan.plannedDates);
  const look = [...plan.looks].filter(f => f <= fraction + 1e-9).at(-1) ?? null;
  add('UNTOUCHED_EVIDENCE_ONLY', evidence.length > 0, { used: evidence.length, excluded });
  add('EVIDENCE_SIZE', look !== null && dates.size >= plan.minDatesPerLook && fixtures.size >= plan.minFixtures, { dates: dates.size, fixtures: fixtures.size, plannedDates: plan.plannedDates, informationFraction: +fraction.toFixed(3), look });
  const boundary = look === null ? Infinity : plan.boundaryConstant / Math.sqrt(look), z975 = 1.959964;

  for (const prop of plan.allProps) {
    const rs = evidence.filter(r => r.prop === prop); if (!rs.length) { if (plan.claimedProps.includes(prop)) add(`DATA:${prop}`, false, { n: 0 }); continue; }
    const base = rs.reduce((a, r) => a + r.incumbent.crps, 0) / rs.length, ctrlBase = rs.reduce((a, r) => a + r.control.crps, 0) / rs.length;
    const vsInc = clusterMean(rs, r => r.cand.crps - r.incumbent.crps, r => r.date), vsCtrl = clusterMean(rs, r => r.cand.crps - r.control.crps, r => r.date);
    const ls = clusterMean(rs, r => r.cand.ls - r.incumbent.ls, r => r.date);
    if (plan.claimedProps.includes(prop)) {
      const z = -vsInc.mean / vsInc.se;
      add(`SUPERIORITY_CRPS_VS_INCUMBENT:${prop}`, z >= boundary, { meanDiff: vsInc.mean, pct: 100 * vsInc.mean / base, z, boundary });
      add(`LOG_SCORE_NOT_WORSE:${prop}`, ls.mean + z975 * ls.se < plan.logScoreNonInferiority, { meanDiff: ls.mean, upper: ls.mean + z975 * ls.se });
      add(`NONINFERIOR_VS_PREREGISTERED_CONTROL:${prop}`, 100 * (vsCtrl.mean + z975 * vsCtrl.se) / ctrlBase < plan.crpsNonInferiorityPct, { pct: 100 * vsCtrl.mean / ctrlBase, upperPct: 100 * (vsCtrl.mean + z975 * vsCtrl.se) / ctrlBase });
      // The calibration verdict that replaces independentCalibration=false: computed, not asserted.
      const n = rs.length, c = plan.calibration, m = (f: (r: ForecastPair) => number) => rs.reduce((a, r) => a + f(r), 0) / n;
      const cover = { c50: m(r => r.cand.c50), c80: m(r => r.cand.c80), c95: m(r => r.cand.c95) };
      const vr = m(r => r.cand.variance) / m(r => (r.cand.mean - r.y) ** 2), relBias = m(r => r.cand.mean - r.y) / Math.max(1e-9, m(r => r.y));
      const pass = Math.abs(cover.c50 - .5) <= c.cover50 && Math.abs(cover.c80 - .8) <= c.cover80 && Math.abs(cover.c95 - .95) <= c.cover95 && vr >= c.varianceRatio[0] && vr <= c.varianceRatio[1] && Math.abs(relBias) <= c.relativeBias;
      add(`CALIBRATION_ON_UNTOUCHED_EVIDENCE:${prop}`, pass, { ...cover, varianceRatio: vr, relativeBias: relBias });
      for (const key of plan.subgroupKeys) {
        const levels = new Map<string, ForecastPair[]>(); for (const r of rs) { const v = r.subgroups?.[key]; if (v !== undefined) (levels.get(v) ?? levels.set(v, []).get(v)!).push(r); }
        for (const [level, sub] of levels) {
          if (sub.length < plan.subgroupMinN) continue;
          const d = sub.reduce((a, r) => a + r.cand.crps - r.incumbent.crps, 0) / sub.length, b = sub.reduce((a, r) => a + r.incumbent.crps, 0) / sub.length;
          add(`SUBGROUP_NO_MATERIAL_REGRESSION:${prop}:${key}=${level}`, 100 * d / b <= plan.subgroupMarginPct, { n: sub.length, pct: 100 * d / b });
        }
      }
    } else {
      add(`NO_REGRESSION_UNCLAIMED_PROP:${prop}`, 100 * (vsInc.mean + z975 * vsInc.se) / base < plan.crpsNonInferiorityPct, { pct: 100 * vsInc.mean / base, upperPct: 100 * (vsInc.mean + z975 * vsInc.se) / base });
    }
  }
  const pass = checks.every(c => c.pass), final = look === 1;
  return { planId: plan.id, decision: pass ? 'ELIGIBLE_FOR_OWNER_REVIEW' : final ? 'NOT_ESTABLISHED' : 'CONTINUE_COLLECTING', automaticPromotion: false as const, ownerSignOffRequired: true as const, checks };
}
