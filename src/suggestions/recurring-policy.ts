import{readShadowAuthority,assertShadowAcquisition,type ShadowScope}from'../shadow-models/authority';
import{auScope}from'../au-intelligence/policy';
import{readV16Grant,assertV16Scope,installV16Finance}from'../v16/authority';
import{ALL_MARKET_KEYS}from'../v16/markets';
import{installFence}from'../research/reliability/store';
import {BOOKMAKERS,type CycleJob} from '../multi-bookmaker/contracts';
import {grantAuthority} from '../multi-bookmaker/policy';
import {allocationBudget} from '../multi-bookmaker/planner';
import {familySuppressed} from './placements';
import {marketKeys} from '../providers/odds';
import type {Prop} from '../core/domain';
import type {Event} from '../core/domain';
import {readFileSync,statSync} from 'node:fs';
import {z} from 'zod';
import {hash,ms,type Receipt} from '../core/domain';
import {Store,type RequestAllowance} from '../core/store';
import type {Config} from '../core/config';
import {JsonHTTP,type Fetcher} from '../providers/http';

export const recurringPolicySchema=z.object({
  version:z.enum(['sportsbet-recurring/1.4.3','odds-recurring/20k-1']),id:z.string().uuid(),ownerApproved:z.literal(true),approvedAt:z.iso.datetime({offset:true}),expiresAt:z.iso.datetime({offset:true}),
  approvalReference:z.string().min(8),apiKeyFingerprint:z.string().regex(/^[a-f0-9]{64}$/),planCredits:z.number().int().min(164),signalsMonthlyCredits:z.number().int().positive(),
  v6Credits:z.union([z.literal(60),z.literal(0)]),reserve:z.number().int().min(100),dailyRequests:z.number().int().min(4).max(120),monthlyRequests:z.number().int().min(20).max(3000),
  accountMaxAgeSeconds:z.number().int().min(30).max(300),oldConfigPath:z.string(),oldConfigHash:z.string().regex(/^[a-f0-9]{64}$/),oldLedgerPath:z.string(),
  account:z.object({id:z.string().uuid(),dedicated:z.literal(true),initialMonth:z.string().regex(/^\d{4}-\d{2}$/),initialUsed:z.number().int().nonnegative(),dailyCreditCap:z.number().int().min(8).max(1000),minIntervalSeconds:z.number().int().min(5).max(60).default(5)}).strict().optional(),
  renewal:z.literal('calendar-month-with-fresh-evidence'),bookmaker:z.literal('sportsbet'),league:z.literal('NBA'),
}).strict().refine(p=>p.account?p.version==='odds-recurring/20k-1'&&p.planCredits===20000&&p.v6Credits===0&&p.reserve>=2000&&p.signalsMonthlyCredits<=18000:p.version==='sportsbet-recurring/1.4.3'&&p.v6Credits===60&&p.reserve===100,'Exact separate-account or preserved legacy policy').refine(p=>p.signalsMonthlyCredits===p.planCredits-p.v6Credits-p.reserve,'The full protected allocations must remain outside the Signals envelope');
export type RecurringPolicy=z.infer<typeof recurringPolicySchema>;
export const nextMonth=(at:string)=>new Date(Date.UTC(Number(at.slice(0,4)),Number(at.slice(5,7)),1)).toISOString();
export function readRecurringPolicy(path:string,at:string){
  if((statSync(path).mode&0o077)!==0)throw new Error('RECURRING_POLICY_NOT_PRIVATE');const p=recurringPolicySchema.parse(JSON.parse(readFileSync(path,'utf8')));
  if(ms(p.approvedAt)>ms(at)||ms(p.expiresAt)<=ms(at)||ms(p.expiresAt)-ms(p.approvedAt)>90*86400000)throw new Error('RECURRING_POLICY_EXPIRED_OR_INVALID');
  if(!process.env.ODDS_API_KEY||hash(process.env.ODDS_API_KEY)!==p.apiKeyFingerprint)throw new Error('RECURRING_CREDENTIAL_BINDING_CHANGED');
  if(p.account)return p;
  const old=JSON.parse(readFileSync(p.oldConfigPath,'utf8'));if(hash(old)!==p.oldConfigHash||old.monthlyOddsCeiling!==p.v6Credits)throw new Error('V6_ALLOCATION_CHANGED');
  return p;
}
export function externalAllocation(p:RecurringPolicy,at:string){
  if(p.account)return{reserved:p.account.initialMonth===at.slice(0,7)?p.account.initialUsed:0,period:at.slice(0,7),fullProtectedCredits:0};
  const ledger=z.object({period:z.string().regex(/^\d{4}-\d{2}$/),reserved:z.number().int().min(0).max(60),uncertain:z.boolean()}).parse(JSON.parse(readFileSync(p.oldLedgerPath,'utf8')));
  if(ledger.uncertain)throw new Error('V6_ALLOCATION_UNCERTAIN');
  // An idle ledger need not change its mtime. Fresh provider headers must
  // reconcile exactly to the current period's consumer reservations instead.
  return{reserved:ledger.period===at.slice(0,7)?ledger.reserved:0,period:ledger.period,fullProtectedCredits:p.v6Credits};
}
type Observation={policyId:string;month:string;reserved:number;charged:number;used:number;remaining:number;at:string;endpoint:string;receiptHash:string|null;status:number};
export function accounting(store:Store,at:string,ignoreQuotaId?:string,p?:RecurringPolicy){
  const rows=store.db.prepare("SELECT q.id,q.at,q.credits,q.outcome,o.body FROM quota q LEFT JOIN odds_account_observations o ON o.quota_id=q.id WHERE q.provider='odds' AND q.at LIKE ?"+(p?.account?' AND q.id IN(SELECT quota_id FROM odds_paid_requests WHERE account_id=?)':'')).all(...(p?.account?[`${at.slice(0,7)}%`,p.account.id]:[`${at.slice(0,7)}%`])) as {id:string;at:string;credits:number;outcome:string;body:string|null}[];
  let charged=0,offset=0;const unknown:string[]=[];
  for(const r of rows){if(r.id===ignoreQuotaId)continue;const o=r.body?JSON.parse(r.body) as Observation:null;if(o){charged+=o.charged;offset+=r.credits-o.charged;}else if(r.outcome==='success')charged+=r.credits;else if(r.credits>0)unknown.push(r.id);}
  return{charged,offset,unknown,rows};
}
export function reviewedAccount(store:Store,p:RecurringPolicy,at:string){
  const header=store.get<{remaining:number;used:string|number;at:string}>('quota:odds'),own=accounting(store,at,undefined,p),external=externalAllocation(p,at);
  if(store.get('recurring:uncertain-debit')||own.unknown.length)throw new Error('UNCERTAIN_ACCOUNT_DEBIT');
  if(p.account&&(header as any)?.accountId!==p.account.id)throw Error('PAID_ACCOUNT_HEADER_REQUIRED');
  if(!header||header.at.slice(0,7)!==at.slice(0,7)||ms(header.at)>ms(at)||ms(at)-ms(header.at)>p.accountMaxAgeSeconds*1000)throw new Error('ACCOUNT_EVIDENCE_STALE');
  const used=Number(header.used);if(!Number.isInteger(used)||used<0||!Number.isInteger(header.remaining)||used+header.remaining!==p.planCredits)throw new Error('ACCOUNT_PLAN_OR_HEADERS_CHANGED');
  if(used!==own.charged+external.reserved)throw new Error('UNATTRIBUTED_SHARED_ACCOUNT_USAGE');
  return{...own,used,remaining:header.remaining,externalReserved:external.reserved,protectedCredits:p.v6Credits+p.reserve,
    spendable:Math.max(0,Math.min(header.remaining-p.v6Credits-p.reserve,p.signalsMonthlyCredits-own.charged))};
}
export function recurringBudget(store:Store,p:RecurringPolicy,at:string){
  const account=reviewedAccount(store,p,at),day=at.slice(0,10),key=`recurring:day:${p.id}:${day}`;
  let window=store.get<{baseCredits:number;baseRequests:number;credits:number;requests:number;month:string}>(key);
  if(!window){const today=account.rows.filter(r=>r.at.startsWith(day)),totals={n:today.length,credits:today.reduce((n,r)=>n+r.credits,0)};
    const days=Math.ceil((ms(nextMonth(at))-ms(`${day}T00:00:00Z`))/86400000);
    window={baseCredits:totals.credits,baseRequests:totals.n,credits:Math.min(p.account?.dailyCreditCap??Infinity,Math.ceil(account.spendable/days)),requests:p.dailyRequests,month:at.slice(0,7)};store.set(key,window);
  }
  const today=account.rows.filter(r=>r.at.startsWith(day)),raw=today.reduce((n,r)=>n+r.credits,0),offset=today.reduce((n,r)=>{const o=r.body?JSON.parse(r.body) as Observation:null;return n+(o?r.credits-o.charged:0);},0);
  const newSpend=Math.max(0,raw-window.baseCredits-offset),remaining=Math.max(0,Math.min(window.credits-newSpend,account.spendable));
  return{utcDay:day,utcMonth:at.slice(0,7),accountRemaining:account.remaining,protectedCredits:account.protectedCredits,monthlySignalsCeiling:p.signalsMonthlyCredits,monthlySignalsCharged:account.charged,spendable:account.spendable,
    dailyAllocated:window.credits,dailySpent:newSpend,dailyRemaining:remaining,fullMarketSnapshotsRemaining:Math.floor(remaining/4),
    dailyCreditLimit:window.baseCredits+window.credits+offset,dailyRequestLimit:window.baseRequests+window.requests,offset:account.offset};
}
export function recurringPlan(store:Store,p:RecurringPolicy,at:string){const b=recurringBudget(store,p,at),days=Math.ceil((ms(nextMonth(at))-ms(`${at.slice(0,10)}T00:00:00Z`))/86400000);return{at,authorised:p.ownerApproved,renewal:p.renewal,expiresAt:p.expiresAt,...b,remainingDays:days,
  maximumFullMarketSnapshotsThisPeriod:Math.floor(b.spendable/4),approximateFullMarketSnapshotsPerDay:b.spendable/4/days,
  primary:'T-20 for breadth',secondary:'T-90 when primary coverage has budget',discovery:'Cached zero-credit NBA events; actual price responses discover offered markets',recommendationLimit:null};}

export function recurringHTTP(store:Store,config:Config,policyPath:string,clock:()=>string,options:{shadow?:ShadowScope;fetcher?:Fetcher;oddsId?:string;v16?:{grantPath:string;job:CycleJob;event:Event;owner:string;marketKeys:string[]};multi?:{job:CycleJob;event:Event;owner:string;markets?:Prop[];families?:{family:string;prop:Prop;playerId:string}[];sourceStamps?:{key:string;valueHash:string}[]}}={}){
  if([options.multi,options.v16,options.shadow].filter(Boolean).length>1)throw Error('EXCLUSIVE_ACQUISITION_SCOPE_REQUIRED');
  if(options.multi||options.v16||options.shadow){const view=Object.create(store) as Store;installFence(view,[{name:'experimental-cycle',token:options.multi?.owner??options.v16?.owner??options.shadow!.owner}],clock);store=view;}
  const p=readRecurringPolicy(policyPath,clock()),original=readFileSync(policyPath,'utf8');let captured:{used:number;remaining:number;charged:number;status:number}|null=null;
  const fetcher:Fetcher=async(input,init)=>{const res=await(options.fetcher??fetch)(input,init),used=Number(res.headers.get('x-requests-used')),remaining=Number(res.headers.get('x-requests-remaining')),charged=Number(res.headers.get('x-requests-last'));
    captured=res.headers.has('x-requests-used')&&res.headers.has('x-requests-remaining')&&res.headers.has('x-requests-last')&&[used,remaining,charged].every(n=>Number.isInteger(n)&&n>=0)?{used,remaining,charged,status:res.status}:null;return res;};
  async function get(path:string,query:Record<string,string>,ttl:number,credits:number,fresh=false){
    const v16=options.v16?readV16Grant(options.v16.grantPath,p,clock()):options.shadow?readV16Grant(options.shadow.grantPath,p,clock()):null;const shadow=options.shadow?readShadowAuthority(options.shadow.authorityPath,p,clock()):null;if(v16)installV16Finance(store);
    const extension=options.multi?grantAuthority(store,config.multiBookmaker,options.multi.job,options.multi.event,clock(),p,hash(p),true):null;
    captured=null;const at=clock(),before=Number((store.db.prepare("SELECT coalesce(max(rowid),0) AS n FROM quota WHERE provider='odds'").get() as {n:number}).n);
    let budget:ReturnType<typeof recurringBudget>|null=null;
    if(credits)budget=recurringBudget(store,p,at);
    const today=accounting(store,at,undefined,p).rows.filter(r=>r.at.startsWith(at.slice(0,10))).length;
    const dayWindow=store.get<{baseRequests:number;requests:number}>(`recurring:requests:${p.id}:${at.slice(0,10)}`)??{baseRequests:today,requests:p.dailyRequests};store.set(`recurring:requests:${p.id}:${at.slice(0,10)}`,dayWindow);
    const offset=accounting(store,at,undefined,p).offset,scoped:Config={...config,providers:{...config.providers,odds:{...config.providers.odds,minIntervalSeconds:p.account?.minIntervalSeconds??config.providers.odds.minIntervalSeconds,enabled:true,reserve:credits?p.reserve+p.v6Credits:0,monthlyCredits:p.planCredits+offset,dailyLimit:Math.min(dayWindow.baseRequests+dayWindow.requests,budget?.dailyRequestLimit??Infinity)}}};
    const http=new JsonHTTP(store,scoped,fetcher,clock,(provider,endpoint,cost,now):RequestAllowance=>{
      const current=readRecurringPolicy(policyPath,now);if(readFileSync(policyPath,'utf8')!==original||provider!=='odds')throw new Error('RECURRING_POLICY_CHANGED');externalAllocation(current,now);
      const requested=options.multi?.markets??[],dynamic=!!extension&&requested.length>0&&requested.length<=4&&new Set(requested).size===requested.length&&requested.every(m=>extension.grant.markets.includes(m))&&cost===requested.length&&query.oddsFormat==='decimal'&&query.dateFormat==='iso'&&query.markets===requested.map(m=>marketKeys[m]).join(',');
      const exactKeys=options.v16?.marketKeys??options.shadow?.marketKeys;const v16Allowed=!!v16&&!!exactKeys&&cost===exactKeys.length&&exactKeys.every(k=>v16.marketKeys.includes(k))&&query.markets===exactKeys.join(',')&&(auScope(v16)?query.regions==='au'&&!query.bookmakers:query.bookmakers===v16.bookmakers.join(','))&&query.oddsFormat==='decimal'&&query.dateFormat==='iso';
      const allowed=endpoint==='/v4/sports'&&cost===0||endpoint==='/v4/sports/basketball_nba/events'&&cost===0||!!options.oddsId&&endpoint===`/v4/sports/basketball_nba/events/${options.oddsId}/odds`&&(v16&&auScope(v16)?query.regions==='au'&&!query.bookmakers:query.bookmakers===(v16?v16.bookmakers.join(','):extension?BOOKMAKERS.join(','):'sportsbet'))&&(v16?v16Allowed:extension?dynamic:cost===4&&query.markets==='player_points,player_rebounds,player_assists,player_threes')||!!extension&&extension.grant.allowCatalogue&&!!options.oddsId&&endpoint===`/v4/sports/basketball_nba/events/${options.oddsId}/markets`&&cost===1&&query.bookmakers===BOOKMAKERS.join(',');
      if(!allowed)throw new Error('RECURRING_REQUEST_OUTSIDE_SCOPE');
      if(cost){const active=store.get<{id:string;binding:string}>('recurring:active-policy');if(!active||active.id!==p.id||active.binding!==hash(p))throw new Error('RECURRING_POLICY_NOT_ACTIVATED');const b=recurringBudget(store,p,now);if(b.dailyRemaining<cost)throw new Error('DAILY_CREDIT_BUDGET_EXHAUSTED');if(b.spendable<cost)throw new Error('PROTECTED_ACCOUNT_BUDGET_EXHAUSTED');if(ms(nextMonth(now))-ms(now)<120000)throw new Error('ACCOUNT_RESET_TRANSITION');}
      const ownOffset=accounting(store,now,undefined,p).rows.reduce((n,r)=>{const o=r.body?JSON.parse(r.body) as Observation:null;return n+(o?.policyId===p.id?r.credits-o.charged:0);},0);
      return{...(p.account?{accountId:p.account.id}:{}),id:`recurring:${p.id}:${now.slice(0,7)}`,binding:hash(p),expiresAt:ms(p.expiresAt)<ms(nextMonth(now))?p.expiresAt:nextMonth(now),maxRequests:p.monthlyRequests,maxCredits:p.signalsMonthlyCredits+ownOffset,...(cost?{dailyCreditLimit:recurringBudget(store,p,now).dailyCreditLimit}:{}),...(shadow?{scope:{check:()=>{const x=options.shadow!,current=readShadowAuthority(x.authorityPath,p,clock());if(hash(current)!==hash(shadow)||!v16||v16.codeHash!==current.codeHash||store.get<any>('v16:active-grant')?.grantHash!==hash(v16))throw Error('SHADOW_REVIEW_CHANGED');if(!v16.bookmakers.length||x.marketKeys.some(k=>!v16.marketKeys.includes(k)))throw Error('SHADOW_APPROVED_MARKET_SCOPE');const protectedSet=JSON.parse(readFileSync(v16.protectionPath,'utf8'));if(protectedSet.fixtureIds.includes(x.event.id)||protectedSet.jobIds.includes(x.job.id))throw Error('SHADOW_PROTECTED_FIXTURE');assertShadowAcquisition(store,current,x,clock(),cost);const funding=recurringBudget(store,p,clock()),end=clock().slice(0,10)+'T23:59:59.999Z',reserved=Number(store.db.prepare("SELECT count(*)n FROM recurring_market_jobs WHERE state IN('queued','deferred')AND due_at<=?AND deadline>?").get(end,clock())!.n)*v16.marketKeys.length;if(funding.dailyRemaining<reserved+cost||funding.spendable<reserved+cost)throw Error('SHADOW_PROTECTED_PRODUCTION_BUDGET');},record:(quotaId:string)=>{store.db.prepare('INSERT INTO v16_requests VALUES(?,?,?,?)').run(quotaId,'shadow:'+shadow.id,options.shadow!.job.id,now);}}}:v16?{scope:{check:()=>{const x=options.v16!;const current=readV16Grant(x.grantPath,p,clock());if(!current||hash(current)!==hash(v16))throw Error('V16_GRANT_CHANGED');assertV16Scope(store,current,x.job,x.event,x.owner,clock(),x.marketKeys);},record:(quotaId:string)=>{store.db.prepare('INSERT INTO v16_requests VALUES(?,?,?,?)').run(quotaId,v16.id,options.v16!.job.id,now);}}}:{}),...(extension?{scope:{check:()=>{const m=options.multi!;if(!store.leaseValid('experimental-cycle',m.owner,clock()))throw new Error('MULTI_OWNERSHIP_LOST');const current=grantAuthority(store,config.multiBookmaker,m.job,m.event,clock(),p,hash(p),true);if(hash(current.grant)!==hash(extension.grant))throw new Error('MULTI_GRANT_CHANGED');if(cost){if(m.sourceStamps?.some(p=>hash(store.get(p.key))!==p.valueHash))throw new Error('MULTI_SOURCE_PLAN_CHANGED');const funding=allocationBudget(store,p,now,current);if(!funding.accountFresh||funding.maximumNewPriceCredits<cost)throw new Error('MULTI_QUOTA_ALLOCATION_EXHAUSTED');const families=m.families??[];if(families.length&&requested.some(prop=>!families.some(f=>f.prop===prop&&!familySuppressed(store,m.event.id,f.playerId,prop))))throw new Error('MULTI_CANDIDATE_PLAN_CHANGED');}const usage=store.db.prepare("SELECT count(*) requests,coalesce(sum(CASE WHEN o.body IS NULL THEN q.credits ELSE json_extract(o.body,'$.charged') END),0) credits FROM multi_bookmaker_requests r JOIN quota q ON q.id=r.quota_id LEFT JOIN odds_account_observations o ON o.quota_id=q.id WHERE r.grant_id=?").get(extension.grant.id) as {requests:number;credits:number};if(usage.requests+1>extension.grant.maxRequests||usage.credits+cost>extension.grant.maxCredits)throw new Error('MULTI_FINITE_ALLOWANCE_EXHAUSTED');},record:(quotaId:string)=>{store.db.prepare('INSERT INTO multi_bookmaker_requests VALUES (?,?,?,?)').run(quotaId,extension.grant.id,options.multi!.job.id,now);}}}:{})};
    });
    let result:{body:unknown;receipt:Receipt;cached:boolean}|undefined,error:unknown;
    try{result=await http.get('odds',path,query,ttl,credits,fresh);}catch(e){error=e;}
    if(result?.cached)return result;
    const rows=store.db.prepare("SELECT id,at,credits,outcome FROM quota WHERE provider='odds' AND rowid>? ORDER BY rowid").all(before) as {id:string;at:string;credits:number;outcome:string}[];
    if(rows.length){const q=rows[0],headers=captured as {used:number;remaining:number;charged:number;status:number}|null;
      if(rows.length!==1||!headers||headers.charged>credits||headers.used+headers.remaining!==p.planCredits||q.at.slice(0,7)!==clock().slice(0,7)){
        if(credits||headers&&headers.charged>credits)store.set('recurring:uncertain-debit',{at:clock(),quotaId:q.id,maximumCredits:credits,reason:'Response accounting missing, concurrent or in reset transition'});
        throw new Error('ACCOUNT_RESPONSE_EVIDENCE_UNCERTAIN');
      }
      const observation:Observation={policyId:p.id,month:q.at.slice(0,7),reserved:credits,charged:headers.charged,used:headers.used,remaining:headers.remaining,at:clock(),endpoint:path,receiptHash:result?.receipt.hash??null,status:headers.status};
      store.db.prepare('INSERT OR IGNORE INTO odds_account_observations VALUES (?,?,?,?)').run(hash([q.id,observation]),q.id,observation.at,JSON.stringify(observation));
      reviewedAccount(store,p,clock());
    }
    if(error)throw error;if(!result)throw new Error('ACCOUNT_REQUEST_FAILED');return result;
  }
  return{policy:p,get};
}
