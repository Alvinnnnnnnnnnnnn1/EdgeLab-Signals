import { unitReturn } from '../alternate-policy/returns';
import { LAB_STRATEGIES, LAB_RETIRED, type LabStrategyId } from './policy';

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
  /** The other bookmakers' consensus P(win | no push) for this side (Lab amendment 2); null when fewer than two other books. */
  consensus?: number | null;
  /** Amendment 7: how many other books formed the consensus, and the best price any tracked book offers for this side and
   * line at the evaluation (this quote included); null when the quote has no price key. */
  consensusBooks?: number | null;
  bestOdds?: number | null;
  /** Amendment 6: the Opus v2 forecaster's probability, its 32 rate scenarios and whether its median is on the bet's side.
   * Null when it could not be formed (fewer than 5 games); absent on alternate lines. */
  opus?: { raw: P; scenarios: readonly P[]; achievable: boolean } | null;
  /** Amendment 18: the projection's mean and the quote's line (absent before amendment 18). */
  projectionMean?: number | null;
  line?: number | null;
}
/** One strategy's numeric decision on one evaluation. `single` names the gate when it is the only one failing. */
export interface LabVerdict { pass: boolean; gate: string | null; single: string | null; shrunkEV: number; conservativeEV: number; claimed: number }
export type LabVerdicts = Partial<Record<LabStrategyId, LabVerdict>>;

const conditional = (p: P) => p.push < 1 ? p.win / (1 - p.push) : 0;
const average = (a: P, b: P): P => ({ win: (a.win + b.win) / 2, push: (a.push + b.push) / 2, loss: (a.loss + b.loss) / 2 });
// Same logit shrinkage as src/alternate-policy/shrinkage.ts (kept local: importing it here would be circular).
const logit = (p: number) => { const x = Math.min(1 - 1e-6, Math.max(1e-6, p)); return Math.log(x / (1 - x)); };
const towards = (v: P, fair: number, w: number): P => { if (v.push >= 1) return v; const k = logit(fair), win = 1 / (1 + Math.exp(-(k + w * (logit(conditional(v)) - k)))) * (1 - v.push); return { win, push: v.push, loss: Math.max(0, 1 - v.push - win) }; };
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
    if (s.topNFrom || LAB_RETIRED[s.id]) continue;
    if (s.probability === 'consensus' || s.probability === 'consensus-model' || s.probability === 'consensus-sharp') {
      const c = x.consensus ?? null, checks: { code: string; pass: boolean }[] = [];
      if (x.alternate) checks.push({ code: 'LAB_STANDARD_ONLY', pass: false });
      for (const g of x.gates) if (!['ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE', ...(s.minOdds !== undefined ? ['CORE_MINIMUM_PRICE'] : [])].includes(g.code)) checks.push(g);
      // Amendment 21: a lower price floor in place of the 1.75 core minimum.
      if (s.minOdds !== undefined) checks.push({ code: 'LAB_ODDS_RANGE', pass: x.odds >= s.minOdds && x.odds <= (s.maxOdds ?? Infinity) });
      const edge = c === null ? NaN : c * x.odds - 1;
      checks.push({ code: 'LAB_CONSENSUS_PRICE', pass: c !== null }, { code: 'LAB_CONSENSUS_EDGE', pass: c !== null && edge >= s.minConsensusEV! });
      let ev = edge, claimed = c ?? NaN, cons = edge;
      if (s.probability === 'consensus-sharp') {
        const books = x.consensusBooks ?? 0, best = x.bestOdds ?? null;
        checks.splice(checks.length - 1, 0, { code: 'LAB_CONSENSUS_BOOKS', pass: c !== null && books >= s.minConsensusBooks! });
        checks.push({ code: 'LAB_BEST_PRICE', pass: best !== null && x.odds >= best - 1e-9 }, { code: 'LAB_MODEL_VETO', pass: c !== null && conditional(x.raw) >= c - s.modelVeto! });
      } else if (s.probability === 'consensus') checks.push({ code: 'LAB_MODEL_VETO', pass: c !== null && conditional(x.raw) >= c - s.modelVeto! });
      else { const p = c === null ? x.raw : towards(x.raw, c, s.weight!); ev = unitReturn(x.odds, p).expected; claimed = conditional(p); cons = Math.min(edge, ev); checks.push({ code: 'ALT_MODEL_EV', pass: c !== null && ev > 0 }); }
      const fails = checks.filter(k => !k.pass).map(k => k.code);
      out[s.id] = { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: ev, conservativeEV: cons, claimed };
      continue;
    }
    if (s.control) {
      const fails = x.gates.filter(g => ['CORE_MINIMUM_PRICE', 'PROJECTION_ACTUAL_PRICE', 'MARKET_FAIR_REFERENCE'].includes(g.code) && !g.pass).map(g => g.code);
      if (x.alternate) fails.unshift('LAB_STANDARD_ONLY');
      if (!x.gates.some(g => g.code === 'MARKET_FAIR_REFERENCE')) fails.push('MARKET_FAIR_REFERENCE');
      const live = numbers('projection', 0.2);
      out[s.id] = { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: live.ev, conservativeEV: live.cons, claimed: live.claimed };
      continue;
    }
    if (s.probability === 'opus' || s.probability === 'opus-agreement') { out[s.id] = opusVerdict(s, x); continue; }
    if (s.probability === 'opus-consensus') { out[s.id] = opusConsensusVerdict(s, x); continue; }
    const n = numbers(s.probability, s.weight), checks: { code: string; pass: boolean }[] = [];
    if (x.alternate && !s.alternates) checks.push({ code: 'LAB_STANDARD_ONLY', pass: false });
    for (const g of x.gates) {
      if (g.code === 'ALT_MODEL_EV') checks.push({ code: g.code, pass: n.ev > 0 });
      else if (g.code === 'PROJECTION_CONSERVATIVE_EV') checks.push({ code: g.code, pass: !s.conservativeGate || n.cons > 0 });
      else if (g.code === 'MARKET_FAIR_REFERENCE') { if (s.weight !== null) checks.push({ code: g.code, pass: g.pass }); }
      else if (g.code === 'ALT_LINES_SUSPENDED') { if (!s.alternates) checks.push({ code: g.code, pass: g.pass }); }
      // Amendment 21: a lower price floor replaces the 1.75 core minimum (checked below).
      else if (g.code === 'CORE_MINIMUM_PRICE' && s.minOdds !== undefined) continue;
      else checks.push({ code: g.code, pass: g.pass });
    }
    if (s.probability === 'agreement') { const be = 1 / x.odds; checks.push({ code: 'LAB_MODELS_AGREE', pass: conditional(x.raw) > be && conditional(x.legacy) > be }); }
    if (s.minShrunkEV !== null) checks.push({ code: 'LAB_MIN_SHRUNK_EV', pass: n.ev >= s.minShrunkEV });
    if (s.side) checks.push({ code: 'LAB_SIDE_' + s.side.toUpperCase(), pass: x.side === s.side });
    if ('clearUnderMargin' in s && s.clearUnderMargin) checks.push({ code: 'LAB_CLEAR_UNDER_MARGIN', pass: clearUnder(x) });
    if (s.minOdds !== undefined) checks.push({ code: 'LAB_ODDS_RANGE', pass: x.odds >= s.minOdds });
    // Amendment 19: an upper price limit on top of every gate (Agreement · Capped at 2.00).
    if (s.maxOdds !== undefined) checks.push({ code: 'LAB_MAX_ODDS', pass: x.odds <= s.maxOdds });
    const fails = checks.filter(c => !c.pass).map(c => c.code);
    out[s.id] = { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: n.ev, conservativeEV: n.cons, claimed: n.claimed };
  }
  return out;
}

/** Amendment 18: an under whose projection, rounded up to a whole number, is still below the line. */
export const clearUnder = (x: Pick<LabInputs, 'side' | 'projectionMean' | 'line'>) => x.side === 'under' && typeof x.projectionMean === 'number' && Number.isFinite(x.projectionMean) && typeof x.line === 'number' && Number.isFinite(x.line) && Math.ceil(x.projectionMean) < x.line;

/** Amendment 6: a mirrored rule on the Opus v2 probability. The same gates as the strategy it mirrors, except that the
 * achievable-threshold check uses the v2 median; standard lines only. */
function opusVerdict(s: (typeof LAB_STRATEGIES)[number], x: LabInputs): LabVerdict {
  const o = x.opus;
  if (x.alternate || !o) { const gate = x.alternate ? 'LAB_STANDARD_ONLY' : 'OPUS_PROJECTION_UNAVAILABLE'; return { pass: false, gate, single: gate, shrunkEV: NaN, conservativeEV: NaN, claimed: NaN }; }
  // Amendment 11: Opus · Agreement averages the Opus and M1 probabilities, exactly as Agreement averages the projection and M1.
  const agree = s.probability === 'opus-agreement', centre = agree ? average(o.raw, x.legacy) : o.raw, scenarios = agree ? o.scenarios.map(r => average(r, x.legacy)) : o.scenarios;
  const shrink = (v: P) => s.weight === null ? v : x.applyWith(v, s.weight), p = shrink(centre), ev = unitReturn(x.odds, p).expected;
  const cons = quartile(scenarios.map(r => unitReturn(x.odds, shrink(r)).expected)), checks: { code: string; pass: boolean }[] = [];
  for (const g of x.gates) {
    if (g.code === 'ALT_MODEL_EV') checks.push({ code: g.code, pass: ev > 0 });
    else if (g.code === 'PROJECTION_CONSERVATIVE_EV') checks.push({ code: g.code, pass: !s.conservativeGate || cons > 0 });
    else if (g.code === 'PROJECTION_ACHIEVABLE_THRESHOLD') checks.push({ code: g.code, pass: o.achievable });
    else if (g.code === 'MARKET_FAIR_REFERENCE') { if (s.weight !== null) checks.push({ code: g.code, pass: g.pass }); }
    else checks.push({ code: g.code, pass: g.pass });
  }
  if (agree) { const be = 1 / x.odds; checks.push({ code: 'LAB_MODELS_AGREE', pass: conditional(o.raw) > be && conditional(x.legacy) > be }); }
  if (s.minShrunkEV !== null) checks.push({ code: 'LAB_MIN_SHRUNK_EV', pass: ev >= s.minShrunkEV });
  if (s.side) checks.push({ code: 'LAB_SIDE_' + s.side.toUpperCase(), pass: x.side === s.side });
  const fails = checks.filter(c => !c.pass).map(c => c.code);
  return { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: ev, conservativeEV: cons, claimed: conditional(p) };
}

/** Amendment 8: Opus rules built on the other bookmakers' consensus. Price + model: the Opus probability shrunk towards the
 * consensus must show EV > 0 and the price must beat the consensus by the minimum. Steady winner: a consensus favourite the
 * Opus forecaster backs more strongly, at a fair-or-better price that is the best on offer. Standard lines only. */
function opusConsensusVerdict(s: (typeof LAB_STRATEGIES)[number], x: LabInputs): LabVerdict {
  const o = x.opus, c = x.consensus ?? null;
  if (x.alternate || !o) { const gate = x.alternate ? 'LAB_STANDARD_ONLY' : 'OPUS_PROJECTION_UNAVAILABLE'; return { pass: false, gate, single: gate, shrunkEV: NaN, conservativeEV: NaN, claimed: NaN }; }
  const checks: { code: string; pass: boolean }[] = [];
  const ranged = s.minOdds !== undefined || s.maxOdds !== undefined;
  for (const g of x.gates) if (!['ALT_MODEL_EV', 'PROJECTION_CONSERVATIVE_EV', 'MARKET_FAIR_REFERENCE', 'PROJECTION_ACHIEVABLE_THRESHOLD', ...(ranged ? ['CORE_MINIMUM_PRICE'] : [])].includes(g.code)) checks.push(g);
  if (ranged) checks.push({ code: 'LAB_ODDS_RANGE', pass: x.odds >= (s.minOdds ?? 1) && x.odds <= (s.maxOdds ?? Infinity) });
  checks.push({ code: 'PROJECTION_ACHIEVABLE_THRESHOLD', pass: o.achievable });
  const edge = c === null ? NaN : c * x.odds - 1, opusP = conditional(o.raw);
  checks.push({ code: 'LAB_CONSENSUS_PRICE', pass: c !== null });
  if (s.minConsensusBooks !== undefined) checks.push({ code: 'LAB_CONSENSUS_BOOKS', pass: c !== null && (x.consensusBooks ?? 0) >= s.minConsensusBooks });
  checks.push({ code: 'LAB_CONSENSUS_EDGE', pass: c !== null && edge >= s.minConsensusEV! });
  let ev = edge, claimed = c ?? NaN, cons = edge;
  if (s.weight !== null) { const p = c === null ? o.raw : towards(o.raw, c, s.weight); ev = unitReturn(x.odds, p).expected; claimed = conditional(p); cons = Math.min(edge, ev); checks.push({ code: 'ALT_MODEL_EV', pass: c !== null && ev > 0 }); }
  if (s.minConsensusProb !== undefined) checks.push({ code: 'LAB_LIKELY_WINNER', pass: c !== null && c >= s.minConsensusProb });
  if (s.opusMargin !== undefined) { checks.push({ code: 'LAB_OPUS_AGREES', pass: c !== null && opusP >= c + s.opusMargin }); claimed = c ?? NaN; }
  if (s.bestPrice !== undefined) checks.push({ code: 'LAB_BEST_PRICE', pass: x.bestOdds != null && x.odds >= x.bestOdds - 1e-9 });
  const fails = checks.filter(k => !k.pass).map(k => k.code);
  return { pass: !fails.length, gate: fails[0] ?? null, single: fails.length === 1 ? fails[0] : null, shrunkEV: ev, conservativeEV: cons, claimed };
}
