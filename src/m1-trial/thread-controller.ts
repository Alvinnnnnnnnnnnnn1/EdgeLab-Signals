import{Worker}from'node:worker_threads';
import{DatabaseSync}from'../storage/database.mjs';
import type{TrialServicePlan}from'./service';
/** Same-process renewal only; never acquire, replace or resurrect ownership.
 * Actual forecast progress remains separate from coordinator liveness. */
export function renewTrialThread(db:DatabaseSync,token:string,pid:number,at:string){
 db.exec('BEGIN IMMEDIATE');try{const row=db.prepare("SELECT value FROM engineering_runtime WHERE key='trial-owner'").get(),owner=row?JSON.parse(String(row.value)):null;
 if(!owner||owner.token!==token||owner.pid!==pid||owner.state==='stopped'||!Number.isFinite(Date.parse(owner.expiresAt))||Date.parse(owner.expiresAt)<=Date.parse(at))throw Error('M1_TRIAL_LEASE_EXPIRED');
 const next={...owner,at,expiresAt:new Date(Date.parse(at)+90000).toISOString()};db.prepare("UPDATE engineering_runtime SET value=? WHERE key='trial-owner'").run(JSON.stringify(next));
 db.prepare("INSERT INTO engineering_runtime VALUES('trial-controller-heartbeat',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({at,pid,token,controller:'worker-thread'}));db.exec('COMMIT');return next;
 }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
}
/** A busy writer is not lost ownership. Retrying never acquires a token,
 * extends an expired lease, or publishes a fictitious work heartbeat. */
export function tryRenewTrialThread(db:DatabaseSync,token:string,pid:number,at:string){
 try{renewTrialThread(db,token,pid,at);return true;}catch(e){
 if(!/locked|busy|SQLITE_BUSY/i.test(String(e)))throw e;
 const row=db.prepare("SELECT value FROM engineering_runtime WHERE key='trial-owner'").get(),owner=row?JSON.parse(String(row.value)):null;
 if(!owner||owner.token!==token||owner.pid!==pid||owner.state==='stopped'||!Number.isFinite(Date.parse(owner.expiresAt))||Date.parse(owner.expiresAt)-Date.parse(at)<=10000)throw Error('M1_TRIAL_LEASE_EXPIRED');
 return false;
 }
}
export async function trialController(plan:TrialServicePlan,once=false){
 const db=new DatabaseSync(plan.journalPath);db.exec('PRAGMA busy_timeout=150');
 const thread=new Worker(new URL('./trial-thread.mjs',import.meta.url),{workerData:{plan,once},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:768}});let token:string|null=null,failure:Error|null=null,retry=false,lastRenewal=performance.now();
 const stop=()=>thread.postMessage({type:'stop'});process.on('SIGTERM',stop);process.on('SIGINT',stop);
 const timer=setInterval(()=>{if(!token||failure||!retry&&performance.now()-lastRenewal<20000)return;try{retry=!tryRenewTrialThread(db,token,process.pid,new Date().toISOString());if(!retry)lastRenewal=performance.now();}catch(e){failure=e as Error;stop();}},1000);
 try{await new Promise<void>((resolve,reject)=>{thread.on('message',m=>{if(m?.type==='owner'&&m.pid===process.pid&&typeof m.token==='string')token=m.token;if(m?.type==='released'&&m.token===token)token=null;});thread.once('error',reject);thread.once('exit',code=>failure?reject(failure):code!==0?reject(Error('M1_EXECUTION_THREAD_EXITED:'+code)):resolve());});}
 finally{clearInterval(timer);process.off('SIGTERM',stop);process.off('SIGINT',stop);db.close();}
}
