import{UNIFIED_STRATEGY_VERSIONS}from'./policy';
import{hash,ms,type Prop}from'../core/domain';
import{readFileSync}from'node:fs';
import type{Store}from'../core/store';import type{V16Journal}from'../v16/journal';
import{ResearchJournal,researchRecordId}from'../storage/research-journal';
import{alternateHistory,alternateProjection}from'../alternate-policy/policy';
import{currentPlayerEvidence}from'../suggestions/engine';
import{installStrategy}from'./m2';import{candidateReleaseGate,type PairedScore}from'./release-gates';
import{scoreOne}from'../research/scoring';import{thresholds}from'../research/experiment';
import{probabilities}from'../core/models';
import{EVIDENCE_PROTOCOL,EVIDENCE_PROTOCOL_HASH,evidenceCandidates,directionalScores}from'./evidence-model';
import type{ExperimentalForecast}from'../suggestions/forecasts';
import{assertMarketJournalOwner}from'../suggestions/journal-ownership';
const variants=EVIDENCE_PROTOCOL.variants;
/** Prediction/data-construction changes require a fresh protocol; operational
 * grading fixes do not silently mix different statistical implementations. */
export const EVIDENCE_IMPLEMENTATION_HASH=hash(Object.fromEntries(['./evidence-model.ts','../alternate-policy/projection.ts','../alternate-policy/policy.ts','../core/models.ts','../research/distributions.ts'].map(path=>[path,hash(readFileSync(new URL(path,import.meta.url),'utf8'))])));
/** Multiple props/thresholds are observations within ONE player-game. */
export function evidencePlayerGameScores(rows:any[],variant:string):PairedScore[]{
 const groups=new Map<string,any[]>();for(const r of rows){const key=hash([r.eventId,r.playerId]);groups.set(key,[...(groups.get(key)??[]),r]);}
 return[...groups].map(([targetId,xs])=>{if(new Set(xs.map(r=>r.startsAt)).size!==1||new Set(xs.map(r=>r.prop)).size!==xs.length)throw Error('EVIDENCE_AMBIGUOUS_PLAYER_GAME');const mean=(f:(r:any)=>number)=>xs.reduce((n,r)=>n+f(r),0)/xs.length;return{targetId,eventId:xs[0].eventId,startsAt:xs[0].startsAt,issuedAt:xs.map(r=>r.issuedAt).sort().at(-1)!,settledAt:xs.map(r=>r.settledAt).sort().at(-1)!,candidateCRPS:mean(r=>r.variants[variant].crps),controlCRPS:mean(r=>r.control.crps),candidateBrier:mean(r=>r.variants[variant].brier),controlBrier:mean(r=>r.control.brier),candidateLogLoss:mean(r=>r.variants[variant].logLoss),controlLogLoss:mean(r=>r.control.logLoss)};});
}
function append(s:Store,id:string,at:string,kind:string,body:unknown){return Number(s.db.prepare('INSERT OR IGNORE INTO strategy_events VALUES(?,?,?,?)').run(id,at,kind,JSON.stringify(body)).changes);}
function forecast(s:Store,id:unknown):ExperimentalForecast|null{if(!id)return null;const row=s.db.prepare('SELECT body FROM injury_paper_forecasts WHERE id=?').get(String(id));return row?JSON.parse(String(row.body)):null;}
/** Called ONLY in the existing fenced cached-only worker. One new target and
 * four compact grading headers per task; no provider, Telegram or CORE writes.
 * PMFs live in the existing seven-day/256MiB research sink, not the source DB. */
export function runEvidenceResearch(s:Store,j:V16Journal,detail:ResearchJournal,at:string,budgetMs=200,validate=currentPlayerEvidence){
 if(!(budgetMs>=1&&budgetMs<=500))throw Error('BOUNDED_EVIDENCE_RESEARCH_REQUIRED');
 const active=s.get<any>('strategy:active'),study=j.get<any>('paperStudy');if(!UNIFIED_STRATEGY_VERSIONS.includes(active?.strategyVersion)||!study||study.strategyCohortId!==active.cohortId||study.experimentId!==s.get<any>('recommendation:experiment')?.id)return null;
 assertMarketJournalOwner();
 installStrategy(s);const started=performance.now(),protocolId=hash([active.cohortId,EVIDENCE_PROTOCOL_HASH,EVIDENCE_IMPLEMENTATION_HASH]),prior=s.db.prepare('SELECT at FROM strategy_events WHERE id=?').get(protocolId),key='model:evidence-cursor:'+protocolId;
 if(!prior){append(s,protocolId,at,'EVIDENCE_PROTOCOL',{id:protocolId,at,cohortId:active.cohortId,protocol:EVIDENCE_PROTOCOL,protocolHash:EVIDENCE_PROTOCOL_HASH,implementationHash:EVIDENCE_IMPLEMENTATION_HASH,prospective:true,independentCalibration:false});s.set(key,Number(j.db.prepare('SELECT coalesce(max(rowid),0)n FROM paper_population').get()!.n));}
 const registeredAt=String(prior?.at??at),cursor=s.get<number>(key)??0;let generated=0,graded=0,expired=0,invalidated=0,skippedPopulationHeaders=0;
 // Skip obsolete headers in bounded batches. One-row catch-up would fall
 // permanently behind a slate after an interruption. Large bodies are read
 // only for a genuinely upcoming fixture; still fit at most ONE new target.
 const pending=j.db.prepare("SELECT rowid,id,at,event_id,player_id,prop FROM paper_population WHERE rowid>?AND status='READY' ORDER BY rowid LIMIT 32").all(cursor);
 for(const row of pending){if(performance.now()-started>=budgetMs||generated>=1)break;s.set(key,Number(row.rowid));const live=s.get<any>('live:fixture:'+String(row.event_id).split(':').at(-1));if(ms(row.at as string)<ms(registeredAt)||live?.status!=='scheduled'||!Number.isFinite(ms(live?.event?.startsAt))||ms(live.event.startsAt)<=ms(at)+120000){skippedPopulationHeaders++;continue;}
  const raw=j.db.prepare("SELECT json_extract(body,'$.cohortId')cohortId,json_extract(body,'$.revised.id')forecastId FROM paper_population WHERE rowid=?").get(row.rowid);if(raw?.cohortId!==study.id)continue;const f=forecast(s,raw?.forecastId);if(!f||ms(at)>=ms(f.event.startsAt)-120000||ms(f.at)>ms(at))continue;
  if(f.event.id!==row.event_id||f.playerId!==row.player_id||f.prop!==row.prop){s.set('model:evidence-hold',{at,reason:'EVIDENCE_POPULATION_FORECAST_IDENTITY',sourcePopulationId:row.id,coreUnaffected:true});continue;}
  const id=hash([protocolId,f.event.id,f.playerId,f.prop]);if(s.db.prepare('SELECT id FROM strategy_events WHERE id=?').get(id))continue;
  try{validate(s,f,at);const control=alternateProjection(s,f).report,result=evidenceCandidates(alternateHistory(s,f),f,control),record={table:'model-evidence',id,at,classification:'EVIDENCE_CANDIDATE_DETAIL',quote:{startsAt:f.event.startsAt},control:control.distribution,variants:result.variants};
   if(Buffer.byteLength(JSON.stringify(record))>64000)throw Error('BOUNDED_EVIDENCE_PAYLOAD_REQUIRED');
   const detailId=researchRecordId(record);detail.append(record);if(!detail.get(detailId))throw Error('RESEARCH_DETAIL_CAP_REACHED');
   const body={id,at,registeredAt,protocolId,implementationHash:EVIDENCE_IMPLEMENTATION_HASH,cohortId:active.cohortId,sourcePopulationId:row.id,forecastId:f.id,forecastInputHash:f.inputHash,event:f.event,startsAt:f.event.startsAt,playerId:f.playerId,teamId:f.teamId,prop:f.prop,detailId,controlHash:hash(control.distribution),variantHashes:Object.fromEntries(variants.map(v=>[v,hash(result.variants[v])])),evidence:result.evidence,weights:result.weights,roleReason:result.roleReason,coreEnabled:false,automaticPromotion:false};generated+=append(s,id,at,'EVIDENCE_FORECAST',body);
  }catch(e){s.set('model:evidence-hold',{at,forecastId:f.id,reason:(e as Error).message,coreUnaffected:true});}
 }
 let gradeCursor=s.get<number>('model:evidence-grade-cursor:'+protocolId)??0;
 const due=s.db.prepare("SELECT rowid,id,body FROM strategy_events WHERE kind='EVIDENCE_FORECAST'AND rowid>? AND json_extract(body,'$.protocolId')=?AND json_extract(body,'$.startsAt')<? ORDER BY rowid LIMIT 4").all(gradeCursor,protocolId,at);
 if(!due.length)gradeCursor=0;
 for(const row of due){if(performance.now()-started>=budgetMs)break;gradeCursor=Number(row.rowid);const c=JSON.parse(String(row.body)),raw=s.db.prepare('SELECT body FROM logs WHERE event_id=?AND player_id=?AND julianday(observed_at)<=julianday(?)ORDER BY julianday(observed_at) DESC,id DESC LIMIT 1').get(c.event.id,c.playerId,at);if(!raw)continue;const g=JSON.parse(String(raw.body));
  if(!g.final||g.participated!==true||!(g.minutes>0)||hash(g.event)!==hash(c.event)||g.teamId!==c.teamId||!Number.isInteger(g.stats[c.prop])||g.stats[c.prop]<0||ms(g.observedAt)<=ms(c.event.startsAt)||ms(g.observedAt)>ms(at)||ms(g.source.retrievedAt)<=ms(c.event.startsAt)||[g.source,...g.supportingSources??[]].some(x=>x.simulated||!s.hasReceipt(x)||ms(x.retrievedAt)>ms(at)))continue;
  const semanticHash=hash([c.event.id,c.playerId,c.prop,g.stats[c.prop],g.minutes]),headKey='model:evidence-final:'+c.id,exclusionKey='model:evidence-excluded:'+c.id,previous=s.get<{semanticHash:string;revisionId:string}>(headKey),id=hash([c.id,semanticHash,previous?.revisionId??null]);
  // Bound distinct meanings, not physical rows: duplicate receipts must not
  // hide a third conflicting observation at the same absolute source clock.
  const peers=s.db.prepare("SELECT json_extract(body,'$.final')f,json_extract(body,'$.participated')p,json_extract(body,'$.minutes')m,json_extract(body,?)v FROM logs WHERE event_id=?AND player_id=?AND julianday(observed_at)=julianday(?)GROUP BY f,p,m,v LIMIT 2").all('$.stats.'+c.prop,c.event.id,c.playerId,g.observedAt);
  if(peers.length>1){const meanings=peers.map(r=>hash([r.f,r.p,r.m,r.v])).sort();invalidated+=append(s,hash([c.id,'AMBIGUOUS_FINAL',ms(g.observedAt),meanings]),at,'EVIDENCE_AMBIGUOUS_FINAL',{targetId:c.id,at,observedAt:g.observedAt,scored:false});if(!s.get(exclusionKey))s.set(exclusionKey,{at,reason:'EVIDENCE_AMBIGUOUS_FINAL_SAME_CLOCK'});if(invalidated)s.set('model:evidence-hold',{at,targetId:c.id,reason:'EVIDENCE_AMBIGUOUS_FINAL_SAME_CLOCK',coreUnaffected:true});continue;}
  if(previous?.semanticHash===semanticHash&&!s.get(exclusionKey))continue;
  const payload=detail.get(c.detailId);if(!payload){expired+=append(s,hash([c.id,'EXPIRED_DETAIL',semanticHash]),at,'EVIDENCE_DETAIL_EXPIRED',{targetId:c.id,at,detailId:c.detailId,semanticHash,scored:false});const exclusionKey='model:evidence-excluded:'+c.id;if(!s.get(exclusionKey))s.set(exclusionKey,{at,reason:'UNSCORABLE_FINAL_OR_CORRECTION_AFTER_DETAIL_EXPIRY'});continue;}
  if(hash(payload.control)!==c.controlHash||variants.some(v=>hash(payload.variants[v])!==c.variantHashes[v]))throw Error('EVIDENCE_PMF_REFERENCE_DRIFT');
  const lines=thresholds.NBA[c.prop as Prop],value=g.stats[c.prop],issued:any[]=[];
  for(const r of s.db.prepare("SELECT body FROM experimental_suggestions WHERE json_extract(body,'$.quote.event.id')=?AND json_extract(body,'$.quote.playerId')=?AND json_extract(body,'$.quote.prop')=?").all(c.event.id,c.playerId,c.prop)){
   const p=JSON.parse(String(r.body));if(p.forecastId!==c.forecastId||p.forecast.inputHash!==c.forecastInputHash||ms(p.at)<ms(c.at)||ms(p.at)>=ms(c.startsAt)-120000||p.quote.source.simulated||!s.hasReceipt(p.quote.source)||ms(p.quote.source.retrievedAt)>ms(p.at))continue;
   const score=(pmf:number[])=>{const q=probabilities(pmf,p.quote.line,p.quote.side),y=value===p.quote.line?null:Number(p.quote.side==='under'?value<p.quote.line:value>p.quote.line),prob=q.push<1?q.win/(1-q.push):null;return{probability:prob,outcome:y,brier:y===null||prob===null?null:(prob-y)**2,logLoss:y===null||prob===null?null:-Math.log(Math.max(1e-9,y?prob:1-prob)),estimatedEV:q.win*p.quote.decimalOdds+q.push-1};};
   issued.push({issueId:p.id,side:p.quote.side,line:p.quote.line,odds:p.quote.decimalOdds,sourceHash:p.quote.source.hash,originalProbability:p.win/(1-p.push),control:score(payload.control),variants:Object.fromEntries(variants.map(v=>[v,score(payload.variants[v])]))});
  }
  const body={id,at,targetId:c.id,protocolId,cohortId:c.cohortId,issuedAt:c.at,registeredAt,eventId:c.event.id,startsAt:c.startsAt,settledAt:g.observedAt,playerId:c.playerId,prop:c.prop,actual:value,actualMinutes:g.minutes,evidence:c.evidence,officialLogHash:hash(g),officialSourceHash:g.source.hash,control:scoreOne(payload.control,value,lines),controlDirections:directionalScores(payload.control,value,lines),variants:Object.fromEntries(variants.map(v=>[v,{...scoreOne(payload.variants[v],value,lines),directions:directionalScores(payload.variants[v],value,lines)}])),issuedComparisons:issued,immutableCorrection:true,coreEnabled:false};
  graded+=s.transaction(()=>{const n=append(s,id,at,'EVIDENCE_GRADE',body);s.set(headKey,{semanticHash,revisionId:id});if(s.get(exclusionKey))s.set(exclusionKey,null);return n;});
 }
 s.set('model:evidence-grade-cursor:'+protocolId,gradeCursor);
 if(graded||expired||invalidated){const latest=new Map<string,any>();for(const r of s.db.prepare("SELECT body FROM strategy_events WHERE kind='EVIDENCE_GRADE'ORDER BY rowid DESC LIMIT 2000").all()){const g=JSON.parse(String(r.body));if(g.protocolId===protocolId&&!latest.has(g.targetId)&&!s.get('model:evidence-excluded:'+g.targetId))latest.set(g.targetId,g);}
  for(const variant of variants){const rows=[...latest.values()],scored=evidencePlayerGameScores(rows,variant),gate=candidateReleaseGate(scored,{id:protocolId,registeredAt,trainedThrough:null,prespecified:true,prospective:true},false);
   const directions=Object.fromEntries(['over','under'].map(side=>{const xs=rows.flatMap(g=>g.issuedComparisons.filter((x:any)=>x.side===side&&x.control.brier!==null)),mean=(fn:(x:any)=>number)=>xs.length?xs.reduce((n,x)=>n+fn(x),0)/xs.length:null;return[side,{matchedOriginalIssues:xs.length,controlBrier:mean(x=>x.control.brier),candidateBrier:mean(x=>x.variants[variant].brier),controlLogLoss:mean(x=>x.control.logLoss),candidateLogLoss:mean(x=>x.variants[variant].logLoss),unmatchedIssuesNotSubstituted:true}];}));
   const directionalBlocks:string[]=[];for(const side of['over','under']){const x=directions[side];if(!x.matchedOriginalIssues)directionalBlocks.push(side.toUpperCase()+'_ISSUED_PRICE_VALIDATION_REQUIRED');else if(x.candidateBrier!>x.controlBrier!||x.candidateLogLoss!>x.controlLogLoss!)directionalBlocks.push(side.toUpperCase()+'_ISSUED_PROBABILITY_REGRESSION');}
   s.set('model:evidence-release-gate:'+variant,{at,variant,...gate,pass:gate.pass&&!directionalBlocks.length,blocks:[...gate.blocks,...directionalBlocks],directions,scoredPlayerGameProps:rows.length,scoredUniquePlayerGames:scored.length,scoreWindowLimit:2000,independentCalibration:false,selectionROIValidated:false,productionModelUnchanged:true,requires:'Native release gate, new independent calibration, preserved OVER issued-price performance and separate CORE selection/ROI validation; props/thresholds cannot inflate player-game counts; diagnostic forecasts never issue or automatically promote'});
  }
 }
 const result={at,protocolId,implementationHash:EVIDENCE_IMPLEMENTATION_HASH,registeredAt,generated,graded,expired,invalidated,skippedPopulationHeaders,elapsedMs:performance.now()-started,coreEnabled:false,automaticPromotion:false,detailRetentionDays:7,detailCapMiB:256,networkRequests:0,messages:0};s.set('model:evidence-progress',result);return result;
}
