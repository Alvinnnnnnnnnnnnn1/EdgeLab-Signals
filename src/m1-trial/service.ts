import{productionStorageAdmission}from'../storage/capacity';
import{parentPort}from'node:worker_threads';
import{trialController}from'./thread-controller';
import{trialOperationTrace}from'./operation-trace';
import{progressKeeper,progressSource}from'./progress';
import{boundedTrialReview}from'./review-worker';
import{reviewMayRun}from'./review-scheduling';
import{v15LiveCycle,closeV15Forecasters}from'../v15/forecaster';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash,ms } from '../core/domain';
import { EfficientStore } from '../research/reliability/store';
import { EngineeringJournal } from '../model-engineering/journal';
import { assertArtifact,type M1Artifact } from '../model-engineering/m1';
import { assertProtocol,type TrialProtocol } from './contracts';
import { statisticalHash,trialCodeHash,trialRoot,assertFrozenConfiguration } from './code';
import { TrialForecaster,trialWorkReady } from './cycle';
import { installTrial } from './journal';
import { appendTrialReview } from './review';
import { supplementalProtection } from '../production/supersession';
import { fenceTrialJournal } from './fence';

export interface TrialServicePlan{protocol:TrialProtocol;modelPath:string;hybridPath:string;sourcePath:string;journalPath:string;protectionPath:string;protectionHash:string;operationalRepair?:{release:string;codeHash:string};}
/** Drain cached backlog in bounded bursts; give source/acquisition owners a
 * quiet retry interval and return to the normal idle cadence when caught up. */
export function trialCycleDelay(result:any){return result?.state==='YIELDED_TO_SOURCE_OR_MARKETS'?5000:result?.state==='YIELDED'&&(result.examined>0||result.fairTraversalPending===true)?1000:15000;}
/** Contention is a wait, never a reason to overwrite another owner's lease. */
export async function awaitTrialOwner(owner:()=>void,stopped:()=>boolean,wait=()=>new Promise<void>(r=>setTimeout(r,5000))){
 while(!stopped()){try{owner();return true;}catch(e){if((e as Error).message!=='M1_TRIAL_ALREADY_OWNED')throw e;await wait();}}
 return false;
}
export const trialGradeLimit=(result:any)=>result?.state==='YIELDED'?5:50;
export async function trialService(plan:TrialServicePlan,once=false){
  // Cached-only process. No provider transport or credential loader is imported.
  globalThis.fetch=async()=>{throw Error('M1_CACHED_WORKER_NETWORK_FORBIDDEN');};
  const p=plan.protocol;assertProtocol(p);const repair=plan.operationalRepair;
  if(repair){if(resolve(repair.release)!==trialRoot||repair.codeHash!==trialCodeHash()||p.codeHash!==trialCodeHash(p.release))throw Error('PINNED_OPERATIONAL_REPAIR_REQUIRED');}
  else if(p.codeHash!==trialCodeHash()||resolve(p.release)!==trialRoot)throw Error('PINNED_TRIAL_SOURCE_REQUIRED');
  const model=JSON.parse(readFileSync(plan.modelPath,'utf8')) as M1Artifact;assertArtifact(model);
  if(model.id!==p.modelId||model.sourceHash!==p.statisticalSourceHash||statisticalHash()!==model.sourceHash)throw Error('FROZEN_M1_ARTIFACT_REQUIRED');
  const hybrid=JSON.parse(readFileSync(plan.hybridPath,'utf8'));if(hash(hybrid)!==p.hybridArtifactHash||hybrid.id!==p.hybridArtifactId||hybrid.parameters.algorithm!=='hybrid-quantile-ewa'||hybrid.parameters.blendWeight!==.25)throw Error('FROZEN_ORIGINAL_ASSISTS_REQUIRED');
  assertFrozenConfiguration(p);const source=new EfficientStore(plan.sourcePath,true);const protection=JSON.parse(readFileSync(plan.protectionPath,'utf8'));if(!supplementalProtection(source,protection,plan.protectionHash,new Date().toISOString()).safe){source.close();throw Error('TRIAL_PROTECTION_REQUIRED');}
  const j=new EngineeringJournal(plan.journalPath,true),token=randomUUID(),raw=j.db;
  let reviewTask:ReturnType<typeof boundedTrialReview>|null=null;let stopped=false;const stop=()=>{stopped=true;reviewTask?.cancel('M1_REVIEW_SHUTDOWN');};process.on('SIGTERM',stop);process.on('SIGINT',stop);
  const trace=trialOperationTrace(value=>console.error(JSON.stringify({at:new Date().toISOString(),pid:process.pid,...value})));
  const set=(key:string,value:unknown)=>raw.prepare('INSERT INTO engineering_runtime VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,JSON.stringify(value));
  const owner=(initial=false)=>{const at=new Date().toISOString();raw.exec('BEGIN IMMEDIATE');try{const r=raw.prepare("SELECT value FROM engineering_runtime WHERE key='trial-owner'").get(),old=r?JSON.parse(String(r.value)):null;if(old&&old.token!==token&&ms(old.expiresAt)>ms(at))throw Error('M1_TRIAL_ALREADY_OWNED');if(!initial&&(!old||old.token!==token||ms(old.expiresAt)<=ms(at)))throw Error('M1_TRIAL_LEASE_EXPIRED');set('trial-owner',{token,pid:process.pid,at,expiresAt:new Date(ms(at)+90000).toISOString()});raw.exec('COMMIT');trace.renewed();}catch(e){if(raw.isTransaction)raw.exec('ROLLBACK');if((e as Error).message==='M1_TRIAL_LEASE_EXPIRED')trace.failure((e as Error).message);throw e;}};
  const forecaster=new TrialForecaster(p,model,hybrid,j);let lastReview='';let lastCompleteAt:string|null=null;const progress=progressKeeper(()=>owner(),work=>{trace.progress(work);set('trial-heartbeat',{at:new Date().toISOString(),pid:process.pid,token,protocolId:p.id,modelId:model.id,codeHash:trialCodeHash(),protocolCodeHash:p.codeHash,state:'running',result:{state:'WORKING',...work,lastCompleteAt},networkRequests:0,messages:0});},()=>performance.now(),10000,()=>!raw.isTransaction),workSource=progressSource(source,progress);
  try{if(!await awaitTrialOwner(()=>owner(true),()=>stopped))return;parentPort?.postMessage({type:'owner',token,pid:process.pid});fenceTrialJournal(j,token);installTrial(j,p);j.publish(model);do{owner();const storage=productionStorageAdmission();if(reviewTask&&!reviewMayRun(source,{state:'COMPLETE'},new Date().toISOString()))reviewTask.cancel('PROTECTED_MARKET_WINDOW');const at=new Date().toISOString();let result:unknown;try{if(!storage.safe)throw Error('STORAGE_CAPACITY_HOLD:'+storage.reasons.join(','));assertFrozenConfiguration(p);result=trace.run('M1_FORECAST',()=>forecaster.cycle(workSource,2000,8));trace.run('V15_FORECAST',()=>v15LiveCycle(source,new Date().toISOString()));owner();if(trialWorkReady(source,new Date().toISOString()))trace.run('ENGINEERING_GRADE',()=>j.grade(workSource,trialGradeLimit(result)));owner();}catch(e){result={state:'HELD',reason:(e as Error).message};}const reviewClock=new Date().toISOString(),reviewSlot=reviewClock.slice(0,13),marker=source.get<any>('production:m1-trial');if(storage.safe&&marker?.enabled&&marker.protocol.id===p.id&&reviewSlot!==lastReview&&reviewMayRun(source,result,reviewClock)){lastReview=reviewSlot;try{if(reviewMayRun(source,result,reviewClock)&&!reviewTask){lastReview=reviewSlot;const task=boundedTrialReview({sourcePath:plan.sourcePath,journalPath:plan.journalPath,protocolId:p.id});reviewTask=task;set('trial-review-child',{at:reviewClock,pid:task.child.pid,state:'READ_ONLY_COMPUTATION'});void task.done.then(done=>{if(stopped)return;try{owner();if(!done.ok)throw Error(done.reason);const{id,...body}=done.report;if(id!==hash(body)||done.report.protocolId!==p.id||done.report.activation.id!==marker.activation.id)throw Error('REVIEW_RESULT_IDENTITY');if(done.cached)set('trial-review-reused',{at:new Date().toISOString(),cachedAt:done.report.at,id:done.report.id,reason:'FROZEN_WINDOW_INPUTS_UNCHANGED'});j.db.prepare('INSERT OR IGNORE INTO m1_trial_reviews VALUES(?,?,?)').run(id,done.report.at,JSON.stringify(done.report));set('trial-review-child',{at:new Date().toISOString(),state:'APPENDED_VERIFIED_REPORT',reportAt:done.report.at});}catch(e){set('trial-review-hold',{at:new Date().toISOString(),reason:(e as Error).message});}finally{reviewTask=null;}});}else set('trial-review-deferred',{at:reviewClock,reason:'FORECAST_BACKLOG_OR_PROTECTED_MARKET_WINDOW'});}catch(e){set('trial-review-hold',{at:reviewClock,reason:(e as Error).message});lastReview=reviewSlot;}}owner();lastCompleteAt=new Date().toISOString();const heartbeat={at:new Date().toISOString(),startedAt:at,pid:process.pid,token,protocolId:p.id,modelId:model.id,codeHash:trialCodeHash(),protocolCodeHash:p.codeHash,state:'running',result,networkRequests:0,messages:0};set('trial-heartbeat',heartbeat);console.log(JSON.stringify(heartbeat));if(once)break;await new Promise<void>(r=>{const wake=()=>{clearTimeout(timer);process.off('SIGTERM',wake);r();};const timer=setTimeout(wake,trialCycleDelay(result));process.once('SIGTERM',wake);});}while(!stopped);
  }finally{stopped=true;reviewTask?.cancel('M1_SERVICE_EXIT');parentPort?.postMessage({type:'released',token});closeV15Forecasters();const row=j.db.prepare("SELECT value FROM engineering_runtime WHERE key='trial-owner'").get();if(row&&JSON.parse(String(row.value)).token===token){set('trial-owner',{token,pid:process.pid,at:new Date().toISOString(),expiresAt:new Date().toISOString(),state:'stopped'});set('trial-heartbeat',{at:new Date().toISOString(),pid:process.pid,protocolId:p.id,state:'stopped'});}source.close();j.close();process.off('SIGTERM',stop);process.off('SIGINT',stop);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const plan=JSON.parse(readFileSync(process.argv[2],'utf8'));await trialController(plan,process.argv.includes('--once'));}
