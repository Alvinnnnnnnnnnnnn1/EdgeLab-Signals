import {liveForecastPriorities} from '../opportunities/priority';
import { hash, ms, props, type Prop } from '../core/domain';
import type { Store } from '../core/store';
import { preparedFeatures } from '../research/features';
import { artifactSchema } from '../research/inference';
import { predict, modelSpec } from '../research/models';
import { calibrateCDF } from '../research/calibration';
import { summary,mixPMFs } from '../research/distributions';
import { minutesDistribution,minuteMixture } from '../research-advanced/models';
import { retainedRows,knownAt } from '../model-engineering/data';
import { predictM1,type M1Artifact } from '../model-engineering/m1';
import { assessFreshness } from '../model-engineering/freshness';
import { EngineeringJournal } from '../model-engineering/journal';
import { fixtureProof,rosterProof,upcomingFixtures,SUGGESTION_POLICY,type ExperimentalForecast } from '../suggestions/forecasts';
import { trialContext } from './context';
import { ready } from './journal';
import { TRIAL_VERSION,type TrialProtocol } from './contracts';

export function trialIdle(s:Store,at:string){
  if(s.db.prepare("SELECT name FROM leases WHERE name IN ('live-cycle','reliable-source-task','experimental-cycle','experimental-delivery','multi-slate-research') AND expires_at>? LIMIT 1").get(at))return false;
  if(s.db.prepare("SELECT id FROM quota WHERE provider='odds' AND outcome='reserved' LIMIT 1").get()||s.get('recurring:uncertain-debit')||s.db.prepare("SELECT id FROM experimental_outbox WHERE state IN ('sending','uncertain') LIMIT 1").get())return false;
  return true;
}
/** A physically read-only WAL snapshot cannot mutate source ownership. Source
 * tasks may continue while this bounded cached reader writes its separate,
 * token-fenced journal. Acquisition/delivery protection remains mandatory. */
export function trialWorkReady(s:Store,at:string){
  if(!(s as Store&{physicalReadOnly?:boolean}).physicalReadOnly)return trialIdle(s,at);
  if(s.db.prepare("SELECT name FROM leases WHERE name IN ('experimental-cycle','experimental-delivery','multi-slate-research') AND expires_at>? LIMIT 1").get(at))return false;
  return !s.db.prepare("SELECT id FROM quota WHERE provider='odds' AND outcome='reserved' LIMIT 1").get()&&!s.get('recurring:uncertain-debit')&&!s.db.prepare("SELECT id FROM experimental_outbox WHERE state IN ('sending','uncertain') LIMIT 1").get();
}
/** The statistical implementation stays frozen. Two clocks are explicit:
 * receipts/final availability are filtered at actual generation; target tip is
 * used only to calculate scheduled rest and exclude target-day outcomes. */
export function generationFeatures(rows:ReturnType<typeof retainedRows>,at:string){
  const known=rows.filter(r=>knownAt(r.log)<ms(at)&&ms(r.log.event.startsAt)<ms(at)&&(!r.log.completedAt||ms(r.log.completedAt)<ms(at))&&r.log.final);
  const get=preparedFeatures(known,'as-of');
  // The underlying legacy index excludes its cutoff's whole UTC day. Its
  // availability filter is already applied above, so advance only that index
  // boundary, not the real generation/receipt clock or scheduled rest feature.
  return ((target,prop)=>get(target,prop,new Date(ms(target.event.startsAt)+86400000).toISOString())) as ReturnType<typeof preparedFeatures>;
}
export function scheduledPreparationEvents(s:Store,at:string){return new Set(s.db.prepare("SELECT event_id FROM recurring_market_jobs WHERE state IN('queued','deferred','observed','requesting') AND deadline>? AND due_at<=?").all(at,new Date(ms(at)+30*60000).toISOString()).map(r=>String(r.event_id)));}
export interface TrialCycleResult{state:string;inserted:number;examined?:number;holds?:any[];preparationMs?:number;fairTraversalPending?:boolean;networkRequests:number;}
export class TrialForecaster {
  private priorityTurn=true;private priorityCursor='';private urgentCursors=new Map<string,string>();private urgentFixtureTurn=0;
  private fairSeen=new Set<string>();private fairEpoch='';private fairPending=true;
  private epoch=''; private rows:ReturnType<typeof retainedRows>=[]; private get:ReturnType<typeof preparedFeatures>|null=null;
  private attempted=new Map<string,string>();private cursor='';private urgentTurn=true;private fixtureHolds=new Map<string,string>();
  constructor(private protocol:TrialProtocol,private model:M1Artifact,private hybrid:any,private journal:EngineeringJournal,private clock=()=>new Date().toISOString()){}
  cycle(s:Store,budgetMs=2000,maxRecords=4):TrialCycleResult{
    const began=performance.now(),at=this.clock();if(!trialWorkReady(s,at))return{state:'YIELDED_TO_SOURCE_OR_MARKETS',inserted:0,networkRequests:0};
    if(budgetMs<100||budgetMs>10000||maxRecords<1||maxRecords>8)throw Error('BOUNDED_TRIAL_BATCH_REQUIRED');
    let inserted=0,examined=0;const holds:any[]=[];
    s.db.exec('BEGIN DEFERRED');try{
      const epoch=hash(s.db.prepare('SELECT rowid,id FROM logs ORDER BY rowid DESC LIMIT 1').get());
      if(!this.get||epoch!==this.epoch){this.rows=retainedRows(s,at);this.get=generationFeatures(this.rows,at);this.epoch=epoch;this.attempted.clear();}
      const rowRefs=new Map(this.rows.map(r=>[r.log,r.ref]));
      const models=s.db.prepare('SELECT body FROM research_models ORDER BY at,id').all().map(r=>JSON.parse(String(r.body))),contexts=new Map<string,ReturnType<typeof trialContext>>();
      let fixtures=upcomingFixtures(s,at);const preparing=scheduledPreparationEvents(s,at);
      const imminent=fixtures.filter(f=>preparing.has(f.event.id)||ms(f.event.startsAt)-ms(at)<=120*60000);
      // Focused preparation must never overwrite the whole-slate cursor.
      // Rotate deadline-ordered fixtures; a ready early fixture cannot monopolise catch-up.
      const urgentScope=fixtures.length>1&&!!imminent.length&&this.urgentTurn,urgentId=urgentScope?imminent[this.urgentFixtureTurn++%imminent.length].event.id:'';
      this.urgentTurn=!this.urgentTurn;
      // A fixture-level source failure blocks every target in that fixture.
      // Check once and retain one hold per unchanged evidence fingerprint;
      // repeated idle ticks must not manufacture millions of identical holds.
      fixtures=fixtures.filter(fixture=>{try{fixtureProof(s,fixture.event,fixture.source,this.clock());this.fixtureHolds.delete(fixture.event.id);return true;}catch(e){const reason=(e as Error).message,stamp=hash([fixture.event,fixture.source,reason]),target={eventId:fixture.event.id,scope:'ENTIRE_FIXTURE',sourceHash:fixture.source.hash};holds.push({...target,reason});if(this.fixtureHolds.get(fixture.event.id)!==stamp){this.journal.hold(target,reason);this.fixtureHolds.set(fixture.event.id,stamp);}return false;}});
      const allTargets=fixtures.flatMap(fixture=>s.db.prepare("SELECT value FROM meta WHERE key LIKE 'live:roster:%' AND json_extract(value,'$.teamId') IN (?,?) ORDER BY key").all(fixture.event.homeId,fixture.event.awayId).flatMap(r=>{const player=JSON.parse(String(r.value));return props.map(prop=>({fixture,player,prop,key:hash([fixture.event,player.playerId,prop])}));}));
      const fairEpoch=hash([this.epoch,allTargets.map(t=>t.key)]);if(fairEpoch!==this.fairEpoch){this.fairEpoch=fairEpoch;this.fairSeen.clear();this.fairPending=true;}
      const requests=liveForecastPriorities(s,at),priced=allTargets.filter(t=>requests.has(t.key)),usePriority=this.priorityTurn&&priced.length>0;this.priorityTurn=!this.priorityTurn;const targets=usePriority?priced:urgentScope?allTargets.filter(t=>t.fixture.event.id===urgentId):allTargets,partial=usePriority||urgentScope,activeCursor=usePriority?this.priorityCursor:urgentScope?this.urgentCursors.get(urgentId)??'':this.cursor;
      for(const id of this.urgentCursors.keys())if(!fixtures.some(f=>f.event.id===id))this.urgentCursors.delete(id);
      const finish=(state:'YIELDED'|'COMPLETE')=>{const complete=!partial&&this.fairSeen.size>=allTargets.length;if(complete){this.fairSeen.clear();this.fairPending=false;}return{state:complete?'COMPLETE':state==='COMPLETE'&&partial?'YIELDED':state,inserted,examined,holds,fairTraversalPending:this.fairPending,preparationMs:inferenceStart-began,networkRequests:0};};
      const priorIndex=targets.findIndex(t=>t.key===activeCursor),startIndex=priorIndex<0?0:(priorIndex+1)%targets.length;
      // Preparation cannot consume the entire target-processing allowance.
      const inferenceStart=performance.now(),checkedFixtures=new Set<string>();
      for(let offset=0;offset<targets.length;offset++){
          const {fixture,player,prop,key}=targets[(startIndex+offset)%targets.length],now=this.clock();
          if(performance.now()-inferenceStart>=budgetMs||examined>=maxRecords)return finish('YIELDED');
          if(usePriority)this.priorityCursor=key;else if(urgentScope)this.urgentCursors.set(urgentId,key);else{this.cursor=key;this.fairSeen.add(key);}
          try{
            if(!checkedFixtures.has(fixture.event.id)){fixtureProof(s,fixture.event,fixture.source,now);checkedFixtures.add(fixture.event.id);}
            const contextKey=hash([fixture.event,player.playerId]);let context=contexts.get(contextKey);if(!context){rosterProof(s,player,now);context=trialContext(s,fixture.event,player.playerId,player.teamId,now);contexts.set(contextKey,context);}const stamp=context.hash;
            if(this.attempted.get(key)===stamp)continue;this.attempted.set(key,stamp);this.fairPending=true;if(partial)this.fairSeen.delete(key);
            // Restart catch-up must not recompute unchanged immutable wrappers.
            // Current source semantics (including history) must match exactly.
            if(prop!=='threes'){
              const ready=this.journal.db.prepare("SELECT json_extract(body,'$.forecast.inputs.contextHash') context FROM m1_trial_ready WHERE protocol_id=? AND event_id=? AND player_id=? AND prop=? AND at<=? ORDER BY at DESC,id DESC LIMIT 1").get(this.protocol.id,fixture.event.id,player.playerId,prop,now);
              if(ready?.context===stamp)continue;
            }
            examined++;
            const f=this.get!({event:fixture.event,...player},prop,fixture.event.startsAt);if(!f)throw Error('INSUFFICIENT_KNOWN_COMPLETED_HISTORY');f.cutoff=now;
            // Verify target outcome and all later receipt revisions remain outside.
            const refs=[...new Map([...f.history,...f.leagueHistory,...f.opportunities].map(r=>{const ref=rowRefs.get(r.log);if(!ref||r.log.event.id===fixture.event.id||knownAt(r.log)>=ms(now))throw Error('FUTURE_OR_TARGET_FEATURE');return[ref.id,{...ref,knownAt:new Date(knownAt(r.log)).toISOString()}];})).values()].sort((a,b)=>a.id.localeCompare(b.id));
            const featureHash=hash({protocol:this.protocol.id,features:f.values,refs,context:context.hash});
            if(this.journal.db.prepare('SELECT id FROM engineering_predictions WHERE id=?').get(hash([this.model.id,fixture.event.id,player.playerId,prop,featureHash])))continue;
            const original=models.find(m=>m.prop===prop&&m.artifactHash===this.protocol.originalArtifacts[prop]);if(!original)throw Error('FROZEN_ORIGINAL_MODEL_REQUIRED');
            const a=artifactSchema.parse(original.artifact);if(hash(a)!==original.artifactHash||ms(a.generatedAt)>ms(now))throw Error('ORIGINAL_MODEL_CHANGED_OR_FUTURE');
            const simple=predict(f,a.bestSimple)!,selected=predict(f,a.selected)!,old=calibrateCDF((prop==='assists'||prop==='threes'?simple:selected).pmf,prop==='assists'||prop==='threes'?{method:'raw'}:a.calibration);
            const originalActive=prop==='assists'?mixPMFs([minuteMixture(f,minutesDistribution(f,this.hybrid.parameters.minutes,'quantile'),this.hybrid.parameters.conditionalExcess),predict(f,modelSpec('ewa'))!.pmf],[.25,.75]):old;
            const m1=predictM1(f,this.model)!;const controls=Object.fromEntries(['last5','last10','ewa','season-shrunk','hierarchical-nb'].map(c=>[c,predict(f,modelSpec(c as Parameters<typeof modelSpec>[0]))!.pmf]));
            const priorRow=this.journal.db.prepare('SELECT body FROM engineering_predictions WHERE model_id=? AND event_id=? AND player_id=? AND prop=? ORDER BY registered_at DESC,id DESC LIMIT 1').get(this.model.id,fixture.event.id,player.playerId,prop),prior=priorRow?JSON.parse(String(priorRow.body)):null;
            const oldRow=s.db.prepare('SELECT body FROM experimental_forecasts WHERE event_id=? AND player_id=? AND prop=? ORDER BY at,id LIMIT 1').get(fixture.event.id,player.playerId,prop),frozen=oldRow?JSON.parse(String(oldRow.body)):null;
            const registered=this.journal.register({asOf:now,state:context.state,artifact:this.model,featureHash,featureRefs:refs,featureAvailability:'COMPLETED_FINAL_RECEIPT_AS_OF_GENERATION',prop,distribution:m1.pmf,minutesDistribution:m1.minutesPMF,originalControl:{modelHash:prop==='assists'?this.protocol.hybridArtifactHash:original.artifactHash,distribution:originalActive},frozenProduction:frozen?{id:frozen.id,at:frozen.at,bodyHash:hash(frozen),distribution:frozen.distribution}:null,controls,freshness:assessFreshness(prior?.state??context.state,context.state,prior?.registeredAt??now,now),previousRevisionId:prior?.id??null,market:null},s);
            inserted+=Number(registered.inserted);if(prop==='threes')continue;
            const prediction=registered.record,artifact={modelId:this.model.id,statisticalSourceHash:this.model.sourceHash,protocolId:this.protocol.id,calibration:'raw',trainingCutoff:this.model.trainingCutoff,trainedAt:this.model.trainedAt,routing:TRIAL_VERSION};
            const inputs={fixtureSource:fixture.source,rosterSource:player.source,artifact,featureNames:f.names,features:f.values,inputRefs:[],manifestId:prediction.featureRefs.manifestId,cutoff:now,trialId:this.protocol.id,contextHash:context.hash,featureHash,sourceClocks:{historyReceivedThrough:new Date(Math.max(...f.history.map(r=>knownAt(r.log)))).toISOString(),injurySnapshot:context.injurySnapshot?.at??null,ownAvailability:context.state.injury?.observedAt??null,teammates:context.state.teammates.map(t=>({playerId:t.playerId,status:t.status.value,observedAt:t.status.observedAt})),starter:null},limitations:['Starter and positive participation unknown','No fitted quantitative teammate absence response']};
            const minutesSD=Math.sqrt(m1.minutesPMF.reduce((sum,w,m)=>sum+w*(m-m1.minutesMean)**2,0));
            const forecast:ExperimentalForecast={id:hash([this.protocol.id,prediction.id,'production']),at:prediction.registeredAt,event:fixture.event,playerId:player.playerId,player:player.player,teamId:player.teamId,prop,policy:SUGGESTION_POLICY,model:'M1 partially pooled minutes x production (owner experimental trial)',modelVersion:this.model.algorithm,routingVersion:TRIAL_VERSION,artifactHash:hash(artifact),distribution:m1.pmf,baseline:simple.pmf,challenger:calibrateCDF(selected.pmf,a.calibration),stress:[Math.max(1,m1.minutesMean-minutesSD),Math.min(75,m1.minutesMean+minutesSD)].map(minuteCenter=>predictM1(f,this.model,{minuteCenter})!.pmf),n:f.history.length,currentSeasonGames:f.history.filter(r=>r.log.event.season===fixture.event.season).length,lastGameAt:f.history.at(-1)!.log.event.startsAt,expectedMinutes:m1.minutesMean,minutesSD,teamChanged:f.recentTeamChanged,participationProbability:null,conditionalOnParticipating:true,validated:false,inputs,inputHash:hash(inputs)};
            ready(this.journal,this.protocol,prediction,forecast);
          }catch(e){const reason=(e as Error).message;if(/BUSY|locked|BACKDATED|REGISTRATION_CROSSED/.test(reason)){this.attempted.delete(key);this.fairSeen.delete(key);}holds.push({eventId:fixture.event.id,playerId:player.playerId,prop,reason});this.journal.hold({eventId:fixture.event.id,playerId:player.playerId,prop},reason,reason==='Fresh exact active roster proof required'?{kind:'roster-proof/1',event:fixture.event,player}:undefined);}
      }
      return finish('COMPLETE');
    }finally{s.db.exec('ROLLBACK');}
  }
}
