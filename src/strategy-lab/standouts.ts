// Standouts (Lab amendment 13, owner request of 27 December 2026): the three strategies with the most profit a person could
// realistically take each day, as prospects for live betting. Reporting only: it ranks; it is not the §4 route to live and
// changes no pick, hash, checkpoint or promotion criterion. Derived when the Lab is read, never stored.
import { hash } from '../core/domain';

export const LAB_STANDOUTS = Object.freeze({
  version: 'lab-standouts/1',
  top: 3,
  minimumDecided: 30,
  shrinkPseudoBets: 50,
  dailyBetCap: 15,
  score: 'expected flat units per slate = flat units ÷ (decided bets + 50) × min(bets per slate, 15). Profit per bet is shrunk towards zero for small samples (50 pretend break-even bets), and volume counts only up to 15 bets a day (about what A$500 a day allows at A$30–35 a bet), so a strategy cannot rank on volume nobody would bet.',
  eligible: 'active strategies with at least 30 decided bets and positive flat units; not the coin-flip control, not the parlay leg pool, not retired',
  tieBreak: 'suggested-stake profit',
  fittedToOutcomes: false,
  paperOnly: true,
});
export const LAB_STANDOUTS_HASH = hash(LAB_STANDOUTS);

export interface StandoutInput { id: string; name: string; group: string; control: boolean; retired: unknown; flatUnits: number; record: { won: number; lost: number; push?: number }; picksPerSlate: number | null; stakeProfitAUD: number }

export const standoutScore = (s: StandoutInput) => {
  const S = LAB_STANDOUTS, decided = s.record.won + s.record.lost;
  return s.flatUnits / (decided + S.shrinkPseudoBets) * Math.min(s.picksPerSlate ?? 0, S.dailyBetCap);
};

/** The top three by score, with the score attached. */
export function standouts<T extends StandoutInput>(rows: readonly T[]): (T & { score: number; rank: number })[] {
  const S = LAB_STANDOUTS;
  return rows
    .filter(s => !s.control && !s.retired && s.group !== 'parlay' && s.record.won + s.record.lost >= S.minimumDecided && s.flatUnits > 0)
    .map(s => ({ ...s, score: standoutScore(s) }))
    .sort((a, b) => b.score - a.score || b.stakeProfitAUD - a.stakeProfitAUD || a.id.localeCompare(b.id))
    .slice(0, S.top)
    .map((s, i) => ({ ...s, rank: i + 1 }));
}
