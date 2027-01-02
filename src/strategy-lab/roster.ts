// Lab trade holds (amendment 20, owner decision of 2 January 2027). A traded player's recent averages are mostly from his
// old team, and his new role shows only as new-team games replace them. The core team-continuity check holds his first
// game only. These holds work from stored box scores alone (final, participating games of the same league and season,
// played before the game and observed before the evaluation). Unknown stays unknown: on a read failure they do not act.
import { hash, ms, type GameLog } from '../core/domain';

/** Every strategy, the live Agreement alerts included: a player who has played for another team this season is held
 *  until he has played 5 games for his current team. */
export const LAB_TRADE_HOLD = Object.freeze({
  version: 'lab-trade-hold/1',
  gate: 'LAB_TRADE_SETTLING',
  minGamesWithTeam: 5,
  rule: 'A player with a final box score for another team in the same league and season is held until he has played 5 games for his current team (games he played, in final box scores, before this game).',
  appliesTo: 'every Lab strategy, including the coin-flip control and the parlay legs, and therefore the live Agreement alerts',
  fittedToOutcomes: false,
});
export const LAB_TRADE_HOLD_HASH = hash(LAB_TRADE_HOLD);

/** Strategy 30 only (paper): the player's team gained or lost a rotation player by trade within its last 3 games. A
 *  team-wide flag: it includes the player's own move, which the trade hold above already covers. */
export const LAB_TEAMMATE_TRADE = Object.freeze({
  version: 'lab-teammate-trade/1',
  gate: 'LAB_TEAMMATE_TRADE',
  teamGames: 3,
  rotationMinutes: 15,
  lookbackTeamGames: 12,
  rule: 'Among players who played for the team in its last 12 games, one averaging 15 minutes or more over his last 10 games changed team this season (first game for the new team), and the team has played 3 games or fewer since. Both the team he joined and the team he left count. A player who has not yet played for his new team cannot be seen.',
  appliesTo: 'strategy 30, Agreement · Trade teammates held (paper only)',
  fittedToOutcomes: false,
});
export const LAB_TEAMMATE_TRADE_HASH = hash(LAB_TEAMMATE_TRADE);

export interface RosterContext { traded: boolean; gamesWithTeam: number; teammateTrade: boolean }
type Target = { playerId: string; teamId: string; event: { id: string; league: string; season: string; startsAt: string } };

/** One player's games this season, one row per game (the latest observation), in time order. */
export function seasonGames(logs: readonly GameLog[], target: Pick<Target, 'event'>, at: string): GameLog[] {
  const latest = new Map<string, GameLog>(), before = ms(target.event.startsAt), seen = ms(at);
  for (const l of logs) {
    if (ms(l.observedAt) > seen || l.event.league !== target.event.league || l.event.season !== target.event.season || l.event.id === target.event.id || ms(l.event.startsAt) >= before) continue;
    const p = latest.get(l.event.id); if (!p || ms(l.observedAt) > ms(p.observedAt)) latest.set(l.event.id, l);
  }
  return [...latest.values()].filter(l => l.final && l.participated === true).sort((a, b) => ms(a.event.startsAt) - ms(b.event.startsAt));
}

/** The team of each game, with a lone game for another team between two games for the same team read as that team: a
 *  stored box score can carry a wrong team for one game (seen in the data on 17 Dec 2026), and a real trade and return
 *  within one game does not happen. */
export function teamsPlayed(games: readonly GameLog[]) {
  const t = games.map(g => g.teamId);
  for (let i = 1; i < t.length - 1; i++) if (t[i] !== t[i - 1] && t[i - 1] === t[i + 1]) t[i] = t[i - 1];
  return t;
}

/** Whether the player played for another team this season, and his games in a row for his current team. */
export function tradeContext(games: readonly GameLog[], teamId: string) {
  const t = teamsPlayed(games); let gamesWithTeam = 0; for (let i = t.length - 1; i >= 0 && t[i] === teamId; i--) gamesWithTeam++;
  return { traded: t.some(x => x !== teamId), gamesWithTeam };
}
export const tradeSettling = (r: RosterContext | null | undefined) => !!r && r.traded && r.gamesWithTeam < LAB_TRADE_HOLD.minGamesWithTeam;

/** The latest team change of a rotation player that involves `teamId`: its first game for the new team, or null. */
export function rotationMove(games: readonly GameLog[], teamId: string): string | null {
  const last10 = games.slice(-10), minutes = last10.reduce((a, g) => a + (g.minutes ?? 0), 0) / Math.max(1, last10.length);
  if (last10.length === 0 || minutes < LAB_TEAMMATE_TRADE.rotationMinutes) return null;
  const t = teamsPlayed(games);
  for (let i = t.length - 1; i > 0; i--) if (t[i] !== t[i - 1]) return t[i] === teamId || t[i - 1] === teamId ? games[i].event.startsAt : null;
  return null;
}

/** True when a rotation player joined or left the team within its last `teamGames` games. teamStarts: the team's games this
 *  season (start times), as far as the stored box scores show them. */
export function teammateTrade(moves: readonly (string | null)[], teamStarts: readonly string[]) {
  return moves.some(at => at !== null && teamStarts.filter(s => ms(s) >= ms(at)).length <= LAB_TEAMMATE_TRADE.teamGames);
}

type DB = { prepare(sql: string): { all(...a: unknown[]): unknown[] } };
/** Reader over the signals database's box scores, cached for one evaluation batch. */
export function rosterReader(db: DB) {
  let byPlayer: { all(...a: unknown[]): unknown[] } | null = null, byEvent: { all(...a: unknown[]): unknown[] } | null = null;
  const playerMemo = new Map<string, GameLog[]>(), teamMemo = new Map<string, boolean>();
  const logs = (playerId: string, at: string) => {
    const k = playerId + '\0' + at; let v = playerMemo.get(k);
    if (!v) { byPlayer ??= db.prepare('SELECT body FROM logs WHERE player_id=? AND observed_at<=? ORDER BY observed_at'); v = (byPlayer.all(playerId, at) as { body: string }[]).map(r => JSON.parse(r.body) as GameLog); if (playerMemo.size >= 256) playerMemo.delete(playerMemo.keys().next().value!); playerMemo.set(k, v); }
    return v;
  };
  return (q: Target, at: string): RosterContext | null => {
    try {
      const own = seasonGames(logs(q.playerId, at), q, at), { traded, gamesWithTeam } = tradeContext(own, q.teamId);
      const tk = hash([q.teamId, q.event.id, at.slice(0, 16)]);
      let shock = teamMemo.get(tk);
      if (shock === undefined) {
        const teamGames = own.filter(g => g.teamId === q.teamId).slice(-LAB_TEAMMATE_TRADE.lookbackTeamGames);
        byEvent ??= db.prepare('SELECT body FROM logs WHERE event_id=?');
        const mates = new Set<string>();
        for (const g of teamGames) for (const r of byEvent.all(g.event.id) as { body: string }[]) { const l = JSON.parse(r.body) as GameLog; if (l.teamId === q.teamId && l.participated === true) mates.add(l.playerId); }
        const moves = [...mates].map(p => rotationMove(seasonGames(logs(p, at), q, at), q.teamId));
        shock = teammateTrade(moves, own.filter(g => g.teamId === q.teamId).map(g => g.event.startsAt));
        if (teamMemo.size >= 64) teamMemo.delete(teamMemo.keys().next().value!); teamMemo.set(tk, shock);
      }
      return { traded, gamesWithTeam, teammateTrade: shock };
    } catch { return null; }
  };
}
