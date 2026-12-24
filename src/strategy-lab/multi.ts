// 3-leg multi (Strategy Lab amendments 3 and 4, owner requests of 24 December 2026). A separate paper model built from the
// legs that Legacy A (v2 from amendment 4) and Legacy B already took: three legs from three different games at one bookmaker, combined as a
// normal multi (not a same-game multi), priced as the product of the legs' own quoted odds. Read-only: derived from
// recorded Lab picks and their official grades; nothing is acquired, written, delivered or placed.
import { hash, ms } from '../core/domain';
import type { Result } from '../dashboard/same-quote';

export const MULTI_POLICY = Object.freeze({
  version: 'lab-multi/2',
  name: '3-leg multi',
  legsFrom: ['legacy-a', 'legacy-a-v2', 'legacy-b'] as const,
  legs: 3,
  perSlate: 1,
  firstSlate: '2026-12-25',
  tipBufferMinutes: 5,
  selection: 'At the first moment three legs are available (taken by then, game starting at least 5 minutes later) at one bookmaker in three different games, the best leg per game by shrunk EV, then the three best games. One multi per Melbourne slate; no look-ahead.',
  price: 'Product of the three legs\' quoted decimal odds (a normal multi across separate games), rounded to 2 decimals.',
  stake: 'min(1% of the multi paper balance, ¼ Kelly on the product of the legs\' claimed probabilities at the multi price), rounded down to $1, between $10 and $50; no multi when that Kelly is not positive.',
  balance: 'A$5,000 of its own, plus settled multi P/L in placement order.',
  voidLegs: 'Sportsbet (retained rule text): a void or pushed leg is removed and the odds recalculated on the remaining legs; all legs void refunds the stake. Other bookmakers: not verified, so a multi with a void or pushed leg there stays ungraded.',
  comparison: 'The same three legs as singles: flat units, and dollars at one third of the multi stake each.',
  startingBalanceAUD: 5000,
  minStakeAUD: 10,
  maxStakeAUD: 50,
});
export const MULTI_POLICY_HASH = hash(MULTI_POLICY);
/** Amendment 6: the same multi on the Opus v2 challengers' legs, one per tab. Its own A$5,000 balance; first slate 25 Dec 2026. */
export const OPUS_MULTI_POLICY = Object.freeze({
  ...MULTI_POLICY,
  version: 'opus-multi/2',
  name: 'Opus 3-leg multi',
  // Amendment 8: the two new Opus strategies also supply legs (before the multi's first graded slate).
  legsFrom: ['opus-no-injury-holds', 'opus-unders-only', 'opus-legacy-a-v2', 'opus-no-pessimistic', 'opus-model-30', 'opus-price-model', 'opus-steady'] as const,
  firstSlate: '2026-12-25',
});
export const OPUS_MULTI_POLICY_HASH = hash(OPUS_MULTI_POLICY);
type MultiPolicy = Omit<typeof MULTI_POLICY, 'version' | 'name' | 'legsFrom'> & { version: string; name: string; legsFrom: readonly string[] };

/** The fields of a graded Lab pick that a leg needs. */
export interface LegInput {
  id: string; strategy: string; at: string; slate: string; fixture: string; startsAt: string; odds: number; claimed: number | null; shrunkEV: number | null;
  result: Result | null; settledAt: string | null; player: string; prop: string; line: number; side: 'over' | 'under'; bookmaker: string;
}
export type MultiResult = 'won' | 'lost' | 'void' | 'pending' | 'unverified';
export interface Multi {
  slate: string; placedAt: string; bookmaker: string; legs: LegInput[]; odds: number; claimed: number | null; stakeAUD: number; result: MultiResult; settledOdds: number | null;
  settledAt: string | null; units: number | null; profitAUD: number | null; balanceAfterAUD: number | null; singles: { units: number | null; profitAUD: number | null };
}
export interface MultiDay { slate: string; multi: Multi | null; reason: string | null }

const r2 = (x: number) => Math.round(x * 100) / 100;
const evOf = (l: LegInput) => l.shrunkEV ?? -Infinity;
const byLeg = (a: LegInput, b: LegInput) => evOf(b) - evOf(a) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/** One leg per game, player and prop: the earliest of Legacy A and B. */
export function legPool(picks: readonly LegInput[]) {
  const out = new Map<string, LegInput>();
  for (const p of [...picks].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) { const k = `${p.fixture}|${p.player}|${p.prop}`; if (!out.has(k)) out.set(k, p); }
  return [...out.values()];
}

/** The slate's multi, chosen at the first moment one is possible, or why there is none. */
export function chooseMulti(pool: readonly LegInput[], P: MultiPolicy = MULTI_POLICY): { legs: LegInput[]; placedAt: string; bookmaker: string } | { reason: string } {
  const times = [...new Set(pool.map(p => p.at))].sort(), buffer = P.tipBufferMinutes * 60000;
  for (const t of times) {
    const available = pool.filter(p => p.at <= t && ms(p.startsAt) - ms(t) >= buffer), books = new Map<string, Map<string, LegInput>>();
    for (const p of [...available].sort(byLeg)) { const games = books.get(p.bookmaker) ?? books.set(p.bookmaker, new Map()).get(p.bookmaker)!; if (!games.has(p.fixture)) games.set(p.fixture, p); }
    const options = [...books.entries()].filter(([, g]) => g.size >= P.legs).map(([book, g]) => { const legs = [...g.values()].sort(byLeg).slice(0, P.legs); return { book, legs, score: legs.reduce((s, l) => s + Math.log1p(Math.max(-0.99, l.shrunkEV ?? -0.99)), 0) }; });
    if (!options.length) continue;
    options.sort((a, b) => b.score - a.score || a.book.localeCompare(b.book));
    return { legs: options[0].legs, placedAt: t, bookmaker: options[0].book };
  }
  const games = new Set(pool.map(p => p.fixture)).size;
  return { reason: !pool.length ? `No ${P.name === MULTI_POLICY.name ? 'Legacy A or B' : 'Opus'} legs` : games < P.legs ? `Legs in only ${games} game${games === 1 ? '' : 's'}` : 'No bookmaker had legs in three different games before their tips' };
}

/** The multi's result from its legs' official grades, under the bookmaker's multi rules. */
export function gradeMulti(legs: readonly LegInput[], bookmaker: string): { result: MultiResult; settledOdds: number | null; settledAt: string | null } {
  const lost = legs.filter(l => l.result === 'lost');
  if (lost.length) return { result: 'lost', settledOdds: 0, settledAt: lost.map(l => l.settledAt).filter((x): x is string => !!x).sort()[0] ?? null };
  if (legs.some(l => l.result === null)) return { result: 'pending', settledOdds: null, settledAt: null };
  const settledAt = legs.map(l => l.settledAt).filter((x): x is string => !!x).sort().at(-1) ?? null, dropped = legs.filter(l => l.result === 'void' || l.result === 'push');
  if (dropped.length && bookmaker !== 'sportsbet') return { result: 'unverified', settledOdds: null, settledAt };
  if (dropped.length === legs.length) return { result: 'void', settledOdds: 1, settledAt };
  return { result: 'won', settledOdds: r2(legs.filter(l => l.result === 'won').reduce((o, l) => o * l.odds, 1)), settledAt };
}

/** Quarter Kelly, capped at 1% of the balance, rounded down to $1, between $10 and $50. Null when there is no edge. */
export function multiStake(balanceAUD: number, claimed: number | null, odds: number, P: MultiPolicy = MULTI_POLICY) {
  if (claimed === null || !(odds > 1)) return null;
  const kelly = (claimed * odds - 1) / (odds - 1); if (!(kelly > 0)) return null;
  return Math.min(P.maxStakeAUD, Math.max(P.minStakeAUD, Math.floor(Math.min(0.01, kelly / 4) * balanceAUD)));
}
const singleUnits = (l: LegInput) => l.result === 'won' ? l.odds - 1 : l.result === 'lost' ? -1 : l.result ? 0 : null;

/** Every slate from the first, with its multi (or the reason there is none), stakes, P/L and the running balance. */
export function labMulti(picks: readonly LegInput[], slates: readonly string[], P: MultiPolicy = MULTI_POLICY) {
  const pool = legPool(picks.filter(p => P.legsFrom.includes(p.strategy) && p.slate >= P.firstSlate));
  const days: MultiDay[] = [], placed: Multi[] = [];
  for (const slate of [...new Set([...slates.filter(s => s >= P.firstSlate), ...pool.map(p => p.slate)])].sort()) {
    const c = chooseMulti(pool.filter(p => p.slate === slate), P);
    if ('reason' in c) { days.push({ slate, multi: null, reason: c.reason }); continue; }
    const odds = r2(c.legs.reduce((o, l) => o * l.odds, 1)), claimed = c.legs.every(l => l.claimed !== null) ? c.legs.reduce((p, l) => p * l.claimed!, 1) : null;
    // The balance a stake is sized on: the start plus every multi settled before this one was placed.
    const balance = P.startingBalanceAUD + placed.filter(m => m.settledAt && m.settledAt <= c.placedAt && m.profitAUD !== null).reduce((s, m) => s + m.profitAUD!, 0);
    const stake = multiStake(balance, claimed, odds, P);
    if (stake === null) { days.push({ slate, multi: null, reason: 'No edge on the combined price' }); continue; }
    const g = gradeMulti(c.legs, c.bookmaker), units = g.result === 'won' ? r2(g.settledOdds! - 1) : g.result === 'lost' ? -1 : g.result === 'void' ? 0 : null;
    const legUnits = c.legs.map(singleUnits), singles = legUnits.every(u => u !== null) ? r2(legUnits.reduce((s, u) => s! + u!, 0)!) : null;
    const m: Multi = { slate, placedAt: c.placedAt, bookmaker: c.bookmaker, legs: c.legs, odds, claimed, stakeAUD: stake, result: g.result, settledOdds: g.settledOdds, settledAt: g.settledAt, units, profitAUD: units === null ? null : r2(units * stake), balanceAfterAUD: null, singles: { units: singles, profitAUD: singles === null ? null : r2(singles * stake / 3) } };
    placed.push(m); days.push({ slate, multi: m, reason: null });
  }
  let balance: number = P.startingBalanceAUD, peak = balance, drawdown = 0;
  for (const m of [...placed].filter(m => m.profitAUD !== null).sort((a, b) => (a.settledAt ?? a.placedAt).localeCompare(b.settledAt ?? b.placedAt))) { balance = r2(balance + m.profitAUD!); m.balanceAfterAUD = balance; peak = Math.max(peak, balance); drawdown = Math.max(drawdown, peak - balance); }
  const settled = placed.filter(m => m.units !== null), decided = settled.filter(m => m.result !== 'void'), won = decided.filter(m => m.result === 'won').length;
  const staked = settled.reduce((s, m) => s + m.stakeAUD, 0), profit = r2(settled.reduce((s, m) => s + m.profitAUD!, 0)), withSingles = settled.filter(m => m.singles.units !== null);
  const claims = decided.filter(m => m.claimed !== null);
  return {
    policy: P, policyHash: hash(P), days: days.reverse(),
    summary: {
      multis: placed.length, won, lost: decided.length - won, void: settled.length - decided.length, pending: placed.filter(m => m.result === 'pending').length, unverified: placed.filter(m => m.result === 'unverified').length,
      units: r2(settled.reduce((s, m) => s + m.units!, 0)), profitAUD: profit, stakedAUD: staked, roi: staked ? profit / staked : null, balanceAUD: balance, maxDrawdownAUD: r2(drawdown),
      hitPct: decided.length ? 100 * won / decided.length : null, claimedPct: claims.length ? 100 * claims.reduce((s, m) => s + m.claimed!, 0) / claims.length : null,
      singles: { units: r2(withSingles.reduce((s, m) => s + m.singles.units!, 0)), profitAUD: r2(withSingles.reduce((s, m) => s + m.singles.profitAUD!, 0)) },
    },
  };
}
export type LabMulti = ReturnType<typeof labMulti>;
