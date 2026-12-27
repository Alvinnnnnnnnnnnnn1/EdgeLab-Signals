import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './support/suggestions-fixture';
import {hash} from '../src/core/domain';
import {readPerformance,performanceView} from '../src/dashboard/performance';
import {readBetLog,betLogCSV} from '../src/suggestions/bet-log';
import {readLedger} from '../src/suggestions/ledger';
import {rankAndIssue,dispatchSuggestions,suggestions} from '../src/suggestions/engine';

function issue(d:ReturnType<typeof fixture>,state:string,messageId:string|null,classification='CORE_ALT',error:string|null=null){
 const id=hash(['TEST-ONLY delivered eligibility',state,messageId,classification,error]),s={id,at:d.at,quote:d.quotes[0],forecast:d.fs[0],forecastId:d.fs[0].id,win:.7,push:0,terms:d.terms[0],alternatePolicy:{classification}};
 d.store.db.prepare('INSERT INTO experimental_suggestions VALUES(?,?,?,?)').run(id,s.at,id,JSON.stringify(s));
 d.store.db.prepare('INSERT INTO experimental_outbox(id,at,body,binding,state,next_at,message_id,error) VALUES(?,?,?,?,?,?,?,?)').run(id,s.at,JSON.stringify({ids:[id]}),'TEST-ONLY',state,s.at,messageId,error);
 const g={id:hash([id,'TEST-ONLY grade']),signalId:id,at:d.at,result:'won',value:30,units:s.quote.decimalOdds-1,evidence:d.logs[0]};
 d.store.db.prepare('INSERT INTO experimental_grades VALUES(?,?,?,?)').run(g.id,id,g.at,JSON.stringify(g));return id;
}
test('only confirmed CORE deliveries enter every Bet Log, CSV and performance denominator; research retains all outcomes and rejection reasons',()=>{
 const d=fixture();try{
  const accepted=issue(d,'accepted','12345'),ids=[accepted];
  for(const state of ['pending','blocked','failed','retryable_failed','uncertain','sending','expired','rejected','consolidated'])ids.push(issue(d,state,null));
  ids.push(issue(d,'accepted',null),issue(d,'accepted',' '),issue(d,'accepted','55','WATCH'),issue(d,'accepted','56','VALUE_PAPER'),issue(d,'expired',null,'CORE_ALT','INJURY_CONTEXT_CHANGED_REFRESH_REQUIRED'));
  const tables=['experimental_suggestions','experimental_grades','experimental_outbox'],before=tables.map(t=>d.store.db.prepare(`SELECT * FROM ${t}`).all());
  const log=readBetLog(d.store),perf=performanceView(readPerformance(d.store)),ledger=readLedger(d.store,d.config);
  assert.deepEqual(log.rows.map(r=>r.id),[accepted]);assert.deepEqual(perf.rows.map(r=>r.id),[accepted]);assert.deepEqual(ledger.rows.map(r=>r.id),[accepted]);
  assert.equal(log.summary.won,1);assert.equal(log.summary.turnoverAUD,5);assert.equal(perf.summary.total,1);assert.equal(perf.summary.hitRate,1);assert.equal(perf.summary.profitAUD,log.summary.profitAUD);assert.equal(perf.summary.roi,log.summary.roi);assert.equal(betLogCSV(log).split('\r\n').length,2);
  const research=readPerformance(d.store,undefined,'research');assert.equal(research.rows.length,ids.length);assert.ok(research.rows.every(r=>r.result==='won'));assert.ok(research.rows.some(r=>r.delivery?.error==='INJURY_CONTEXT_CHANGED_REFRESH_REQUIRED'));
  assert.deepEqual(tables.map(t=>d.store.db.prepare(`SELECT * FROM ${t}`).all()),before);
 }finally{d.close();}
});
test('a selection enters the log only after natural mock transport acceptance, without any placement annotation',async()=>{
 const d=fixture();try{
  rankAndIssue(d.store,d.config,d.quotes,d.terms,d.clock());assert.ok(suggestions(d.store).length);assert.equal(readBetLog(d.store).rows.length,0);
  await dispatchSuggestions(d.store,d.config,d.transport,d.clock);assert.equal(d.sends(),suggestions(d.store).length);assert.equal(readBetLog(d.store).rows.length,suggestions(d.store).length);assert.equal(d.store.db.prepare('SELECT count(*) n FROM experimental_annotations').get()!.n,0);
  await dispatchSuggestions(d.store,d.config,d.transport,d.clock);assert.equal(d.sends(),suggestions(d.store).length);
 }finally{d.close();}
});
test('injury revalidation rejection expires a genuine pending issue with zero attempts and keeps it exclusively in audit history',async()=>{
 const d=fixture();try{
  rankAndIssue(d.store,d.config,d.quotes,d.terms,d.clock());const ids=suggestions(d.store).map(s=>s.id);assert.ok(ids.length);
  d.store.set('live:injury:70',{status:'Out',observedAt:d.clock(),source:d.terms[0].source});
  await dispatchSuggestions(d.store,d.config,d.transport,d.clock);assert.equal(d.sends(),0);
  assert.equal(readBetLog(d.store).rows.length,0);assert.equal(readPerformance(d.store).rows.length,0);
  const rows=readPerformance(d.store,undefined,'research').rows;assert.equal(rows.length,ids.length);assert.ok(rows.every(r=>r.delivery?.state==='expired'&&r.delivery.error));assert.ok(d.store.db.prepare('SELECT attempts,message_id FROM experimental_outbox').all().every(r=>r.attempts===0&&r.message_id===null));
 }finally{d.close();}
});
test('accepted batch membership is exact and deduplicated; a later failed attempt cannot erase confirmed delivery',()=>{
 const d=fixture();try{
  const id=issue(d,'accepted','1');d.store.db.prepare('INSERT INTO experimental_outbox(id,at,body,binding,state,next_at,error) VALUES(?,?,?,?,?,?,?)').run(hash('TEST-ONLY later failed'),d.at,JSON.stringify({ids:[id]}),'TEST-ONLY','expired',d.at,'TEST-ONLY expired duplicate');
  assert.deepEqual(readPerformance(d.store).rows.map(r=>r.id),[id]);assert.equal(readBetLog(d.store).rows.length,1);
 }finally{d.close();}
});

test('legacy relay acknowledgments and unrelated research Telegram messages never imply recommendation delivery',()=>{
 const d=fixture();try{
  const id=issue(d,'pending',null);
  d.store.db.prepare('INSERT INTO signals VALUES(?,?,?,?,?)').run(id,'TEST-ONLY-exact','TEST-ONLY-family',d.at,JSON.stringify({id,issuedAt:d.at,simulated:false,decision:{quote:d.quotes[0],forecast:null}}));
  d.store.db.prepare('INSERT INTO outbox(id,signal_id,state,guid,next_at) VALUES(?,?,?,?,?)').run(id,id,'accepted','TEST-ONLY-relay-guid',d.at);
  d.store.db.prepare('INSERT INTO telegram_outbox(id,kind,state,next_at,binding,body,created_at,message_id) VALUES(?,?,?,?,?,?,?,?)').run(id,'research-status','accepted',d.at,'TEST-ONLY',JSON.stringify({ids:[id]}),d.at,'444');
  assert.equal(readPerformance(d.store).rows.length,0);assert.equal(readBetLog(d.store).rows.length,0);
 }finally{d.close();}
});
