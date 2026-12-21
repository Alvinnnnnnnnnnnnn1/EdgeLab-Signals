import { liveData, pickRow, type LedgerQuery } from '../dashboard/tabs';
import { Heading, percent, time } from './ui';
import { PicksTable, FlatVsStake, Reviews, Calibration, Breakdowns, Tile, units, pct, aud, SameQuoteTable, VariantReviews } from './tabs-view';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => typeof v === 'string' ? v : undefined;

export default async function Live({ searchParams }: { searchParams: Promise<Query> }) {
  const raw = await searchParams, q: LedgerQuery = { from: one(raw.from), to: one(raw.to), version: one(raw.version), prop: one(raw.prop), side: one(raw.side), book: one(raw.book), result: one(raw.result) };
  const d = liveData(q), p = d.performance, r = d.rollback, csv = '/api/picks?' + new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  const books = [...new Set(d.ledger.map(x => x.quote.bookmaker))].sort();
  return <div className="analytics">
    <Heading eyebrow="LIVE" title={d.versionLabel ? `${d.versionLabel} picks` : 'Live picks'} description={d.modelStack} tag={d.live ? 'LIVE' : 'Not active'} />
    <p className="note">Strategy {d.strategy ?? '—'} · {d.version ?? '—'} · active since {time(d.activatedAt)}. Suggested stakes are an analytical record only: ¼ of the Kelly fraction on a fixed $2,000 notional, rounded to $5, between $10 and $100, at most $150 per game. Flat 1-unit results stay primary.</p>

    <section className="panel padded"><h2>Today's picks</h2><PicksTable rows={d.todaysPicks.map(pickRow)} empty="No picks issued today yet." /></section>

    <section className="panel padded"><h2>Performance: {d.versionLabel ?? 'current version'}</h2>
      <div className="metrics">
        <Tile label="Picks" value={p.n} sub={`${p.decided} decided · ${p.pending} pending`} />
        <Tile label="Claimed vs realised" value={`${percent(p.claimed)} vs ${percent(p.realised)}`} sub={p.claimed !== null && p.realised !== null ? `gap ${((p.claimed - p.realised) * 100).toFixed(1)} points` : 'no decided picks yet'} />
        <Tile label="CLV" value={p.meanCLV === null ? '—' : pct(p.meanCLV)} sub={`${p.clvN} picks with a closing price`} />
      </div>
      <FlatVsStake x={p.stakeVsFlat} drawdown={p.drawdowns} />
      <Calibration bins={p.calibration} />
      <h3>Breakdowns</h3><Breakdowns b={p.breakdowns} />
      <h3>Suggested stake reviews</h3><Reviews reviews={p.reviews} />
    </section>

    <section className="panel padded"><h2>Same-quote comparison: live vs Shadow variants</h2>
      {d.sameQuote.available ? <>
        <p className="note">Every live v2.2.2 evaluation since {d.sameQuote.since.slice(0, 10)} is also judged by each Shadow variant on the same quote, without the Shadow A/B timing rules. Would-qualify picks are the first passing evaluation per game, player and prop, graded on flat units and CLV. Research only: nothing here is issued or delivered.</p>
        <SameQuoteTable rows={d.sameQuote.table} />
        {Object.entries(d.sameQuote.reviews).map(([v, cps]) => <div key={v}><h3>{v}: pre-registered review (same-quote picks vs live)</h3><VariantReviews checkpoints={cps as any[]} label="Checkpoint" /></div>)}
      </> : <p className="note">The same-quote record is not available on this host yet.</p>}
    </section>

    <section className="panel padded"><h2>Rollback trigger</h2>
      <p><strong className={r.state === 'TRIGGERED' ? 'negative' : ''}>{r.state === 'COLLECTING' ? `Collecting: ${r.gameDates} of ${r.minimumGameDates} game dates` : r.state === 'TRIGGERED' ? 'Triggered: owner review and rollback to v2.2.1' : 'Within limits'}</strong></p>
      <p className="note">On flat results, after {r.minimumGameDates} game dates: roll back to {r.rollbackTo} if mean CLV is below 0 ({r.meanCLV === null ? 'no CLV yet' : pct(r.meanCLV)}), or if claimed minus realised exceeds {r.maximumGapPoints} points with at least {r.minimumDecided} decided picks ({r.gapPoints === null ? '—' : r.gapPoints.toFixed(1) + ' points'}, {r.decided} decided).</p>
    </section>

    <section className="panel padded"><h2>Issued picks</h2>
      <form className="filters" method="get">
        <label>From <input type="date" name="from" defaultValue={q.from} /></label><label>To <input type="date" name="to" defaultValue={q.to} /></label>
        <label>Version <select name="version" defaultValue={q.version ?? ''}><option value="">All</option>{d.versions.map(v => <option key={v} value={v}>{v}</option>)}</select></label>
        <label>Prop <select name="prop" defaultValue={q.prop ?? ''}><option value="">All</option>{['points', 'rebounds', 'assists', 'threes'].map(v => <option key={v}>{v}</option>)}</select></label>
        <label>Side <select name="side" defaultValue={q.side ?? ''}><option value="">Both</option><option>over</option><option>under</option></select></label>
        <label>Book <select name="book" defaultValue={q.book ?? ''}><option value="">All</option>{books.map(v => <option key={v}>{v}</option>)}</select></label>
        <label>Result <select name="result" defaultValue={q.result ?? ''}><option value="">All</option>{['won', 'lost', 'push', 'void', 'pending'].map(v => <option key={v}>{v}</option>)}</select></label>
        <button type="submit">Apply</button> <a className="inline-link" href={csv}>Download CSV</a>
      </form>
      <p className="note muted">{d.ledger.length} picks shown (newest first, at most 500). Flat total {units(d.ledger.reduce((n, x) => n + (x.units ?? 0), 0))} · suggested-stake total {aud(d.ledger.reduce((n, x) => n + (x.stakeProfitAUD ?? 0), 0), 2)}.</p>
      <PicksTable rows={d.ledger.map(pickRow)} empty="No issued picks match these filters." />
    </section>
  </div>;
}
