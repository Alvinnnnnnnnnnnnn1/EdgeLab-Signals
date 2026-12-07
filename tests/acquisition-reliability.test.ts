import test from 'node:test';import assert from 'node:assert/strict';
import {sameTeamName,sameFixtureTeams} from '../src/providers/nba-teams';
import {exactEvent} from '../src/providers/identity';
import {fixture} from './support/suggestions-fixture';
import {buildSportsbetRegistry} from '../src/suggestions/cycle';
import {rankAndIssue,dispatchSuggestions} from '../src/suggestions/engine';
import {protectedMarketWork,nextMarketDelay} from '../src/suggestions/background-budget';
import {watchDiagnostic} from '../src/suggestions/diagnostic-watchdog';
import {shouldHandoffForecastRefresh} from '../src/suggestions/forecast-handoff';
import {hash} from '../src/core/domain';

test('explicit NBA aliases remain bound to exact canonical IDs, league and home/away',()=>{
 for(const [id,a,b]of [['13','LA Clippers','Los Angeles Clippers'],['14','LA Lakers','Los Angeles Lakers'],['21','OKC Thunder','Oklahoma City Thunder']]){
  assert.ok(sameTeamName(a,b,'bdl:nba:team:'+id,'NBA'));assert.ok(sameTeamName(b,a,'bdl:nba:team:'+id,'NBA'));assert.equal(sameTeamName(a,b,'bdl:nba:team:1','NBA'),false);assert.equal(sameTeamName(a,b,'bdl:nba:team:'+id,'NBL'),false);
 }
 assert.equal(sameTeamName('Clippers','LA Clippers','bdl:nba:team:13','NBA'),false);
 const e={league:'NBA',home:'Minnesota Timberwolves',away:'LA Clippers',homeId:'bdl:nba:team:18',awayId:'bdl:nba:team:13'};
 assert.ok(sameFixtureTeams({home_team:e.home,away_team:'Los Angeles Clippers'},e));assert.equal(sameFixtureTeams({home_team:'Los Angeles Clippers',away_team:e.home},e),false);
});
test('registry and exact-event normalization accept an alias while preserving original discovery bytes, ID and clock bounds',()=>{
 const d=fixture();try{
  const event={...d.event,homeId:'bdl:nba:team:18',awayId:'bdl:nba:team:13',home:'Minnesota Timberwolves',away:'LA Clippers'};
  const source=d.retain({data:[{...d.rawGame,home_team:{id:18,full_name:event.home},visitor_team:{id:13,full_name:event.away}}],meta:{}},'https://api.balldontlie.io/nba/v1/games');
  d.store.set('live:fixture:100',{event,source,status:'scheduled'});
  const raw={...d.rawOdds,home_team:event.home,away_team:'Los Angeles Clippers',commence_time:new Date(Date.parse(event.startsAt)+600000).toISOString(),bookmakers:[]};
  const discovery=d.retain([{id:raw.id,sport_key:raw.sport_key,home_team:raw.home_team,away_team:raw.away_team,commence_time:raw.commence_time}],'https://api.the-odds-api.com/v4/sports/basketball_nba/events',d.at,'odds');
  const before=d.store.db.prepare('SELECT body FROM receipts WHERE hash=?').get(discovery.hash)!.body;
  const registry=buildSportsbetRegistry(d.store,raw,event.id,discovery,d.at);assert.deepEqual(exactEvent(registry,raw,true),event);
  assert.equal(d.store.db.prepare('SELECT body FROM receipts WHERE hash=?').get(discovery.hash)!.body,before);
  for(const change of [{id:'wrong'},{home_team:'Houston Rockets'},{away_team:'Los Angeles Lakers'},{commence_time:new Date(Date.parse(event.startsAt)+960000).toISOString()},{commence_time:new Date(Date.parse(event.startsAt)-60000).toISOString()}])assert.throws(()=>exactEvent(registry,{...raw,...change},true));
 }finally{d.close();}
});
test('final source rejection retains exact predicate and does not send, increment attempts or change immutable message',async()=>{
 const d=fixture();try{rankAndIssue(d.store,d.config,d.quotes,d.terms,d.clock());const before=d.store.db.prepare('SELECT id,body FROM experimental_outbox').all();d.store.set('live:injury:70',{status:'Out',observedAt:d.clock(),source:d.terms[0].source});await dispatchSuggestions(d.store,d.config,d.transport,d.clock);assert.equal(d.sends(),0);
  const rows=d.store.db.prepare('SELECT state,attempts,message_id,error FROM experimental_outbox WHERE state!=\'consolidated\'').all();assert.ok(rows.length);assert.ok(rows.every(r=>r.state==='expired'&&r.attempts===0&&r.message_id===null&&String(r.error).startsWith('FINAL_VALIDATION_REJECTED:')));assert.ok(rows.every(r=>String(r.error)!=='FINAL_VALIDATION_REJECTED:UNKNOWN_FINAL_VALIDATION_FAILURE'));assert.deepEqual(d.store.db.prepare('SELECT id,body FROM experimental_outbox').all(),before);
 }finally{d.close();}
});
test('background admission and wake time respect original jobs, retry windows and delivery priority without mutation',()=>{
 const d=fixture();try{const due=new Date(Date.parse(d.at)+12000).toISOString(),end=new Date(Date.parse(due)+900000).toISOString();d.store.db.prepare('INSERT INTO recurring_market_jobs VALUES(?,?,?,?,?,?,?,?)').run('TEST-job',d.event.id,'T-20',due,end,'queued','{}',null);const before=d.store.db.prepare('SELECT * FROM recurring_market_jobs').all();assert.equal(nextMarketDelay(d.store,new Date(Date.parse(due)+1000).toISOString(),61000),61000);assert.ok(protectedMarketWork(d.store,d.at));assert.ok(Math.abs(nextMarketDelay(d.store,d.at,60000)-12000)<1);
 d.store.db.prepare('UPDATE recurring_market_jobs SET body=?').run(JSON.stringify({retryAt:new Date(Date.parse(d.at)+45000).toISOString()}));assert.ok(Math.abs(nextMarketDelay(d.store,d.at,60000)-45000)<1);
 d.store.db.prepare('DELETE FROM recurring_market_jobs').run();assert.equal(nextMarketDelay(d.store,d.at,60000),60000);assert.equal(protectedMarketWork(d.store,d.at),false);rankAndIssue(d.store,d.config,d.quotes,d.terms,d.clock());assert.equal(protectedMarketWork(d.store,d.at),true);assert.equal(before.length,1);
 }finally{d.close();}
});
test('watchdog stops only the registered diagnostic incarnation and cancellation leaves it untouched',async()=>{
 let identity:string|null='owned-child',stops=0;watchDiagnostic(123,15,()=>identity,()=>{stops++;return true;});await new Promise(r=>setTimeout(r,35));assert.equal(stops,1);
 const cancel=watchDiagnostic(123,15,()=>identity,()=>{stops++;return true;});cancel();await new Promise(r=>setTimeout(r,35));assert.equal(stops,1);
 watchDiagnostic(123,15,()=>identity,()=>{stops++;return true;});identity='replacement-child';await new Promise(r=>setTimeout(r,35));assert.equal(stops,1);
});
test('refresh handoff is once-per-receipt, requires a genuine material-context refresh, and never delays a usable forecast or extends TTL',()=>{
 const d=fixture();try{const routing={decisions:[{route:'m1-hold',reason:'M1_MATERIAL_CONTEXT_CHANGED_REFRESH_REQUIRED'}]},held={...d.fs[0],inputs:{...d.fs[0].inputs,injuryPaper:{state:'HELD'}}}as any,q=d.quotes.filter(q=>q.prop!=='threes');
 assert.ok(shouldHandoffForecastRefresh(routing,[held],q,d.at,false));assert.equal(shouldHandoffForecastRefresh(routing,[held],q,d.at,true),false);assert.equal(shouldHandoffForecastRefresh(routing,d.fs,q,d.at,false),false);assert.equal(shouldHandoffForecastRefresh({decisions:[{route:'m1-hold',reason:'INJURY_PAPER_HOLD'}]},[held],q,d.at,false),false);assert.equal(shouldHandoffForecastRefresh(routing,[held],q,new Date(Date.parse(d.at)+130000).toISOString(),false),false);
 }finally{d.close();}
});

test('a genuinely CPU-blocked diagnostic child leaves coordinator timers responsive and exits on the owned watchdog',async()=>{
 const {spawn}=await import('node:child_process');const child=spawn(process.execPath,['-e','process.stdout.write("ready\\n");for(;;){}'],{stdio:['ignore','pipe','ignore']});
 try{
  await new Promise<void>((resolve,reject)=>{child.stdout!.once('data',()=>resolve());child.once('error',reject);});
  let ticks=0;const started=performance.now(),interval=setInterval(()=>ticks++,10),cancel=watchDiagnostic(child.pid!,100);
  const result=await new Promise<{code:number|null;signal:string|null}>((resolve,reject)=>{const limit=setTimeout(()=>{child.kill('SIGTERM');reject(Error('TEST watchdog did not bound diagnostic'));},3000);child.once('exit',(code,signal)=>{clearTimeout(limit);resolve({code,signal});});});
  clearInterval(interval);cancel();assert.equal(result.signal,'SIGTERM');assert.ok(ticks>=2);assert.ok(performance.now()-started<2500);
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}
});

test('cached child resumes one detached research unit under genuine test ownership without issuing, delivering or reserving credits',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs'),{join,resolve}=await import('node:path'),{backup,DatabaseSync}=await import('node:sqlite'),{spawn}=await import('node:child_process'),{archivePricedCandidates}=await import('../src/suggestions/engine');
 const d=fixture(),dir=mkdtempSync(resolve('.local/acquisition-child-TEST-ONLY-')),source=join(dir,'source.sqlite'),opportunity=join(dir,'opportunities.sqlite');
 try{
  archivePricedCandidates(d.store,d.quotes,d.at,d.fs);const count=Number(d.store.db.prepare('SELECT count(*) n FROM experimental_candidates').get()!.n);assert.ok(count>1);const token=d.store.acquire('recurring-market-worker',new Date().toISOString(),150)!;await backup(d.store.db,source);
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,EDGELAB_OPPORTUNITY_JOURNAL:opportunity,EDGELAB_V16_JOURNAL:''};
  const run=async()=>{const child=spawn(process.execPath,['--import','tsx',resolve('src/suggestions/cached-market-child.ts'),source,token],{env,stdio:['ignore','ignore','pipe']});let error='';child.stderr!.on('data',b=>error+=b);await new Promise<void>((res,rej)=>{const timeout=setTimeout(()=>{child.kill('SIGTERM');rej(Error('TEST child timeout'));},12000);child.once('error',rej);child.once('exit',code=>{clearTimeout(timeout);code===0?res():rej(Error('TEST child failed: '+error));});});};
  await run();let j=new DatabaseSync(opportunity,{readOnly:true});assert.equal(JSON.parse(String(j.prepare("SELECT value FROM runtime WHERE key='researchCursor'").get()!.value)),1);j.close();await run();j=new DatabaseSync(opportunity,{readOnly:true});assert.equal(JSON.parse(String(j.prepare("SELECT value FROM runtime WHERE key='researchCursor'").get()!.value)),2);assert.ok(j.prepare('SELECT kind FROM evaluations').all().every(r=>r.kind==='HISTORICAL_RESEARCH'));j.close();
  const db=new DatabaseSync(source,{readOnly:true});assert.equal(db.prepare('SELECT count(*) n FROM experimental_suggestions').get()!.n,0);assert.equal(db.prepare('SELECT count(*) n FROM experimental_outbox').get()!.n,0);assert.equal(db.prepare('SELECT count(*) n FROM quota').get()!.n,0);assert.equal(db.prepare('SELECT count(*) n FROM experimental_candidates').get()!.n,count);db.close();
 }finally{d.close();rmSync(dir,{recursive:true,force:true});}
});
