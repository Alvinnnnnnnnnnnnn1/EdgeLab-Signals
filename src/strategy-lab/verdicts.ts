import { unitReturn } from '../alternate-policy/returns';
import { LAB_STRATEGIES, type LabStrategyId } from './policy';

/** Win/push/loss probabilities of one quote side. */
export interface P { win: number; push: number; loss: number }
/** The evaluation's own intermediates (alternateNumerics): nothing here forecasts or reads history. */
export interface LabInputs {
  odds: number;
  side: 'over' | 'under';
  alternate: boolean;
  /** The live M2 gates as evaluated, in order. */
  gates: readonly { code: string; pass: boolean }[];
  /** Unshrunk projection-first probability and its 64 rate-posterior scenarios. */
  raw: P;
  rawScenarios: readonly P[];
  /** The M1 (legacy) probability of the same side. */
  legacy: P;
  /** Same-book fair-price shrinkage at weight w (identity when no fair price exists). */
  applyWith: (v: P, w: number) => P;
}
/** One strategy's numeric decision on one evaluation. `single` names the gate when it is the only one failing. */
export interface LabVerdict { pass: boolean; gate: string | null; single: string | null; shrunkEV: number; conservativeEV: number; claimed: number }
export type LabVerdicts = Partial<Record<LabStrategyId, LabVerdict>>;

const conditional = (p: P) => p.push < 1 ? p.win / (1 - p.push) : 0;
const average = (a: P, b: P): P => ({ win: (a.win + b.win) / 2, push: (a.push + b.push) / 2, loss: (a.loss + b.loss) / 2 });
const quartile = (x: number[]) => { const y = x.slice().sort((a, b) => a - b); return y[Math.floor((y.length - 1) * .25)]; };

/** Every per-evaluation strategy's verdict from one evaluation's intermediates. Best 3 is selected later from
 * Volume's picks; the coin-flip control's eligibility here is price-only (context, slate and side are applied by the writer). */
export function labVerdicts(x: LabInputs): LabVerdicts {
  const out: LabVerdicts = {}, memo = new Map<string, { p: P; ev: number; cons: number; claimed: number }>();
  const numbers = (probability: 'projection' | 'agreement', weight: number | null) => {
    const key = probability + ':' + weight; let m = memo.get(key);
    if (!m) {
      const centre = probability === 'agreement' ? average(x.raw, x.legacy) : x.raw;
      const scenarios = probability === 'agreement' ? x.rawScenarios.map(r => average(r, x.legacy)) : x.rawScenarios;
      const shrink = (v: P) => weight === null ? v : x.applyWith(v, weight), p = shrink(centre);
      m = { p, ev: unitReturn(x.odds, p).expected, cons: quartile(scenarios.map(r => unitReturn(x.odds, shrink(r)).expected)), claimed: conditional(p) };
      memo.set(key, m);
    }
    return m;
  };
  for (const s of LAB_STRATEGIES) {
    if (s.topNFrom) continue;
    if (s.control) {
      const fails = x.gates.filter(g => ['CORE_MINIMUM_PRICE', 'PROJECTION_ACTUAL_PRICE', 'MARKET_FAIR_REFERENCE'].includes(g.code) && !g.pass).map(g => g.code);
      if (x.alternate) fails.unshift('LAB_STANDARD_ONLY');
      if (!x.gates.some(g => g.code === 'MARKET_FAIR_REFERENCE')) fails.push('MARKET_FAIR_REFERENCE');
      const live = numbers('projection', 0.2);
      out[s.id] = { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: live.ev, conservativeEV: live.cons, claimed: live.claimed };
      continue;
    }
    const n = numbers(s.probability, s.weight), checks: { code: string; pass: boolean }[] = [];
    if (x.alternate && !s.alternates) checks.push({ code: 'LAB_STANDARD_ONLY', pass: false });
    for (const g of x.gates) {
      if (g.code === 'ALT_MODEL_EV') checks.push({ code: g.code, pass: n.ev > 0 });
      else if (g.code === 'PROJECTION_CONSERVATIVE_EV') checks.push({ code: g.code, pass: !s.conservativeGate || n.cons > 0 });
      else if (g.code === 'MARKET_FAIR_REFERENCE') { if (s.weight !== null) checks.push({ code: g.code, pass: g.pass }); }
      else if (g.code === 'ALT_LINES_SUSPENDED') { if (!s.alternates) checks.push({ code: g.code, pass: g.pass }); }
      else checks.push({ code: g.code, pass: g.pass });
    }
    if (s.probability === 'agreement') { const be = 1 / x.odds; checks.push({ code: 'LAB_MODELS_AGREE', pass: conditional(x.raw) > be && conditional(x.legacy) > be }); }
    if (s.minShrunkEV !== null) checks.push({ code: 'LAB_MIN_SHRUNK_EV', pass: n.ev >= s.minShrunkEV });
    if (s.side) checks.push({ code: 'LAB_SIDE_' + s.side.toUpperCase(), pass: x.side === s.side });
    const fails = checks.filter(c => !c.pass).map(c => c.code);
    out[s.id] = { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: n.ev, conservativeEV: n.cons, claimed: n.claimed };
  }
  return out;
}
