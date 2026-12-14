import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {DatabaseSync} from '../storage/database.mjs';
import {resolve,relative,isAbsolute} from 'node:path';
import {Store} from '../core/store';
import {loadConfig} from '../core/config';
import {hash} from '../core/domain';
import {completeness} from '../providers/import';
import type {RecurringPolicy} from '../suggestions/recurring-policy';

import {readStorageHealth} from '../storage/health';

const n=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
export function freshness(value:unknown,at:string,maxSeconds:number) {
  const date=typeof value==='string'?Date.parse(value):NaN,age=(Date.parse(at)-date)/1000;
  return{at:typeof value==='string'&&Number.isFinite(date)?value:null,ageSeconds:Number.isFinite(age)&&age>=0?Math.floor(age):null,
    state:!Number.isFinite(age)?'unavailable':age<0?'invalid future clock':age>maxSeconds?'stale':'fresh'};
}
function heartbeat(h:any,lease:any,at:string,maxSeconds:number) {
  const age=freshness(h?.at,at,maxSeconds),leased=typeof lease?.expires_at==='string'&&Date.parse(lease.expires_at)>Date.parse(at);
  return{...age,pid:typeof h?.pid==='number'?h.pid:null,leaseExpiresAt:lease?.expires_at??null,
    state:age.state==='fresh'&&leased&&h?.state!=='stopped'?'healthy':age.state==='unavailable'?'unavailable':'stale / unowned',phase:h?.phase??h?.state??null};
}
/** Follow only existing Signals-local recorded paths. Never open a predecessor
 * application's config/ledger, credentials or quota authority. */
function localFile(path:unknown,root:string) {
  if(typeof path!=='string')return null;const p=resolve(root,path);if(!existsSync(p))return null;
  const rel=relative(realpathSync(root),realpathSync(p));return rel&&!rel.startsWith('..')&&!isAbsolute(rel)?p:null;
}
function readTrial(s:Store,at:string,root:string) {
  const marker=s.get<any>('production:m1-trial'),path=localFile(marker?.journalPath,root);
  if(!path)return{state:'unavailable',pid:null,at:null,ageSeconds:null,leaseExpiresAt:null,phase:null,modelId:marker?.protocol?.modelId??null,codeHash:null};
  const j=new DatabaseSync(path,{readOnly:true});try{
    j.exec('PRAGMA busy_timeout=200');const get=(key:string)=>{const row=j.prepare('SELECT value FROM engineering_runtime WHERE key=?').get(key);return row?JSON.parse(String(row.value)):null;};
    const h=get('trial-heartbeat'),owner=get('trial-owner'),health=heartbeat(h,{expires_at:owner?.expiresAt},at,45);
    return{...health,state:health.state==='healthy'&&owner?.pid===h?.pid&&owner?.token===h?.token&&h?.protocolId===marker.protocol?.id&&h?.modelId===marker.protocol?.modelId&&h?.result?.state!=='HELD'?'healthy':'stale / held / unowned',modelId:h?.modelId??null,codeHash:h?.codeHash??null};
  }catch{return{state:'unavailable',pid:null,at:null,ageSeconds:null,leaseExpiresAt:null,phase:null,modelId:marker?.protocol?.modelId??null,codeHash:null};}finally{j.close();}
}
export function readOperations(s:Store,at=new Date().toISOString(),root=process.cwd(),details=false) {
  const active=s.get<any>('recurring:active-policy'),grant=s.get<any>('v16:active-grant'),header=s.get<any>('quota:odds'),warnings:string[]=[];
  let policy:RecurringPolicy|null=null;const path=localFile(active?.path,root);
  if(path)try{const p=JSON.parse(readFileSync(path,'utf8'));if(p.id!==active.id||hash(p)!==active.binding||!p.account)throw Error();policy=p;}catch{warnings.push('Active account policy is unavailable or its recorded binding does not match.');}
  else warnings.push('No readable Signals-local active account policy.');
  const time=freshness(header?.at,at,policy?.accountMaxAgeSeconds??300);
  const used=header?.used===null||header?.used===undefined?null:Number(header.used),remaining=n(header?.remaining);
  const matched=policy&&header?.accountId===policy.account?.id&&used!==null&&Number.isInteger(used)&&used>=0&&remaining!==null&&Number.isInteger(remaining)&&used+remaining===policy.planCredits;
  if(header&&!matched)warnings.push('Recorded account identity or plan totals do not match; credit balances are hidden.');
  const month=at.slice(0,7),day=at.slice(0,10),monthStart=`${month}-01T00:00:00Z`,nextMonth=new Date(Date.UTC(Number(at.slice(0,4)),Number(at.slice(5,7)),1)).toISOString();
  let records:{at:string;credits:number;outcome:string;body:string|null}[]=[];
  const accountingAvailable=!!policy&&!!s.db.prepare("SELECT 1 FROM sqlite_master WHERE name='odds_paid_requests'").get();
  if(accountingAvailable)records=s.db.prepare(`SELECT q.at,q.credits,q.outcome,o.body FROM quota q JOIN odds_paid_requests p ON p.quota_id=q.id LEFT JOIN odds_account_observations o ON o.quota_id=q.id WHERE q.provider='odds'AND p.account_id=? AND julianday(q.at)>=julianday(?)AND julianday(q.at)<julianday(?)`).all(policy!.account!.id,monthStart,nextMonth)as typeof records;
  const daily=records.filter(r=>new Date(r.at).toISOString().slice(0,10)===day);
  const charge=(r:typeof records[number])=>r.body?n(JSON.parse(r.body).charged):r.outcome==='success'?n(r.credits):null;
  const totals=(rs:typeof records)=>({requests:accountingAvailable?rs.length:null,chargedCredits:accountingAvailable?rs.reduce((a,r)=>a+(charge(r)??0),0):null,unresolvedCredits:accountingAvailable?rs.reduce((a,r)=>a+(charge(r)===null?r.credits:0),0):null});
  const monthly=totals(records),today=totals(daily),window=policy?s.get<any>(`recurring:day:${policy.id}:${day}`):null;
  const lease=(name:string)=>s.db.prepare('SELECT expires_at FROM leases WHERE name=?').get(name);
  const progress=s.get<any>('recurring:progress'),market=s.get<any>('recurring:worker'),source=s.get<any>('reliable:worker');
  const experiment=s.get<any>('recommendation:experiment'),lastMarket=s.get<any>('suggestions:last-market');
  const next=s.db.prepare("SELECT 1 FROM sqlite_master WHERE name='recurring_market_jobs'").get()?s.db.prepare("SELECT stage,due_at,deadline FROM recurring_market_jobs WHERE state IN('queued','deferred','observed')AND julianday(deadline)>julianday(?) ORDER BY julianday(due_at) LIMIT 1").get(at):null;
  const config=loadConfig();
  let storage:ReturnType<typeof readStorageHealth>|{state:string};try{storage=readStorageHealth(s,root,at);}catch{storage={state:'unavailable'};}
  return{at,warnings,storage,account:{...time,used:matched?used:null,remaining:matched?remaining:null,monthMatches:!!time.at&&new Date(time.at).toISOString().slice(0,7)===month,
      planCredits:policy?.planCredits??null,signalsMonthlyCredits:policy?.signalsMonthlyCredits??null,reserve:policy?.reserve??null,
      dailyCreditCap:policy?.account?.dailyCreditCap??null,dailyAllocation:n(window?.credits),dailyRequestLimit:policy?.dailyRequests??null,monthlyRequestLimit:policy?.monthlyRequests??null,
      policyExpiresAt:policy?.expiresAt??null,policyState:!policy?'unavailable':Date.parse(policy.expiresAt)<=Date.parse(at)?'expired':'recorded active policy',monthly,today,utcDay:day,utcMonth:month},
    workers:{market:heartbeat({...market,pid:market?.pid??progress?.pid},lease('recurring-market-worker'),at,90),source:heartbeat(source,lease('live-worker'),at,45),m1:readTrial(s,at,root)},
    marketCommit:typeof grant?.commit==='string'?grant.commit:null,dashboardCommit:process.env.EDGELAB_DASHBOARD_COMMIT??null,dashboardPID:process.pid,
    experiment:{mode:experiment?.mode??null,reviewAt:experiment?.reviewAt??null},nextMarketStage:next??null,
    updates:{fixtures:freshness(s.get<any>('live:fixtures-complete')?.at,at,config.research.fixtureHours*3600),
      injuries:freshness(s.get<any>('live:injuries-complete')?.at,at,config.research.injuryHours*3600),
      market:freshness(lastMarket?.at,at,config.screen.maxQuoteAgeSeconds)},
    sourceHealth:s.get<any>('reliable:last-source-task')?.ok??null,completeness:details?completeness(s.logs()):[],readOnly:true as const};
}
export function operationsSnapshot(details=false) {
  const c=loadConfig(),path=process.env.EDGELAB_DB??c.database;
  if(!existsSync(path))return null;
  const s=new Store(path,true);try{s.db.exec('BEGIN');return readOperations(s,new Date().toISOString(),process.env.EDGELAB_PROJECT_ROOT??process.cwd(),details);}finally{if(s.db.isTransaction)s.db.exec('ROLLBACK');s.close();}
}
