import type { LabMulti as BaseMulti, MultiResult } from '../strategy-lab/multi';
import type { CappedResult } from '../strategy-lab/capped';
type LabMulti = BaseMulti & { aggressive: Omit<CappedResult, 'picks'> };
import { Tile, units, aud } from './tabs-view';

const tone = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';
const RESULT: Record<MultiResult, string> = { won: 'Won', lost: 'Lost', void: 'Void (refunded)', pending: 'Pending', unverified: 'Void leg: rule not verified' };
const legResult = (r: string | null) => r === null ? 'pending' : r;
const prop = (p: string) => ({ points: 'PTS', rebounds: 'REB', assists: 'AST', threes: '3PM' } as Record<string, string>)[p] ?? p;
const day = (slate: string) => new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(slate + 'T00:00:00Z'));
const pctText = (n: number | null) => n === null ? '—' : `${n.toFixed(1)}%`;

/** The 3-leg multi: summary, then one row per slate with its legs, price, stake, result, P/L and running balance. */
export function MultiSection({ m, source = 'Legacy A and B picks', id = 'multi' }: { m: LabMulti; source?: string; id?: string }) {
  const s = m.summary;
  return <section className="panel padded" id={id}>
    <div className="section-title"><h2>{m.policy.name}</h2><span>Separate paper model · from {day(m.policy.firstSlate)} · A${m.policy.startingBalanceAUD.toLocaleString('en-AU')} of its own</span></div>
    <p className="note">{m.policy.legs} legs from {m.policy.legs} different games at one bookmaker, taken from {source}, combined as a normal multi (not a same-game multi, which bookmakers price differently). The price is the product of the legs’ own quoted odds. {m.policy.perSlate === 1 ? 'At most one a day' : `Up to ${m.policy.perSlate} a day, never sharing a game`}{'lockAfterCheck' in m.policy ? ', locked in at 09:20 Melbourne after the 09:00 check' : ', locked in the first moment one is possible'}; stake ¼ Kelly capped at 1% of its balance, $10–$50. Paper only: nothing is placed.</p>
    <div className="metrics">
      <Tile label="Paper balance" value={aud(s.balanceAUD, 2)} sub={`${aud(s.profitAUD, 2)} on ${aud(s.stakedAUD)} staked`} />
      <Tile label="Record" value={`${s.won}–${s.lost}`} sub={`${s.pending} pending${s.void ? ` · ${s.void} void` : ''}${s.unverified ? ` · ${s.unverified} unverified` : ''}`} />
      <Tile label="Flat units" value={units(s.units)} sub={`1 unit per multi · ROI ${s.roi === null ? '—' : `${(s.roi * 100).toFixed(1)}%`}`} />
      <Tile label="Hit rate" value={pctText(s.hitPct)} sub={`claimed ${pctText(s.claimedPct)}`} />
      <Tile label="Same legs as singles" value={units(s.singles.units)} sub={`${aud(s.singles.profitAUD, 2)} with the stake split across the legs`} />
      <Tile label="Max drawdown" value={aud(s.maxDrawdownAUD, 2)} sub="from the paper balance peak" />
      <Tile label="Aggressive, $500 a day" value={aud(m.aggressive.balanceAUD, 2)} sub={`${aud(m.aggressive.profitAUD, 2)} · ${m.aggressive.bets} bets, ${m.aggressive.skipped} skipped · avg ${m.aggressive.averageStakeAUD === null ? '—' : aud(m.aggressive.averageStakeAUD)}`} />
    </div>
    <h3>P/L per day</h3>
    {m.days.length ? <div className="table-scroll"><table><thead><tr><th>Day</th><th>Legs</th><th>Book</th><th>Odds</th><th>Stake</th><th>Aggressive ($500/day)</th><th>Result</th><th>P/L</th><th>Balance</th><th>As singles</th></tr></thead><tbody>
      {m.days.map((d, i) => d.multi ? <tr key={d.slate + '-' + i}>
        <td>{day(d.slate)}</td>
        <td>{d.multi.legs.map(l => <div key={l.id}>{l.player} {l.side === 'over' ? 'O' : 'U'} {l.line} {prop(l.prop)} @ {l.odds.toFixed(2)} <small className={l.result === 'won' ? 'positive' : l.result === 'lost' ? 'negative' : 'muted'}>{legResult(l.result)}</small></div>)}</td>
        <td>{d.multi.bookmaker}</td><td>{d.multi.odds.toFixed(2)}</td><td>{aud(d.multi.stakeAUD)}</td><td>{d.multi.aggressiveSkipped ? <span className="muted">skipped<small>day’s $500 used</small></span> : d.multi.aggressiveAUD == null ? '—' : <>{aud(d.multi.aggressiveAUD)}{d.multi.units === null ? null : <small className={tone(d.multi.units)}>{aud(d.multi.aggressiveAUD * d.multi.units, 2)}</small>}</>}</td><td>{RESULT[d.multi.result]}</td>
        <td className={tone(d.multi.profitAUD)}>{aud(d.multi.profitAUD, 2)}</td><td>{aud(d.multi.balanceAfterAUD, 2)}</td><td className={tone(d.multi.singles.profitAUD)}>{aud(d.multi.singles.profitAUD, 2)}</td>
      </tr> : <tr key={d.slate + '-' + i}><td>{day(d.slate)}</td><td colSpan={9} className="muted">No multi: {d.reason}</td></tr>)}
    </tbody></table></div> : <p className="note muted">No slates yet. The first multi can be formed on {day(m.policy.firstSlate)}.</p>}
    <p className="note muted">Void or pushed legs follow Sportsbet’s multi rule (leg removed, odds recalculated); at other bookmakers that rule is not verified, so such a multi stays ungraded. Policy {m.policy.version} · {m.policyHash.slice(0, 12)}…</p>
  </section>;
}
