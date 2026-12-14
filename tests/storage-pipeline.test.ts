import test from 'node:test';import assert from 'node:assert/strict';
import {activateCompactStorage,storageMetrics} from '../src/storage/database.mjs';
import {fixture} from './support/suggestions-fixture';
import {generateExperimentalForecasts,experimentalForecasts} from '../src/suggestions/forecasts';
import {probabilities} from '../src/core/models';
import {hash} from '../src/core/domain';
import {readPerformance,performanceView} from '../src/dashboard/performance';
import {readBetLog} from '../src/suggestions/bet-log';
import {compactMessages} from '../src/suggestions/compact-message';
import {installFence} from '../src/research/reliability/store';
import {readStorageHealth} from '../src/storage/health';
import {Store} from '../src/core/store';
import {evaluateOpportunities} from '../src/opportunities/engine';
import {DatabaseSync} from '../src/storage/database.mjs';
import {gradingRows,prepareGradingReads,prepareReportReads} from '../src/v16/grading-read';

test('actual forecast pipeline under a real SQLite ownership fence keeps model probabilities identical',()=>{
 const d=fixture(),compact=new Store(':memory:');try{
  for(const table of ['meta','receipts','source_receipts','logs','research_models'])for(const row of d.store.db.prepare('SELECT *FROM '+table).all()){
   const cols=Object.keys(row);compact.db.prepare('INSERT INTO '+table+'('+cols.join(',')+')VALUES('+cols.map(()=>'?').join(',')+')').run(...Object.values(row));
  }
  const before=d.fs;activateCompactStorage(compact.db,()=>{});
  const token=compact.acquire('TEST-ONLY-storage',d.at,3600)!;
  const fence=installFence(compact,[{name:'TEST-ONLY-storage',token}],d.clock);
  const result=generateExperimentalForecasts(compact,d.event.id,d.at,d.clock);assert.ok(result.inserted>0);
  const after=experimentalForecasts(compact);assert.deepEqual(after,before);
  for(const f of after){const old=before.find(x=>x.prop===f.prop)!;assert.equal(hash(f.inputs),f.inputHash);for(const line of[.5,1.5,5.5,20.5])for(const side of['over','under']as const)assert.deepEqual(probabilities(f.distribution,line,side),probabilities(old.distribution,line,side));}
  assert.deepEqual(evaluateOpportunities(compact,d.config,d.quotes,d.terms,d.at,after),evaluateOpportunities(d.store,d.config,d.quotes,d.terms,d.at,before));
  assert.ok(Number(storageMetrics(fence.raw).days[0].records)>0);assert.ok(compact.leaseValid('TEST-ONLY-storage',token,d.clock()));fence.restore();
 }finally{compact.close();d.close();}
});
test('delivered-only ledger, grading, dashboard and Telegram are invariant with compact storage enabled',()=>{
 const d=fixture();try{
  const f=d.fs[0],q=d.quotes[0],r={id:'TEST-ONLY-delivered',at:d.at,quote:q,forecast:f,forecastId:f.id,terms:d.terms[0],win:.7,push:0,estimatedEV:.1};
  d.store.db.prepare('INSERT INTO experimental_suggestions VALUES(?,?,?,?)').run(r.id,d.at,'TEST-family',JSON.stringify(r));
  d.store.db.prepare('INSERT INTO experimental_outbox(id,at,body,binding,state,next_at,message_id)VALUES(?,?,?,?,?,?,?)').run('TEST-out',d.at,JSON.stringify({ids:[r.id]}),'TEST','accepted',d.at,'TEST-MESSAGE-ID');
  d.store.db.prepare('INSERT INTO experimental_grades VALUES(?,?,?,?)').run('TEST-grade',r.id,d.at,JSON.stringify({signalId:r.id,result:'won',units:q.decimalOdds-1,value:10,at:d.at,evidence:d.logs[0]}));
  const log=readBetLog(d.store,d.at),view=performanceView(readPerformance(d.store)),message=compactMessages([r as any]),rows=d.store.db.prepare('SELECT *FROM experimental_suggestions').all();
  activateCompactStorage(d.store.db,()=>{});
  assert.deepEqual(readBetLog(d.store,d.at),log);assert.deepEqual(performanceView(readPerformance(d.store)).summary,view.summary);assert.deepEqual(compactMessages([r as any]),message);assert.deepEqual(d.store.db.prepare('SELECT *FROM experimental_suggestions').all(),rows);
  const health=readStorageHealth(d.store,process.cwd());assert.equal(health.counters.version,2);assert.ok(health.physicalFreeBytes>0);assert.equal(health.archive.state,'not attested by health endpoint');
 }finally{d.close();}
});
test('actual indexed grading/report predicates preserve ordering, cohorts and first raw evidence',()=>{
 const db=new DatabaseSync(':memory:');try{
  db.exec(`CREATE TABLE paper_population(id TEXT PRIMARY KEY,target_key TEXT,body TEXT);CREATE TABLE paper_quote_evaluations(id TEXT PRIMARY KEY,body TEXT);CREATE TABLE paper_population_checks(forecast_id,target_key);CREATE TABLE paper_study_grades(ref_id,kind);CREATE TABLE paper_policy_selections(body);`);
  const j={db}as any;prepareGradingReads(j);prepareReportReads(j);activateCompactStorage(db,()=>{});
  for(let i=0;i<6;i++){const body=JSON.stringify({cohortId:i%2?'first':'second',event:{startsAt:`2026-12-${12+i}T00:00:00Z`},raw:i%2?{distribution:Array(150).fill(.005),inputs:Array(80).fill({id:'TEST-ref',hash:'x'.repeat(64)})}:null});db.prepare('INSERT INTO paper_population VALUES(?,?,?)').run('test-'+i,'target-'+i,body);db.prepare('INSERT INTO paper_quote_evaluations VALUES(?,?)').run('test-'+i,body);}
  for(const t of['paper_population','paper_quote_evaluations']as const)assert.deepEqual(gradingRows(j,t,1,'2026-12-16T00:00:00Z',2).map(r=>r.rowid),[2,3]);
  assert.equal(db.prepare("SELECT count(*)n FROM paper_population INDEXED BY paper_population_first_raw WHERE json_extract(body,'$.raw')IS NOT NULL").get()!.n,3);
  assert.equal(db.prepare("SELECT count(*)n FROM paper_population INDEXED BY paper_population_cohort WHERE json_extract(body,'$.cohortId')=?").get('first')!.n,3);
  assert.equal(db.prepare("SELECT json_array_length(body,'$.raw.distribution')n FROM paper_population WHERE id=?").get('test-1')!.n,150);
 }finally{db.close();}
});
