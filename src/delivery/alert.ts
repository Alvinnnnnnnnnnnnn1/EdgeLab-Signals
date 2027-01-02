// The one Telegram bet alert (owner request of 27 December 2026). Every bet message, from the M2 outbox or a promoted
// Strategy Lab strategy, is rendered here: a clear header, the bet, the game, the bookmaker and price, the stake, and
// a one-line reason. Telegram HTML; every text field is escaped. Presentation only: it never changes an ID, a price,
// a stake or what is delivered.

export interface AlertInput {
  /** Who issued it, e.g. "Agreement" or "M2". */
  source: string;
  /** The strategy's reason in a few words, e.g. "Both models agree". */
  lead: string;
  player: string;
  /** The player's team, or null when unknown. */
  team: string | null;
  side: 'over' | 'under';
  line: number;
  alternate: boolean;
  prop: 'points' | 'rebounds' | 'assists' | 'threes';
  away: string;
  home: string;
  startsAt: string;
  bookmaker: string;
  odds: number;
  stakeAUD: number | null;
  /** Live alerts from 3 Jan 2027 (owner request): the suggested stake shown beside the Aggressive one (stakeAUD). When
   *  present, the message carries both on their own line; 0 means that stake's daily limit is used up. */
  suggestedAUD?: number | null;
  /** The model's win chance for this side (0–1), or null. */
  probability: number | null;
  projectionMean: number | null;
  last10: { games: number; average: number } | null;
}

export const ALERT_VERSION = 'edgelab-alert/1';
export const ALERT_MAX_LENGTH = 600;

const PROP = { points: 'Points', rebounds: 'Rebounds', assists: 'Assists', threes: 'Threes' } as const;
const PROP_SHORT = { points: 'pts', rebounds: 'reb', assists: 'ast', threes: '3PM' } as const;

/** Display names for every bookmaker key the price feed uses; unknown keys are tidied, never guessed. */
export const BOOKMAKER_NAMES: Record<string, string> = {
  sportsbet: 'Sportsbet', tab: 'TAB', tabtouch: 'TABtouch', neds: 'Neds', ladbrokes_au: 'Ladbrokes', pointsbetau: 'PointsBet',
  dabble_au: 'Dabble', betr_au: 'Betr', unibet: 'Unibet', betright: 'BetRight', playup: 'PlayUp', boombet: 'BoomBet',
  bet365_au: 'bet365', topsport: 'TopSport', betfair_ex_au: 'Betfair', bluebet: 'BlueBet', picklebet: 'Picklebet', surge: 'Surge',
};
export const bookmakerName = (key: string) => BOOKMAKER_NAMES[key] ?? key.replace(/_(au|ex_au)$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

/** NBA nicknames so the game line stays short; any other team keeps its full name. */
const NICKNAMES: Record<string, string> = {
  'Portland Trail Blazers': 'Trail Blazers', 'Philadelphia 76ers': '76ers', 'LA Clippers': 'Clippers', 'Los Angeles Clippers': 'Clippers',
  'Los Angeles Lakers': 'Lakers', 'LA Lakers': 'Lakers', 'Oklahoma City Thunder': 'Thunder', 'OKC Thunder': 'Thunder',
};
const NBA_TEAMS = ['Atlanta Hawks', 'Boston Celtics', 'Brooklyn Nets', 'Charlotte Hornets', 'Chicago Bulls', 'Cleveland Cavaliers', 'Dallas Mavericks', 'Denver Nuggets', 'Detroit Pistons', 'Golden State Warriors', 'Houston Rockets', 'Indiana Pacers', 'Memphis Grizzlies', 'Miami Heat', 'Milwaukee Bucks', 'Minnesota Timberwolves', 'New Orleans Pelicans', 'New York Knicks', 'Orlando Magic', 'Phoenix Suns', 'Sacramento Kings', 'San Antonio Spurs', 'Toronto Raptors', 'Utah Jazz', 'Washington Wizards'];
for (const t of NBA_TEAMS) NICKNAMES[t] = t.split(' ').at(-1)!;
export const teamShort = (name: string) => NICKNAMES[name] ?? name;

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const html = (s: string) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** "OVER 11.5 Rebounds", or "12+ Rebounds" for an alternate half-line over. */
export function selection(a: Pick<AlertInput, 'side' | 'line' | 'alternate' | 'prop'>) {
  return a.alternate && a.side === 'over' && !Number.isInteger(a.line) ? `${Math.ceil(a.line)}+ ${PROP[a.prop]}` : `${a.side.toUpperCase()} ${a.line} ${PROP[a.prop]}`;
}

/** The short reason: the strategy's lead, then the projection, then the win chance against what the price needs. */
export function why(a: AlertInput) {
  const parts = [clean(a.lead).replace(/[.\s]+$/, '')];
  if (ok(a.projectionMean) && a.projectionMean >= 0) {
    const l10 = a.last10 && Number.isInteger(a.last10.games) && a.last10.games > 0 && a.last10.games <= 10 && ok(a.last10.average) && a.last10.average >= 0 ? ` (last ${a.last10.games}: ${Math.round(a.last10.average)})` : '';
    parts.push(`projects ${Math.round(a.projectionMean)} ${PROP_SHORT[a.prop]}${l10}`);
  }
  if (ok(a.probability) && a.probability > 0 && a.probability < 1 && a.odds > 1) parts.push(`${Math.round(a.probability * 100)}% to win, ${Math.round(100 / a.odds)}% needed`);
  return parts.filter(Boolean).join(' · ');
}

const tip = (startsAt: string) => {
  if (!Number.isFinite(Date.parse(startsAt))) throw new Error('ALERT_INVALID_TIP_TIME');
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(startsAt)).replace(/^(\w{3}),/, '$1').replace(/\s?([ap])m$/i, (_, x) => x.toLowerCase() + 'm');
};

/** The alert text (Telegram HTML). */
export function alertText(a: AlertInput) {
  if (!(a.odds > 1) || !Number.isFinite(a.line)) throw new Error('ALERT_INVALID_PRICE_OR_LINE');
  const team = a.team ? ` (${html(teamShort(a.team))})` : '';
  const dual = a.suggestedAUD !== undefined && a.suggestedAUD !== null;
  const stake = !dual && ok(a.stakeAUD) && a.stakeAUD > 0 ? ` · stake $${Math.round(a.stakeAUD)}` : '';
  const amount = (x: number | null) => ok(x) && x > 0 ? `$${Math.round(x)}` : '— (daily limit reached)';
  const text = [
    `🏀 <b>BET</b> · ${html(a.source)}`,
    `<b>${html(a.player)}${team} — ${html(selection(a))}</b>`,
    `${html(teamShort(a.away))} @ ${html(teamShort(a.home))} · ${html(tip(a.startsAt))}`,
    `<b>${html(bookmakerName(a.bookmaker))} @ ${a.odds.toFixed(2)}</b>${stake}`,
    ...(dual ? [`💵 Suggested <b>${amount(a.suggestedAUD!)}</b> · Aggressive <b>${amount(a.stakeAUD)}</b>`] : []),
    `💡 ${html(why(a))}`,
  ].join('\n');
  if (text.length > ALERT_MAX_LENGTH) throw new Error('ALERT_TOO_LONG');
  return text;
}

/** The player's team from a quote's IDs, or null. */
export const playerTeam = (q: { teamId?: string; event: { homeId?: string; awayId?: string; home: string; away: string } }) => !q.teamId ? null : q.teamId === q.event.homeId ? q.event.home : q.teamId === q.event.awayId ? q.event.away : null;
