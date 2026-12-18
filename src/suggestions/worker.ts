import{updateReliability}from'../strategy/reliability';
import{productionStorageAdmission}from'../storage/capacity';
import{nextIncumbentPreparation}from'./incumbent-preparation';
import {protectedMarketWork,nextMarketDelay} from './background-budget';
import{marketProgressKeeper,marketProgressStore,marketProgressState}from'./worker-progress';
import{isMainThread,parentPort}from'node:worker_threads';
import{marketController}from'./market-controller';
import{fenceMarketExecution}from'./market-execution';
import{activatePaidAccount}from'./paid-account';
import{recurringHTTP}from'./recurring-policy';
import{activateV16}from'../v16/activation';
import{v16Schedule}from'../v16/planner';
import{readRecurringPolicy}from'./recurring-policy';
import{V16Journal,v16Path}from'../v16/journal';
import{v16Cycle,closeV16}from'../v16/runtime';
import {refreshOpportunityResearch,closeOpportunityJournal} from '../opportunities/journal';
import{nextSlateResearch}from'../multi-bookmaker/slate';
import{fileURLToPath}from'node:url';
import {appendFileSync,mkdirSync,existsSync,statSync,renameSync} from 'node:fs';
import {Store} from '../core/store';
import type {Config} from '../core/config';
import {nowISO,ms} from '../core/domain';
import {spawn,type ChildProcess} from 'node:child_process';
import {recurringCycle,evaluationInputVersion} from './recurring';

export function diagnosticFailure(code:number|null,signal:string|null,stderr:string,secrets=Object.values(process.env).filter((v):v is string=>!!v)){
 for(const secret of secrets)if(secret.length>=6)stderr=stderr.replaceAll(secret,'[redacted]');
 return{state:'diagnostics_process_stopped',code,signal,stderr:stderr.slice(-2048)};
}
/** Honour a retained-price refresh retry before its original quote expires.
 * Ordinary cycles retain their existing pacing; this cannot acquire again. */
export const marketTickDelay=(state:unknown,minIntervalSeconds?:number)=>minIntervalSeconds!==undefined&&['account_refreshed','fixture_discovered','cooldown'].includes(String(state))?Math.max(1000,Math.min(60000,(minIntervalSeconds+1)*1000)):['forecast_refresh_pending','paper_population_pending','waiting_for_market_retry','account_refresh_required'].includes(String(state))?5000:60000;
function log(value:unknown){mkdirSync('.local/logs',{recursive:true,mode:0o700});const path='.local/logs/markets.jsonl';if(existsSync(path)&&statSync(path).size>1000000)renameSync(path,`${path}.1`);appendFileSync(path,JSON.stringify(value)+'\n',{mode:0o600});}
export function renewMarketOwner(store:Store,token:string,at=nowISO()){if(!store.renew('recurring-market-worker',token,at,150))throw new Error('Recurring worker lease expired');}
export async function recurringWorker(store:Store,readConfig:()=>Config,policyPath:string,signal:AbortSignal){
  if(isMainThread)return marketController(store,readConfig,policyPath,signal);
  if(signal.aborted)return;
  const lease=store.acquire('recurring-market-worker',nowISO(),150);if(!lease)throw new Error('A recurring market worker already owns this database');
  fenceMarketExecution(store,lease,value=>parentPort?.postMessage(value));
  const rawStore=store;let renewalError:unknown;const checkpoint=marketProgressKeeper(()=>{if(renewalError)throw renewalError;renewMarketOwner(rawStore,lease);},(phase,units)=>{const at=nowISO();rawStore.set('recurring:progress',{at,pid:process.pid,phase,workUnits:units});rawStore.set('recurring:worker',{at,state:marketProgressState(rawStore.get<{state:string}>('recurring:worker')?.state,phase),pid:process.pid,phase});},()=>!rawStore.db.isTransaction);store=marketProgressStore(rawStore,(phase,n)=>{if(renewalError)throw renewalError;checkpoint(phase,n);});const progressTimer=setInterval(()=>{try{checkpoint('cycle-wait',0);}catch(e){renewalError=e;}},20000);
  try{const p=readRecurringPolicy(policyPath,nowISO());if(p.account){activatePaidAccount(store,p,policyPath,lease,nowISO());await recurringHTTP(store,readConfig(),policyPath,nowISO).get('/v4/sports',{},0,0,true);}activateV16(store,policyPath,lease,nowISO());}catch(e){log({at:nowISO(),state:'v16_activation_held',reason:(e as Error).message});}
  let diagnostics:ChildProcess|null=null,lastDiagnosticAttempt=0,lastV16Review=0,childKind:'research'|'analytics'|'v16'|'cached'|'shadow'|null=null;
  try{while(!signal.aborted){const at=nowISO(),config=readConfig(),previous=store.get<{at:string}>('recurring:worker');
    if(previous&&ms(at)-ms(previous.at)>180000)store.set('recurring:gap',{from:previous.at,to:at,reason:'Sleep, stopped process or outage; missed market deadlines expire'});
    renewMarketOwner(store,lease,at);store.set('recurring:worker',{at,state:'running',pid:process.pid});
    const storage=productionStorageAdmission();if(!storage.safe){store.set('recurring:storage-hold',{at,reasons:storage.reasons});store.set('recurring:worker',{at,state:'storage_capacity_hold',pid:process.pid});await new Promise<void>(resolve=>{const t=setTimeout(done,15000);function done(){clearTimeout(t);signal.removeEventListener('abort',done);resolve();}signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});continue;}
    if(diagnostics&&childKind!=='research'&&childKind!=='shadow'&&protectedMarketWork(store,at))diagnostics.kill('SIGTERM');
    let researchRequired=false,delay=60000,drainReady=false;
    try{const result=await recurringCycle(store,config,policyPath);researchRequired=result.state==='full_slate_research_required';drainReady=['complete','fixture_changed','deadline_expired'].includes(String(result.state));delay=marketTickDelay(result.state,readRecurringPolicy(policyPath,nowISO()).account?.minIntervalSeconds??config.providers.odds.minIntervalSeconds);log({at:nowISO(),state:result.state,reason:result.reason,networkRequests:result.networkRequests});}catch(e){log({at:nowISO(),...diagnosticFailure(null,null,(e as Error).message),state:'cycle_error'});}renewMarketOwner(store,lease);
    if(!protectedMarketWork(store,nowISO())){try{updateReliability(store,nowISO());}catch(e){store.set('strategy:calibration-monitor-hold',{at:nowISO(),reason:(e as Error).message});}}
    // CPU-heavy diagnostics run in a separate, bounded process after delivery.
    // They cannot occupy this scheduler's event loop or acquisition lease.
    const imminent=protectedMarketWork(store,nowISO());
    if(imminent&&diagnostics&&childKind!=='research')diagnostics.kill('SIGTERM');
    const melbourne=new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()),fixedWindow=/^(09|10):0[0-9]$|^(09|10):1[0-4]$/.test(melbourne),lastShadow=store.get<any>('shadow:last-run'),shadowNeeded=!!process.env.EDGELAB_SHADOW_AUTHORITY&&(!lastShadow||Date.now()-Date.parse(lastShadow.at)>60000||fixedWindow&&lastShadow.state!=='slate_complete');
    if(!protectedMarketWork(store,nowISO(),60000)&&!signal.aborted&&!diagnostics&&shadowNeeded){const database=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')!.file),env={...process.env};for(const key of['TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID','BLUEBUBBLES_PASSWORD'])delete env[key];const child=spawn(process.execPath,['--max-old-space-size=512','--import','tsx',fileURLToPath(new URL('../shadow-models/child.ts',import.meta.url)),database,lease,policyPath],{cwd:process.cwd(),env,stdio:'ignore'});diagnostics=child;childKind='shadow';parentPort?.postMessage({type:'diagnostic-start',pid:child.pid,timeoutMs:45000});const timer=setTimeout(()=>child.kill('SIGTERM'),45000),done=()=>{clearTimeout(timer);parentPort?.postMessage({type:'diagnostic-end',pid:child.pid});if(diagnostics===child){diagnostics=null;childKind=null;}};child.once('exit',done);child.once('error',done);}
    if(fixedWindow&&process.env.EDGELAB_SHADOW_AUTHORITY)delay=Math.min(delay,5000);
    const research:ReturnType<typeof nextSlateResearch>=config.multiBookmaker.codeEnabled&&config.operatingMode!=='disabled'&&(!imminent||researchRequired)&&!signal.aborted&&!diagnostics?nextSlateResearch(store,nowISO()):null;
    if(research){const slot=store.acquire('multi-slate-research',nowISO(),30);if(slot){const database=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')!.file),child:ChildProcess=spawn(process.execPath,['--env-file-if-exists=.env.local','--import','tsx',fileURLToPath(new URL('../multi-bookmaker/research-child.ts',import.meta.url)),database,research.date,lease,slot],{cwd:process.cwd(),env:process.env,stdio:'ignore'});diagnostics=child;childKind='research';const timer=setTimeout(()=>child.kill('SIGTERM'),10000),done=()=>{clearTimeout(timer);store.release('multi-slate-research',slot);if(diagnostics===child){diagnostics=null;childKind=null;}};child.once('error',done);child.once('exit',done);}}
    if(config.operatingMode!=='disabled'&&!imminent&&!signal.aborted&&!diagnostics&&Date.now()-lastDiagnosticAttempt>300000&&store.get('recurring:evaluation-version')!==evaluationInputVersion(store)){
      lastDiagnosticAttempt=Date.now();let stderr='';const child=spawn(process.execPath,['--env-file-if-exists=.env.local','--import','tsx',fileURLToPath(new URL('../research/cli.ts',import.meta.url)),'recurring-grade'],{cwd:process.cwd(),env:process.env,stdio:['ignore','ignore','pipe']});diagnostics=child;childKind='analytics';parentPort?.postMessage({type:'diagnostic-start',pid:child.pid,timeoutMs:15000});child.once('exit',()=>parentPort?.postMessage({type:'diagnostic-end',pid:child.pid}));
      child.stderr?.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-8192);});
      const timeout=setTimeout(()=>child.kill('SIGTERM'),15000);
      child.once('error',()=>{clearTimeout(timeout);diagnostics=null;childKind=null;log({at:nowISO(),state:'diagnostics_process_error'});});
      child.once('exit',(code,signal)=>{clearTimeout(timeout);diagnostics=null;childKind=null;if(code!==0)log({at:nowISO(),...diagnosticFailure(code,signal,stderr,['BALLDONTLIE_API_KEY','ODDS_API_KEY','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID','BLUEBUBBLES_PASSWORD'].map(k=>process.env[k]).filter((v):v is string=>!!v)),elapsedMs:Date.now()-lastDiagnosticAttempt});});
    }

    if(v16Path()&&!signal.aborted&&!diagnostics&&Date.now()-lastV16Review>3600000&&!store.db.prepare("SELECT id FROM recurring_market_jobs WHERE deadline>? AND due_at<=? AND state IN('queued','deferred','observed','requesting') LIMIT 1").get(nowISO(),new Date(Date.now()+30*60000).toISOString())){lastV16Review=Date.now();const database=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')!.file),output=process.env.EDGELAB_V16_MODEL_REVIEW;if(output){const env:NodeJS.ProcessEnv={NODE_ENV:'production',...Object.fromEntries(['PATH','HOME','TMPDIR','LANG'].flatMap(k=>process.env[k]?[[k,process.env[k]!]]:[]))};const child:ChildProcess=spawn(process.execPath,['--max-old-space-size=512','--import','tsx',fileURLToPath(new URL('../v16/review-child.ts',import.meta.url)),database,output],{cwd:process.cwd(),env,stdio:'ignore'});diagnostics=child;childKind='v16';parentPort?.postMessage({type:'diagnostic-start',pid:child.pid,timeoutMs:15000});child.once('exit',()=>parentPort?.postMessage({type:'diagnostic-end',pid:child.pid}));const timer=setTimeout(()=>child.kill('SIGTERM'),15000),done=()=>{clearTimeout(timer);if(diagnostics===child){diagnostics=null;childKind=null;}};child.once('exit',done);child.once('error',done);}}

    if(!imminent&&!signal.aborted&&!diagnostics){
      const preparation=!!nextIncumbentPreparation(store,nowISO()),cachedBudget=preparation?35000:10000,database=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')!.file),child=spawn(process.execPath,[preparation?'--max-old-space-size=768':'--max-old-space-size=384','--import','tsx',fileURLToPath(new URL('./cached-market-child.ts',import.meta.url)),database,lease,policyPath,preparation?'incumbent':'research'],{cwd:process.cwd(),env:process.env,stdio:'ignore'});diagnostics=child;childKind='cached';parentPort?.postMessage({type:'diagnostic-start',pid:child.pid,timeoutMs:cachedBudget});child.once('exit',()=>parentPort?.postMessage({type:'diagnostic-end',pid:child.pid}));const timer=setTimeout(()=>child.kill('SIGTERM'),cachedBudget),done=()=>{clearTimeout(timer);if(diagnostics===child){diagnostics=null;childKind=null;}};child.once('error',done);child.once('exit',done);
    }
    renewMarketOwner(store,lease);store.set('recurring:worker',{at:nowISO(),state:'waiting',pid:process.pid});
    await new Promise<void>(resolve=>{const timer=setTimeout(done,nextMarketDelay(store,nowISO(),delay,drainReady));function done(){clearTimeout(timer);signal.removeEventListener('abort',done);resolve();}signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
  }}finally{clearInterval(progressTimer);if(diagnostics){const child=diagnostics;await new Promise<void>(resolve=>{if(child.exitCode!==null){resolve();return;}const timer=setTimeout(resolve,3000);child.once('exit',()=>{clearTimeout(timer);resolve();});child.kill('SIGTERM');});}store.set('recurring:worker',{at:nowISO(),state:'stopped',pid:process.pid});store.release('recurring-market-worker',lease);closeOpportunityJournal();closeV16();}
}
