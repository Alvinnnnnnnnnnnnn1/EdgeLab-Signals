import{stakeProfitAUD}from'../alternate-policy/stake-policy';
import{closingEvidence}from'../au-intelligence/evidence';
import{marketFamily}from'../strategy/unified';
import{publicModel,modelName,PUBLIC_MODELS}from'./model-identity';
import type{StrategyLineage}from'../strategy/m2';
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
  strategy?:StrategyLineage|null;selectionPolicy:string|null; cohortKey:string; cohortLabel:string;
}
export interface PerformanceRow {
  intelligence?:any;id:string;at:string;date:string;family:string;quote:Quote;forecastId:string|null;
  probability:number|null;conditionalProbability:number|null;origin:Origin;
  result:Outcome['result']|null;value:number|null;profitAUD:number|null;
  /** Flat 1-unit result (primary for evaluation and the rollback trigger). */
  units:number|null;
  /** M2 v2.2.2 suggested stake (analytical record only); null before v2.2.2 or when the fixture cap left no room. */
  stakeAUD:number|null;stakeProfitAUD:number|null;stakeReason:string|null;
  cumulativeProfitAUD:number;cumulativeROI:number|null;
  settlementState:string;settlementReason:string|null;gradeId:string|null;delivery?:DeliveryEvidence;
  /** Last same-book, same-line price observed before tip (au_prices); null when not observed. priceCLV = issued odds / closing odds - 1. */
  closing?:{status:string;odds:number|null;observedAt:string|null;priceCLV:number|null}|null;
}
type Evidence={strategy?:StrategyLineage;forecast?:any;alternatePolicy?:any;recommendationExperiment?:any;quote:Quote;at:string;forecastId?:string;win?:number;push?:number;simulated?:boolean;cohort?:{kind?:string}};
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
  const acquisition=(s as any).acquisition;const cohortLabel=(s.strategy?s.strategy.name+' · '+s.strategy.strategyVersion+' · '+s.strategy.cohortId+' · ':'')+(acquisition?'Acquisition '+acquisition.version+' · '+acquisition.cohortId.slice(0,12)+' · ':'')+timing+(experimentId?` · experiment ${experimentId.slice(0,12)}`:' · no experiment ID')+(selectionPolicy?` · ${selectionPolicy}`:'');
  return{version:selected,forecastVersion,projectionVersion,basis,model:typeof f.model==='string'?f.model:null,
    strategy:s.strategy??null,artifactHash:typeof f.artifactHash==='string'?f.artifactHash:null,experimentId,selectionPolicy,
    cohortKey:hash([timing,experimentId,selectionPolicy,...(acquisition?[acquisition.cohortId]:[]),...(s.strategy?[s.strategy.cohortId]:[])]),cohortLabel};
}

const table=(s:Store,name:string)=>!!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'AND name=?").get(name);
const fields=`json_object('suggestedStake',json_extract(body,'$.suggestedStake'),'strategy',json_extract(body,'$.strategy'),'quote',json_extract(body,'$.quote'),'terms',json_extract(body,'$.terms'),
 'win',json_extract(body,'$.win'),'push',json_extract(body,'$.push'),'forecastId',json_extract(body,'$.forecastId'),
 'simulated',json_extract(body,'$.simulated'),'cohort',json_extract(body,'$.cohort'),
 'recommendationExperiment',json_extract(body,'$.recommendationExperiment'),
 'forecast',json_object('at',json_extract(body,'$.forecast.at'),'model',json_extract(body,'$.forecast.model'),
   'modelVersion',json_extract(body,'$.forecast.modelVersion'),'artifactHash',json_extract(body,'$.forecast.artifactHash'),
   'inputHash',json_extract(body,'$.forecast.inputHash'),'policy',json_extract(body,'$.forecast.policy'),
   'inputs',json_object('artifact',json_object('modelVersion',json_extract(body,'$.forecast.inputs.artifact.modelVersion')))),
 'alternatePolicy',CASE WHEN json_type(body,'$.alternatePolicy')='object' THEN json_object(
   'classification',json_extract(body,'$.alternatePolicy.classification'),'intelligence',json_extract(body,'$.alternatePolicy.intelligence'),'policyId',json_extract(body,'$.alternatePolicy.policyId'),
   'history',json_object('hash',json_extract(body,'$.alternatePolicy.history.hash')),
   'metrics',json_object('selectionWin',json_extract(body,'$.alternatePolicy.metrics.selectionWin')),
   'projection',CASE WHEN json_type(body,'$.alternatePolicy.projection')='object' THEN json_object(
     'version',json_extract(body,'$.alternatePolicy.projection.version'),'forecastId',json_extract(body,'$.alternatePolicy.projection.forecastId'),
     'forecastInputHash',json_extract(body,'$.alternatePolicy.projection.forecastInputHash'),
     'historyHash',json_extract(body,'$.alternatePolicy.projection.historyHash')) ELSE NULL END) ELSE NULL END)`;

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
  const deliveries=selectionDeliveries(s),closingPrices=table(s,'au_prices')?s.db.prepare('SELECT * FROM au_prices WHERE event_id=? AND player=? AND market=? AND side=? AND line=? ORDER BY julianday(observed_at) DESC,rowid DESC LIMIT 500'):null;
  const closing=(q:Quote)=>{const m=(q as any).mappingProof;if(!closingPrices||!m?.event?.oddsId||!m?.player?.description||clock(at)<clock(q.event.startsAt))return null;const c=closingEvidence(closingPrices.all(m.event.oddsId,m.player.description,q.marketKey??'player_'+q.prop,q.side,q.line),q);return{status:c.status,odds:c.sameBook?.odds??null,observedAt:c.sameBook?.observed_at??null,priceCLV:c.priceCLV};};
  const rows:PerformanceRow[]=issues.filter(r=>scope==='research'||betLogEligible(r.s,deliveries.get(r.id))).map(({id,family,s:e,terms})=>{
    const g=grades.get(id),q=e.quote;
    if(g){const expected=g.result==='won'?q.decimalOdds-1:g.result==='lost'?-1:0;
      if(!Number.isFinite(g.units)||Math.abs(g.units-expected)>1e-8)accountingWarnings.push(id);
    }
    const readiness=settlementReadiness(s,{id,at:e.at,quote:q,terms},g,at),win=e.win,push=e.push;
    return{id,intelligence:e.alternatePolicy?.intelligence??null,delivery:deliveries.get(id)??{state:'not_queued',messageId:null,error:null},at:e.at,date:localParts(e.at).date,family,quote:q,forecastId:e.forecastId??null,
      probability:typeof win==='number'&&Number.isFinite(win)?win:null,
      conditionalProbability:typeof win==='number'&&typeof push==='number'&&push<1&&win>=0&&win<=1-push?win/(1-push):null,
      origin:originOf(e),result:g?.result??null,value:g?.value??null,profitAUD:g?g.units*5:null,units:g?g.units:null,stakeAUD:typeof (e as any).suggestedStake?.stakeAUD==='number'?(e as any).suggestedStake.stakeAUD:null,stakeProfitAUD:g?stakeProfitAUD((e as any).suggestedStake?.stakeAUD,g.units):null,stakeReason:(e as any).suggestedStake?.reason??null,
      cumulativeProfitAUD:0,cumulativeROI:null,settlementState:readiness.state,settlementReason:readiness.reason,gradeId:g?.id??null,closing:closing(q)};
  });
  return{at,rows,accountingWarnings,duplicateIDs,...({prospective:s.get<any>('prospective:latest')??null}as{prospective?:any}),readOnly:true as const};
}

export function summarize(rows:PerformanceRow[]) {
  const count=(result:Outcome['result'])=>rows.filter(r=>r.result===result).length;
  const settled=rows.filter(r=>r.result!==null),won=count('won'),lost=count('lost'),profitAUD=settled.reduce((n,r)=>n+r.profitAUD!,0);
  const scored=rows.filter(r=>(r.result==='won'||r.result==='lost')&&r.conditionalProbability!==null);
  const mean=(rs:PerformanceRow[],f:(r:PerformanceRow)=>number)=>rs.length?rs.reduce((n,r)=>n+f(r),0)/rs.length:null;
  const clv=rows.flatMap(r=>typeof r.closing?.priceCLV==='number'?[r.closing.priceCLV]:[]);
  return{clvN:clv.length,meanCLV:clv.length?clv.reduce((a,b)=>a+b,0)/clv.length:null,positiveCLVRate:clv.length?clv.filter(x=>x>0).length/clv.length:null,total:rows.length,won,lost,push:count('push'),void:count('void'),pending:rows.length-settled.length,settled:settled.length,
    profitAUD,turnoverAUD:settled.length*5,roi:settled.length?profitAUD/(settled.length*5):null,hitRate:won+lost?won/(won+lost):null,
    averageOdds:mean(rows,r=>r.quote.decimalOdds),logLoss:mean(scored,r=>{const p=Math.max(1e-9,Math.min(1-1e-9,r.conditionalProbability!));return-(r.result==='won'?Math.log(p):Math.log(1-p));}),calibrationN:scored.length,predicted:mean(scored,r=>r.conditionalProbability!),calibrationObserved:mean(scored,r=>Number(r.result==='won')),brier:mean(scored,r=>(r.conditionalProbability!-Number(r.result==='won'))**2),
    calibration:Array.from({length:10},(_,i)=>{const g=scored.filter(r=>r.conditionalProbability!>=i/10&&(i===9?r.conditionalProbability!<=1:r.conditionalProbability!<(i+1)/10));
      return{from:i/10,to:(i+1)/10,n:g.length,predicted:mean(g,r=>r.conditionalProbability!),observed:mean(g,r=>Number(r.result==='won'))};})};
}
/** Odds bands of owner item 1g. */
export const ODDS_BANDS=[{key:'1.75-1.9',min:1.75,max:1.9},{key:'1.9-2.1',min:1.9,max:2.1000001},{key:'>2.1',min:2.1000001,max:Infinity}]as const;
/** n, claimed vs realised, flat units, stake ROI and CLV for one group of issued picks. */
export function groupResult(rows:readonly PerformanceRow[]){
  const decided=rows.filter(r=>r.result==='won'||r.result==='lost'),graded=rows.filter(r=>typeof r.units==='number'),staked=graded.filter(r=>typeof r.stakeAUD==='number'),clv=rows.flatMap(r=>typeof r.closing?.priceCLV==='number'?[r.closing.priceCLV]:[]),claimed=decided.filter(r=>r.conditionalProbability!==null);
  const turnover=staked.reduce((n,r)=>n+r.stakeAUD!,0);
  return{n:rows.length,decided:decided.length,pending:rows.length-graded.length,claimed:claimed.length?claimed.reduce((n,r)=>n+r.conditionalProbability!,0)/claimed.length:null,realised:decided.length?decided.filter(r=>r.result==='won').length/decided.length:null,flatUnits:graded.reduce((n,r)=>n+r.units!,0),flatROI:graded.length?graded.reduce((n,r)=>n+r.units!,0)/graded.length:null,stakeTurnoverAUD:turnover,stakeProfitAUD:staked.reduce((n,r)=>n+(r.stakeProfitAUD??0),0),stakeROI:turnover?staked.reduce((n,r)=>n+(r.stakeProfitAUD??0),0)/turnover:null,clvN:clv.length,meanCLV:clv.length?clv.reduce((a,b)=>a+b,0)/clv.length:null};
}
/** Breakdowns by side, bookmaker, odds band and prop (owner item 1g). */
export function breakdowns(rows:readonly PerformanceRow[]){
  const by=(key:(r:PerformanceRow)=>string,order?:readonly string[])=>{const keys=order??[...new Set(rows.map(key))].sort();return keys.map(k=>({key:k,...groupResult(rows.filter(r=>key(r)===k))})).filter(g=>g.n||order);};
  return{side:by(r=>r.quote.side,['over','under']),bookmaker:by(r=>r.quote.bookmaker),oddsBand:ODDS_BANDS.map(b=>({key:b.key,...groupResult(rows.filter(r=>r.quote.decimalOdds>=b.min&&r.quote.decimalOdds<b.max))})),prop:by(r=>r.quote.prop,['points','rebounds','assists','threes'])};
}
export type DashboardQuery=Record<string,string|string[]|undefined>;
export const parameter=(v:string|string[]|undefined)=>typeof v==='string'?v:'';
export function performanceView(data:Omit<ReturnType<typeof readPerformance>,'prospective'>&{prospective?:any;strategyComparison?:ReturnType<typeof strategyComparison>},query:DashboardQuery={}) {
  const family=parameter(query.family)||'all',strategy=parameter(query.strategy)||'all',selected=parameter(query.version)||'all',cohort=parameter(query.cohort)||'all';
  const from=/^\d{4}-\d{2}-\d{2}$/.test(parameter(query.from))?parameter(query.from):'',to=/^\d{4}-\d{2}-\d{2}$/.test(parameter(query.to))?parameter(query.to):'';
  const search=parameter(query.search).trim().toLowerCase(),odds=parameter(query.odds),sort=parameter(query.sort);const result=parameter(query.result),key=(r:PerformanceRow)=>publicModel(r.origin)===null?'unknown':`version:${publicModel(r.origin)}`;
  const versions=[{key:'all',label:'All',count:data.rows.length},...[...new Set([...PUBLIC_MODELS.map(v=>v.id),...data.rows.flatMap(r=>publicModel(r.origin)?[publicModel(r.origin)!]:[])])].sort().map(v=>({key:`version:${v}`,label:modelName(v),count:data.rows.filter(r=>publicModel(r.origin)===v).length})),{key:'unknown',label:'Legacy / Unknown',count:data.rows.filter(r=>r.origin.version===null).length}];
  const cohorts=[...new Set(data.rows.map(r=>r.origin.cohortKey))].map(k=>({key:k,label:data.rows.find(r=>r.origin.cohortKey===k)!.origin.cohortLabel,count:data.rows.filter(r=>r.origin.cohortKey===k).length}));
  let cumulative=0,settled=0;
  const rows=data.rows.filter(r=>(family==='all'||marketFamily(r.quote)===family)&&(strategy==='all'||(strategy==='M2'?r.origin.strategy?.name==='M2':strategy.startsWith('M2/')?r.origin.strategy?.strategyVersion===strategy:r.origin.strategy?.name!=='M2'))&&(selected==='all'||key(r)===selected)&&(cohort==='all'||r.origin.cohortKey===cohort)&&(!from||r.date>=from)&&(!to||r.date<=to)&&(!result||(r.result??'pending')===result)&&(!search||[r.quote.player,r.quote.event.home,r.quote.event.away,r.id].join(' ').toLowerCase().includes(search))&&(!odds||(odds==='1.75-2'?r.quote.decimalOdds>=1.75&&r.quote.decimalOdds<2:odds==='2+'?r.quote.decimalOdds>=2:r.quote.decimalOdds<1.75))).map(r=>{
    if(r.result!==null){cumulative+=r.profitAUD!;settled++;}return{...r,cumulativeProfitAUD:cumulative,cumulativeROI:settled?cumulative/(settled*5):null};
  });
  const seen=new Set<string>(),first=rows.filter(r=>{if(seen.has(r.family))return false;seen.add(r.family);return true;});
  const versionSummary=versions.filter(v=>v.key!=='all').map(v=>({...v,...summarize(data.rows.filter(r=>key(r)===v.key))}));
  return{...data,strategyComparison:data.strategyComparison??[],rows,versions,cohorts,versionSummary,selected,strategy,cohort,from,to,result,search,odds,sort,family,summary:summarize(rows),firstFamilies:summarize(first),duplicateFamilies:rows.length-first.length,
    selectedLabel:versions.find(v=>v.key===selected)?.label??'Unavailable model version',
    byOdds:[{label:'Below 1.75 · historical',min:1,max:1.75},{label:'1.75–1.99',min:1.75,max:2},{label:'2.00+',min:2,max:Infinity}].map(b=>({label:b.label,...summarize(rows.filter(r=>r.quote.decimalOdds>=b.min&&r.quote.decimalOdds<b.max))})),
    byMarketFamily:['STANDARD_OVER','STANDARD_UNDER','ALTERNATE_OVER','ALTERNATE_UNDER','PRA_OVER','PRA_UNDER'].map(family=>({family,...summarize(rows.filter(r=>marketFamily(r.quote)===family))})),
    byProp:['points','rebounds','assists','threes'].map(prop=>({prop,...summarize(rows.filter(r=>r.quote.prop===prop))})),
    byCohort:cohorts.map(c=>({...c,...summarize(rows.filter(r=>r.origin.cohortKey===c.key))})).filter(c=>c.total),
    trend:[...new Set(rows.map(r=>r.date))].sort().map(date=>({date,...summarize(rows.filter(r=>r.date===date))})),
    comparison:versionSummary.flatMap(v=>cohorts.map(c=>({version:v.label,cohort:c.label,...summarize(rows.filter(r=>key(r)===v.key&&r.origin.cohortKey===c.key))}))).filter(g=>g.total)};
}
export function performanceSnapshot(query:DashboardQuery={},scope:HistoryScope='delivered') {
  const c=loadConfig(),path=process.env.EDGELAB_DB??c.database,s=existsSync(path)?new Store(path,true):new Store(':memory:');
  try{s.db.exec('BEGIN');const data=readPerformance(s,undefined,scope);return performanceView({...data,strategyComparison:strategyComparison(s,scope==='research'?data:readPerformance(s,undefined,'research'),scope==='delivered'?data:readPerformance(s))},query);}finally{if(s.db.isTransaction)s.db.exec('ROLLBACK');s.close();}
}

/** Recorded issued and delivered populations stay distinct. No model replay,
 * outcome rewriting, probability adjustment, or pre-M2 relabelling occurs. */
export function strategyComparison(s:Store,all:ReturnType<typeof readPerformance>,delivered:ReturnType<typeof readPerformance>){
 const at=new Date().toISOString(),jobs=table(s,'recurring_market_jobs')?s.db.prepare("SELECT event_id,state,due_at,deadline,json_extract(body,'$.selection.strategyVersion')evaluatedStrategyVersion,json_extract(body,'$.strategyVersion')registeredStrategyVersion,json_extract(body,'$.strategyName')strategy,json_extract(body,'$.researchOnly')research,json_extract(body,'$.lastPrice.hash')receipt,json_extract(body,'$.selection.dataHeld')held,json_extract(body,'$.selection.coverage.modelEvaluatedOpportunities')evaluated,json_extract(body,'$.selection.coverage.fullyEvaluatedOpportunities')fully FROM recurring_market_jobs WHERE state!='superseded'").all():[];
 return(['M1','M2/2.0.0','M2/2.0.1','M2/2.1.0','M2/2.2.0','M2/2.2.1','M2/2.2.2']as const).map(name=>{const matches=(r:PerformanceRow)=>name==='M1'?r.origin.strategy?.name!=='M2':r.origin.strategy?.strategyVersion===name,issued=all.rows.filter(matches),rows=delivered.rows.filter(matches),windows=jobs.filter(j=>!j.research&&(name==='M1'?j.strategy!=='M2':j.strategy==='M2'&&(j.evaluatedStrategyVersion??(j.receipt?j.registeredStrategyVersion:s.get<any>('strategy:fixture:'+j.event_id)?.strategyVersion??j.registeredStrategyVersion))===name)),due=windows.filter(j=>Date.parse(String(j.due_at))<=Date.parse(at)),observed=windows.filter(j=>!!j.receipt),sum=(k:string)=>!observed.length||observed.some(j=>typeof j[k]!=='number')?null:observed.reduce((n,j)=>n+Number(j[k]),0),complete=due.filter(j=>j.state==='complete'&&j.receipt).length;return{name,label:name==='M1'?'M1 Historical':'EdgeLab '+name.replace('/',' v'),issued:issued.length,delivered:rows.length,...summarize(rows),registeredWindows:windows.length,dueWindows:due.length,genuineCompletedWindows:complete,acquisitionCompletionRate:due.length?complete/due.length:null,dataHolds:sum('held'),numericallyEvaluated:sum('evaluated'),fullyEvaluated:sum('fully'),scope:name!=='M1'?'Explicit immutable '+name+' strategy metadata only; acquisition registration preserved independently':'Earlier records retain original model/policy provenance; missing historical strategy names remain unassigned'};});
}
