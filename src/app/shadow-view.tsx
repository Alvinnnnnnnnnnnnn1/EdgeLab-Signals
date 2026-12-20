import { shadowData } from '../dashboard/tabs';
import type { Strategy } from '../shadow-models/ledger';
import { Heading, time } from './ui';
import { PicksTable, FlatVsStake, Reviews, Equity, Tile, aud, units, pct } from './tabs-view';

export function ShadowTab({ strategy }: { strategy: Strategy }) {
  const d = shadowData(strategy);
  const title = `Shadow ${strategy}`;
  if (!d.available) return <div className="analytics"><Heading eyebrow="PAPER COHORT" title={title} description="The paper journal is not available on this host." tag="Paper" /></div>;
  if (!d.open) return <div className="analytics"><Heading eyebrow="PAPER COHORT" title={title} description="The M2 v2.2.2 paper cohort opens at the next Shadow cycle after deployment. Earlier cohorts are listed under Other models." tag="Paper" /></div>;
  const o = d.open, a = o.account;
  const view = (r: any) => ({ id: r.id, at: r.at, player: r.player, startsAt: r.startsAt, market: r.market, side: r.side, line: r.line, bookmaker: r.bookmaker, odds: r.odds, claimed: r.probability / (1 - (r.pushProbability ?? 0)), result: r.result, flatUnits: r.flatUnits, stakeAUD: r.stakeAUD, stakeProfitAUD: r.stakeProfitAUD, stakeNote: r.allocation?.reason ?? null });
  return <div className="analytics">
    <Heading eyebrow="PAPER COHORT" title={title} description={`${o.coreStrategy} selection rules with the same suggested-stake rule and $150 game cap as live. ${d.schedule}.`} tag="Paper" />
    <p className="note">Cohort opened {time(o.openedAt)}. Paper balance only: no deposits, no bookmaker links, nothing is placed.</p>
    <section className="panel padded"><h2>Paper balance</h2>
      <div className="metrics">
        <Tile label="Paper balance" value={aud(a.balanceCents / 100, 2)} sub={`started at ${aud(a.startingCents / 100)} · ${aud(a.reservedCents / 100)} in open positions`} />
        <Tile label="Positions" value={a.total} sub={`${a.won} won · ${a.lost} lost · ${a.pending} pending`} />
        <Tile label="Flat result" value={units(a.flatUnits)} sub="1 unit per position" />
        <Tile label="Suggested-stake ROI" value={pct(a.roi)} sub={`drawdown ${aud(-a.drawdownCents / 100)}`} />
      </div>
      <Equity points={o.account.equity} start={a.startingCents} />
    </section>
    <section className="panel padded"><h2>Today's positions</h2><PicksTable rows={o.today.map(view)} empty="No positions registered today." /></section>
    <section className="panel padded"><h2>Flat result vs suggested stake</h2><FlatVsStake x={o.stakeVsFlat} drawdown={o.drawdowns} /><h3>Review progress</h3><Reviews reviews={o.reviews} /></section>
    <section className="panel padded"><h2>Positions</h2><PicksTable rows={o.ledger.map(view)} empty="No positions yet." /></section>
  </div>;
}
