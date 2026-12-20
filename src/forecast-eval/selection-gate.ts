// Evaluation library (Phase 3, P1; designed in Phase 2 §11.2): the profitability criterion for a
// selection policy. This is the only evaluation module that takes market-valued fields (price and
// de-vigged fair probability), because the criterion is defined against the market. It scores picks;
// it is never a forecast input, and forecast-accuracy gates (gate.ts) never import it.
import type { EvidenceLabel } from './registry';
import { clusterMean } from './cluster';
import type { Check } from './gate';

export interface SelectionPick { date: string; fixture: string; label: EvidenceLabel; result: 'won' | 'lost' | 'push'; odds: number; marketFair: number }
export interface SelectionPlan { id: string; minPicks: number; minDates: number; plannedPicks: number; looks: number[]; boundaryConstant: number }

/** Profitability criterion: on untouched dates, would-qualify picks beat the de-vigged market. */
export function selectionGate(picks: readonly SelectionPick[], plan: SelectionPlan) {
  const checks: Check[] = [], add = (name: string, pass: boolean, detail: Record<string, unknown>) => checks.push({ name, pass, detail });
  const ev = picks.filter(p => p.label === 'UNTOUCHED' && p.result !== 'push' && p.marketFair > 0 && p.marketFair < 1);
  const dates = new Set(ev.map(p => p.date)), fraction = Math.min(1, ev.length / plan.plannedPicks);
  const look = [...plan.looks].filter(f => f <= fraction + 1e-9).at(-1) ?? null, boundary = look === null ? Infinity : plan.boundaryConstant / Math.sqrt(look);
  add('EVIDENCE_SIZE', look !== null && ev.length >= plan.minPicks && dates.size >= plan.minDates, { picks: ev.length, dates: dates.size, informationFraction: +fraction.toFixed(3), look });
  const edge = clusterMean(ev, p => (p.result === 'won' ? 1 : 0) - p.marketFair, p => p.date), units = clusterMean(ev, p => p.result === 'won' ? p.odds - 1 : -1, p => p.date);
  add('HIT_RATE_BEATS_DEVIGGED_MARKET', edge.mean / edge.se >= boundary, { meanEdge: edge.mean, z: edge.mean / edge.se, boundary });
  add('REALISED_UNITS_POSITIVE', units.mean > 0, { unitsPerPick: units.mean, se: units.se });
  const pass = checks.every(c => c.pass);
  return { planId: plan.id, decision: pass ? 'ELIGIBLE_FOR_OWNER_REVIEW' : look === 1 ? 'NOT_ESTABLISHED' : 'CONTINUE_COLLECTING', automaticPromotion: false as const, ownerSignOffRequired: true as const, checks };
}
