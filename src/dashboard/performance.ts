import {selectionDeliveries,betLogEligible,type HistoryScope,type DeliveryEvidence} from '../suggestions/delivery-eligibility';
import {existsSync} from 'node:fs';
import {Store,type Outcome} from '../core/store';
import {loadConfig} from '../core/config';
import {hash,type Quote,type Terms} from '../core/domain';
import {localParts} from '../research/schedule';
import {settlementReadiness} from '../suggestions/settlement-readiness';

export interface Origin {
  version:string|null; forecastVersion:string|null; projectionVersion:string|null;
  basis:string; model:string|null; artifactHash:string|null; experimentId:string|null;
  selectionPolicy:string|null; cohortKey:string; cohortLabel:string;
}
export interface PerformanceRow {
  id:string;at:string;date:string;family:string;quote:Quote;forecastId:string|null;
  probability:number|null;conditionalProbability:number|null;origin:Origin;
  settledAt:string|null;result:Outcome['result']|null;value:number|null;profitAUD:number|null;
  cumulativeProfitAUD:number;cumulativeROI:number|null;
  settlementState:string;settlementReason:string|null;gradeId:string|null;delivery?:DeliveryEvidence;
}
type Evidence={forecast?:any;alternatePolicy?:any;recommendationExperiment?:any;quote:Quote;at:string;forecastId?:string;win?:number;push?:number;simulated?:boolean;cohort?:{kind?:string}};
const version=(v:unknown)=>typeof v==='string'&&v.trim()&&!['unknown','legacy','null'].includes(v.trim().toLowerCase())?v.trim():null;
const clock=(v:unknown)=>typeof v==='string'?Date.parse(v):NaN;

/** Attribution is entirely from the issued record. A projection is the actual
 * selection probability model only when its recorded lineage and hit rate match.
 * Deployment commits, policy versions and current configuration are never inputs. */
export function originOf(s:Evidence):Origin {
  const f=s.forecast??{},a=s.alternatePolicy,projection=a?.projection;
  const direct=version(f.modelVersion??f.version),legacy=version(f.inputs?.artifact?.modelVersion);
  const forecastVersion=direct??legacy,projectionVersion=version(projection?.version);
  let selected=forecastVersion,basis=direct?'Frozen forecast modelVersion':legacy?'Frozen legacy artifact modelVersion':'Model version not recorded';
  if(direct&&legacy&&direct!==legacy){selected=null;basis='Conflicting frozen forecast and artifact versions';}
  if(projection){
    const matched=projectionVersion&&typeof s.forecastId==='string'&&projection.forecastId===s.forecastId&&
      typeof f.inputHash==='string'&&projection.forecastInputHash===f.inputHash&&typeof a.history?.hash==='string'&&
      projection.historyHash===a.history.hash&&typeof a.metrics?.selectionWin==='number'&&
      typeof s.win==='number'&&Math.abs(a.metrics.selectionWin-s.win)<1e-10;
    selected=matched?projectionVersion:null;basis=matched?'Recorded selection projection; frozen lineage and probability match':'Selection projection version or lineage is unresolved';
  }
  const experimentId=typeof s.recommendationExperiment?.id==='string'?s.recommendationExperiment.id:null;
  const selectionPolicy=version(a?.policyId)??version(f.policy);
  const test=s.simulated===true||s.quote.source.simulated===true||s.cohort?.kind==='test';
  const retrospective=s.cohort?.kind==='retrospective'||s.cohort?.kind==='retrospective-only';
  const pregame=!test&&!retrospective&&s.quote.source.simulated===false&&
    Number.isFinite(clock(f.at))&&clock(f.at)<=clock(s.at)&&clock(s.at)<clock(s.quote.event.startsAt)&&
    clock(s.quote.quotedAt)<=clock(s.at)&&clock(s.quote.retrievedAt)<=clock(s.at);
  const timing=test?'Test / simulated':retrospective?'Retrospective':pregame?'Recorded pregame issues':'Timing / cohort unknown';
  const acquisition=(s as any).acquisition;const cohortLabel=(acquisition?'Acquisition '+acquisition.version+' · '+acquisition.cohortId.slice(0,12)+' · ':'')+timing+(experimentId?` · experiment ${experimentId.slice(0,12)}`:' · no experiment ID')+(selectionPolicy?` · ${selectionPolicy}`:'');
  return{version:selected,forecastVersion,projectionVersion,basis,model:typeof f.model==='string'?f.model:null,
    artifactHash:typeof f.artifactHash==='string'?f.artifactHash:null,experimentId,selectionPolicy,
    cohortKey:hash([timing,experimentId,selectionPolicy,...(acquisition?[acquisition.cohortId]:[])]),cohortLabel};
}

const table=(s:Store,name:string)=>!!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'AND name=?").get(name);
const fields=`json_object('quote',json_extract(body,'$.quote'),'terms',json_extract(body,'$.terms'),
 'win',json_extract(body,'$.win'),'push',json_extract(body,'$.push'),'forecastId',json_extract(body,'$.forecastId'),
 'simulated',json_extract(body,'$.simulated'),'cohort',json_extract(body,'$.cohort'),
 'recommendationExperiment',json_extract(body,'$.recommendationExperiment'),
 'forecast',json_object('at',json_extract(body,'$.forecast.at'),'model',json_extract(body,'$.forecast.model'),
   'modelVersion',json_extract(body,'$.forecast.modelVersion'),'artifactHash',json_extract(body,'$.forecast.artifactHash'),
   'inputHash',json_extract(body,'$.forecast.inputHash'),'policy',json_extract(body,'$.forecast.policy'),
   'inputs',json_object('artifact',json_object('modelVersion',json_extract(body,'$.forecast.inputs.artifact.modelVersion')))),
 'alternatePolicy',CASE WHEN json_type(body,'$.alternatePolicy')='object' THEN json_object(
   'classification',json_extract(body,'$.alternatePolicy.classification'),'policyId',json_extract(body,'$.alternatePolicy.policyId'),
   'history',json_object('hash',json_extract(body,'$.alternatePolicy.history.hash')),
   'metrics',json_object('selectionWin',json_extract(body,'$.alternatePolicy.metrics.selectionWin')),
   'projection',CASE WHEN json_type(body,'$.alternatePolicy.projection')='object' THEN json_object(
     'version',json_extract(body,'$.alternatePolicy.projection.version'),'forecastId',json_extract(body,'$.alternatePolicy.projection.forecastId'),
     'forecastInputHash',json_extract(body,'$.alternatePolicy.projection.forecastInputHash'),
     'historyHash',json_extract(body,'$.alternatePolicy.projection.historyHash')) ELSE NULL END) ELSE NULL END)`;

export {fields as performanceEvidenceSQL};

/** Compact JSON projection avoids loading every frozen training array/PMF into
 * the web process. It does not read research candidates or generate any result. */
export function readPerformance(s:Store,at=new Date().toISOString(),scope:HistoryScope='delivered') {
  const grades=new Map<string,Outcome>();
  if(table(s,'experimental_grades'))for(const r of s.db.prepare('SELECT body FROM experimental_grades ORDER BY at,rowid').all()){
    const g=JSON.parse(String(r.body))as Outcome;grades.set(g.signalId,g);
  }
  for(const g of s.outcomes())grades.set(g.signalId,g);
  const issues:{id:string;family:string;s:Evidence;terms:Terms|null}[]=[];
  if(table(s,'experimental_suggestions'))for(const r of s.db.prepare(`SELECT id,at,family,${fields} AS evidence FROM experimental_suggestions ORDER BY at,id`).all()){
    const e=JSON.parse(String(r.evidence));issues.push({id:String(r.id),family:String(r.family),s:{...e,simulated:e.simulated===1,at:String(r.at)},terms:e.terms});
  }
  const ids=new Set(issues.map(r=>r.id));let duplicateIDs=0;
  for(const r of s.signals().filter(r=>!r.simulated)){
    if(ids.has(r.id)){duplicateIDs++;continue;}ids.add(r.id);
    const f=r.decision.forecast,q=r.decision.quote;
    issues.push({id:r.id,family:hash([q.event.id,q.playerId,q.prop]),terms:r.decision.evidence?.terms??null,
      s:{at:r.issuedAt,quote:q,forecast:f?{...f,modelVersion:f.version}:undefined,
        win:f?f.win/(1-(f.voidProbability??0)):undefined,push:f?f.push/(1-(f.voidProbability??0)):undefined,simulated:false}});
  }
  issues.sort((a,b)=>clock(a.s.at)-clock(b.s.at)||a.id.localeCompare(b.id));
  const accountingWarnings:string[]=[];
  const deliveries=selectionDeliveries(s);
  const rows:PerformanceRow[]=issues.filter(r=>scope==='research'||betLogEligible(r.s,deliveries.get(r.id))).map(({id,family,s:e,terms})=>{
    const g=grades.get(id),q=e.quote;
    if(g){const expected=g.result==='won'?q.decimalOdds-1:g.result==='lost'?-1:0;
      if(!Number.isFinite(g.units)||Math.abs(g.units-expected)>1e-8)accountingWarnings.push(id);
    }
    const readiness=settlementReadiness(s,{id,at:e.at,quote:q,terms},g,at),win=e.win,push=e.push;
    return{id,delivery:deliveries.get(id)??{state:'not_queued',messageId:null,error:null},at:e.at,date:localParts(e.at).date,family,quote:q,forecastId:e.forecastId??null,
      probability:typeof win==='number'&&Number.isFinite(win)?win:null,
      conditionalProbability:typeof win==='number'&&typeof push==='number'&&push<1&&win>=0&&win<=1-push?win/(1-push):null,
      origin:originOf(e),settledAt:g?.at??null,result:g?.result??null,value:g?.value??null,profitAUD:g?g.units*5:null,
      cumulativeProfitAUD:0,cumulativeROI:null,settlementState:readiness.state,settlementReason:readiness.reason,gradeId:g?.id??null};
  });
  return{at,rows,accountingWarnings,duplicateIDs,readOnly:true as const};
}

export function summarize(rows:PerformanceRow[]) {
  const count=(result:Outcome['result'])=>rows.filter(r=>r.result===result).length;
  const settled=rows.filter(r=>r.result!==null),won=count('won'),lost=count('lost'),profitAUD=settled.reduce((n,r)=>n+r.profitAUD!,0);
  const scored=rows.filter(r=>(r.result==='won'||r.result==='lost')&&r.conditionalProbability!==null);
  const mean=(rs:PerformanceRow[],f:(r:PerformanceRow)=>number)=>rs.length?rs.reduce((n,r)=>n+f(r),0)/rs.length:null;
  return{total:rows.length,won,lost,push:count('push'),void:count('void'),pending:rows.length-settled.length,settled:settled.length,
    profitAUD,turnoverAUD:settled.length*5,roi:settled.length?profitAUD/(settled.length*5):null,hitRate:won+lost?won/(won+lost):null,
    calibrationN:scored.length,predicted:mean(scored,r=>r.conditionalProbability!),calibrationObserved:mean(scored,r=>Number(r.result==='won')),brier:mean(scored,r=>(r.conditionalProbability!-Number(r.result==='won'))**2),
    calibration:Array.from({length:10},(_,i)=>{const g=scored.filter(r=>r.conditionalProbability!>=i/10&&(i===9?r.conditionalProbability!<=1:r.conditionalProbability!<(i+1)/10));
      return{from:i/10,to:(i+1)/10,n:g.length,predicted:mean(g,r=>r.conditionalProbability!),observed:mean(g,r=>Number(r.result==='won'))};})};
}
export type DashboardQuery=Record<string,string|string[]|undefined>;
export const parameter=(v:string|string[]|undefined)=>typeof v==='string'?v:'';
export function performanceView(data:ReturnType<typeof readPerformance>,query:DashboardQuery={}) {
  const selected=parameter(query.version)||'all',cohort=parameter(query.cohort)||'all';
  const from=/^\d{4}-\d{2}-\d{2}$/.test(parameter(query.from))?parameter(query.from):'',to=/^\d{4}-\d{2}-\d{2}$/.test(parameter(query.to))?parameter(query.to):'';
  const result=parameter(query.result),key=(r:PerformanceRow)=>r.origin.version===null?'unknown':`version:${r.origin.version}`;
  const versions=[{key:'all',label:'All',count:data.rows.length},...[...new Set(data.rows.flatMap(r=>r.origin.version?[r.origin.version]:[]))].sort().map(v=>({key:`version:${v}`,label:v,count:data.rows.filter(r=>r.origin.version===v).length})),{key:'unknown',label:'Legacy / Unknown',count:data.rows.filter(r=>r.origin.version===null).length}];
  const cohorts=[...new Set(data.rows.map(r=>r.origin.cohortKey))].map(k=>({key:k,label:data.rows.find(r=>r.origin.cohortKey===k)!.origin.cohortLabel,count:data.rows.filter(r=>r.origin.cohortKey===k).length}));
  let cumulative=0,settled=0;
  const rows=data.rows.filter(r=>(selected==='all'||key(r)===selected)&&(cohort==='all'||r.origin.cohortKey===cohort)&&(!from||r.date>=from)&&(!to||r.date<=to)&&(!result||(r.result??'pending')===result)).map(r=>{
    if(r.result!==null){cumulative+=r.profitAUD!;settled++;}return{...r,cumulativeProfitAUD:cumulative,cumulativeROI:settled?cumulative/(settled*5):null};
  });
  const seen=new Set<string>(),first=rows.filter(r=>{if(seen.has(r.family))return false;seen.add(r.family);return true;});
  const versionSummary=versions.filter(v=>v.key!=='all').map(v=>({...v,...summarize(data.rows.filter(r=>key(r)===v.key))}));
  return{...data,rows,versions,cohorts,versionSummary,selected,cohort,from,to,result,summary:summarize(rows),firstFamilies:summarize(first),duplicateFamilies:rows.length-first.length,
    selectedLabel:versions.find(v=>v.key===selected)?.label??'Unavailable model version',
    byProp:['points','rebounds','assists','threes'].map(prop=>({prop,...summarize(rows.filter(r=>r.quote.prop===prop))})),
    byCohort:cohorts.map(c=>({...c,...summarize(rows.filter(r=>r.origin.cohortKey===c.key))})).filter(c=>c.total),
    trend:[...new Set(rows.map(r=>r.date))].sort().map(date=>({date,...summarize(rows.filter(r=>r.date===date))})),
    comparison:versionSummary.flatMap(v=>cohorts.map(c=>({version:v.label,cohort:c.label,...summarize(rows.filter(r=>key(r)===v.key&&r.origin.cohortKey===c.key))}))).filter(g=>g.total)};
}
export function performanceSnapshot(query:DashboardQuery={},scope:HistoryScope='delivered') {
  const c=loadConfig(),path=process.env.EDGELAB_DB??c.database,s=existsSync(path)?new Store(path,true):new Store(':memory:');
  try{s.db.exec('BEGIN');return performanceView(readPerformance(s,undefined,scope),query);}finally{if(s.db.isTransaction)s.db.exec('ROLLBACK');s.close();}
}
