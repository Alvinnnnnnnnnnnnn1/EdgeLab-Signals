import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Store,type Outcome} from '../src/core/store';
import {hash} from '../src/core/domain';
import {fixture} from './support/suggestions-fixture';
import {readBetLog} from '../src/suggestions/bet-log';
import {originOf,readPerformance,performanceView} from '../src/dashboard/performance';
import {readOperations,freshness} from '../src/dashboard/operations';
import {versionedExport} from '../src/dashboard/export';

function issued(d:ReturnType<typeof fixture>,name:string,v:string|null,options:any={}) {
  const f={...d.fs[0],modelVersion:v??undefined,inputs:{...d.fs[0].inputs,artifact:{}}};
  const s={id:hash(['TEST-ONLY dashboard issue',name]),at:d.at,quote:{...d.quotes[0],decimalOdds:2.2},forecastId:f.id,forecast:f,win:.7,push:0,terms:d.terms[0],...options};
  d.store.db.prepare('INSERT INTO experimental_suggestions VALUES(?,?,?,?)').run(s.id,s.at,options.family??'TEST-ONLY-family-'+name,JSON.stringify(s));d.store.db.prepare('INSERT INTO experimental_outbox(id,at,body,binding,state,next_at,message_id) VALUES(?,?,?,?,?,?,?)').run(hash(['TEST delivery',s.id]),s.at,JSON.stringify({ids:[s.id]}),'TEST-ONLY','accepted',s.at,'TEST-ACCEPTED');return s;
}
function graded(d:ReturnType<typeof fixture>,s:ReturnType<typeof issued>,result:Outcome['result'],at='2026-11-22T11:00:00Z') {
  const g={id:hash(['TEST-ONLY grade',s.id,result,at]),signalId:s.id,at,result,value:result==='void'?null:20,units:result==='won'?s.quote.decimalOdds-1:result==='lost'?-1:0,evidence:{...d.logs[0],event:d.event}};
  d.store.db.prepare('INSERT INTO experimental_grades VALUES(?,?,?,?)').run(g.id,g.signalId,g.at,JSON.stringify(g));return g;
}
test('frozen direct and legacy versions are discovered; current dates, commits and policies never invent a version',()=>{
  const d=fixture();try{
    const a=issued(d,'direct','TEST-model/2');assert.equal(originOf(a).version,'TEST-model/2');
    const old=structuredClone(a);delete old.forecast.modelVersion;(old.forecast.inputs.artifact as any).modelVersion='TEST-legacy/1';assert.equal(originOf(old).version,'TEST-legacy/1');
    delete(old.forecast.inputs.artifact as any).modelVersion;(old as any).commit='TEST-CURRENT';old.forecast.policy='TEST-policy/999';assert.equal(originOf(old).version,null);
    (a.forecast.inputs.artifact as any).modelVersion='TEST-conflict/1';assert.equal(originOf(a).version,null);assert.match(originOf(a).basis,/Conflicting/);
  }finally{d.close();}
});
test('actual selection projection attribution requires frozen IDs, hashes and matching recorded probability',()=>{
  const d=fixture();try{
    const a=issued(d,'projection','TEST-input/1'),projection={version:'TEST-projection/4',forecastId:a.forecastId,forecastInputHash:a.forecast.inputHash,historyHash:'TEST-history'};
    const s={...a,alternatePolicy:{projection,history:{hash:'TEST-history'},metrics:{selectionWin:a.win}}};
    assert.equal(originOf(s).version,'TEST-projection/4');assert.equal(originOf(s).forecastVersion,'TEST-input/1');
    for(const patch of[{forecastId:'wrong'},{forecastInputHash:'wrong'},{historyHash:'wrong'},{version:null}])assert.equal(originOf({...s,alternatePolicy:{...s.alternatePolicy,projection:{...projection,...patch}}}).version,null);
    assert.equal(originOf({...s,win:.4}).version,null);
  }finally{d.close();}
});
test('All retains native A$5, recorded-price, pending, push and void accounting and latest grade revisions',()=>{
  const d=fixture();try{
    const results=['won','lost','push','void',null]as const;
    const a=results.map((r,i)=>issued(d,String(i),i<2?'TEST-version/1':null));
    results.forEach((r,i)=>{if(r)graded(d,a[i],r);});
    const before=d.store.db.prepare('SELECT *FROM experimental_suggestions').all(),log=readBetLog(d.store),view=performanceView(readPerformance(d.store));
    for(const[k,v]of Object.entries(log.summary))assert.equal((view.summary as any)[k],v,k);
    assert.ok(Math.abs(view.summary.profitAUD-1)<1e-8);assert.equal(view.summary.settled,4);assert.equal(view.summary.turnoverAUD,20);assert.equal(view.summary.pending,1);assert.equal(view.summary.hitRate,.5);
    assert.equal(view.rows.at(-1)!.cumulativeProfitAUD,view.summary.profitAUD);
    graded(d,a[0],'lost','2026-11-22T12:00:00Z');const refreshed=performanceView(readPerformance(d.store));assert.equal(refreshed.summary.profitAUD,-10);assert.equal(refreshed.summary.pending,1);assert.equal(refreshed.summary.roi,-.5);assert.deepEqual(d.store.db.prepare('SELECT *FROM experimental_suggestions').all(),before);
  }finally{d.close();}
});
test('each version and Unknown partition All; every filtered summary, history, calibration and trend agrees',()=>{
  const d=fixture();try{
    const a=issued(d,'a','TEST-version/1'),b=issued(d,'b','TEST-version/2'),c=issued(d,'c',null);graded(d,a,'won');graded(d,b,'lost');
    const all=performanceView(readPerformance(d.store));assert.equal(all.versionSummary.reduce((n,v)=>n+v.total,0),all.summary.total);assert.equal(all.versionSummary.reduce((n,v)=>n+v.profitAUD,0),all.summary.profitAUD);
    for(const v of all.versions.filter(v=>v.key!=='all')){
      const selected=performanceView({at:all.at,rows:all.rows,accountingWarnings:[],duplicateIDs:0,readOnly:true},{version:v.key});
      assert.equal(selected.summary.total,selected.rows.length);assert.equal(selected.byProp.reduce((n,g)=>n+g.total,0),selected.summary.total);assert.equal(selected.trend.reduce((n,g)=>n+g.total,0),selected.summary.total);assert.equal(selected.comparison.reduce((n,g)=>n+g.total,0),selected.summary.total);assert.equal(selected.summary.total,v.count);
    }
    const unknown=performanceView(readPerformance(d.store),{version:'unknown'});assert.deepEqual(unknown.rows.map(r=>r.id),[c.id]);assert.equal(unknown.summary.roi,null);
    const absent=performanceView(readPerformance(d.store),{version:'version:NEVER-RECORDED'});assert.equal(absent.summary.total,0);assert.equal(absent.summary.roi,null);
  }finally{d.close();}
});
test('date/result/cohort filters apply together and do not move historic issues into the current experiment',()=>{
  const d=fixture();try{
    const a=issued(d,'exp-a','TEST/1',{recommendationExperiment:{id:'TEST-exp-a'}}),b=issued(d,'exp-b','TEST/1',{recommendationExperiment:{id:'TEST-exp-b'}});graded(d,a,'won');graded(d,b,'lost');
    const data=readPerformance(d.store),aCohort=data.rows.find(r=>r.id===a.id)!.origin.cohortKey;
    const v=performanceView(data,{version:'version:TEST/1',cohort:aCohort,result:'won',from:'2026-11-22',to:'2026-11-22'});assert.deepEqual(v.rows.map(r=>r.id),[a.id]);assert.equal(v.summary.hitRate,1);assert.equal(v.byCohort.length,1);assert.equal(v.rows[0].origin.experimentId,'TEST-exp-a');assert.equal(performanceView(data,{from:'2026-11-23'}).rows.length,0);
  }finally{d.close();}
});
test('calibration uses the same scored population when some issued probabilities are missing',()=>{const d=fixture();try{const a=issued(d,'scored','TEST/1'),b=issued(d,'missing','TEST/1',{win:null});graded(d,a,'won');graded(d,b,'lost');const v=performanceView(readPerformance(d.store));assert.equal(v.summary.hitRate,.5);assert.equal(v.summary.calibrationN,1);assert.equal(v.summary.calibrationObserved,1);}finally{d.close();}});
test('cohorts distinguish test, retrospective, unknown timing and pregame timestamps with offsets',()=>{
  const d=fixture();try{
    const a=issued(d,'cohort','TEST/1');assert.match(originOf(a).cohortLabel,/Recorded pregame/);
    assert.match(originOf({...a,simulated:true}).cohortLabel,/Test \/ simulated/);
    assert.match(originOf({...a,cohort:{kind:'retrospective'}}).cohortLabel,/Retrospective/);
    assert.match(originOf({...a,forecast:{}}).cohortLabel,/unknown/);
    const offset={...a,at:'2026-11-22T17:00:00+11:00'};assert.equal(originOf(offset).cohortKey,originOf(a).cohortKey);
  }finally{d.close();}
});
test('distinct historical family positions stay counted while repeated issue IDs across ledgers count once',()=>{
  const d=fixture();try{
    const a=issued(d,'duplicate','TEST/1');const native={id:a.id,issuedAt:a.at,simulated:false,decision:{quote:a.quote,forecast:null}};
    d.store.db.prepare('INSERT INTO signals VALUES(?,?,?,?,?)').run(a.id,'TEST-exact','TEST-family',a.at,JSON.stringify(native));
    issued(d,'second','TEST/1',{family:'TEST-ONLY-family-duplicate'});const data=readPerformance(d.store);assert.equal(data.rows.length,2);assert.equal(data.duplicateIDs,1);assert.equal(performanceView(data).duplicateFamilies,1);
  }finally{d.close();}
});
test('account display reconciles charged debits, reservations and UTC days without reading credentials or issuing requests',()=>{
  const dir=mkdtempSync(join(process.cwd(),'.local-dashboard-test-')),s=new Store(':memory:');try{
    const policy={id:'TEST-policy',planCredits:20000,signalsMonthlyCredits:18000,reserve:2000,dailyRequests:120,monthlyRequests:3000,accountMaxAgeSeconds:300,expiresAt:'2027-01-01T00:00:00Z',account:{id:'TEST-account',dailyCreditCap:600}},file=join(dir,'policy.json');writeFileSync(file,JSON.stringify(policy),{mode:0o600});s.set('recurring:active-policy',{id:policy.id,path:file,binding:hash(policy)});s.set('quota:odds',{accountId:'TEST-account',used:'8',remaining:19992,at:'2026-12-02T00:00:00Z'});
    s.db.exec('CREATE TABLE odds_paid_requests(quota_id TEXT PRIMARY KEY,account_id TEXT)');
    for(const[id,at,credits,outcome,charged]of[['TEST-1','2026-12-02T10:59:00+11:00',8,'success',4],['TEST-2','2026-12-02T11:01:00+11:00',8,'success',4],['TEST-3','2026-12-02T00:02:00Z',8,'reserved',null],['TEST-4','2026-12-02T00:03:00Z',0,'success',0]]as const){s.db.prepare('INSERT INTO quota VALUES(?,?,?,?,?)').run(id,'odds',at,credits,outcome);s.db.prepare('INSERT INTO odds_paid_requests VALUES(?,?)').run(id,'TEST-account');if(charged!==null)s.db.prepare('INSERT INTO odds_account_observations VALUES(?,?,?,?)').run(hash(id),id,at,JSON.stringify({charged}));}
    const before=s.db.prepare('SELECT *FROM quota').all(),d=readOperations(s,'2026-12-02T00:04:00Z',dir);assert.equal(d.account.planCredits,20000);assert.equal(d.account.signalsMonthlyCredits,18000);assert.equal(d.account.today.chargedCredits,4);assert.equal(d.account.today.requests,3);assert.equal(d.account.today.unresolvedCredits,8);assert.equal(d.account.monthly.chargedCredits,8);assert.equal(d.account.state,'fresh');assert.deepEqual(s.db.prepare('SELECT *FROM quota').all(),before);
    assert.equal(readOperations(s,'2026-12-02T00:06:00Z',dir).account.state,'stale');s.set('quota:odds',{accountId:'WRONG',used:8,remaining:19992,at:'2026-12-02T00:00:00Z'});assert.equal(readOperations(s,'2026-12-02T00:04:00Z',dir).account.remaining,null);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});
test('missing account evidence stays unknown, and fresh heartbeats without valid leases do not claim health',()=>{
  const s=new Store(':memory:');try{s.set('recurring:worker',{at:'2026-12-02T00:00:00Z',pid:123,state:'waiting'});let d=readOperations(s,'2026-12-02T00:00:10Z');assert.notEqual(d.workers.market.state,'healthy');assert.equal(d.account.remaining,null);assert.equal(d.account.today.chargedCredits,null);s.acquire('recurring-market-worker','2026-12-02T00:00:00Z',150);d=readOperations(s,'2026-12-02T00:00:10Z');assert.equal(d.workers.market.state,'healthy');assert.equal(readOperations(s,'2026-12-02T00:04:00Z').workers.market.state,'stale / unowned');assert.equal(freshness('not-a-date','2026-12-02T00:04:00Z',300).state,'unavailable');}finally{s.close();}
});
test('performance and operations work on physically read-only databases with zero mutations and no network',()=>{
  const dir=mkdtempSync(join(process.cwd(),'.local-dashboard-readonly-')),path=join(dir,'TEST-ONLY.sqlite'),writer=new Store(path);writer.close();const s=new Store(path,true),fetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error('TEST network must not be used');};try{const before=s.db.prepare('SELECT total_changes()n').get()!.n;assert.equal(performanceView(readPerformance(s)).summary.total,0);readOperations(s,'2026-12-02T00:04:00Z',dir);assert.equal(s.db.prepare('SELECT total_changes()n').get()!.n,before);assert.throws(()=>s.set('TEST','forbidden'),/readonly/i);}finally{globalThis.fetch=fetch;s.close();rmSync(dir,{recursive:true,force:true});}
});
test('complete CSV view uses the same frozen versions without changing original rows or accounting',()=>{
  const d=fixture();try{const a=issued(d,'csv','TEST-recorded/2');graded(d,a,'won');const log=readBetLog(d.store),before=hash(log),view=versionedExport(log,readPerformance(d.store));assert.equal(hash(log),before);assert.deepEqual(view.summary,log.summary);assert.equal(view.rows[0].modelVersion,'TEST-recorded/2');assert.equal(view.rows[0].odds,log.rows[0].odds);assert.equal(view.rows[0].profitAUD,log.rows[0].profitAUD);}finally{d.close();}
});
