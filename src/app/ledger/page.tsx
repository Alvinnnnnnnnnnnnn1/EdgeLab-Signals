import{modelName,publicModel}from'../../dashboard/model-identity';
import {BOOK_NAMES,type Bookmaker} from '../../multi-bookmaker/contracts';
import {performanceSnapshot as betLogSnapshot,type DashboardQuery} from '../../dashboard/performance';
import {operationsSnapshot} from '../../dashboard/operations';
import {Heading,Empty,percent,time} from '../ui';
import {VersionTabs,PerformanceCards,Filters,ScopeNote,CumulativeChart,CohortComparison,money,tone} from '../performance-view';
import {OperationsPanel} from '../operations-panel';
export const dynamic='force-dynamic';export const runtime='nodejs';
export default async function BetLog({searchParams}:{searchParams:Promise<DashboardQuery>}){
  const query=await searchParams,d=betLogSnapshot(query),rows=[...d.rows].sort((a,b)=>(query.sort==='oldest'?Date.parse(a.at)-Date.parse(b.at):query.sort==='odds'?b.quote.decimalOdds-a.quote.decimalOdds:Date.parse(b.at)-Date.parse(a.at))||b.at.localeCompare(a.at)||b.id.localeCompare(a.id));
  return <div className="analytics"><Heading eyebrow="EDGELAB SIGNALS" title="CORE Log" description="Only CORE selections confirmed accepted by Telegram with a message ID. No wager confirmation required." tag="Delivered CORE records"/>
    <p className="note"><a href="/research-history">Research / audit history — all recorded selections and delivery reasons</a></p><VersionTabs data={d} path="/ledger" query={query}/><PerformanceCards data={d}/><ScopeNote data={d}/>
    <CumulativeChart data={d}/><section className="panel"><div className="opportunity-toolbar"><Filters data={d} path="/ledger"/><a className="text-link" href={'/api/ledger?'+new URLSearchParams(Object.fromEntries(Object.entries(query).filter((x):x is [string,string]=>typeof x[1]==='string'))).toString()}>Export delivered CORE CSV</a></div>
      {rows.length?<div className="table-scroll"><table className="history-table"><thead><tr><th>Date / reference</th><th>Player / fixture</th><th>Market / line</th><th>Recorded odds</th><th>Model probability</th><th>Model version</th><th>Result</th><th>Hypothetical P/L</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}>
        <td>{time(r.at)}<small><code title={r.id}>{r.id.slice(0,12)}</code></small></td><td><strong>{r.quote.player}</strong><small>{r.quote.event.away} at {r.quote.event.home}</small></td>
        <td>{r.quote.side.toUpperCase()} {r.quote.line}<small>{r.quote.prop}</small></td><td>{r.quote.decimalOdds.toFixed(2)}<small>{BOOK_NAMES[r.quote.bookmaker as Bookmaker]??r.quote.bookmaker}</small></td>
        <td>{percent(r.probability)}<small>if playing</small></td><td><span title={r.origin.basis}>{modelName(publicModel(r.origin))}</span><small>{modelName(r.origin.forecastVersion)}</small><details><summary>Provenance</summary><p>{r.origin.basis}</p><p>Statistical engine: {r.origin.version??'Unknown'}</p><p>Strategy: {r.origin.strategy?.strategyVersion??'Historical M1 / unknown'}</p><p>Input forecast: {r.origin.forecastVersion??'Unknown'}</p><p>{r.origin.cohortLabel}</p><p>Artifact: <code>{r.origin.artifactHash??'Unknown'}</code></p><p>Original source: <code>{r.quote.source.hash}</code></p></details></td>
        <td title={r.settlementReason??undefined}><span className={`result-badge ${r.result==='won'?'positive':r.result==='lost'?'negative':'neutral'}`}>{r.result?r.result[0].toUpperCase()+r.result.slice(1):r.settlementState==='pending_final_evidence'?'Pending final evidence':r.settlementState==='pending_processing'?'Pending processing':'Disputed'}</span>{r.value!==null&&<small>Actual statistic: {r.value}</small>}</td>
        <td className={tone(r.profitAUD)}>{money(r.profitAUD)}</td>
      </tr>)}</tbody></table></div>:<Empty title="No suggestions in this view" text="Choose another version or clear the filters. Genuine issued records appear automatically; no result is fabricated."/>}
    </section><CohortComparison data={d}/><OperationsPanel data={operationsSnapshot()} compact/>
    <p className="note muted">All times are Melbourne local time unless marked UTC. Original A$5 analytical positions use their genuine recorded prices and latest persisted grade; pending selections do not enter realised ROI. Pushes and voids retain the existing zero-return treatment and settled-turnover denominator. Historical family duplicates remain visible; issue IDs are counted once. CSV exports the same delivered CORE population. Undelivered records and outcomes remain in research/audit history.</p>
  </div>;
}
