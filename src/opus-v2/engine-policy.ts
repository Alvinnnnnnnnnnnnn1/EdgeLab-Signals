// Opus forecaster v2 constants (no store imports, so the Lab policy and client code can read them). See engine.ts.
import { hash } from '../core/domain';

export const OPUS_ENGINE = Object.freeze({
  version: 'opus-forecaster/2.0.0',
  history: 'every final, participating NBA game of the player (any season or team) with a box score observed before the evaluation and a start before this game; weight 2^(−age in days / 365); at least 5 games',
  halfLifeDays: 365,
  minGames: 5,
  ratePrior: 'Gamma(total + 0.5, exposure): the projection engine’s own prior, no pooling (pooling towards a role average was worse on every test)',
  absence: { formula: '(Σ M1 em of the team’s forecast players ÷ Σ of those not listed Out)^β', beta: 0.75, minTeammates: 8, factorMin: 1, factorMax: 1.25, capMinutes: 44, out: 'injury status exactly "Out" from the latest injury report', rotation: 'teammates with an M1 forecast for this game' },
  minutesSDScale: 1.4,
  dispersion: { shrinkGames: 20, league: { points: 0.17, rebounds: 0.0765, assists: 0.162, threes: 0 }, source: 'per-stat median from games before 1 December 2026 (forecaster review, stage C)' },
  rateQuantiles: 32,
  calibration: 'UNVALIDATED_PAPER_CHALLENGER; held-back review only, not proof of an edge',
});
export const OPUS_ENGINE_HASH = hash(OPUS_ENGINE);
