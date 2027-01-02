import { labData, ledgerRow } from '../strategy-lab/read';
import { LAB_STARTING_BALANCE_AUD, LAB_STORAGE_ALERT_BYTES_PER_DAY, LAB_STRATEGIES, LAB_RETIRED, OPUS_START, HOLM_FAMILY, labStrategy } from '../strategy-lab/policy';
import { livePause, LIVE_PAUSE_DECISION } from '../strategy-lab/pause';
import { Heading, percent, time } from './ui';
import { Tile, units, pct, aud, ci } from './tabs-view';
import { LabTable, type LabRowView } from './lab-view';
import { EquityChart } from './equity-chart';
import { MultiSection } from './multi-view';
import { overdueFinalsSnapshot } from '../research/reliability/stale-history';
import { STALE_HISTORY } from '../research/reliability/stale-history-policy';
type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => typeof v === 'string' ? v : undefined;
const mb = (b: number | null) => b === null ? '—' : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`;
const pts = (n: number | null) => n === null ? '—' : `${n.toFixed(1)}%`;
const tone = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';
const resultText = (r: string | null) => r === null ? 'Pending' : r[0].toUpperCase() + r.slice(1);

export type LabGroup = 'current' | 'opus' | 'parlay';
const TAB = {
  current: { eyebrow: 'CURRENT FORECASTER', title: 'Strategy Lab: current forecaster', base: '/lab', multiSource: 'Legacy A and B picks',
    description: 'Each row is a fixed betting rule run on paper against real bookmaker prices, using the current forecaster to estimate each player’s chances. Every rule takes at most one bet per player, stat and game, is graded on the official box score, and has its own pretend A$5,000. Nothing is a real bet.' },
  opus: { eyebrow: 'OPUS V2 CHALLENGER', title: 'Opus v2 challenger', base: '/opus', multiSource: 'the Opus strategies’ picks',
    description: 'The same idea with the improved Opus v2 forecaster (it uses every past season, adjusts minutes when teammates are out and is better calibrated). Five rows copy the best current rules exactly, so any difference comes from the forecaster; two more are new Opus rules built on the bookmakers’ consensus. From 25 December 2026. Paper only.' },
  parlay: { eyebrow: 'PARLAYS', title: 'Parlays (multis)', base: '/parlays', multiSource: 'the Steady parlay legs',
    description: 'Every paper multi in one place. A multi combines legs from different games at one bookmaker; it pays only if every leg wins, so it wins less often but pays more. The Steady parlays use legs the bookmakers themselves make favourites, at fair or better prices; the 3-leg multi and the Opus 3-leg multi take their legs from the strategies on the other two tabs. Nothing is a real bet.' },
} as const;

export async function LabPage({ searchParams, group }: { searchParams: Promise<Query>; group: LabGroup }) {
  const raw = await searchParams, t = TAB[group], picked = labStrategy(one(raw.strategy) ?? ''), selected = picked && (picked.group ?? 'current') === group ? picked.id : null, all = labData(), pause = livePause(), overdue = overdueFinalsSnapshot();
  const d = all.available ? { ...all, strategies: all.strategies.filter(s => s.group === group) } : all;
  return <div className="analytics">
    <div className="notice warning" role="status"><strong>PAPER: this page is paper only. The live alerts are on the Live tab.</strong> M2 live issuance has been paused since the owner decision of {LIVE_PAUSE_DECISION.ownerDecision}; the only live alerts are the owner-approved strategy on the Live tab. Every earlier pick, grade and record is kept, and the live rollback trigger is suspended while paused. Prices are still acquired on the existing schedule and every quote is still evaluated; the strategies below decide on those evaluations, on paper only.{pause?.source === 'decision-file-unreadable' ? ' (Pause file unreadable: failing closed.)' : ''}</div>
    {overdue?.length ? <div className="notice warning" role="alert"><strong>Box scores overdue: {overdue.length} finished {overdue.length === 1 ? 'game has' : 'games have'} no box score {STALE_HISTORY.alertAfterMinutes / 60} hours or more after the estimated finish.</strong> Players in those teams’ next games are held from every strategy (LAB_PREVIOUS_GAME_NOT_LOADED) until they load. {overdue.slice(0, 6).map(g => `${g.game} (${time(g.startsAt)}, ${g.hoursOverdue} h overdue)`).join('; ')}{overdue.length > 6 ? `; and ${overdue.length - 6} more` : ''}.</div> : null}
    <Heading eyebrow={t.eyebrow} title={t.title} description={t.description} tag="Paper" />
    <HowToRead />
    {!d.available ? <section className="panel padded"><div className="section-title"><h2>The strategies</h2><span>Waiting for the first slate</span></div>
      <p className="note muted">No picks yet. Results appear after the first market evaluation since deployment. Each strategy below decides on the same prices.</p>
      <div className="strategy-grid">{LAB_STRATEGIES.filter(s => !LAB_RETIRED[s.id] && (s.group ?? 'current') === group).map(s => <article key={s.id} className={`strategy-card${s.control ? ' control' : ''}`}><header><span className="rank">{s.n}</span><h3>{s.name}</h3>{s.control && <span className="tag">Control</span>}{LAB_RETIRED[s.id] && <span className="tag">Retired</span>}</header><p>{s.rule}</p><small>Tests: {s.tests}</small></article>)}</div>
    </section> : <>
      {group === 'parlay' ? <ParlayOverview d={d} /> : <Summary d={d} />}
      <section className="panel padded"><h2>Strategies</h2>
        <p className="note">Since {d.since.slice(0, 10)} · {d.slatesObserved} slate{d.slatesObserved === 1 ? '' : 's'} evaluated. Click a column to sort, or a strategy for its picks, equity curve and gate counts. Flat units are primary; the suggested stake is ¼ Kelly on the strategy’s own conservative EV at a fixed $2,000 notional, sized per pick between $10 and $150, with no game or day limit. Legacy A and B also keep their original allocation as their paper balance.</p>
        <LabTable rows={d.strategies.filter(s => !s.retired).map(toView)} selected={selected} base={t.base} />
        <p className="note muted">Retired strategies ({d.strategies.filter(s => s.retired).map(s => s.name).join(', ') || 'none'}) are under <a className="inline-link" href="/models#retired-lab">Other models</a>.</p>
        <p className="note muted">Review: checkpoints at 50, 100 and 250 decided picks. The primary measure is mean CLV, Holm-corrected across {group === 'parlay' ? 'no family: the parlay legs are a leg pool, never a candidate for live singles' : group === 'opus' ? 'the Opus strategies, a family of their own' : `the ${HOLM_FAMILY.length} non-control strategies`}. A strategy is flagged for the owner only at 250 decided picks, when its Holm-adjusted CLV is above 0, claimed minus realised is within 5 points and its flat units beat the coin-flip control. Owner approval is always required. Pre-registration: docs/forecasting-review/preregistrations/strategy-lab.md.</p>
        <p className={`note ${d.storage.alert ? 'negative' : 'muted'}`}>Storage: {mb(d.storage.latestBytes)} on the latest slate (alert above {mb(LAB_STORAGE_ALERT_BYTES_PER_DAY)} a day){d.storage.alert ? ': ALERT, over the limit on at least one day' : ''}.</p>
      </section>
      <DailyGrid d={d} base={t.base} />
      <PriceEvidence d={d} />
      <StakeVariants d={d} />
      {group !== 'parlay' && <CappedDaily d={d} />}
      {group === 'opus' && <OpusComparison all={all} />}
      {group === 'parlay' ? <>
        <MultiSection m={d.steadyMulti} source="the Steady parlay legs (odds 1.50–2.20)" id="steady3" />
        <MultiSection m={d.steady4Multi} source="the Steady parlay legs (odds 1.50–2.20)" id="steady4" />
        <MultiSection m={d.multi} source="Legacy A and B picks (Current forecaster tab)" id="multi" />
        <MultiSection m={d.opusMulti} source="the Opus strategies’ picks (Opus v2 tab)" id="opus-multi" />
      </> : <p className="note muted panel padded">The {group === 'opus' ? 'Opus 3-leg multi' : '3-leg multi'} has moved to the <a className="inline-link" href="/parlays">Parlays</a> tab.</p>}
      {selected && <Detail d={d} id={selected} />}
    </>}
  </div>;
}

function Summary({ d }: { d: Extract<ReturnType<typeof labData>, { available: true }> }) {
  const active = d.strategies.filter(s => !s.retired), real = active.filter(s => !s.control), picks = active.reduce((n, s) => n + s.picks, 0), decided = active.reduce((n, s) => n + s.record.won + s.record.lost, 0);
  const byCLV = real.filter(s => s.meanCLV !== null && s.clvN > 0).sort((a, b) => b.meanCLV! - a.meanCLV!)[0], byUnits = real.filter(s => s.record.won + s.record.lost > 0).sort((a, b) => b.flatUnits - a.flatUnits)[0];
  return <div className="metrics kpis">
    <Tile label="Strategies" value={active.length} sub={`${real.length} tested · ${active.length - real.length} control`} />
    <Tile label="Slates evaluated" value={d.slatesObserved} sub={`since ${d.since.slice(0, 10)}`} />
    <Tile label="Paper picks" value={picks} sub={`${decided} decided`} />
    <Tile label="Best mean CLV" value={byCLV ? pct(byCLV.meanCLV) : '—'} sub={byCLV ? byCLV.name : 'no closing prices yet'} />
    <Tile label="Most flat units" value={byUnits ? units(byUnits.flatUnits) : '—'} sub={byUnits ? byUnits.name : 'no decided picks yet'} />
  </div>;
}

function toView(s: any): LabRowView {
  return { id: s.id, n: s.n, name: s.name, rule: s.rule, tests: s.tests, control: s.control, retired: s.retired, policyHash: s.policyHash, picks: s.picks, today: s.today, picksPerSlate: s.picksPerSlate, record: s.record, claimedPct: s.claimedPct, realisedPct: s.realisedPct, flatUnits: s.flatUnits, flatROI: s.flatROI, stakeProfitAUD: s.stakeProfitAUD, stakeROI: s.stakeROI, paperBalanceAUD: s.paperBalanceAUD, paperBalanceBasis: s.paperBalanceBasis, meanCLV: s.meanCLV, clvN: s.clvN, status: s.status };
}

function Detail({ d, id }: { d: Extract<ReturnType<typeof labData>, { available: true }>; id: string }) {
  const s = d.strategies.find(x => x.id === id)!, picks = [...(d.picksByStrategy.get(s.id) ?? [])].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500).map(ledgerRow);
  const gates = Object.entries(s.gateCounts.gates).sort((a, b) => b[1] - a[1]), near = Object.entries(s.gateCounts.nearMiss).sort((a, b) => b[1] - a[1]);
  return <section className="panel padded" id="detail"><h2>{s.n}. {s.name}</h2>
    <p>{s.rule}</p><p className="note">Tests: {s.tests}{s.formerly ? ` Formerly ${s.formerly}.` : ''} Policy hash <code>{s.policyHash.slice(0, 16)}…</code></p>
    <div className="metrics">
      <Tile label="Picks" value={s.picks} sub={`${s.record.won}-${s.record.lost}-${s.record.push} · ${s.record.pending} pending`} />
      <Tile label="Claimed vs actual" value={`${pts(s.claimedPct)} vs ${pts(s.realisedPct)}`} sub={s.claimedMinusRealisedPts === null ? 'no decided picks yet' : `gap ${s.claimedMinusRealisedPts.toFixed(1)} points`} />
      <Tile label="Flat units" value={units(s.flatUnits)} sub={`${pct(s.flatROI)} per pick · 95% CI ${ci(s.flatCI95)}`} />
      <Tile label="Mean CLV" value={pct(s.meanCLV)} sub={`${s.clvN} picks · 95% CI ${ci(s.clvCI95)}${s.holmAdjustedP === null ? '' : ` · Holm p ${s.holmAdjustedP.toFixed(3)}`}`} />
      <Tile label="Paper balance" value={aud(s.paperBalanceAUD, 2)} sub={s.paperBalanceBasis} />
      <Tile label="Max drawdown" value={units(-s.maxDrawdown.flatUnits)} sub={`suggested stake ${aud(-s.maxDrawdown.stakeAUD)}`} />
      <Tile label="Aggressive, $500 a day" value={aud(s.aggressive.balanceAUD, 2)} sub={`${aud(s.aggressive.profitAUD, 2)} · ${s.aggressive.bets} bets, ${s.aggressive.skipped} skipped · avg ${s.aggressive.averageStakeAUD === null ? '—' : aud(s.aggressive.averageStakeAUD)}`} />
    </div>
    <EquityChart points={s.equity} start={LAB_STARTING_BALANCE_AUD} label={`${s.name}: ${s.paperBalanceBasis}`} />
    <h3>Daily performance</h3>
    {s.daily.length ? <div className="table-scroll"><table><thead><tr><th>Slate</th><th>Picks</th><th>Record (W-L)</th><th>Pending</th><th>Flat units</th><th>At best price</th><th>Stake P/L</th><th>Aggressive ($500/day)</th></tr></thead><tbody>
      {[...s.daily].reverse().map(x => <tr key={x.slate}><td>{x.slate}</td><td>{x.picks}</td><td>{x.won}–{x.lost}</td><td>{x.pending}</td><td className={tone(x.units)}>{units(x.units)}</td><td className={tone(x.bestUnits)}>{x.bestUnits === null ? '—' : units(x.bestUnits)}</td><td className={tone(x.stakeProfitAUD)}>{aud(x.stakeProfitAUD, 2)}</td><td>{(() => { const a = s.aggressive.days.find(y => y.slate === x.slate); return a ? <span className={tone(a.profitAUD)}>{aud(a.profitAUD, 2)}<small>{aud(a.stakedAUD)} staked{a.skipped ? ` · ${a.skipped} skipped` : ''}</small></span> : '—'; })()}</td></tr>)}
    </tbody></table></div> : <p className="note muted">No picks yet.</p>}
    <h3>Pre-registered checkpoints</h3>
    <div className="table-scroll"><table><thead><tr><th>Decided picks</th><th>Through</th><th>Picks per slate</th><th>Claimed vs realised</th><th>Flat per pick (95% CI)</th><th>Mean CLV (95% CI)</th><th>Stake ROI vs flat ROI</th><th>Max drawdown</th><th>vs Strict (flat, CLV)</th><th>vs coin flip (flat, CLV)</th></tr></thead><tbody>
      {s.checkpoints.map(c => c.reached ? <tr key={c.n}><td>{c.n}</td><td>{time(c.through)}</td><td>{c.metrics.picksPerSlate?.toFixed(1) ?? '—'}</td><td>{pts(c.metrics.claimedPct)} vs {pts(c.metrics.realisedPct)}</td><td>{pct(c.metrics.flatPerPick)} ({ci(c.metrics.flatCI95)})</td><td>{pct(c.metrics.meanCLV)} ({ci(c.metrics.clvCI95)})</td><td>{pct(c.metrics.stakeROI)} vs {pct(c.metrics.flatPerPick)}</td><td>{units(-c.metrics.maxDrawdown.flatUnits)}</td><td>{pct(c.vsStrict.flatPerPick.difference)}, {pct(c.vsStrict.meanCLV.difference)}</td><td>{pct(c.vsControl.flatPerPick.difference)}, {pct(c.vsControl.meanCLV.difference)}</td></tr>
        : <tr key={c.n}><td>{c.n}</td><td colSpan={9} className="muted">Collecting: {c.decided} of {c.n} decided</td></tr>)}
    </tbody></table></div>
    {s.promotion && <p className="note">At 250: Holm-adjusted CLV above 0 {mark(s.promotion.criteria.holmAdjustedCLVAboveZero)} · claimed within 5 points {mark(s.promotion.criteria.claimedWithin5Points)} · flat beats the coin flip {mark(s.promotion.criteria.flatBeatsCoinFlip)}. {s.promotion.proposeForLive ? 'Flagged for the owner’s review. Nothing changes without approval.' : 'Not proposed: report only, live stays paused.'}</p>}
    <h3>Gate counts{s.id === 'best-3' ? ' (Volume’s evaluations)' : ''}</h3>
    <p className="note muted">{s.gateCounts.evaluations} evaluations counted · {s.gateCounts.passes} passed · {s.gateCounts.newPicks} first passes per family. Each evaluation is counted once at its first failing check.</p>
    <div className="table-scroll"><table><thead><tr><th>First failing check</th><th>Evaluations</th><th>Only failing check (near misses)</th></tr></thead><tbody>
      {gates.length ? gates.map(([g, n]) => <tr key={g}><td>{g}</td><td>{n}</td><td>{s.gateCounts.nearMiss[g] ?? 0}</td></tr>) : <tr><td colSpan={3} className="muted">No evaluations counted yet.</td></tr>}
      {near.filter(([g]) => !(g in s.gateCounts.gates)).map(([g, n]) => <tr key={'n' + g}><td>{g}</td><td>0</td><td>{n}</td></tr>)}
    </tbody></table></div>
    <h3>Picks ledger</h3>
    {picks.length ? <div className="table-scroll"><table><thead><tr><th>Taken</th><th>Player and game</th><th>Pick</th><th>Book and odds</th><th>Claimed</th><th>Shrunk EV</th><th>Best price</th><th>Result</th><th>Flat</th><th>CLV (same book)</th><th>vs close</th><th>Suggested stake</th><th>Stake P/L</th><th>Aggressive ($500/day)</th><th>Value rank</th></tr></thead><tbody>
      {picks.map(p => <tr key={p.id}><td>{time(p.at)}</td><td><strong>{p.player}</strong><small>{time(p.startsAt)}</small></td><td>{p.side.toUpperCase()} {p.line} {p.prop}{p.market.endsWith('_alternate') ? <small>alternate</small> : null}</td><td>{p.bookmaker}<small>{p.odds.toFixed(2)}</small></td><td>{percent(p.claimed)}</td><td>{pct(p.shrunkEV)}</td><td>{p.bestOdds === null ? '—' : p.bestOdds > p.odds + 1e-9 ? <>{p.bestOdds.toFixed(2)}<small>{p.bestBook}</small></> : <>{p.bestOdds.toFixed(2)}<small>already best</small></>}</td><td>{resultText(p.result)}</td><td className={tone(p.flatUnits)}>{units(p.flatUnits)}</td><td className={tone(p.clv)}>{pct(p.clv)}</td><td className={tone(p.marketCLV)}>{pct(p.marketCLV)}</td><td>{aud(p.suggestedStakeAUD)}</td><td className={tone(p.stakeProfitAUD)}>{aud(p.stakeProfitAUD, 2)}</td><td>{aggressiveCell(p.aggressiveAUD, p.aggressiveSkipped, p.flatUnits)}</td><td>{p.valueRank === null ? '—' : <>#{p.valueRank} of {p.valueRankOf}<small>value {pct(p.conservativeEV)}</small></>}</td></tr>)}
    </tbody></table></div> : <p className="note muted">No picks yet.</p>}
  </section>;
}
/** Each Opus challenger beside the current strategy it mirrors, both counted from the Opus start on the same slates. */
function OpusComparison({ all }: { all: ReturnType<typeof labData> }) {
  if (!all.available) return null;
  const since = OPUS_START.slice(0, 10), rows = all.strategies.filter(s => s.group === 'opus').map(o => {
    const cur = all.strategies.find(s => s.id === o.mirrors), stat = (id: string) => { const ps = (all.picksByStrategy.get(id as any) ?? []).filter(p => p.slate >= since), dec = ps.filter(p => p.result === 'won' || p.result === 'lost'); return { picks: ps.length, won: dec.filter(p => p.result === 'won').length, lost: dec.filter(p => p.result === 'lost').length, units: ps.reduce((n, p) => n + (p.units ?? 0), 0), aud: ps.reduce((n, p) => n + (p.stakeProfitAUD ?? 0), 0) }; };
    return { o, cur, a: stat(o.id), b: cur ? stat(cur.id) : null };
  });
  return <section className="panel padded" id="comparison"><h2>Opus v2 against the current forecaster</h2>
    <p className="note">Same rule on the same quotes from {since}: the only difference is the forecaster. Flat units are primary.</p>
    <div className="table-scroll"><table><thead><tr><th>Rule</th><th>Opus v2: picks</th><th>Record</th><th>Flat units</th><th>Stake P/L</th><th>Current: picks</th><th>Record</th><th>Flat units</th><th>Stake P/L</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.o.id}><td><strong>{r.cur?.name ?? r.o.name}</strong></td><td>{r.a.picks}</td><td>{r.a.won}–{r.a.lost}</td><td className={tone(r.a.units)}>{units(r.a.units)}</td><td className={tone(r.a.aud)}>{aud(r.a.aud, 2)}</td>
        <td>{r.b?.picks ?? '—'}</td><td>{r.b ? `${r.b.won}–${r.b.lost}` : '—'}</td><td className={tone(r.b?.units)}>{r.b ? units(r.b.units) : '—'}</td><td className={tone(r.b?.aud)}>{r.b ? aud(r.b.aud, 2) : '—'}</td></tr>)}
    </tbody></table></div>
  </section>;
}
const mark = (x: boolean | null) => x === null ? '(not yet measurable)' : x ? '✓' : '✗';

type LabData = Extract<ReturnType<typeof labData>, { available: true }>;
/** Daily flat units per strategy over the last 10 slates (newest last), with each day's record. */
function DailyGrid({ d, base }: { d: LabData; base: string }) {
  const active = d.strategies.filter(s => !s.retired), days = [...new Set(active.flatMap(s => s.daily.map(x => x.slate)))].sort().slice(-10);
  if (!days.length) return null;
  const total = (slate: string) => active.reduce((n, s) => n + (s.daily.find(x => x.slate === slate)?.units ?? 0), 0);
  return <section className="panel padded" id="daily"><h2>Daily performance per model</h2>
    <p className="note">Flat units per Melbourne slate for the last {days.length} slates; under each, the day’s record (W–L) and pending picks. Click a strategy for its full daily table.</p>
    <div className="table-scroll"><table className="daily-grid"><thead><tr><th>Strategy</th>{days.map(x => <th key={x}>{x.slice(5)}</th>)}<th>Total</th></tr></thead><tbody>
      {active.map(s => { const tot = s.daily.filter(x => days.includes(x.slate)).reduce((n, x) => n + x.units, 0); return <tr key={s.id}><td><a className="inline-link" href={`${base}?strategy=${s.id}#detail`}>{s.n}. {s.name}</a></td>
        {days.map(slate => { const x = s.daily.find(y => y.slate === slate); return <td key={slate} className={x ? tone(x.units) : 'muted'}>{x ? <>{units(x.units)}<small>{x.won}–{x.lost}{x.pending ? ` · ${x.pending} pending` : ''}</small></> : '—'}</td>; })}
        <td className={tone(tot)}><strong>{units(tot)}</strong></td></tr>; })}
      <tr><td><strong>All strategies</strong></td>{days.map(x => <td key={x} className={tone(total(x))}><strong>{units(total(x))}</strong></td>)}<td /></tr>
    </tbody></table></div>
  </section>;
}

/** Amendment 7: what the best price on offer would have added, and how the picks compare with the closing market price. */
function PriceEvidence({ d }: { d: LabData }) {
  const rows = d.strategies.filter(s => !s.retired);
  return <section className="panel padded" id="prices"><h2>Best price and closing price</h2>
    <p className="note">Best price: the highest price any tracked bookmaker offered for the same side and line in the 15 minutes up to the moment each pick was taken (same result, so only the payout changes). Vs close: the taken price against the market’s closing fair price (median of the bookmakers’ de-vigged last prices before tip); above 0 means the pick beat the close, the best early sign of a real edge. Paper only.</p>
    <div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Picks priced</th><th>Better price elsewhere</th><th>Mean price gain</th><th>Flat units taken</th><th>At best price</th><th>Mean vs close</th><th>Beat the close</th></tr></thead><tbody>
      {rows.map(s => { const e = s.priceEvidence; return <tr key={s.id}><td>{s.n}. {s.name}</td><td>{e.pricedPicks}</td><td>{e.pricedPicks ? `${e.improvedPicks} (${Math.round(e.improvedPicks / e.pricedPicks * 100)}%)` : '—'}</td><td className={tone(e.meanPriceGain)}>{pct(e.meanPriceGain)}</td>
        <td className={tone(e.takenUnits)}>{e.decided ? units(e.takenUnits) : '—'}</td><td className={tone(e.bestUnits)}>{e.decided ? units(e.bestUnits) : '—'}</td><td className={tone(e.marketCLV)}>{pct(e.marketCLV)}<small>{e.marketCLVN} with a close</small></td><td>{e.beatClosePct === null ? '—' : `${e.beatClosePct.toFixed(0)}%`}</td></tr>; })}
    </tbody></table></div>
  </section>;
}

/** Plain-English guide to every measure on the page. */
function HowToRead() {
  return <details className="panel padded how-to-read"><summary><strong>How to read this page</strong> (what every number means)</summary>
    <ul className="glossary">
      <li><strong>Paper only.</strong> Nothing here is a real bet. Each strategy is a fixed rule applied to real bookmaker prices, graded on the official box scores, with its own pretend A$5,000.</li>
      <li><strong>Units won (1 per bet).</strong> Profit if every pick were the same 1-unit bet: a win at odds 1.90 is +0.90, a loss is −1. The fairest way to compare strategies, so it is the main score.</li>
      <li><strong>Return per bet.</strong> Units won divided by the number of settled picks (+5% means 5 cents profit per dollar per bet).</li>
      <li><strong>Profit ($), Return on $ staked, Balance.</strong> The same picks with the suggested stake ($10–$150, larger when the edge looks larger). Balance = $5,000 + profit.</li>
      <li><strong>Expected vs actual win %.</strong> How often the strategy expected to win against how often it did. Expected well above actual means the model is too confident.</li>
      <li><strong>Price vs same book’s close (CLV).</strong> The odds taken against that bookmaker’s last odds before tip. Positive means the price was better than where it closed.</li>
      <li><strong>Vs close (market).</strong> The odds taken against the fair closing price of all bookmakers. Positive means the bet was good value at the close, the best early sign of a real edge, long before win/loss is reliable.</li>
      <li><strong>Best price.</strong> The highest odds any tracked bookmaker offered for the same bet at that moment.</li>
      <li><strong>Review status.</strong> Pre-set checkpoints at 50, 100 and 250 settled picks. A strategy is only put forward for live use at 250 picks, if its results hold up after a correction for testing many strategies at once (Holm), and only with the owner’s approval.</li>
      <li><strong>Blowout guard.</strong> From 26 December, when the bookmakers expect a game to be one-sided (a spread of 10 points or more, across at least two bookmakers), no strategy takes an “over” bet in it: blowouts sit the starters, and over bets lose. Unders are not affected. The count of held bets shows as LAB_BLOWOUT_RISK in each strategy’s gate counts.</li>
      <li><strong>Small samples.</strong> Under about 100 settled picks, results are mostly luck. Watch the trend, not one day.</li>
    </ul>
  </details>;
}

/** Amendment 8: the same picks under three stake sizes, each from its own A$5,000. */
function StakeVariants({ d }: { d: LabData }) {
  const rows = d.strategies.filter(s => !s.retired);
  return <section className="panel padded" id="stakes"><h2>Stake sizes compared</h2>
    <p className="note">The same picks and results under three ways of sizing bets, each starting from its own pretend $5,000. <strong>Flat $10</strong>: $10 on everything. <strong>Current</strong>: the suggested stake used elsewhere on this page. <strong>Aggressive earned</strong>: bigger bets (half-Kelly on the current balance) that grow to 2× or 3× only once a strategy has beaten the closing price over 30+ picks, and shrink to 0.5× if it is well behind the close; never more than 3% of the balance on one pick or 10% on one day, and halved while the balance is more than 20% below its best. <strong>Aggressive, $500 a day</strong>: the same aggressive stakes, but never more than $500 staked in one day; when several picks come from the same check the best value is taken first, and once the $500 is used the rest of the day is skipped. Bigger stakes only help a strategy that has a real edge; on one without, they lose faster.</p>
    <div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Flat $10: balance</th><th>Current: balance</th><th>Aggressive earned: balance</th><th>Earned: average bet</th><th>Earned: biggest drop</th><th>Earned: multiplier now</th><th>Aggressive, $500 a day: balance</th><th>Bets (skipped)</th></tr></thead><tbody>
      {rows.map(s => { const v = s.stakeVariants; return <tr key={s.id}><td>{s.n}. {s.name}</td>
        <td className={tone(v.flat.profitAUD)}>{aud(v.flat.balanceAUD)}<small>{aud(v.flat.profitAUD, 2)}</small></td>
        <td className={tone(v.current.profitAUD)}>{aud(v.current.balanceAUD)}<small>{aud(v.current.profitAUD, 2)}</small></td>
        <td className={tone(v.earned.profitAUD)}><strong>{aud(v.earned.balanceAUD)}</strong><small>{aud(v.earned.profitAUD, 2)}</small></td>
        <td>{v.earned.averageStakeAUD === null ? '—' : aud(v.earned.averageStakeAUD)}</td><td>{v.earned.maxDrawdownPct.toFixed(1)}%</td><td>{v.earned.multiplier}×</td><td className={tone(s.aggressive.profitAUD)}><strong>{aud(s.aggressive.balanceAUD)}</strong><small>{aud(s.aggressive.profitAUD, 2)}</small></td><td>{s.aggressive.bets} ({s.aggressive.skipped})</td></tr>; })}
    </tbody></table></div>
  </section>;
}

/** Amendment 14: a pick's Aggressive earned stake under the $500 daily limit, with its P/L once graded. */
function aggressiveCell(stake: number | null, skipped: boolean, flat: number | null) {
  if (skipped) return <span className="muted">skipped<small>day’s $500 used</small></span>;
  if (stake === null) return '—';
  return <>{aud(stake)}{flat === null ? null : <small className={tone(flat)}>{aud(stake * flat, 2)}</small>}</>;
}
/** Amendment 11: Agreement and Opus · Agreement as the owner would bet them: bigger earned stakes, at most $500 a day. */
function CappedDaily({ d }: { d: LabData }) {
  const rows = d.capped, limit = d.cappedPolicy.dailyLimitAUD;
  return <section className="panel padded" id="capped"><h2>Capped at ${limit} a day: Agreement and Legacy A</h2>
    <p className="note">How these strategies would do if you bet them for real with a daily limit. Each starts from its own pretend $5,000 and uses the <strong>Aggressive earned</strong> stake (half-Kelly on the current balance, at most 3% of it on one bet, stakes halved after a 20% drop). On top of that, <strong>no more than ${limit} is staked on any one day</strong>: bets are taken in the order they come in (picks from the same check best value first), and once the day’s ${limit} is used the rest are skipped (shown as “skipped”). Every strategy and parlay now shows this too: see its “Aggressive ($500/day)” column. <strong>Agreement</strong> (today’s forecaster) and <strong>Opus · Agreement</strong> (the v2 forecaster) bet only when their model and the M1 model agree. <strong>Legacy A + Legacy A v2</strong> is one continuous record: Legacy A’s picks until it was replaced on 24 December, then Legacy A v2’s 09:00 and 11:00 checks. Paper only: nothing is placed.</p>
    <div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Balance (from $5,000)</th><th>Bets (skipped)</th><th>Average bet</th><th>Biggest day staked</th><th>Return on $ staked</th><th>Biggest drop</th></tr></thead><tbody>
      {rows.map(c => <tr key={c.strategy}><td>{c.name}</td><td className={tone(c.profitAUD)}><strong>{aud(c.balanceAUD, 2)}</strong><small>{aud(c.profitAUD, 2)}</small></td><td>{c.bets} ({c.skipped})</td><td>{c.averageStakeAUD === null ? '—' : aud(c.averageStakeAUD)}</td><td>{aud(c.largestDayAUD)}</td><td className={tone(c.roiPct)}>{c.roiPct === null ? '—' : `${c.roiPct.toFixed(1)}%`}</td><td>{c.maxDrawdownPct.toFixed(1)}%</td></tr>)}
    </tbody></table></div>
    <div className="capped-days">{rows.map(c => <div key={c.strategy}><h3>{c.name}: day by day</h3>
      {c.days.length ? <div className="table-scroll"><table><thead><tr><th>Slate</th><th>Bets</th><th>Staked</th><th>Won–Lost</th><th>Pending</th><th>Day P/L</th><th>Balance after</th></tr></thead><tbody>
        {c.days.slice(0, 30).map(x => <tr key={x.slate}><td>{x.slate}</td><td>{x.bets}{x.skipped ? <small>{x.skipped} skipped</small> : null}</td><td>{aud(x.stakedAUD)}</td><td>{x.won}–{x.lost}</td><td>{x.pending}</td><td className={tone(x.profitAUD)}>{aud(x.profitAUD, 2)}</td><td>{aud(x.balanceAUD, 2)}</td></tr>)}
      </tbody></table></div> : <p className="note muted">No bets yet.</p>}
    </div>)}</div>
  </section>;
}

/** Parlays tab: the four multis side by side, then how they work in plain English. */
function ParlayOverview({ d }: { d: LabData }) {
  const rows = [['Steady 3-leg parlay', d.steadyMulti, '#steady3'], ['Steady 4-leg parlay', d.steady4Multi, '#steady4'], ['3-leg multi (current)', d.multi, '#multi'], ['Opus 3-leg multi', d.opusMulti, '#opus-multi']] as const;
  return <section className="panel padded"><h2>All parlays</h2>
    <div className="table-scroll"><table><thead><tr><th>Parlay</th><th>Balance (from $5,000)</th><th>Won–Lost</th><th>Pending</th><th>Hit rate</th><th>Units (1 per multi)</th><th>Return on $ staked</th><th>Same legs as singles</th><th>Aggressive, $500 a day</th></tr></thead><tbody>
      {rows.map(([name, m, href]) => { const s = m.summary; return <tr key={name}><td><a className="inline-link" href={href}>{name}</a></td><td className={tone(s.profitAUD)}>{aud(s.balanceAUD, 2)}</td><td>{s.won}–{s.lost}</td><td>{s.pending}</td><td>{s.hitPct === null ? '—' : `${s.hitPct.toFixed(1)}%`}</td><td className={tone(s.units)}>{units(s.units)}</td><td>{s.roi === null ? '—' : `${(s.roi * 100).toFixed(1)}%`}</td><td className={tone(s.singles.units)}>{units(s.singles.units)}</td><td className={tone(m.aggressive.profitAUD)}>{aud(m.aggressive.balanceAUD, 2)}<small>{aud(m.aggressive.profitAUD, 2)} · avg {m.aggressive.averageStakeAUD === null ? '—' : aud(m.aggressive.averageStakeAUD)}</small></td></tr>; })}
    </tbody></table></div>
    <details className="how-to-read"><summary><strong>How these parlays work</strong></summary><ul className="glossary">
      <li><strong>Different games only.</strong> Every leg is from a different game, so the multi price really is the legs’ odds multiplied. Same-game multis are left out on purpose: bookmakers cut those prices for legs that move together, and the price data shows single bets only, so a same-game multi here would show odds nobody could get.</li>
      <li><strong>Steady parlays.</strong> Legs priced 1.50–2.20 that the other bookmakers’ consensus makes likely, taken only at a fair-or-better price that is the best on offer, with the Opus forecaster able to veto. The legs with the highest consensus win chance are combined. Locked in at 09:20 Melbourne, after the 09:00 check, so more prices and injury news are in. Up to three per day, never sharing a game. A 3-leg and a 4-leg version run side by side to show whether the extra leg pays for its risk.</li>
      <li><strong>Why care about margin.</strong> Each leg carries the bookmaker’s margin (about 4–5%), and a multi multiplies it (about 13–15% for three legs). A multi only profits when its legs are good value; the “same legs as singles” column shows whether combining them helped.</li>
      <li><strong>Hit rate.</strong> A 3-leg Steady parlay at about 4.5 odds should win roughly 1 in 4 or 5; the 4-leg about 1 in 7. Long losing runs are normal; judge them over 50+ parlays.</li>
    </ul></details>
  </section>;
}
