import type {Store} from '../core/store';
import {hash,ms,type Event,type Quote} from '../core/domain';
import {AU_POLICY_HASH,ACQUISITION_VERSION,M2_ACQUISITION_VERSION,M2_POLICY_HASH,M2_STAGES,stageDeadline,isLabCheckpoint,checkpointDue,LEGACY_CHECKPOINT_WINDOW_MINUTES} from '../au-intelligence/policy';

import{M2_STRATEGY,UNIFIED_STRATEGY,knownM2Strategy,MIN_CORE_ODDS,assertCoreEnvironment}from'./policy';
export{M2_STRATEGY,UNIFIED_STRATEGY,MIN_CORE_ODDS}from'./policy';
export type FixtureStrategy={acquisitionAssignmentId?:string;id:string;eventId:string;fixtureHash:string;startsAt:string;strategy:'M1'|'M2';strategyVersion:string;cohortId:string|null;activatedAt:string;assignedAt:string;minimumCoreDecimalOdds:number;acquisitionPolicyVersion:string;qualificationPolicyVersion:string;legacyAcquisition:any;previousId:string|null;reason:string};
export type StrategyLineage={name:'M1'|'M2';strategyVersion:string;predictionEngineVersion:string;inputForecastVersion:string|null;inputForecastId:string;acquisitionPolicyVersion:string;qualificationPolicyVersion:string;activatedAt:string;cohortId:string|null;fixtureAssignmentId:string;originalQuoteAt:string;acquisitionWindow:string|null};
const key=(id:string)=>'strategy:fixture:'+id;
export const activeStrategy=(s:Store)=>s.get<any>('strategy:active');
export const fixtureStrategy=(s:Store,eventId:string)=>s.get<FixtureStrategy>(key(eventId));
function append(s:Store,kind:string,at:string,body:unknown){const id=hash([kind,at,body]);s.db.prepare('INSERT OR IGNORE INTO strategy_events VALUES(?,?,?,?)').run(id,at,kind,JSON.stringify(body));return id;}
export function installStrategy(s:Store){s.db.exec(`CREATE TABLE IF NOT EXISTS strategy_events(id TEXT PRIMARY KEY,at TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS strategy_fixture_assignments(id TEXT PRIMARY KEY,event_id TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL);CREATE INDEX IF NOT EXISTS strategy_fixture_event ON strategy_fixture_assignments(event_id,at);`);for(const t of['strategy_events','strategy_fixture_assignments'])for(const op of['UPDATE','DELETE'])s.db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${t}_${op} BEFORE ${op} ON ${t} BEGIN SELECT RAISE(ABORT,'Strategy evidence is immutable');END;`);}
/** New selection authority/cohort; the probability artifact and original paper
 * experiment remain independent. Called only inside reviewed V16 activation. */
export function activateM2(s:Store,at:string,grant:any,baseQualificationHash:string){
 if(grant.acquisition?.version!==M2_ACQUISITION_VERSION)return null;assertCoreEnvironment();
 const contract=knownM2Strategy(grant.strategy);if(!contract||grant.acquisition.policyHash!==M2_POLICY_HASH||hash(grant.strategy)!==hash(contract))throw Error('M2_EXACT_OWNER_SCOPE_REQUIRED');
 const marker=s.get<any>('production:m1-trial');if(!marker?.enabled||typeof marker.protocol?.modelId!=='string')throw Error('M2_NATIVE_M1_ENGINE_REQUIRED');const previous=activeStrategy(s);if(previous?.grantId===grant.id&&previous.strategyVersion===contract.version)return previous;
 installStrategy(s);const body={...contract,strategyVersion:contract.version,activatedAt:at,grantId:grant.id,baseQualificationHash,qualificationPolicyHash:hash([baseQualificationHash,contract.minimumCoreDecimalOdds,...(grant.selectionPolicyHash?[grant.selectionPolicyHash]:[])]),legacyAcquisition:s.get('acquisition:active')??null,previousStrategy:previous?.name??'M1',previousPolicyVersion:previous?.strategyVersion??null,previousCohortId:previous?.cohortId??null,bookmakers:grant.bookmakers??[],forecastArtifactId:s.get<any>('production:m1-trial')?.protocol?.modelId??null},cohortId=hash(['M2-prospective-cohort/1',body]),record={...body,cohortId};append(s,'M2_ACTIVATED',at,record);s.set('strategy:active',record);return record;
}
/** A fixture with an old due/started/quoted window drains as M1. Merely future
 * registrations can migrate. Rescheduling appends an assignment and retires only
 * unclaimed jobs; completed and in-flight evidence is never changed. */
export function assignFixtureStrategy(s:Store,event:Event,at:string){
 const active=activeStrategy(s);if(active?.name!=='M2')return null;
 const old=fixtureStrategy(s,event.id);if(old?.fixtureHash===hash(event)&&(old.strategy!=='M2'||old.strategyVersion===active.strategyVersion&&old.cohortId===active.cohortId))return old;const policyOnly=old?.strategy==='M2'&&old.fixtureHash===hash(event);
 const jobs=s.db.prepare('SELECT *FROM recurring_market_jobs WHERE event_id=?').all(event.id);
 const legacyIssued=!!s.db.prepare("SELECT id FROM experimental_suggestions WHERE json_extract(body,'$.quote.event.id')=? LIMIT 1").get(event.id);const activeLegacy=legacyIssued||jobs.some(j=>{const b=JSON.parse(String(j.body));return b.strategyName!=='M2'&&j.state!=='superseded'&&(j.state==='requesting'||j.state==='observed'||!!b.lastPrice||ms(String(j.due_at))<=ms(active.activatedAt));});
 const strategy=old?.strategy??(activeLegacy?'M1':'M2'),body={eventId:event.id,fixtureHash:hash(event),startsAt:event.startsAt,strategy,strategyVersion:strategy==='M2'?active.strategyVersion:'alternate-paper-odds-aware/6',cohortId:strategy==='M2'?active.cohortId:active.legacyAcquisition?.id??null,activatedAt:strategy==='M2'?active.activatedAt:active.legacyAcquisition?.cutoverAt??active.activatedAt,assignedAt:at,minimumCoreDecimalOdds:strategy==='M2'?MIN_CORE_ODDS:1.25,acquisitionPolicyVersion:strategy==='M2'?M2_ACQUISITION_VERSION:ACQUISITION_VERSION,qualificationPolicyVersion:strategy==='M2'?active.qualificationPolicyVersion:'alternate-paper-odds-aware/6',legacyAcquisition:active.legacyAcquisition,previousId:old?.id??null,...(policyOnly?{acquisitionAssignmentId:old.acquisitionAssignmentId??old.id}:{}),reason:policyOnly?'M2_PRICE_POLICY_REVISION_PRESERVE_ACQUISITION':old?'AUTHORITATIVE_FIXTURE_RESCHEDULE':activeLegacy?'DRAIN_EXISTING_M1_FIXTURE':'FUTURE_FIXTURE_M2'};
 const record={...body,id:hash(['fixture-strategy/1',body])}as FixtureStrategy;
 const run=()=>{s.db.prepare('INSERT OR IGNORE INTO strategy_fixture_assignments VALUES(?,?,?,?)').run(record.id,event.id,at,JSON.stringify(record));s.set(key(event.id),record);if(strategy==='M2')for(const j of jobs){if(!['queued','deferred'].includes(String(j.state)))continue;const b=JSON.parse(String(j.body));if(b.lastPrice)continue;if(b.fixtureStrategyId===(record.acquisitionAssignmentId??record.id))continue;append(s,'SUPERSEDE_UNCLAIMED_WINDOW',at,{jobId:j.id,eventId:event.id,previousState:j.state,previousError:j.error,assignmentId:record.id,reason:old?'M2_FIXTURE_RESCHEDULED':'M2_FUTURE_POLICY_SUPERSESSION'});s.db.prepare("UPDATE recurring_market_jobs SET state='superseded',error=?WHERE id=?AND state IN('queued','deferred')").run(old?'M2_FIXTURE_RESCHEDULED':'M2_FUTURE_POLICY_SUPERSESSION',j.id);}};
 if(s.db.isTransaction)run();else s.transaction(run);return record;
}
export function selectionMinimum(s:Store,event:Event,fallback:number){
 if(activeStrategy(s)?.name!=='M2'||event.league!=='NBA')return fallback;
 assertCurrentM2(s);const a=fixtureStrategy(s,event.id);if(!a||a.fixtureHash!==hash(event)||a.strategy!=='M2'||a.strategyVersion!==activeStrategy(s)?.strategyVersion||a.minimumCoreDecimalOdds!==MIN_CORE_ODDS)throw Error('M2_FIXTURE_STRATEGY_UNASSIGNED_OR_CHANGED');return MIN_CORE_ODDS;
}
export function assertStrategyStage(s:Store,event:Event,job:{stage:string;due_at:string;deadline:string;body?:string},at:string){
 if(activeStrategy(s)?.name!=='M2')return;
 const a=fixtureStrategy(s,event.id);if(!a||a.fixtureHash!==hash(event))throw Error('M2_FIXTURE_ASSIGNMENT_REQUIRED');
 if(a.strategy==='M1')return;
 const stage=M2_STAGES.find(x=>x.key===job.stage),b=job.body?JSON.parse(job.body):null;
 // Lab full-slate checks: exact clock window, same fixture assignment; acquisition and paper evaluation only.
 if(isLabCheckpoint(job.stage)){if(ms(job.due_at)!==checkpointDue(event.startsAt,job.stage)||![stageDeadline(event.startsAt,job.stage),stageDeadline(event.startsAt,job.stage,LEGACY_CHECKPOINT_WINDOW_MINUTES)].includes(ms(job.deadline))||ms(at)<ms(job.due_at)||ms(at)>=ms(job.deadline)||b&&b.fixtureStrategyId!==(a.acquisitionAssignmentId??a.id))throw Error('M2_EXACT_LAB_CHECKPOINT_SCOPE_REQUIRED');return;}
 if(!stage||ms(job.due_at)!==ms(event.startsAt)-stage.minutes*60000||ms(job.deadline)!==stageDeadline(event.startsAt,job.stage)||ms(at)<ms(job.due_at)||ms(at)>=ms(job.deadline)||b&&b.fixtureStrategyId!==(a.acquisitionAssignmentId??a.id))throw Error('M2_EXACT_FOUR_WINDOW_SCOPE_REQUIRED');
}
export function issuanceStrategy(s:Store,q:Quote,at:string,context?:{forecast:{id:string;modelVersion?:string};market?:{jobId:string}}):{strategy?:StrategyLineage}{
 if(activeStrategy(s)?.name!=='M2')return{};assertCurrentM2(s);
 const a=fixtureStrategy(s,q.event.id);if(!a||a.fixtureHash!==hash(q.event)||a.strategy!=='M2'||a.strategyVersion!==activeStrategy(s)?.strategyVersion||!context)throw Error('M2_ISSUANCE_LINEAGE_REQUIRED');
 const job=context.market?s.db.prepare('SELECT *FROM recurring_market_jobs WHERE id=?').get(context.market.jobId):null;
 if(a.strategy==='M2'){
  if(!job||ms(q.retrievedAt)<ms(a.activatedAt)||q.decimalOdds<selectionMinimum(s,q.event,MIN_CORE_ODDS))throw Error('M2_ORIGINAL_CURRENT_PRICE_AND_STAGE_REQUIRED');
  if(isLabCheckpoint(String((job as any).stage)))throw Error('M2_LAB_CHECKPOINT_PAPER_ONLY');
  assertStrategyStage(s,q.event,job as any,at);
 }
 return{strategy:{name:a.strategy,strategyVersion:a.strategyVersion,predictionEngineVersion:activeStrategy(s).predictionEngineVersion,inputForecastVersion:context.forecast.modelVersion??null,inputForecastId:context.forecast.id,acquisitionPolicyVersion:a.acquisitionPolicyVersion,qualificationPolicyVersion:a.qualificationPolicyVersion,activatedAt:a.activatedAt,cohortId:a.cohortId,fixtureAssignmentId:a.id,originalQuoteAt:q.quotedAt,acquisitionWindow:job?String(job.stage):null}};
}

/** Only explicit authoritative cancellation retires a future, unclaimed M2
 * task. Absence from a cache is not cancellation evidence. */
export function retireCancelledM2(s:Store,at:string){
 if(activeStrategy(s)?.name!=='M2')return 0;let count=0;
 for(const row of s.db.prepare("SELECT value FROM meta WHERE key LIKE 'strategy:fixture:%'").all()){const a=JSON.parse(String(row.value))as FixtureStrategy;if(a.strategy!=='M2')continue;const current=s.get<any>('live:fixture:'+a.eventId.split(':').at(-1));if(!current||current.event?.id!==a.eventId||!['cancelled','canceled','postponed'].includes(String(current.status).toLowerCase()))continue;for(const j of s.db.prepare("SELECT id,body FROM recurring_market_jobs WHERE event_id=?AND state IN('queued','deferred')").all(a.eventId)){if(JSON.parse(String(j.body)).lastPrice)continue;const run=()=>{append(s,'AUTHORITATIVE_FIXTURE_CANCELLED',at,{eventId:a.eventId,jobId:j.id,status:current.status,source:current.source??null});s.db.prepare("UPDATE recurring_market_jobs SET state='superseded',error='M2_AUTHORITATIVE_FIXTURE_CANCELLED'WHERE id=?AND state IN('queued','deferred')").run(j.id);};if(s.db.isTransaction)run();else s.transaction(run);count++;}}return count;
}

export function assertCurrentM2(s:Store){const active=activeStrategy(s);if(active?.name!=='M2')return null;assertCoreEnvironment();const contract=knownM2Strategy(active);if(!contract||active.minimumCoreDecimalOdds!==MIN_CORE_ODDS||active.qualificationPolicyVersion!==contract.qualificationPolicyVersion)throw Error('M2_ACTIVE_POLICY_VERSION_CONFLICT');return active;}
export function assertCorePrice(s:Store,q:Quote){if(!assertCurrentM2(s))return;if(!Number.isFinite(q.decimalOdds)||q.decimalOdds<MIN_CORE_ODDS)throw Error('M2_CORE_MINIMUM_PRICE:'+MIN_CORE_ODDS);}
export function assertCurrentDelivery(s:Store,issued:{quote:Quote;strategy?:StrategyLineage}){const active=assertCurrentM2(s);if(!active)return;assertCorePrice(s,issued.quote);if(issued.strategy?.strategyVersion!==active.strategyVersion||issued.strategy?.cohortId!==active.cohortId)throw Error('M2_POLICY_SUPERSEDED_DELIVERY');}
