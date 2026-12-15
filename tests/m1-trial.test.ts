import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fixture } from './support/suggestions-fixture';
import { hash,props,type Event } from '../src/core/domain';
import { researchModels } from '../src/research/shadow';
import { retainedRows } from '../src/model-engineering/data';
import { EngineeringJournal } from '../src/model-engineering/journal';
import { M1_VERSION,type M1Artifact } from '../src/model-engineering/m1';
import { trialContext,assertTrialFreshness } from '../src/m1-trial/context';
import { TRIAL_VERSION,trialRouting,trialFreshness,reviewWindow,melbourneMidnight,assertProtocol,type TrialProtocol } from '../src/m1-trial/contracts';
import { trialCodeHash,trialRoot } from '../src/m1-trial/code';
import { installTrial } from '../src/m1-trial/journal';
import { TrialForecaster,generationFeatures,trialIdle,trialWorkReady } from '../src/m1-trial/cycle';
import { productionRouting,legacyProductionRouting } from '../src/production/router';
import { trialReview } from '../src/m1-trial/review';
import { drainTrialRollback } from '../src/m1-trial/rollback';
import { fenceTrialJournal } from '../src/m1-trial/fence';
import { trialCycleDelay } from '../src/m1-trial/service';
import { currentPlayerEvidence,archivePricedCandidates,rankAndIssue,suggestions,dispatchSuggestions } from '../src/suggestions/engine';
import { backup } from 'node:sqlite';
import { EfficientStore } from '../src/research/reliability/store';

test('unchanged stale roster holds do not multiply across forecaster restarts; changed evidence remains visible',()=>{
 const d=setup();try{
  const key=String(d.store.db.prepare("SELECT key FROM meta WHERE key LIKE 'live:roster:%' LIMIT 1").get()!.key),player=d.store.get<any>(key);
  const stale={...player,observedAt:new Date(Date.parse(d.at)-25*3600000).toISOString()};d.store.set(key,stale);
  const count=()=>Number(d.j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n);
  const first=d.forecaster.cycle(d.store,10000,8);assert.equal(first.inserted,0);assert.ok(first.holds?.every(x=>x.reason==='Fresh exact active roster proof required'));assert.equal(count(),4);
  for(let i=0;i<5;i++){d.setAt(new Date(Date.parse(d.at)+1000).toISOString());new TrialForecaster(d.protocol,d.model,d.hybrid,d.j,d.clock).cycle(d.store,10000,8);}
  assert.equal(count(),4);
  d.store.set(key,{...stale,observedAt:new Date(Date.parse(stale.observedAt)-1000).toISOString()});new TrialForecaster(d.protocol,d.model,d.hybrid,d.j,d.clock).cycle(d.store,10000,8);assert.equal(count(),8);
  d.store.set(key,{...player,observedAt:d.at});assert.equal(new TrialForecaster(d.protocol,d.model,d.hybrid,d.j,d.clock).cycle(d.store,10000,8).inserted,4);assert.equal(count(),8);
 }finally{d.closeAll();}
});
function setup(leadMinutes=60){
  const d=fixture(undefined,leadMinutes),dir=mkdtempSync(resolve('.local/m1-trial-test-')),path=dir+'/engineering-shadow.sqlite',j=new EngineeringJournal(path,true,d.clock);
  const prior={rate:.5,priorMinutes:120,excess:.1,minuteSlope:0,attemptRate:.2,makeRate:.35};
  const body:Omit<M1Artifact,'id'>={algorithm:M1_VERSION,seed:2401,trainingCutoff:'2026-10-01T00:00:00Z',dataAsOf:d.at,trainedAt:d.at,trainingMode:'retrospective',trainingOriginHash:hash('TEST-ONLY'),sourceHash:hash('TEST-ONLY statistical code'),featureManifest:['TEST-ONLY isolated mock'],trainingDates:['2026-09-01'],trainingRows:100,priors:Object.fromEntries(props.map(p=>[p,prior])) as M1Artifact['priors'],roleRates:Object.fromEntries(props.map(p=>[p,{low:.2,rotation:.5,high:.7}])) as M1Artifact['roleRates'],minuteResiduals:{low:[-5,0,5],rotation:[-3,0,3],high:[-2,0,2]}};
  const model={...body,id:hash(body)},hybrid={id:hash('TEST-ONLY hybrid'),parameters:{algorithm:'hybrid-quantile-ewa',blendWeight:.25,calibration:{method:'raw'},conditionalExcess:.1,minutes:{ridge:{weights:[30,...Array(12).fill(0)]},playerOffsets:{},residuals:[-3,0,3],quantiles:[.1,.25,.5,.75,.9].map((q,i)=>({base:27+i*1.5,q,trees:[]}))}}};
  const protocolBody:Omit<TrialProtocol,'id'>={version:TRIAL_VERSION,ownerReference:'TEST-ONLY isolated owner authority',instructionHash:hash('TEST-ONLY'),createdAt:d.at,modelId:model.id,statisticalSourceHash:model.sourceHash,codeHash:trialCodeHash(),release:trialRoot,commit:'0'.repeat(40),routing:trialRouting,originalArtifacts:Object.fromEntries(researchModels(d.store).map(m=>[m.prop,m.artifactHash])) as TrialProtocol['originalArtifacts'],hybridArtifactId:hybrid.id,hybridArtifactHash:hash(hybrid),calibration:'RAW_FROZEN',freshness:trialFreshness,qualificationHash:hash('TEST-ONLY qualifier'),configurationHashes:{},classification:'OWNER_AUTHORISED_PROSPECTIVE_NOT_INDEPENDENTLY_VALIDATED',minimumIndependentDates:30,rollback:{marketPlist:'TEST-ONLY original.plist',originalRouterHash:hash('TEST-ONLY router')},additionalPaidAcquisition:false};
  const protocol={...protocolBody,id:hash(protocolBody)};installTrial(j,protocol);j.publish(model);
  const forecaster=new TrialForecaster(protocol,model,hybrid,j,d.clock);
  const window=reviewWindow(d.at,[d.event,{...d.event,id:'TEST-ONLY next fixture',startsAt:new Date(Date.parse(d.event.startsAt)+86400000).toISOString()}]);
  const abody={protocolId:protocol.id,activatedAt:d.at,window,frozen:true as const,marketPID:1,researchPID:2,comparisonPID:3},activation={...abody,id:hash(abody)},marker={enabled:true as const,protocol,activation,journalPath:path};
  d.store.db.exec('CREATE TABLE m1_trial_activations(id TEXT PRIMARY KEY,body TEXT NOT NULL)');d.store.db.prepare('INSERT INTO m1_trial_activations VALUES (?,?)').run(activation.id,JSON.stringify({markerHash:hash(marker)}));
  return{...d,dir,j,forecaster,model,protocol,marker,hybrid,closeAll:()=>{j.close();d.close();rmSync(dir,{recursive:true,force:true});}};
}
test('M1 live routes use immutable matched pre-tip records; 3PM distribution and old objects are unchanged',()=>{
  const d=setup();try{
    const baseline=legacyProductionRouting(d.store,d.at,[d.event.id]);const cycle=d.forecaster.cycle(d.store,10000,8);assert.equal(cycle.inserted,4,JSON.stringify(cycle));
    assert.equal(d.j.db.prepare('SELECT count(*) n FROM m1_trial_ready').get()!.n,3);
    d.store.set('production:m1-trial',d.marker);const r=productionRouting(d.store,d.at,[d.event.id]);assert.equal(r.forecasts.length,4,JSON.stringify(r.decisions));
    assert.equal(hash(r.forecasts.find(f=>f.prop==='threes')),hash(baseline.forecasts.find(f=>f.prop==='threes')));
    for(const f of r.forecasts.filter(f=>f.prop!=='threes')){assert.equal(f.modelVersion,M1_VERSION);assert.doesNotThrow(()=>currentPlayerEvidence(d.store,f,d.at));}
    const shadow=d.j.db.prepare('SELECT body FROM engineering_predictions').all().map(r=>JSON.parse(String(r.body)));assert.equal(shadow.length,4);assert.ok(shadow.every(p=>!p.dispatchAllowed&&!p.productionEnabled));
    assert.equal(d.forecaster.cycle(d.store,10000,8).inserted,0);assert.throws(()=>d.j.db.exec('DELETE FROM m1_trial_ready'),/immutable/);
    assert.throws(()=>assertProtocol({...d.protocol,calibration:'TUNED'} as any),/CHANGED/);
    const report=trialReview(d.store,d.j,d.marker,d.at);assert.equal(report.populations.allProspective,4);assert.equal(report.status,'OBSERVING_FUTURE_OUTCOMES_PENDING');assert.equal(report.confirmedCash.profitAUD,null);assert.equal(report.quality.groups.length,0);
  }finally{d.closeAll();}
});
test('active trial never falls back its missing/stale M1 routes; disabled routing is identical',()=>{
  const d=setup();try{
    const old=productionRouting(d.store,d.at,[d.event.id]);d.store.set('production:m1-trial',d.marker);assert.deepEqual(productionRouting(d.store,d.at,[d.event.id]).forecasts.map(f=>f.prop),['threes']);
    d.forecaster.cycle(d.store,10000,8);const f=productionRouting(d.store,d.at,[d.event.id]).forecasts.find(f=>f.prop==='points')!;
    d.store.set('live:injury:70',{status:'Questionable',observedAt:d.at,source:d.retain({data:[{player:{id:70},status:'Questionable'}]},'https://api.balldontlie.io/nba/v1/player_injuries')});
    assert.throws(()=>assertTrialFreshness(d.store,f,d.at),/REFRESH/);assert.deepEqual(productionRouting(d.store,d.at,[d.event.id]).forecasts.map(f=>f.prop),['threes']);
    d.store.db.prepare("DELETE FROM meta WHERE key='production:m1-trial'").run();assert.equal(hash(productionRouting(d.store,d.at,[d.event.id])),hash(old));assert.throws(()=>currentPlayerEvidence(d.store,f,d.at),/NO_LONGER_ACTIVE/);
  }finally{d.closeAll();}
});
test('material teammate news creates a new immutable revision; refreshes are not new independent forecasts',()=>{
  const d=setup();try{
    d.forecaster.cycle(d.store,10000,8);const before=d.j.db.prepare('SELECT id,body FROM engineering_predictions ORDER BY id').all();
    const later=new Date(Date.parse(d.at)+1000).toISOString();d.setAt(later);const source=d.retain({data:[{player:{id:71},status:'Out'}]},'https://api.balldontlie.io/nba/v1/player_injuries',later);
    const roster=d.retain({data:[{id:71,team:{id:1}}]},'https://api.balldontlie.io/nba/v1/players/active',later);d.store.set('live:roster:71',{playerId:'bdl:nba:player:71',teamId:d.event.homeId,source:roster,observedAt:later});d.store.set('live:injury:71',{status:'Out',observedAt:later,source});
    d.forecaster.cycle(d.store,10000,8);assert.equal(d.j.db.prepare('SELECT count(*) n FROM engineering_predictions').get()!.n,8);
    for(const r of before)assert.equal(d.j.db.prepare('SELECT body FROM engineering_predictions WHERE id=?').get(r.id)!.body,r.body);
    const review=trialReview(d.store,d.j,d.marker,later);assert.equal(review.populations.allProspective,4);assert.equal(review.populations.forecastRevisions,8);
  }finally{d.closeAll();}
});
test('same-UTC-day completed received finals are usable; target/future receipts stay excluded',()=>{
  const d=setup();try{
    const startsAt=new Date(Date.parse(d.at)-4*3600000).toISOString(),received=new Date(Date.parse(d.at)-3600000).toISOString();
    const l={...d.logs[0],event:{...d.event,id:'TEST-ONLY earlier today',startsAt},observedAt:received,source:d.retain({label:'TEST-ONLY same day final'},'https://test.invalid/same-day',received),final:true};d.store.ingest([l],d.at);
    const rows=retainedRows(d.store,d.at),f=generationFeatures(rows,d.at)({event:d.event,playerId:l.playerId,teamId:l.teamId},'points')!;
    assert.ok(f.history.some(r=>r.log.event.id===l.event.id));
    const target={...l,event:d.event,source:d.retain({label:'TEST-ONLY impossible future target outcome'},'https://test.invalid/target',d.at)};assert.throws(()=>d.store.ingest([target],d.at),/chronology/);
    const f2=generationFeatures([...retainedRows(d.store,d.at),{log:target,metadata:target.research!,ref:{id:'TEST-ONLY future',bodyHash:hash(target)}}],d.at)({event:d.event,playerId:l.playerId,teamId:l.teamId},'points')!;assert.ok(!f2.history.some(r=>r.log.event.id===d.event.id));
    const cycle=d.forecaster.cycle(d.store,10000,8);assert.equal(cycle.inserted,4,JSON.stringify(cycle));
  }finally{d.closeAll();}
});
test('source/acquisition ownership and uncertain debits yield cached worker without source mutation',()=>{
  const d=setup();try{const sourceBefore=hash(d.store.db.prepare('SELECT * FROM meta ORDER BY key').all());d.store.acquire('experimental-cycle',d.at,60);assert.equal(trialIdle(d.store,d.at),false);assert.equal(d.forecaster.cycle(d.store).inserted,0);assert.equal(hash(d.store.db.prepare('SELECT * FROM meta ORDER BY key').all()),sourceBefore);}finally{d.closeAll();}
});
test('Melbourne two-complete-day window excludes partial slates and handles daylight savings',()=>{
  const event=(id:string,startsAt:string)=>({id,startsAt,league:'NBA'} as Event);
  const w=reviewWindow('2026-11-24T23:15:00Z',[event('TEST-ONLY1','2026-11-24T23:00:00Z'),event('TEST-ONLY2','2026-11-25T01:00:00Z'),event('TEST-ONLY3','2026-11-26T00:00:00Z'),event('TEST-ONLY4','2026-11-27T00:00:00Z')]);
  assert.deepEqual(w.operatingDates,['2026-11-26','2026-11-27']);assert.deepEqual(w.partialDates,['2026-11-25']);assert.equal(w.endExclusive,'2026-11-27T13:00:00.000Z');
  assert.equal(melbourneMidnight('2026-04-05'),'2026-04-04T13:00:00.000Z');assert.equal(melbourneMidnight('2026-04-06'),'2026-04-05T14:00:00.000Z');
});
test('stopped-market trial rollback rejects live owners/uncertain sends and preserves immutable bodies',()=>{
  const d=setup();try{
    const authority={ownerReference:'TEST-ONLY',protocolId:d.protocol.id,marketPID:123,at:d.at,expiresAt:new Date(Date.parse(d.at)+60000).toISOString()};
    d.store.set('production:m1-trial',d.marker);assert.throws(()=>drainTrialRollback(d.store,authority,d.at,()=>({processPresent:true,labelPresent:false})),/STOPPED/);
    const before=hash(d.store.db.prepare('SELECT id,body FROM experimental_forecasts ORDER BY id').all());const r=drainTrialRollback(d.store,authority,d.at,()=>({processPresent:false,labelPresent:false}));assert.equal(r.sourceRestored,false);assert.equal(d.store.get('production:m1-trial'),null);assert.equal(hash(d.store.db.prepare('SELECT id,body FROM experimental_forecasts ORDER BY id').all()),before);
  }finally{d.closeAll();}
});
test('expired or replaced journal owner cannot publish, including within an open writer transaction',()=>{
  const d=setup();try{
    const set=(token:string,expiresAt:string)=>d.j.db.prepare("INSERT INTO engineering_runtime VALUES ('trial-owner',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({token,expiresAt}));
    set('TEST-ONLY owner',new Date(Date.parse(d.at)+60000).toISOString());const fence=fenceTrialJournal(d.j,'TEST-ONLY owner',d.clock);
    d.j.hold({label:'TEST-ONLY valid owner'},'TEST-ONLY');d.setAt(new Date(Date.parse(d.at)+61000).toISOString());assert.throws(()=>d.j.hold({},'EXPIRED'),/OWNERSHIP_LOST/);
    fence.raw.prepare("UPDATE engineering_runtime SET value=? WHERE key='trial-owner'").run(JSON.stringify({token:'TEST-ONLY replacement',expiresAt:new Date(Date.parse(d.at)+120000).toISOString()}));
    assert.throws(()=>d.j.db.exec('BEGIN IMMEDIATE'),/OWNERSHIP_LOST/);assert.equal(d.j.db.isTransaction,false);assert.equal(d.j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n,1);
  }finally{d.closeAll();}
});
test('changing material news between bounded batches cannot starve later prop targets',()=>{
  const d=setup();try{
    for(let i=0;i<4;i++){const at=new Date(Date.parse(d.at)+i*1000).toISOString();d.setAt(at);const status=i%2?'Questionable':'Available',source=d.retain({data:[{player:{id:70},status}]},'https://api.balldontlie.io/nba/v1/player_injuries',at);d.store.set('live:injury:70',{status,source,observedAt:at});assert.equal(d.forecaster.cycle(d.store,10000,1).inserted,1);}
    assert.equal(d.j.db.prepare('SELECT count(DISTINCT prop) n FROM engineering_predictions').get()!.n,4);
  }finally{d.closeAll();}
});
test('identical relevant facts with later source clocks keep a forecast usable while current freshness still applies',()=>{
  const d=setup();try{d.forecaster.cycle(d.store,10000,8);d.store.set('production:m1-trial',d.marker);const f=productionRouting(d.store,d.at,[d.event.id]).forecasts.find(f=>f.prop==='points')!;
    const at=new Date(Date.parse(d.at)+60000).toISOString();d.setAt(at);const fixture=d.store.get<any>('live:fixture:100'),source=d.retain({data:[d.rawGame],meta:{}},'https://api.balldontlie.io/nba/v1/games',at);d.store.set('live:fixture:100',{...fixture,source});
    d.store.set('live:injuries-complete',{at,source:d.retain({data:[],meta:{}},'https://api.balldontlie.io/nba/v1/player_injuries',at)});assert.doesNotThrow(()=>currentPlayerEvidence(d.store,f,at));
    d.setAt(new Date(Date.parse(at)+4*3600000+1).toISOString());assert.throws(()=>currentPlayerEvidence(d.store,f,d.clock()),/injury|fixture/i);
  }finally{d.closeAll();}
});
test('verified immutable reference cache is restricted to a physically read-only source and remains cutoff-bound',async()=>{
  const d=setup();let ro:EfficientStore|undefined;try{const path=d.dir+'/source-test-only.sqlite';await backup(d.store.db,path);ro=new EfficientStore(path,true);assert.equal(ro.physicalReadOnly,true);assert.throws(()=>ro!.db.prepare("DELETE FROM logs").run(),/readonly/);const f=new TrialForecaster(d.protocol,d.model,d.hybrid,d.j,d.clock);assert.equal(f.cycle(ro,10000,8).inserted,4);assert.equal(f.cycle(ro,10000,8).inserted,0);}finally{ro?.close();d.closeAll();}
});
test('a stale fixture emits one durable hold per evidence revision and recovers after genuine refresh',()=>{
  const d=setup(1200);try{
    const at=new Date(Date.parse(d.at)+7*3600000).toISOString();d.setAt(at);
    for(let i=0;i<3;i++){const r=d.forecaster.cycle(d.store,10000,8);assert.equal(r.inserted,0);assert.equal(r.holds!.length,1);}
    assert.equal(d.j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n,1);
    const source=d.retain({data:[d.rawGame],meta:{}},'https://api.balldontlie.io/nba/v1/games',at);d.store.set('live:fixture:100',{event:d.event,status:'scheduled',source});
    assert.equal(d.forecaster.cycle(d.store,10000,8).inserted,4);assert.equal(d.j.db.prepare('SELECT count(*) n FROM engineering_holds').get()!.n,1);
  }finally{d.closeAll();}
});

test('cached catch-up stays bounded and backs off whenever the source or market owns work',()=>{
 const d=setup();try{const work=d.forecaster.cycle(d.store,10000,1);assert.equal(work.inserted,1);assert.equal(trialCycleDelay(work),1000);d.store.acquire('experimental-cycle',d.at,60);const owned=d.forecaster.cycle(d.store);assert.equal(owned.inserted,0);assert.ok(trialCycleDelay(owned)>=5000);assert.equal(trialCycleDelay({state:'COMPLETE',examined:0}),15000);}finally{d.closeAll();}
});
test('isolated issued recommendations retain the routed M1 PMF and source evidence and cannot issue or send twice',async()=>{
 const d=setup();try{d.forecaster.cycle(d.store,10000,8);d.store.set('production:m1-trial',d.marker);
  const issued=rankAndIssue(d.store,d.config,d.quotes,d.terms,d.at,d.clock),rows=suggestions(d.store),m1=rows.filter(s=>s.quote.prop!=='threes');
  assert.ok(issued.issued>0);assert.ok(m1.length>0,'A TEST-ONLY M1 candidate must pass the unchanged qualifier');
  for(const s of m1){assert.equal(s.forecast.modelVersion,M1_VERSION);assert.equal((s.forecast.inputs as any).trialId,d.protocol.id);assert.ok(s.issueEvidence);const r=d.j.db.prepare('SELECT body FROM m1_trial_ready WHERE event_id=? AND player_id=? AND prop=?').get(s.quote.event.id,s.quote.playerId,s.quote.prop);assert.equal(hash(s.forecast.distribution),hash(JSON.parse(String(r!.body)).forecast.distribution));}
  assert.equal(rankAndIssue(d.store,d.config,d.quotes,d.terms,d.at,d.clock).issued,0);
  assert.ok((await dispatchSuggestions(d.store,d.config,d.transport,d.clock)).accepted>0);const sent=d.sends();assert.equal((await dispatchSuggestions(d.store,d.config,d.transport,d.clock)).accepted,0);assert.equal(d.sends(),sent);
 }finally{d.closeAll();}
});

test('physical read-only forecasting progresses during source ownership without mutating source; delivery still blocks',async()=>{
 const d=setup();let ro:EfficientStore|undefined;
 try{
  const path=d.dir+'/source.sqlite';await backup(d.store.db,path);ro=new EfficientStore(path,true);
  const {DatabaseSync}=await import('node:sqlite');const writer=new DatabaseSync(path);writer.exec('PRAGMA journal_mode=WAL');
  writer.prepare('INSERT INTO leases VALUES (?,?,?)').run('reliable-source-task','SOURCE-OWNER',new Date(Date.parse(d.at)+60000).toISOString());
  assert.equal(trialIdle(ro,d.at),false);assert.equal(trialWorkReady(ro,d.at),true);
  const result=d.forecaster.cycle(ro,10000,8);assert.equal(result.inserted,4,JSON.stringify(result));
  assert.equal(writer.prepare("SELECT token FROM leases WHERE name='reliable-source-task'").get()!.token,'SOURCE-OWNER');
  assert.throws(()=>ro!.db.exec('DELETE FROM leases'),/readonly/i);
  writer.prepare('INSERT INTO leases VALUES (?,?,?)').run('experimental-cycle','MARKET-OWNER',new Date(Date.parse(d.at)+60000).toISOString());
  assert.equal(trialWorkReady(ro,d.at),false);assert.equal(d.forecaster.cycle(ro,10000,8).inserted,0);writer.close();
 }finally{ro?.close();d.closeAll();}
});

test('market retains one paid snapshot while M1 refresh finishes, then evaluates it without another paid call',async()=>{
 const {policyFixture}=await import('./support/recurring-fixture'),{recurringCycle}=await import('../src/suggestions/recurring');const d=setup(20),p=policyFixture(d.store);let used=32,paid=0;
 d.store.set('production:m1-trial',d.marker);p.setAt(d.at);
 const fetcher=async(input:string|URL)=>{const u=new URL(input),price=u.pathname.endsWith('/odds');if(price){used+=4;paid++;}return Response.json(price?{...d.rawOdds,bookmakers:d.rawOdds.bookmakers.map(b=>({...b,markets:b.markets.map(m=>({...m,last_update:p.clock()}))}))}:u.pathname.endsWith('/events')?[{id:d.rawOdds.id,sport_key:d.rawOdds.sport_key,commence_time:d.event.startsAt,home_team:d.event.home,away_team:d.event.away}]:[],{headers:{'x-requests-used':String(used),'x-requests-remaining':String(500-used),'x-requests-last':price?'4':'0'}});};
 const run=()=>{d.setAt(p.clock());return recurringCycle(d.store,{...d.config,providers:p.config.providers},p.path,{clock:p.clock,fetcher,transport:d.transport});};
 try{let discovery=await run();if(discovery.state==='account_refreshed'){p.tick();discovery=await run();}assert.equal(discovery.state,'fixture_discovered');p.tick();const wait=await run();assert.equal(wait.state,'forecast_refresh_pending',JSON.stringify(wait));assert.equal(paid,1);assert.equal(d.store.db.prepare("SELECT count(*)n FROM recurring_market_jobs WHERE state='observed'").get()!.n,1);
 d.forecaster.cycle(d.store,10000,8);p.tick();assert.equal((await run()).state,'complete');assert.equal(paid,1);
 }finally{d.j.close();p.close();rmSync(d.dir,{recursive:true,force:true});}
});

test('restarting catch-up skips already-current live wrappers but refreshes after genuine context news',()=>{const d=setup();try{d.forecaster.cycle(d.store,10000,8);const restarted=new TrialForecaster(d.protocol,d.model,d.hybrid,d.j,d.clock),r=restarted.cycle(d.store,10000,8);assert.equal(r.inserted,0);assert.equal(r.examined,1);const later=new Date(Date.parse(d.at)+1000).toISOString();d.setAt(later);const source=d.retain({data:[{player:{id:70},status:'Questionable'}]},'https://api.balldontlie.io/nba/v1/player_injuries',later);d.store.set('live:injury:70',{status:'Questionable',observedAt:later,source});assert.equal(restarted.cycle(d.store,10000,8).inserted,4);}finally{d.closeAll();}});

test('deadline preparation prioritises earliest fixture while alternating batches advance later fixtures',async()=>{const d=setup(110);try{const {bdlEvent}=await import('../src/providers/balldontlie');const raw={...d.rawGame,id:101,datetime:new Date(Date.parse(d.event.startsAt)+600000).toISOString()},event=bdlEvent(raw),source=d.retain({data:[raw],meta:{}},'https://api.balldontlie.io/nba/v1/games');d.store.set('live:fixture:101',{event,source,status:'scheduled'});for(let i=0;i<24;i++)d.forecaster.cycle(d.store,10000,1);const rows=d.j.db.prepare('SELECT event_id,count(*)n FROM engineering_predictions GROUP BY event_id').all();assert.equal(rows.length,2);assert.ok(rows.every(r=>r.n===4));const first=d.j.db.prepare('SELECT event_id FROM engineering_predictions ORDER BY rowid LIMIT 1').get()!;assert.equal(first.event_id,d.event.id);}finally{d.closeAll();}});

test('a completed early fixture cannot claim slate completion or impose idle delays on ten later fixtures',async()=>{
 const d=setup(110);try{
  d.forecaster.cycle(d.store,10000,8);
  const frozen=String(d.j.db.prepare('SELECT body FROM engineering_predictions ORDER BY rowid LIMIT 1').get()!.body);
  const {bdlEvent}=await import('../src/providers/balldontlie');
  for(let i=1;i<=10;i++){const raw={...d.rawGame,id:100+i,datetime:new Date(Date.parse(d.event.startsAt)+i*600000).toISOString()},event=bdlEvent(raw),source=d.retain({data:[raw],meta:{}},'https://api.balldontlie.io/nba/v1/games');d.store.set('live:fixture:'+raw.id,{event,source,status:'scheduled'});}
  let delayMs=0,finished=false;
  for(let i=0;i<100;i++){const r=d.forecaster.cycle(d.store,10000,1);delayMs+=trialCycleDelay(r);const n=Number(d.j.db.prepare('SELECT count(*)n FROM engineering_predictions').get()!.n);if(r.state==='COMPLETE')assert.equal(n,44,'a focused pass cannot publish whole-slate completion');if(n===44&&r.state==='COMPLETE'){finished=true;break;}}
  assert.ok(finished,'bounded independent cursors must finish the eleven-fixture sweep');
  assert.ok(delayMs<180000,'known catch-up must not repeatedly take15second idle sleeps');
  assert.equal(String(d.j.db.prepare('SELECT body FROM engineering_predictions ORDER BY rowid LIMIT 1').get()!.body),frozen);
  assert.equal(trialCycleDelay({state:'YIELDED',examined:0,fairTraversalPending:true}),1000);
  assert.equal(trialCycleDelay({state:'YIELDED',examined:0,fairTraversalPending:false}),15000);
 }finally{d.closeAll();}
});

test('captured current-priced M1 targets get alternating catch-up batches without starving normal slate work',async()=>{
 const {OpportunityJournal}=await import('../src/opportunities/journal'),{opportunityId,familyId}=await import('../src/opportunities/engine'),{liveForecastPriorities}=await import('../src/opportunities/priority');const d=setup(),prior=process.env.EDGELAB_OPPORTUNITY_JOURNAL,path=d.dir+'/TEST-ONLY-opportunities.sqlite',j=new OpportunityJournal(path);process.env.EDGELAB_OPPORTUNITY_JOURNAL=path;
 try{const q=d.quotes.find(q=>q.prop==='points')!,body={at:d.at,opportunityId:opportunityId(q),familyId:familyId(q),quote:q,quoteHash:hash(q),forecastId:null,forecastHash:null,metrics:null,gates:[],authorityError:'NO_CURRENT_FORECAST',classification:'DATA_HOLD' as const,sourceKind:'LIVE_STAGE' as const};j.append([{...body,id:hash(body)}]);assert.equal(liveForecastPriorities(d.store,d.at).size,1);assert.equal(d.forecaster.cycle(d.store,10000,1).inserted,1);const first=JSON.parse(String(d.j.db.prepare('SELECT body FROM engineering_predictions ORDER BY rowid LIMIT 1').get()!.body));assert.equal(first.prop,'points');assert.equal(d.forecaster.cycle(d.store,10000,1).inserted,1);const second=JSON.parse(String(d.j.db.prepare('SELECT body FROM engineering_predictions ORDER BY rowid DESC LIMIT 1').get()!.body));assert.notEqual(second.prop,'points');assert.equal(liveForecastPriorities(d.store,new Date(Date.parse(d.at)+181000).toISOString()).size,0);
 }finally{j.close();if(prior===undefined)delete process.env.EDGELAB_OPPORTUNITY_JOURNAL;else process.env.EDGELAB_OPPORTUNITY_JOURNAL=prior;d.closeAll();}
});

test('mixed retained batch issues ready genuine-shaped offers while other M1 targets refresh without another paid request or duplicate send',async()=>{
 const {policyFixture}=await import('./support/recurring-fixture'),{recurringCycle}=await import('../src/suggestions/recurring'),{generateExperimentalForecasts}=await import('../src/suggestions/forecasts');const d=setup(),p=policyFixture(d.store);let paid=0,calls=0,used=32;
 try{const secondSource=d.retain({data:[{id:71,first_name:'TEST-ONLY',last_name:'SECOND',team:{id:1}}],meta:{}},'https://api.balldontlie.io/nba/v1/players/active','2026-11-22T05:00:00.000Z');d.store.set('live:roster:71',{playerId:'bdl:nba:player:71',player:'TEST-ONLY SECOND',teamId:d.event.homeId,source:secondSource,observedAt:'2026-11-22T05:00:00.000Z'});const history=d.retain({label:'TEST-ONLY second-player history'},'/TEST-ONLY/history','2026-11-22T05:00:00.000Z','TEST-ONLY');d.store.ingest(d.logs.map(l=>({...l,playerId:'bdl:nba:player:71',player:'TEST-ONLY SECOND',source:history,observedAt:'2026-11-22T05:00:00.000Z'})),d.at);generateExperimentalForecasts(d.store,d.event.id,d.at);assert.equal(d.forecaster.cycle(d.store,10000,4).inserted,4);d.store.set('production:m1-trial',d.marker);
 const event={id:d.rawOdds.id,sport_key:d.rawOdds.sport_key,commence_time:d.event.startsAt,home_team:d.event.home,away_team:d.event.away},fetcher=async(input:string|URL)=>{calls++;const url=new URL(input),price=url.pathname.endsWith('/odds');if(price){paid++;used+=4;}return Response.json(price?{...d.rawOdds,bookmakers:d.rawOdds.bookmakers.map(b=>({...b,markets:b.markets.map(m=>({...m,last_update:p.clock(),outcomes:[...m.outcomes,...m.outcomes.map(o=>({...o,description:'TEST-ONLY SECOND'}))]}))}))}:url.pathname.endsWith('/events')?[event]:[],{headers:{'x-requests-used':String(used),'x-requests-remaining':String(500-used),'x-requests-last':price?'4':'0'}});},run=()=>{d.setAt(p.clock());return recurringCycle(d.store,{...d.config,providers:p.config.providers},p.path,{clock:p.clock,fetcher,transport:d.transport});};
 assert.equal((await run()).state,'fixture_discovered');p.tick();const first=await run();assert.equal(first.state,'forecast_refresh_pending',JSON.stringify(first));assert.ok(suggestions(d.store).length>0,'ready production3PM must not wait for missing M1 targets');assert.equal(paid,1);const before=suggestions(d.store).length,beforeSends=d.sends(),beforeCalls=calls;p.setAt(new Date(Date.parse(p.clock())+5000).toISOString());assert.equal((await run()).state,'forecast_refresh_pending');assert.equal(calls,beforeCalls);assert.equal(suggestions(d.store).length,before);assert.equal(d.sends(),beforeSends);d.forecaster.cycle(d.store,10000,8);p.setAt(new Date(Date.parse(p.clock())+5000).toISOString());assert.equal((await run()).state,'complete');assert.equal(paid,1);assert.equal(new Set(suggestions(d.store).map(r=>hash([r.quote.event.id,r.quote.playerId,r.quote.prop]))).size,suggestions(d.store).length);
 }finally{p.close();d.j.close();rmSync(d.dir,{recursive:true,force:true});}
});

test('review scheduling defers expensive diagnostics during catch-up and protected stages without moving the trial window',async()=>{const{reviewMayRun,cachedTrialReviewCurrent}=await import('../src/m1-trial/review-scheduling');const d=setup();try{const before=hash(d.marker);assert.equal(reviewMayRun(d.store,{state:'YIELDED',examined:4},d.at),false);assert.equal(reviewMayRun(d.store,{state:'COMPLETE'},d.at),true);d.store.db.prepare("INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,'queued',?,NULL)").run('TEST-ONLY-REVIEW',d.event.id,'T-20',new Date(Date.parse(d.at)+600000).toISOString(),new Date(Date.parse(d.at)+900000).toISOString(),'{}');assert.equal(reviewMayRun(d.store,{state:'COMPLETE'},d.at),false);assert.equal(cachedTrialReviewCurrent(d.store,d.j,d.marker,d.at),false);assert.equal(hash(d.marker),before);}finally{d.closeAll();}});

test('bounded engineering grading cursor remains fair and source corrections append after payload retrieval is restricted',()=>{const d=setup();try{d.forecaster.cycle(d.store,10000,8);const finalAt='2026-11-22T11:00:00.000Z',source=d.retain({label:'TEST-ONLY bounded grade final'},'/TEST-ONLY/final',finalAt,'TEST-ONLY');d.store.ingest([{...d.logs[0],event:d.event,source,observedAt:finalAt,stats:{points:22,rebounds:6,assists:4,threes:2}}],finalAt);d.setAt(finalAt);for(let n=0;n<4;n++)assert.equal(d.j.grade(d.store,1).examinedLimit,1);assert.equal(d.j.db.prepare('SELECT count(*)n FROM engineering_grades').get()!.n,4);const ids=d.j.db.prepare('SELECT id FROM engineering_grades ORDER BY id').all();const later='2026-11-22T11:01:00.000Z',revision=d.retain({label:'TEST-ONLY corrected final'},'/TEST-ONLY/final',later,'TEST-ONLY');d.store.ingest([{...d.logs[0],event:d.event,source:revision,observedAt:later,stats:{points:23,rebounds:7,assists:5,threes:3}}],later);d.setAt(later);for(let n=0;n<4;n++)d.j.grade(d.store,1);assert.equal(d.j.db.prepare('SELECT count(*)n FROM engineering_grades').get()!.n,8);for(const id of ids)assert.ok(d.j.db.prepare('SELECT id FROM engineering_grades WHERE id=?').get(id.id!));}finally{d.closeAll();}});

test('bounded BAU review child computes from detached read-only stores without changing source, ownership or issued evidence',async()=>{const{boundedTrialReview}=await import('../src/m1-trial/review-worker');const d=setup();try{d.forecaster.cycle(d.store,10000,4);d.store.set('production:m1-trial',d.marker);const path=d.dir+'/TEST-ONLY-source.sqlite';await backup(d.store.db,path);const before=hash(d.j.db.prepare('SELECT *FROM engineering_predictions ORDER BY id').all()),task=boundedTrialReview({sourcePath:path,journalPath:d.dir+'/engineering-shadow.sqlite',protocolId:d.protocol.id},15000),result=await task.done;assert.equal(result.ok,true,result.reason);assert.equal(result.report.protocolId,d.protocol.id);assert.equal(result.report.activation.id,d.marker.activation.id);assert.equal(hash(d.j.db.prepare('SELECT *FROM engineering_predictions ORDER BY id').all()),before);assert.equal(d.j.db.prepare('SELECT count(*)n FROM m1_trial_reviews').get()!.n,0);assert.equal(d.store.db.prepare('SELECT count(*)n FROM experimental_suggestions').get()!.n,0);}finally{d.closeAll();}});

test('target inference keeps its allowance after slow fixture preparation',()=>{const d=setup();const raw=d.store.db;let delayed=false;try{d.store.db=new Proxy(raw,{get(t,k){if(k==='prepare')return(sql:string)=>{const q=t.prepare(sql);if(!/key LIKE 'live:fixture:/.test(sql))return q;return new Proxy(q,{get(st,key){const v=Reflect.get(st,key,st);if(key==='all')return(...args:any[])=>{if(!delayed){delayed=true;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2100);}return(v as any).apply(st,args);};return typeof v==='function'?v.bind(st):v;}});};const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});const result=d.forecaster.cycle(d.store,100,1);assert.equal(delayed,true);assert.ok(result.examined!>0,'preparation must not exhaust target allowance');}finally{d.store.db=raw;d.closeAll();}});

test('changed quota invalidates review cache before any historical candidate JSON scan',async()=>{const{cachedTrialReviewCurrent}=await import('../src/m1-trial/review-scheduling');const d=setup(),raw=d.store.db;try{const at=new Date(Date.parse(d.marker.activation.window.endExclusive)+86400000).toISOString(),reportAt=new Date(Date.parse(at)-3600000).toISOString();d.j.db.prepare('INSERT INTO m1_trial_reviews VALUES(?,?,?)').run('TEST-ONLY-REVIEW',reportAt,JSON.stringify({protocolId:d.protocol.id,activation:{id:d.marker.activation.id}}));d.store.db.prepare('INSERT INTO quota VALUES(?,?,?,?,?)').run('TEST-ONLY-CHANGED-QUOTA','odds',at,0,'success');d.store.db=new Proxy(raw,{get(t,k){if(k==='prepare')return(sql:string)=>{if(/FROM experimental_candidates/.test(sql))throw Error('UNBOUNDED_CANDIDATE_READ_REACHED');return t.prepare(sql);};const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});assert.equal(cachedTrialReviewCurrent(d.store,d.j,d.marker,at),false);}finally{d.store.db=raw;d.closeAll();}});

test('actual-work progress renews a live lease repeatedly and never resurrects expired ownership',async()=>{const{progressKeeper}=await import('../src/m1-trial/progress');let elapsed=0,expires=90000,renewals=0;const progress=progressKeeper(()=>{if(elapsed>=expires)throw Error('EXPIRED_OWNER');expires=elapsed+90000;renewals++;},()=>{},()=>elapsed,10000);for(let i=0;i<12;i++){elapsed+=15000;progress('source-row',1);}assert.equal(renewals,12);elapsed=expires;assert.throws(()=>progress('source-row',1),/EXPIRED_OWNER/);});

test('forecast preparation starts before T12 acquisition without admitting expired or distant work',async()=>{const{scheduledPreparationEvents}=await import('../src/m1-trial/cycle');const d=setup();try{for(const[id,minutes,state]of[['TEST-WARM',25,'queued'],['TEST-DISTANT',40,'queued'],['TEST-EXPIRED',-20,'expired']]as const)d.store.db.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,NULL)').run(id,id,'T-12h',new Date(Date.parse(d.at)+minutes*60000).toISOString(),new Date(Date.parse(d.at)+(minutes+15)*60000).toISOString(),state,JSON.stringify({event:{...d.event,id}}));assert.deepEqual([...scheduledPreparationEvents(d.store,d.at)],['TEST-WARM']);}finally{d.closeAll();}});

test('bounded child reuses genuine unchanged BAU report with its original clock and body',async()=>{const{boundedTrialReview}=await import('../src/m1-trial/review-worker');const d=setup();try{d.store.set('production:m1-trial',d.marker);d.store.db.exec('CREATE TABLE IF NOT EXISTS confirmed_placement_receipts(id TEXT PRIMARY KEY,at TEXT,body TEXT)');const at=new Date(Date.parse(d.marker.activation.window.endExclusive)+86400000).toISOString(),report=trialReview(d.store,d.j,d.marker,at);d.j.db.prepare('INSERT INTO m1_trial_reviews VALUES(?,?,?)').run(report.id,report.at,JSON.stringify(report));const path=d.dir+'/TEST-ONLY-cached-source.sqlite';await backup(d.store.db,path);const task=boundedTrialReview({sourcePath:path,journalPath:d.dir+'/engineering-shadow.sqlite',protocolId:d.protocol.id},15000),result=await task.done;assert.equal(result.ok,true,result.reason);assert.equal(result.cached,true);assert.deepEqual(result.report,JSON.parse(JSON.stringify(report)));assert.equal(d.j.db.prepare('SELECT count(*)n FROM m1_trial_reviews').get()!.n,1);}finally{d.closeAll();}});
