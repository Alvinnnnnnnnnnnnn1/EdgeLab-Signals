import{isPaperMode}from'../injury-paper/experiment';
import{recoverZeroCreditStatus}from'./request-recovery';
import{transitionMarketJob,expireMarketJobs,acquisitionFailure}from'./acquisition-evidence';
import {protectedMarketWork} from './background-budget';
import {preAcquisitionRefresh,ForecastRefreshHandoff,forecastSetSignature,materialRefreshTargets,retainedRefreshStatus} from './forecast-handoff';
import {sameFixtureTeams} from '../providers/nba-teams';
import{seedAU,fairJobs}from'../au-intelligence/runtime';import{acquisitionQuery,auScope,stageCurrent}from'../au-intelligence/policy';import{captureAU}from'../au-intelligence/evidence';
import{recommendationMode,seedInjuryRefresh,seedStaleInjuryRetry}from'../injury-paper/experiment';
import{seedConditionalV16}from'../v16/scheduling';
import{readV16Grant,v16GrantPath,eventInV16Scope}from'../v16/authority';
import{requestPlan}from'../v16/planner';
import{evaluateV16Snapshot}from'../v16/stage';
import {persistNormalizationExclusions} from '../opportunities/journal';
import{slatePlan}from'../multi-bookmaker/planner';
import {runMultiStage,multiClaimed,multiTarget} from '../multi-bookmaker/runtime';
import {marketForecasts} from '../production/router';
import {Store} from '../core/store';
import{EfficientStore}from'../research/reliability/store';
import {hash,ms,nowISO,type Event,type Receipt,type Terms,type Quote} from '../core/domain';
import type {Config} from '../core/config';
import type {Fetcher} from '../providers/http';
import {normalizeOdds,marketKeys} from '../providers/odds';
import {Telegram,dispatchTelegramStatus} from '../core/telegram';
import {notificationWindow,researchSchedule} from '../research/schedule';
import {buildSportsbetRegistry} from './cycle';
import {upcomingFixtures,fixtureProof,retained,generateExperimentalForecasts,experimentalForecasts,SUGGESTION_POLICY} from './forecasts';
import {rankAndIssue,dispatchSuggestions,settleSuggestions,scoreExperimentalForecasts,currentPlayerEvidence} from './engine';
import {recurringHTTP,recurringBudget,readRecurringPolicy,type RecurringPolicy} from './recurring-policy';

type Job={id:string;event_id:string;stage:string;due_at:string;deadline:string;state:string;body:string;error:string|null};
type Body={retainedRefresh?:{sourceHash:string;forecastSignature:string;until:string};event:Event;m1RefreshYieldedFor?:string;preparationStartedAt?:string;v16?:{grantId:string;marketKeys:string[];bookmakers:string[]};manualVerification?:boolean;retryAt?:string;discovery?:Receipt;oddsId?:string;lastPrice?:Receipt;selection?:unknown;reservationFloor?:number;requestStartedAt?:string;accountFreshnessRetry?:boolean;lastAcquisitionFailure?:{at:string;reason:string;detail?:string}};
/** One retained paid snapshot may wait for an immutable refresh only while
 * the ORIGINAL quote and stage clocks leave a full scheduler tick. */
export function retainedPriceWait(quotes:Quote[],missingKnownForecast:boolean,at:string,deadline:string){
 const until=Math.min(ms(deadline),...quotes.map(q=>Math.min(ms(q.expiresAt),ms(q.quotedAt)+180000,ms(q.event.startsAt)-120000)));
 return missingKnownForecast&&quotes.length>0&&until-ms(at)>5000;
}
export function hasForecastHistory(store:Store,q:Quote,at:string){
 if(store.db.prepare('SELECT id FROM experimental_forecasts WHERE event_id=? AND player_id=? AND prop=? LIMIT 1').get(q.event.id,q.playerId,q.prop))return true;
 const n=store.db.prepare("SELECT count(DISTINCT event_id)n FROM logs WHERE player_id=? AND observed_at<=? AND event_id!=? AND json_extract(body,'$.final')=1 AND json_extract(body,'$.participated')=1 AND json_extract(body,'$.minutes')>0 AND json_extract(body,'$.event.startsAt')<? AND json_extract(body,'$.stats."+q.prop+"') IS NOT NULL").get(q.playerId,at,q.event.id,at);return Number(n?.n??0)>=10;
}

export function seedRecurringJobs(store:Store,at:string,earlyFixtureId?:string){
  for(const fixture of upcomingFixtures(store,at)){
    for(const minutes of [90,20]){const due=new Date(ms(fixture.event.startsAt)-minutes*60000).toISOString(),deadline=new Date(minutes===90?ms(due)+15*60000:ms(fixture.event.startsAt)-120000).toISOString();
      store.db.prepare("INSERT OR IGNORE INTO recurring_market_jobs VALUES (?,?,?,?,?,'queued',?,NULL)").run(hash([hash(fixture.event),minutes]),fixture.event.id,`T-${minutes}`,due,deadline,JSON.stringify({event:fixture.event}));
    }
    if(fixture.event.id===earlyFixtureId){store.db.prepare("INSERT OR IGNORE INTO recurring_market_jobs VALUES (?,?,?,?,?,'queued',?,NULL)").run(hash([hash(fixture.event),'early']),fixture.event.id,'early',at,new Date(Math.min(ms(at)+15*60000,ms(fixture.event.startsAt)-120000)).toISOString(),JSON.stringify({event:fixture.event,manualVerification:true}));}
  }
}
function termsEvidence(store:Store,at:string){const terms=store.get<{terms:Terms[]}>('suggestions:terms')?.terms;if(!terms||terms.length!==4)throw new Error('SPORTSBET_TERMS_MISSING');for(const t of terms){retained(store,t.source,at);if(ms(at)-ms(t.source.retrievedAt)>30*86400000)throw new Error('SPORTSBET_TERMS_STALE');}return terms;}
export function evaluationInputVersion(store:Store){return hash([store.db.prepare('SELECT max(rowid) AS n FROM logs').get(),store.db.prepare('SELECT count(*) AS n FROM experimental_forecasts').get(),store.db.prepare('SELECT count(*) AS n FROM experimental_candidates').get()]);}
export function* completedForecasts(store:Store,at:string){
 const body=store.db.prepare("SELECT body FROM experimental_forecasts WHERE id=?");
 for(const row of store.db.prepare("SELECT id FROM experimental_forecasts WHERE json_extract(body,'$.event.startsAt')<? ORDER BY at,id").iterate(at))yield JSON.parse(String(body.get(row.id!)!.body));
}
/** Scoring reads one immutable snapshot; its existing health/report writes
 * remain on the supplied legitimate writer, never the read-only handle. */
export function scoringReadView(reader:EfficientStore,owner:Store):Store{
 const db=new Proxy(reader.db,{get(t,k){if(k==='prepare')return(sql:string)=>/^\s*INSERT OR IGNORE INTO research_grades\b/i.test(sql)?owner.db.prepare(sql):t.prepare(sql);const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});
 return new Proxy(reader,{get(t,k){if(k==='db')return db;if(k==='set')return(key:string,value:unknown)=>{if(!key.startsWith('experimental:model-health:'))throw Error('UNEXPECTED_SCORE_WRITE');owner.set(key,value);};const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});
}
export function reconcileHypothetical(store:Store,at:string){
  const settlement=settleSuggestions(store,at),version=evaluationInputVersion(store);
  if(store.get('recurring:evaluation-version')!==version){try{const path=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')?.file??''),reader=path?new EfficientStore(path,true):store;let report;try{if(path)reader.db.exec('BEGIN DEFERRED');report=scoreExperimentalForecasts(path?scoringReadView(reader as EfficientStore,store):store,at,completedForecasts(reader,at));}finally{if(path)reader.close();}store.set('recurring:evaluation-version',version);store.set('recurring:evaluation',{at,report});}catch{store.set('recurring:evaluation-error',{at,reason:'BACKEND_EVALUATION_FAILED; acquisition and outcome grading remain independent'});}}
  return settlement;
}
export async function recurringCycle(store:Store,config:Config,policyPath:string,options:{clock?:()=>string;fetcher?:Fetcher;transport?:Telegram;earlyFixtureId?:string}={}){
  const clock=options.clock??nowISO,startedAt=clock(),result:Record<string,unknown>={at:startedAt,state:'waiting',networkRequests:0};
  if(config.operatingMode==='disabled')return Object.assign(result,{state:'disabled'});
  // Grading precedes all policy and acquisition checks, including expiry.
  result.grading=settleSuggestions(store,startedAt);
  // Grading may be slow. Admission and authority use the actual current clock.
  const at=clock();
  if(!config.liveSuggestionsEnabled)return Object.assign(result,{state:'new_suggestions_disabled'});
  const lease=store.acquire('experimental-cycle',at,150);if(!lease)return Object.assign(result,{state:'busy'});
  const before=Number((store.db.prepare("SELECT count(*) AS n FROM quota WHERE provider='odds'").get() as {n:number}).n);
  let selected:Job|undefined;
  const updateJob=(job:Job,state:string,body:Body,error:string|null=null)=>transitionMarketJob(store,job,state,body,error,clock());
  try{
    const policy=readRecurringPolicy(policyPath,clock()),recovered=recoverZeroCreditStatus(store,policy,lease,clock()),activeV16=readV16Grant(v16GrantPath(),policy,clock());if(recovered.length)result.requestRecovery=recovered;if(!seedAU(store,activeV16,at))seedRecurringJobs(store,at,options.earlyFixtureId);seedInjuryRefresh(store,at);seedStaleInjuryRetry(store,at);seedConditionalV16(store,activeV16,at,policy.accountMaxAgeSeconds,policy.account?.minIntervalSeconds??config.providers.odds.minIntervalSeconds);
    expireMarketJobs(store,at);
    for(const job of store.db.prepare("SELECT * FROM recurring_market_jobs WHERE state='requesting'").all() as unknown as Job[]){
      if(multiClaimed(store,job.id)){store.db.prepare("UPDATE recurring_market_jobs SET state='observed' WHERE id=? AND state='requesting'").run(job.id);continue;}
      const b=JSON.parse(job.body) as Body,rows=store.db.prepare("SELECT q.id,q.outcome,o.body FROM quota q LEFT JOIN odds_account_observations o ON o.quota_id=q.id WHERE q.provider='odds' AND q.rowid>? ORDER BY q.rowid LIMIT 2").all(b.reservationFloor??Number.MAX_SAFE_INTEGER) as {id:string;outcome:string;body:string|null}[];
      if(!rows.length){updateJob(job,'queued',b,'Recovered before transport reservation');continue;}
      const observation=rows.length===1&&rows[0].body?JSON.parse(rows[0].body) as {receiptHash:string|null;endpoint:string}:null;
      if(!observation?.receiptHash||observation.endpoint!==`/v4/sports/basketball_nba/events/${b.oddsId}/odds`)throw new Error('INTERRUPTED_MARKET_REQUEST_REQUIRES_ACCOUNT_RECONCILIATION');
      const sources=store.db.prepare('SELECT body FROM source_receipts WHERE hash=?').all(observation.receiptHash) as {body:string}[];
      b.lastPrice=sources.map(r=>JSON.parse(r.body) as Receipt).filter(r=>r.provider==='odds'&&ms(r.retrievedAt)>=ms(b.requestStartedAt??job.due_at)).sort((a,c)=>ms(c.retrievedAt)-ms(a.retrievedAt))[0];
      if(!b.lastPrice)throw new Error('INTERRUPTED_MARKET_SOURCE_EVIDENCE_MISSING');updateJob(job,'observed',b,'Recovered genuine response; no repeated paid request');
    }
    const jobs=store.db.prepare("SELECT * FROM recurring_market_jobs WHERE state IN ('queued','deferred','observed') AND due_at<=? AND deadline>? ORDER BY CASE stage WHEN 'T-20' THEN 0 WHEN 'T-90' THEN 1 ELSE 2 END,deadline,id").all(at,at) as unknown as Job[];
    selected=(auScope(activeV16)?fairJobs(store,jobs):jobs).find(j=>{if(auScope(activeV16)&&!stageCurrent(j,at))return false;const b=JSON.parse(j.body) as Body;return!b.retryAt||ms(b.retryAt)<=ms(at);});
    if(selected&&multiTarget(store,config,selected,JSON.parse(selected.body).event,at)){const marker=store.get<{operatingDate?:string}>('multi:active-release');if(marker?.operatingDate){const plan=slatePlan(store,config,policy,marker.operatingDate,at),next=jobs.find(j=>j.id===plan.next?.jobId);if(next)selected=next;}}
    if(!selected){
      // An observed receipt waiting for its retry owns the time budget.
      // Do not run population/report work while acquisition or delivery is protected.
      if(protectedMarketWork(store,clock()))return Object.assign(result,{state:'waiting_for_market_retry'});
      // Initial/ongoing prospective forecasts are independent of market funding.
      const next=upcomingFixtures(store,at).find(f=>ms(f.event.startsAt)-ms(at)<=24*3600000&&!store.get(`suggestions:forecast-complete:${SUGGESTION_POLICY}:${hash(f.event)}`));
      if(next&&researchSchedule(at).activeWindow){if(config.multiBookmaker.codeEnabled){result.state='full_slate_research_required';result.forecasts='EXISTING_BOUNDED_RESEARCH_CHILD';}else{try{const f=generateExperimentalForecasts(store,next.event.id,at,clock);store.set(`suggestions:forecast-complete:${SUGGESTION_POLICY}:${hash(next.event)}`,{at:clock(),...f});result.forecasts=f;}catch{result.forecasts='CURRENT_SOURCE_EVIDENCE_REQUIRED';}}}
      if(store.get<any>('production:m1-trial')?.enabled){const fixtures=upcomingFixtures(store,clock());if(fixtures.length){if(isPaperMode(store)){const now=clock(),fingerprint=hash([fixtures.map(f=>f.event),store.db.prepare('SELECT max(rowid)n FROM logs').get()!.n,store.get<any>('live:injuries-complete')?.at]),previous=store.get<any>('paper:population-sweep'),fresh=!previous||previous.fingerprint!==fingerprint&&ms(now)-ms(previous.startedAt)>=60000,state=fresh?{fingerprint,startedAt:now,next:previous?.next??0,done:[]as string[]}:previous,target=fixtures[state.next%fixtures.length];marketForecasts(store,clock(),[target.event.id],{name:'experimental-cycle',token:lease,deferReport:true},clock);state.next++;state.done=[...new Set([...state.done,target.event.id])];store.set('paper:population-sweep',state);if(state.done.length<fixtures.length&&ms(clock())-ms(state.startedAt)<90000&&result.state==='waiting')result.state='paper_population_pending';}else marketForecasts(store,clock(),[fixtures[0].event.id],{name:'experimental-cycle',token:lease},clock);}}
      return result;
    }
    if(auScope(activeV16))store.set('au:last-attempt:'+selected.id,{at:clock()});
    const body=JSON.parse(selected.body) as Body,current=upcomingFixtures(store,at).find(f=>f.event.id===selected!.event_id);
    if(!current||hash(current.event)!==hash(body.event)){updateJob(selected,'expired',body,'Fixture canceled or rescheduled');return Object.assign(result,{state:'fixture_changed'});}
    if(ms(selected.deadline)-ms(at)<60000){updateJob(selected,'expired',body,'Insufficient time for fresh acquisition and delivery');return Object.assign(result,{state:'deadline_expired'});}
    const window=notificationWindow(at,new Date(ms(body.event.startsAt)-120000).toISOString());
    if(window.quiet&&!auScope(activeV16)){body.retryAt=window.nextAt;updateJob(selected,ms(window.nextAt)>=ms(selected.deadline)?'expired':'deferred',body,'MELBOURNE_QUIET_HOURS');return Object.assign(result,{state:'quiet_hours'});}
    const v16Grant=activeV16;
    const multi=v16Grant&&eventInV16Scope(v16Grant,body.event)?null:await runMultiStage(store,config,policyPath,selected,body.event,lease,{clock,fetcher:options.fetcher});if(multi)return Object.assign(result,multi);
    if(v16Grant&&eventInV16Scope(v16Grant,body.event)&&!v16Grant.stages.includes(selected.stage as any)&&!body.lastPrice){updateJob(selected,'complete',body,'V16_OPTIONAL_STAGE_NOT_AUTHORISED_MAIN_T20_PRIORITY');return Object.assign(result,{state:'optional_stage_omitted'});}
    fixtureProof(store,current.event,current.source,at);const terms=termsEvidence(store,at);
    if(!auScope(v16Grant)&&!experimentalForecasts(store,[body.event.id]).some(f=>hash(f.event)===hash(body.event))){if(config.multiBookmaker.codeEnabled)return Object.assign(result,{state:'full_slate_research_required',forecasts:'EXISTING_BOUNDED_RESEARCH_CHILD'});const f=generateExperimentalForecasts(store,body.event.id,at,clock);result.forecasts=f;if(!f.inserted&&!f.existing)throw new Error('INSUFFICIENT_PLAYER_FORECAST_EVIDENCE');}
    const candidates=marketForecasts(store,at,[body.event.id],{name:'experimental-cycle',token:lease,deferReport:auScope(v16Grant)},clock).filter(f=>hash(f.event)===hash(body.event)&&f.n>=10&&(isPaperMode(store)||f.currentSeasonGames>=5&&f.expectedMinutes>=18&&f.minutesSD<=6)&&!f.teamChanged);
    if(auScope(v16Grant)&&!body.lastPrice){const preparation=preAcquisitionRefresh(store.get('production:routing-latest'),clock(),selected.deadline,body.preparationStartedAt);if(preparation.pending){body.preparationStartedAt=preparation.startedAt;if(preparation.wait){body.retryAt=preparation.retryAt;updateJob(selected,'deferred',body,'M1_STAGE_PREPARATION_PENDING');return Object.assign(result,{state:'forecast_refresh_pending',preparation:'KNOWN_M1_CONTEXT_REFRESH_BEFORE_PRICE'});}}}
    if(!auScope(v16Grant)&&!body.lastPrice&&!candidates.some(f=>{try{currentPlayerEvidence(store,f,at);return true;}catch{return false;}}))throw new Error('INSUFFICIENT_CURRENT_PLAYER_EVIDENCE');
    if(body.lastPrice&&body.retainedRefresh){const status=retainedRefreshStatus(body.retainedRefresh,body.lastPrice.hash,candidates,clock());if(status!=='REEVALUATE'){if(status==='EXPIRED'){updateJob(selected,'expired',body,'M1_REFRESH_DID_NOT_COMPLETE_BEFORE_ORIGINAL_PRICE_EXPIRY');return Object.assign(result,{state:'forecast_refresh_expired',selection:body.selection});}body.retryAt=new Date(ms(clock())+5000).toISOString();updateJob(selected,'observed',body,'M1_REFRESH_UNCHANGED_NO_SNAPSHOT_REPLAY');return Object.assign(result,{state:'forecast_refresh_pending',selection:body.selection});}}
    const finishObservation=async(receipt:Receipt,raw:unknown)=>{
      if(body.v16){if(auScope(v16Grant)){captureAU(store,raw,receipt,clock(),{oddsId:body.oddsId!,startsAt:body.event.startsAt});store.set('au:last-fixture:'+body.event.id,{retrievedAt:receipt.retrievedAt,sourceHash:receipt.hash});if(selected!.stage==='T-3m'){updateJob(selected!,'complete',{...body,lastPrice:receipt},'CLOSING_RESEARCH_ONLY_NO_ISSUANCE');result.state='complete';result.researchOnly=true;return;}}if(!v16Grant||v16Grant.id!==body.v16.grantId)throw Error('V16_RETAINED_GRANT_CHANGED');let evaluated:ReturnType<typeof evaluateV16Snapshot>;try{evaluated=evaluateV16Snapshot(store,config,raw,receipt,body.event,body.discovery!,selected!.id,v16Grant,body.v16.marketKeys,lease,clock,body.m1RefreshYieldedFor===receipt.hash,{deferPostIssueWork:true});}catch(e){if(!(e instanceof ForecastRefreshHandoff))throw e;body.lastPrice=receipt;body.m1RefreshYieldedFor=receipt.hash;body.retryAt=new Date(ms(clock())+20000).toISOString();updateJob(selected!,'observed',body,e.message);result.state='forecast_refresh_pending';return;}if('complete'in evaluated){const delivered=await dispatchSuggestions(store,config,options.transport??new Telegram(config,store,options.fetcher,clock),clock);result.delivery=delivered;evaluated=evaluated.complete();}body.lastPrice=receipt;body.selection=evaluated.selection;const refreshTargets=materialRefreshTargets(store.get('production:routing-latest')),missing=evaluated.quotes.filter(q=>q.prop!=='threes'&&refreshTargets.has([q.event.id,q.playerId,q.prop].join('|'))&&!evaluated.forecasts.some(f=>f.event.id===q.event.id&&f.playerId===q.playerId&&f.prop===q.prop));if(retainedPriceWait(missing,missing.length>0,clock(),selected!.deadline)){body.retainedRefresh={sourceHash:receipt.hash,forecastSignature:forecastSetSignature(candidates),until:new Date(Math.min(ms(selected!.deadline),Math.max(...missing.map(q=>Math.min(ms(q.expiresAt),ms(q.quotedAt)+180000,ms(q.event.startsAt)-120000))))).toISOString()};body.retryAt=new Date(ms(clock())+5000).toISOString();updateJob(selected!,'observed',body,'M1_REFRESH_IN_PROGRESS_RETAINED_PRICE');result.state='forecast_refresh_pending';result.selection=evaluated.selection;return;}store.set('suggestions:last-market',{at:clock(),source:receipt,quotes:evaluated.quotes.length,bookmakers:body.v16.bookmakers,marketKeys:body.v16.marketKeys});updateJob(selected!,'complete',body,evaluated.quotes.length?null:'NO_EXACT_CURRENT_MARKETS');result.state='complete';result.selection=evaluated.selection;return;}
      const registry=buildSportsbetRegistry(store,raw as Parameters<typeof buildSportsbetRegistry>[1],body.event.id,body.discovery!,clock()),normalized=normalizeOdds(raw,receipt,registry,terms,'sportsbet',true);
      body.lastPrice=receipt;persistNormalizationExclusions(store,receipt.hash,normalized.exclusions,{name:'experimental-cycle',token:lease},clock);
      const current=marketForecasts(store,clock(),[body.event.id]);
      const missing=normalized.quotes.filter(q=>q.prop!=='threes'&&!current.some(f=>f.event.id===q.event.id&&f.playerId===q.playerId&&f.prop===q.prop)&&hasForecastHistory(store,q,clock())&&ms(q.expiresAt)>ms(clock())+5000);
      const selection=rankAndIssue(store,config,normalized.quotes,terms,clock(),clock,{name:'experimental-cycle',token:lease});body.selection=selection;
      if(store.get<any>('production:m1-trial')?.enabled&&retainedPriceWait(missing,missing.length>0,clock(),selected!.deadline)){
        body.retryAt=new Date(ms(clock())+5000).toISOString();updateJob(selected!,'observed',body,'M1_REFRESH_IN_PROGRESS_RETAINED_PRICE');result.selection=selection;result.state='forecast_refresh_pending';return;
      }
      store.set('suggestions:last-market',{at:clock(),source:receipt,quotes:normalized.quotes.length,exclusions:normalized.exclusions,bookmaker:'sportsbet'});
      updateJob(selected!,'complete',body,normalized.quotes.length?null:'NO_EXACT_CURRENT_MARKETS');result.selection=selection;result.state='complete';
    };
    if(body.lastPrice){retained(store,body.lastPrice,at);const raw=JSON.parse((store.db.prepare('SELECT body FROM receipts WHERE hash=?').get(body.lastPrice.hash) as {body:string}).body);await finishObservation(body.lastPrice,raw);return result;}
    const budgetAt=clock(),recent=store.db.prepare("SELECT max(at) AS at FROM quota WHERE provider='odds'").get() as {at:string|null};
    if(recent.at&&ms(budgetAt)-ms(recent.at)<(policy.account?.minIntervalSeconds??config.providers.odds.minIntervalSeconds)*1000)return Object.assign(result,{state:'cooldown'});
    let budget:ReturnType<typeof recurringBudget>;
    try{budget=recurringBudget(store,policy,budgetAt);}catch(e){
      const reason=e instanceof Error?e.message:'';
      if(['ACCOUNT_EVIDENCE_STALE','UNATTRIBUTED_SHARED_ACCOUNT_USAGE','ACCOUNT_PLAN_OR_HEADERS_CHANGED'].includes(reason)){
        const response=await recurringHTTP(store,config,policyPath,clock,{fetcher:options.fetcher}).get('/v4/sports',{},0,0,true);result.accountEvidence=response.receipt;result.state='account_refreshed';return result;
      }throw e;
    }
    result.budget=budget;
    if(budget.dailyRemaining<4){body.retryAt=new Date(ms(`${at.slice(0,10)}T00:00:00Z`)+86400000).toISOString();updateJob(selected,'deferred',body,'DAILY_OR_PROTECTED_CREDIT_BUDGET');return Object.assign(result,{state:'budget_exhausted'});}
    if(selected.stage==='T-90'){
      const primary=Number((store.db.prepare("SELECT count(*) AS n FROM recurring_market_jobs WHERE stage='T-20' AND state IN ('queued','deferred') AND due_at LIKE ? AND deadline>?").get(`${at.slice(0,10)}%`,at) as {n:number}).n);
      if(budget.dailyRemaining<4+Math.min(primary*4,budget.dailyRemaining)){body.retryAt=new Date(ms(at)+5*60000).toISOString();updateJob(selected,'deferred',body,'CREDITS_RESERVED_FOR_PRIMARY_T20_COVERAGE');return Object.assign(result,{state:'primary_coverage_reserved'});}
    }
    if(!body.discovery||ms(at)-ms(body.discovery.retrievedAt)>=900000){
      const page=await recurringHTTP(store,config,policyPath,clock,{fetcher:options.fetcher}).get('/v4/sports/basketball_nba/events',{},900,0);
      if(!Array.isArray(page.body))throw new Error('NBA_DISCOVERY_SCHEMA_ERROR');const matches=page.body.filter(e=>e.sport_key==='basketball_nba'&&sameFixtureTeams(e,body.event)&&e.commence_time.slice(0,10)===body.event.startsAt.slice(0,10)&&ms(e.commence_time)>=ms(body.event.startsAt)&&ms(e.commence_time)-ms(body.event.startsAt)<=15*60000);
      if(matches.length!==1||!/^[a-zA-Z0-9_-]+$/.test(matches[0].id))throw new Error('EXACT_BOOKMAKER_FIXTURE_MISSING');
      body.discovery=page.receipt;body.oddsId=matches[0].id;updateJob(selected,'queued',body);
      if(!page.cached)return Object.assign(result,{state:'fixture_discovered'});
    }
    let requestMarkets=Object.values(marketKeys)as string[],requestBooks=['sportsbet'];if(v16Grant&&eventInV16Scope(v16Grant,body.event)){const primary=Number(store.db.prepare("SELECT count(*)n FROM recurring_market_jobs WHERE stage IN('T-20','T-15') AND state IN('queued','deferred')AND due_at LIKE ? AND deadline>? AND id!=?").get(at.slice(0,10)+'%',at,selected.id)!.n),plan=requestPlan({budget:budget.dailyRemaining,primaryCreditsPerStage:policy.account?8:4,primaryStages:primary,stage:selected.stage as any,bookmakers:v16Grant.bookmakers.length,keys:v16Grant.marketKeys,secondsToTip:(ms(body.event.startsAt)-ms(clock()))/1000,eligibilityChanged:selected.stage==='T-5',significantCandidate:selected.stage==='T-5'});if(!plan.funded)throw Error(plan.reason);requestMarkets=plan.marketKeys;requestBooks=v16Grant.bookmakers;body.v16={grantId:v16Grant.id,marketKeys:requestMarkets,bookmakers:requestBooks};}
    // Exactly one current price observation serves discovery, selection and send
    // revalidation. Do not pay for an immediate identical second refresh.
    body.reservationFloor=Number((store.db.prepare("SELECT coalesce(max(rowid),0) AS n FROM quota WHERE provider='odds'").get() as {n:number}).n);body.requestStartedAt=clock();updateJob(selected,'requesting',body);
    try{
      const response=await recurringHTTP(store,config,policyPath,clock,{fetcher:options.fetcher,oddsId:body.oddsId,...(body.v16?{v16:{grantPath:v16GrantPath()!,job:selected,event:body.event,owner:lease,marketKeys:requestMarkets}}:{})}).get(`/v4/sports/basketball_nba/events/${body.oddsId}/odds`,acquisitionQuery(v16Grant,requestBooks,requestMarkets),120,requestMarkets.length,!auScope(v16Grant));
      body.lastPrice=response.receipt;updateJob(selected,'observed',body);await finishObservation(response.receipt,response.body);
    }catch(e){
      const debit=store.db.prepare("SELECT o.body FROM quota q JOIN odds_account_observations o ON o.quota_id=q.id WHERE q.rowid>? AND q.provider='odds' ORDER BY q.rowid DESC LIMIT 1").get(body.reservationFloor??Number.MAX_SAFE_INTEGER) as {body:string}|undefined;
      const paid=debit&&Number(JSON.parse(debit.body).charged)>0;
      body.lastAcquisitionFailure={at:clock(),reason:'ACQUISITION_OR_PRICE_EVIDENCE_FAILED',detail:acquisitionFailure(e)};updateJob(selected,body.lastPrice||paid?'blocked':'deferred',{...body,retryAt:new Date(ms(clock())+5*60000).toISOString()},'ACQUISITION_OR_PRICE_EVIDENCE_FAILED');throw e;
    }
  }catch(e){const message=e instanceof Error?e.message:'RECURRING_CYCLE_FAILED';result.state='blocked';result.reason=/^[A-Z][A-Z0-9_ ;:-]+$/.test(message)?message:'SOURCE_OR_ACCOUNT_EVIDENCE_REQUIRED';
    if(selected&&(!multiClaimed(store,selected.id)||store.leaseValid('experimental-cycle',lease,clock()))){const current=store.db.prepare('SELECT body,state FROM recurring_market_jobs WHERE id=?').get(selected.id) as {body:string;state:string};if(!['complete','blocked','expired'].includes(current.state)){const body=JSON.parse(current.body) as Body;body.lastAcquisitionFailure={at:clock(),reason:String(result.reason),detail:acquisitionFailure(e)};const noReservation=body.reservationFloor!==undefined&&!store.db.prepare("SELECT id FROM quota WHERE provider='odds'AND rowid>? LIMIT 1").get(body.reservationFloor);const recoverAccount=message==='ACCOUNT_EVIDENCE_STALE'&&!body.lastPrice&&!body.accountFreshnessRetry&&noReservation;if(recoverAccount){body.accountFreshnessRetry=true;result.state='account_refresh_required';}body.retryAt=new Date(ms(clock())+(recoverAccount?1000:5*60000)).toISOString();updateJob(selected,'deferred',body,String(result.reason));}}
  }finally{
    try{const earlyAccepted=Number((result.delivery as {accepted?:number}|undefined)?.accepted??0);result.delivery=selected&&multiClaimed(store,selected.id)&&!store.leaseValid('experimental-cycle',lease,clock())?{state:'ownership_lost'}:await dispatchSuggestions(store,config,options.transport??new Telegram(config,store,options.fetcher,clock),clock);if(earlyAccepted&&result.delivery)(result.delivery as any).accepted=Number((result.delivery as any).accepted??0)+earlyAccepted;}catch{const accepted=Number((result.delivery as {accepted?:number}|undefined)?.accepted??0);result.delivery={state:'dispatch_error',...(accepted?{accepted}:{})};}
    try{result.operationalDelivery=await dispatchTelegramStatus(store,config,options.transport??new Telegram(config,store,options.fetcher,clock),{clock});}catch{result.operationalDelivery={state:'dispatch_error'};}
    result.at=clock();result.networkRequests=Number((store.db.prepare("SELECT count(*) AS n FROM quota WHERE provider='odds'").get() as {n:number}).n)-before;
    if(!selected||!multiClaimed(store,selected.id)||store.leaseValid('experimental-cycle',lease,clock()))store.set('recurring:last-run',result);store.release('experimental-cycle',lease);
  }
  return result;
}
