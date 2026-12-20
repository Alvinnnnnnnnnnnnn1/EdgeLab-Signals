import Link from 'next/link';
import type {performanceView,DashboardQuery} from '../dashboard/performance';
import {parameter} from '../dashboard/performance';
import {percent,time,Metric,Empty} from './ui';

export type View=ReturnType<typeof performanceView>;
export const money=(v:number|null)=>v===null?'—':`${v<0?'−':''}A$${new Intl.NumberFormat('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Math.abs(v))}`;
export const tone=(v:number|null)=>v===null||v===0?'neutral':v>0?'positive':'negative';
function href(path:string,q:DashboardQuery,change:Record<string,string>={}) {
  const p=new URLSearchParams();for(const k of ['family','strategy','version','cohort','from','to','result','search','odds','sort']){const value=change[k]??parameter(q[k]);if(value&&value!=='all')p.set(k,value);}
  return path+(p.size?'?'+p.toString():'');
}
export function VersionTabs({data:d,path,query}:{data:View;path:string;query:DashboardQuery}) {
  return <section className="version-picker" aria-label="Performance model filters">
    <div className="section-title"><h2>Model version</h2><span>Attributed from each original issued record</span></div>
    <nav className="version-tabs" aria-label="Model versions">{d.versions.map(v=><Link href={href(path,query,{version:v.key})} key={v.key} aria-current={v.key===d.selected?'page':undefined}><span>{v.label}</span><b>{v.count}</b></Link>)}</nav>
    <p className="muted provenance-note">M2 public versions derive from the original issued strategy lineage; the underlying engine is preserved separately. For earlier models, selection-projection versions take precedence only with matching frozen lineage and probability. Otherwise, the recorded forecast version or legacy artifact version is used. Missing or conflicting provenance stays Unknown. Deployment and policy revisions are separate.</p>
  </section>;
}
export function PerformanceCards({data:d}:{data:View}) {
  const s=d.summary;
  return <><div className="metrics performance-metrics" data-view={d.selected} data-strategy={d.strategy}>
    <Metric label="Delivered CORE selections" value={s.total} sub={`${s.push} push · ${s.void} void`}/>
    <Metric label="Won / Lost / Pending" value={`${s.won} / ${s.lost} / ${s.pending}`} sub="Pending results stay outside realised ROI"/>
    <div className={`metric ${tone(s.profitAUD)}`}><span>Hypothetical cumulative P/L</span><strong>{money(s.profitAUD)}</strong><small>A$5 per Telegram-delivered CORE selection</small></div>
    <div className={`metric ${tone(s.roi)}`}><span>Hypothetical ROI</span><strong>{percent(s.roi)}</strong><small>{s.settled} settled · {money(s.turnoverAUD)} hypothetical turnover</small></div>
  </div><div className="summary-strip"><span>Hit rate <strong>{percent(s.hitRate)}</strong> · {s.won+s.lost} decisive outcomes</span><span>Average odds <strong>{s.averageOdds?.toFixed(2)??'—'}</strong> · Settled model estimate <strong>{percent(s.predicted)}</strong></span><span>Closing-line value <strong>{s.meanCLV===null||s.meanCLV===undefined?'Not observed':percent(s.meanCLV)}</strong> · {s.clvN??0} picks with a same-book pre-tip close</span><span>{d.selectedLabel}</span><span>Snapshot {time(d.at)} · refreshes every 30 seconds while visible</span></div></>;
}
export function Filters({data:d,path}:{data:View;path:string}) {
  return <form action={path} method="get" className="filters performance-filters">
    <input type="hidden" name="version" value={d.selected}/><label><span>Selection strategy</span><select name="strategy" defaultValue={d.strategy}><option value="all">All historical strategies</option><option value="M1">M1 Historical</option><option value="M2">All M2 policies</option><option value="M2/2.0.0">M2 v2.0.0 Historical</option><option value="M2/2.0.1">M2 v2.0.1 Historical</option><option value="M2/2.1.0">M2 v2.1.0 Unified</option></select></label>
    <label><span>Market family / direction</span><select name="family" defaultValue={d.family}><option value="all">All recorded markets</option>{['STANDARD_OVER','STANDARD_UNDER','ALTERNATE_OVER','ALTERNATE_UNDER','PRA_OVER','PRA_UNDER'].map(f=><option key={f} value={f}>{f.replaceAll('_',' ')}</option>)}</select></label>
    <label><span>Recorded cohort</span><select name="cohort" defaultValue={d.cohort}><option value="all">All recorded cohorts</option>{d.cohorts.map(c=><option key={c.key} value={c.key}>{c.label} ({c.count})</option>)}</select></label>
    <label><span>From</span><input type="date" name="from" defaultValue={d.from}/></label>
    <label><span>To</span><input type="date" name="to" defaultValue={d.to}/></label>
    <label><span>Result</span><select name="result" defaultValue={d.result}><option value="">All results</option>{['won','lost','pending','push','void'].map(r=><option key={r} value={r}>{r[0].toUpperCase()+r.slice(1)}</option>)}</select></label>
    <label><span>Search</span><input name="search" defaultValue={d.search} placeholder="Player, fixture or ID"/></label><label><span>Odds band</span><select name="odds" defaultValue={d.odds}><option value="">All recorded odds</option><option value="under">Below 1.75 · historical</option><option value="1.75-2">1.75–1.99</option><option value="2+">2.00+</option></select></label><label><span>Sort</span><select name="sort" defaultValue={d.sort}><option value="">Newest</option><option value="oldest">Oldest</option><option value="odds">Highest odds</option></select></label><button type="submit">Apply filters</button><Link href={path} className="reset-link">Reset</Link>
  </form>;
}
export function ScopeNote({data:d}:{data:View}) {
  return <div className="scope-note"><p>Performance scope: <strong>{d.selectedLabel}</strong> · {d.rows.length} Telegram-delivered CORE selections. Date, result and cohort filters apply to every statistic and table in this view.</p>
    <p>{d.byCohort.length>1?'This view combines distinct recorded cohorts; use the cohort filter or the separate comparison below. ':''}Pregame issuance is a timing fact, not proof of independent validation. Undelivered selections are excluded. Full recorded history and delivery rejection reasons remain in the separate research/audit history. <Link href="/research-history">Open research / audit history</Link>.</p>
    {d.accountingWarnings.length>0&&<p role="alert">{d.accountingWarnings.length} persisted grades differ from the original-price arithmetic. Recorded results are preserved; investigate the existing settlement evidence.</p>}
    {!!d.duplicateIDs&&<p>{d.duplicateIDs} repeated issue IDs across ledgers are counted once. Distinct historical family positions remain included.</p>}
  </div>;
}
export function CumulativeChart({data:d}:{data:View}) {
  if(!d.rows.length)return <Empty title="No recorded selections in this view" text="Choose another version or clear the filters. Missing records are not estimated."/>;
  const values=[0,...d.rows.map(r=>r.cumulativeProfitAUD)],lo=Math.min(...values),hi=Math.max(...values),range=hi-lo||1;
  const x=(i:number)=>44+i/(values.length-1)*700,y=(v:number)=>20+(hi-v)/range*160;
  return <section className="panel padded chart-panel"><div className="section-title"><div><h2>Cumulative hypothetical return</h2><p className="muted">A$5 positions · chronological issuance order · latest persisted grades</p></div><strong className={tone(d.summary.profitAUD)}>{money(d.summary.profitAUD)}</strong></div>
    <svg viewBox="0 0 780 215" role="img" aria-label={`Cumulative hypothetical profit for ${d.rows.length} selections: ${money(d.summary.profitAUD)}`}>
      <line x1="44" x2="744" y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".25" strokeDasharray="4 5"/>
      <polyline fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" className={tone(d.summary.profitAUD)} points={values.map((v,i)=>`${x(i)},${y(v)}`).join(' ')}/>
      <text x="44" y="205">First issued</text><text x="744" y="205" textAnchor="end">Latest issued</text><text x="44" y="12">{money(hi)}</text><text x="744" y="190" textAnchor="end">{money(lo)}</text>
    </svg></section>;
}
export function CohortComparison({data:d}:{data:View}) {
  return <section className="panel padded"><div className="section-title"><h2>Version and cohort comparison</h2><span>Separate recorded populations · current filters applied</span></div>
    {d.comparison.length?<div className="table-scroll"><table><thead><tr><th>Prediction version / recorded cohort</th><th>Issued</th><th>Won / Lost / Pending</th><th>Settled</th><th>P/L</th><th>ROI</th><th>Hit rate</th></tr></thead><tbody>{d.comparison.map((g,i)=><tr key={i}><td><strong>{g.version}</strong><small>{g.cohort}</small></td><td>{g.total}</td><td>{g.won} / {g.lost} / {g.pending}</td><td>{g.settled}</td><td className={tone(g.profitAUD)}>{money(g.profitAUD)}</td><td className={tone(g.roi)}>{percent(g.roi)}</td><td>{percent(g.hitRate)}</td></tr>)}</tbody></table></div>:<Empty title="No comparison sample" text="No issued selections match these filters."/>}
    <p className="note muted">Different dates, prices, qualification policies and correlated player/game exposures limit comparisons. These results do not establish a predictive or profitable advantage. Unknown cohorts are never assigned to the current experiment.</p>
  </section>;
}
export function PerformanceLoading(){return <div className="analytics-loading" role="status" aria-live="polite"><p>Loading recorded performance…</p><div className="metrics">{[1,2,3,4].map(i=><div className="metric skeleton" key={i}><span/><strong/><small/></div>)}</div></div>;}

export function StrategyComparison({data:d}:{data:View}){return<section className="panel padded" id="strategy-comparison"><h2>M1 and M2 strategy comparison</h2><p>Issued CORE and confirmed Telegram delivery are separate counts. P/L, ROI and calibration below use delivered recommendations only. Historical records are not rescored under the M2 floor.</p><div className="table-scroll"><table><thead><tr><th>Strategy</th><th>Issued / delivered</th><th>Settled · W / L / pending</th><th>Hypothetical A$5 P/L / ROI</th><th>Mean probability / odds</th><th>Brier / log loss</th><th>Genuine acquisition completion</th><th>DATA HOLD / numerical / full evaluation</th></tr></thead><tbody>{d.strategyComparison.map(r=><tr key={r.name}><td>{r.label}<small>{r.scope}</small></td><td>{r.issued} / {r.delivered}</td><td>{r.settled} · {r.won} / {r.lost} / {r.pending}</td><td>{money(r.profitAUD)} / {percent(r.roi)}</td><td>{percent(r.predicted)} / {r.averageOdds?.toFixed(2)??'Not observed'}</td><td>{r.brier?.toFixed(3)??'Not settled'} / {r.logLoss?.toFixed(3)??'Not settled'}</td><td>{r.genuineCompletedWindows} / {r.dueWindows} due · {percent(r.acquisitionCompletionRate)}</td><td>{r.dataHolds??'Unknown'} / {r.numericallyEvaluated??'Unknown'} / {r.fullyEvaluated??'Unknown'}</td></tr>)}</tbody></table></div><p className="note muted">No M2 profitability claim is available before genuinely settled prospective outcomes. Missing historical evaluation metrics remain unknown. Forecast uncertainty and injury/role restrictions are unchanged.</p></section>;}

export function ProspectiveEvaluation({data:d}:{data:View}){return <section className="panel padded"><h2>Automatic prospective evaluation</h2><p>25, 50, 100 and 200 decisive settlements are recorded automatically per strategy cohort. Issued research accounting includes undelivered issues; the main Bet Log remains delivered-only. No automatic model changes.</p>{d.prospective?.cohorts?.length?<div className="table-scroll"><table><thead><tr><th>Strategy / cohort</th><th>Issued / delivered</th><th>W / L / pending</th><th>A$5 P/L / ROI</th><th>Drawdown</th><th>Brier / log loss</th><th>Fixtures / next checkpoint</th></tr></thead><tbody>{d.prospective.cohorts.map((c:any)=><tr key={c.cohortId}><td>{c.strategyVersion}<small>{c.cohortId.slice(0,12)}</small></td><td>{c.issued} / {c.delivered}</td><td>{c.won} / {c.lost} / {c.pending}</td><td>{money(c.profitAUD)} / {percent(c.roi)}</td><td>{money(c.maximumDrawdownAUD)}</td><td>{c.brier?.toFixed(3)??'Pending'} / {c.logLoss?.toFixed(3)??'Pending'}</td><td>{c.fixtures} / {c.nextMilestone??'All reached'}</td></tr>)}</tbody></table></div>:<p>No cohort evaluation has been recorded yet.</p>}<p className="muted">Games and players create correlated exposure. Milestone selection counts are not independent trials or evidence of profitability.</p></section>;}
