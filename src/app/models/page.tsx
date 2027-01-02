import { otherModelsData } from '../../dashboard/tabs';
import { labData } from '../../strategy-lab/read';
import { Heading, percent, time } from '../ui';
import { units, pct, aud } from '../tabs-view';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
const n4 = (x: number | null | undefined) => x === null || x === undefined ? '—' : x.toFixed(4);

export default function OtherModels() {
  const d = otherModelsData(), f = d.forecastShadow, lab = labData(), retired = lab.available ? lab.strategies.filter(s => s.retired) : [];
  return <div className="analytics">
    <Heading eyebrow="OTHER MODELS" title="Other models" description="Forecast-shadow scoreboard first, then read-only history: the paused live strategy, Shadow cohorts, retired strategies and earlier models." tag="Read-only" />
    <section className="panel padded"><h2>Forecast-shadow scoreboard</h2>
      {!f.available ? <p className="note muted">The forecast-shadow journal is not available on this host.</p> : <>
        <p className="note">Prospective, market-free forecasts registered before tip and scored on official finals. Each model is compared with M1 on identical player-games; lower CRPS is better. Worker heartbeat {time(f.heartbeat?.at)} ({f.heartbeat?.state ?? 'no cycle yet'}).</p>
        <p><strong>Quick E2 checkpoints:</strong> {f.quickE2.untouchedDates} untouched dates graded · {f.quickE2.checkpoints.map(c => `${c.dates}${c.reached ? ' ✓' : ''}`).join(' · ')} (pre-registered looks)</p>
        <div className="table-scroll"><table><thead><tr><th>Model</th><th>Prop</th><th>Player-games</th><th>Dates</th><th>CRPS</th><th>M1 CRPS</th><th>vs M1</th><th>Log score (M1)</th></tr></thead><tbody>
          {f.scores.length ? f.scores.map(r => <tr key={r.model + r.prop}><td>{r.model}</td><td>{r.prop}</td><td>{r.n}</td><td>{r.dates}</td><td>{n4(r.crps)}</td><td>{n4(r.m1Crps)}</td><td>{r.crpsVsM1Pct === null ? '—' : `${r.crpsVsM1Pct > 0 ? '+' : ''}${r.crpsVsM1Pct.toFixed(2)}%`}</td><td>{n4(r.logScore)} ({n4(r.m1LogScore)})</td></tr>) : <tr><td colSpan={8}>No graded forecasts yet. Registered models: {f.registry.map(m => m.id).join(', ')}.</td></tr>}
        </tbody></table></div></>}
    </section>
    <section className="panel padded" id="retired-lab"><h2>Retired Strategy Lab strategies</h2><p className="note">Retired strategies take no new picks. Their rules, hashes, picks and grades are kept and pending picks keep settling. They are not part of the review or the Lab table.</p>
      {retired.length ? <div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Retired</th><th>Picks</th><th>Won / lost / pending</th><th>Flat units</th><th>Stake P/L</th><th>Paper balance</th><th>Claimed vs realised</th></tr></thead><tbody>
        {retired.map(s => <tr key={s.id}><td><a className="inline-link" href={`/lab?strategy=${s.id}#detail`}>{s.n}. {s.name}</a><small>{s.rule}</small></td><td>{s.retired?.at ?? '—'}</td><td>{s.picks}</td><td>{s.record.won} / {s.record.lost} / {s.record.pending}</td><td>{units(s.flatUnits)}</td><td>{aud(s.stakeProfitAUD, 2)}</td><td>{aud(s.paperBalanceAUD, 2)}</td><td>{s.claimedPct === null ? '—' : `${s.claimedPct.toFixed(1)}%`} vs {s.realisedPct === null ? '—' : `${s.realisedPct.toFixed(1)}%`}</td></tr>)}
      </tbody></table></div> : <p className="note muted">No retired strategies.</p>}
    </section>
    <section className="panel padded"><h2>Shadow A and B cohorts (all closed to new positions)</h2><p className="note">Closed by the owner decision of 21 December 2026; their selection variants continue as Strategy Lab strategies 4 and 5. Positions, grades and checkpoints are kept and keep settling.</p>
      <div className="table-scroll"><table><thead><tr><th>Cohort</th><th>Opened</th><th>Status</th><th>Positions</th><th>Won / lost / pending</th><th>Flat result</th><th>Stake ROI</th><th>Paper balance</th></tr></thead><tbody>
        {d.oldShadow.map(c => <tr key={c.cohortId}><td>Shadow {c.strategy} · {c.coreStrategy}{c.variant ? ` · ${c.variant}` : ''}<small>{c.cohortId.slice(0, 12)}</small></td><td>{time(c.openedAt)}</td><td>{c.closed ? 'Closed to new positions' : 'Open'}</td><td>{c.positions}</td><td>{c.won} / {c.lost} / {c.pending}</td><td>{units(c.flatUnits)}</td><td>{pct(c.stakeROI)}</td><td>{aud(c.paperBalanceAUD, 2)}</td></tr>)}
      </tbody></table></div></section>
    <section className="panel padded"><h2>Live strategies (paused) and retired strategies</h2><p className="note">Live issuance is paused. Every issued pick and grade is kept; the live rollback trigger is suspended while paused. CSV of issued picks: <a className="inline-link" href="/api/picks">download</a>.</p>
      <div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Picks</th><th>Claimed vs realised</th><th>Flat result</th><th>CLV</th></tr></thead><tbody>
        {d.strategies.map(s => <tr key={s.version}><td>{s.label}</td><td>{s.n}<small>{s.decided} decided</small></td><td>{percent(s.claimed)} vs {percent(s.realised)}</td><td>{units(s.flatUnits)}</td><td>{s.meanCLV === null ? '—' : pct(s.meanCLV)}</td></tr>)}
      </tbody></table></div></section>
    <section className="panel padded"><h2>Earlier models (v16, v15 and before)</h2>
      <div className="table-scroll"><table><thead><tr><th>Model</th><th>Picks</th><th>Claimed vs realised</th><th>Flat result</th></tr></thead><tbody>
        {d.earlierModels.map(s => <tr key={s.model}><td>{s.model}</td><td>{s.n}<small>{s.decided} decided</small></td><td>{percent(s.claimed)} vs {percent(s.realised)}</td><td>{units(s.flatUnits)}</td></tr>)}
      </tbody></table></div><p className="note muted">Every stored record is kept; these are summaries only.</p></section>
  </div>;
}
