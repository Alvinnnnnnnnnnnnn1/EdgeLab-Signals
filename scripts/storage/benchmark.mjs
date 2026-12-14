/** Bounded, offline, authentic pregame evidence only. No outcomes/network.
 * Run against retained read-only source files; never a full database replay.
 * Temporary test DBs are deleted after exact reconstruction checks.
 */
import {DatabaseSync as Native} from 'node:sqlite';
import {DatabaseSync,activateCompactStorage,storageMetrics} from '../../src/storage/database.mjs';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,statSync,statfsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
const sha=x=>createHash('sha256').update(x).digest('hex');
const [sourcePath,performancePath,manifestPath,outputPath]=process.argv.slice(2);
if(!outputPath)throw Error('usage: benchmark.mjs SOURCE PERFORMANCE FORECAST-SAMPLE-MANIFEST OUTPUT');
const out=resolve(outputPath),parent=resolve(out,'..'),temp=mkdtempSync(join(parent,'bounded-storage-test-'));
const free=()=>{const s=statfsSync(parent);return s.bavail*s.bsize;};
if(free()<1024**3)throw Error('BENCHMARK_REQUIRES_1_GIB_FREE');
const ids=JSON.parse(readFileSync(manifestPath,'utf8'));
if(ids.length>3)throw Error('AT_MOST_THREE_FORECASTS');
const read=(path,fn)=>{const d=new Native(path,{readOnly:true});try{d.exec('PRAGMA busy_timeout=100;PRAGMA cache_size=-2048;PRAGMA temp_store=MEMORY;BEGIN');return fn(d);}finally{d.exec('ROLLBACK');d.close();}};
const forecasts=read(sourcePath,d=>ids.map(({forecastId})=>{const r=d.prepare('SELECT id,body FROM experimental_forecasts WHERE id=?').get(forecastId);if(!r)throw Error('FROZEN_SAMPLE_NOT_FOUND');return r;}));
const evaluations=read(performancePath,d=>d.prepare('SELECT id,body FROM paper_quote_evaluations ORDER BY rowid DESC LIMIT 128').all().reverse());
if([...forecasts,...evaluations].reduce((n,r)=>n+Buffer.byteLength(r.body),0)>16*1024**2)throw Error('SAMPLE_TOO_LARGE');
const report={version:'storage-bounded-authentic/1',at:new Date().toISOString(),sourcePaths:[sourcePath,performancePath],freeBefore:free(),samples:[],scope:'3 frozen forecasts and latest128 pregame evaluations; no outcomes or acquisitions. Not a full-slate growth estimate.'};
try{
 for(const [kind,table,rows]of[['forecasts','experimental_forecasts',forecasts],['evaluations','paper_quote_evaluations',evaluations]]){
  const parsed=rows.map(r=>JSON.parse(r.body));
  const sample={kind,rows:rows.length,distinctQuoteBodies:kind==='evaluations'?new Set(parsed.map(r=>sha(JSON.stringify(r.quote)))).size:null,fixtureCount:new Set(parsed.map(r=>r.event?.id??r.quote?.event?.id)).size,completeFixtureSample:false,identities:rows.map(r=>({id:r.id,sha256:sha(r.body),bytes:Buffer.byteLength(r.body)}))};
  for(const [compact,batch] of[[false,false],[true,false],[false,true],[true,true]]){
   const path=join(temp,kind+(compact?'-compact':'-legacy')+(batch?'-batch':'')+'.sqlite'),d=compact?new DatabaseSync(path):new Native(path);
   d.exec(`PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE ${table}(id TEXT PRIMARY KEY,body TEXT NOT NULL);`);
   if(compact)activateCompactStorage(d,()=>{});
   const insert=d.prepare(`INSERT OR IGNORE INTO ${table} VALUES(?,?)`),times=[];
   const writeBegan=performance.now();let maximumCommitMs=0;
   for(const [i,r]of rows.entries()){
    if(batch&&i%32===0)d.exec('BEGIN IMMEDIATE');
    const began=performance.now();insert.run(r.id,r.body);times.push(performance.now()-began);
    if(batch&&(i%32===31||i===rows.length-1)){const c=performance.now();d.exec('COMMIT');maximumCommitMs=Math.max(maximumCommitMs,performance.now()-c);}
    await new Promise(setImmediate);
   }
   const wallWriteMs=performance.now()-writeBegan;
   let maximumReadMs=0;
   for(const r of rows){const began=performance.now(),got=d.prepare(`SELECT body FROM ${table} WHERE id=?`).get(r.id);maximumReadMs=Math.max(maximumReadMs,performance.now()-began);if(got.body!==r.body)throw Error('EXACT_RECORD_RECONSTRUCTION_FAILED:'+r.id);}
   if(compact&&kind==='forecasts')for(const id of new Set(ids.map(x=>x.manifestSHA)))if(d.prepare('SELECT count(*)n FROM edgelab_objects WHERE id=?').get(id).n!==1)throw Error('SHARED_MANIFEST_NOT_ONCE');
   const metric=compact?storageMetrics(d):null,objectsBefore=compact?d.prepare('SELECT count(*)n FROM edgelab_objects').get().n:0;
   for(const r of rows)insert.run(r.id,r.body);
   if(compact&&d.prepare('SELECT count(*)n FROM edgelab_objects').get().n!==objectsBefore)throw Error('RETRY_OBJECT_GROWTH');
   const walBytes=statSync(path+'-wal').size;
   d.exec('PRAGMA wal_checkpoint(TRUNCATE)');const result={fileBytes:statSync(path).size,allocatedBytes:statSync(path).blocks*512,walBytesBeforeCheckpoint:walBytes,maxWriteMs:Math.max(...times),totalWriteMs:times.reduce((a,b)=>a+b,0),maximumReadMs,maximumCommitMs,wallWriteMs,metric};
   if(compact){d.close();const reopened=new DatabaseSync(path,{readOnly:true});for(const r of rows)if(reopened.prepare(`SELECT body FROM ${table} WHERE id=?`).get(r.id).body!==r.body)throw Error('INDEPENDENT_REOPEN_MISMATCH');reopened.close();}else d.close();
   sample[(batch?'batched':'')+(compact?(batch?'Compact':'compact'):(batch?'Legacy':'legacy'))]=result;
  }
  sample.fileReduction=1-sample.compact.fileBytes/sample.legacy.fileBytes;sample.batchedFileReduction=1-sample.batchedCompact.fileBytes/sample.batchedLegacy.fileBytes;report.samples.push(sample);
 }
}finally{rmSync(temp,{recursive:true,force:true});}
report.freeAfter=free();report.globalPhysicalDelta=report.freeAfter-report.freeBefore;report.physicalCaveat='Temporary test files removed; global APFS delta includes concurrent system activity. No existing evidence reclaimed.';
writeFileSync(out,JSON.stringify(report,null,2),{mode:0o600,flag:'wx'});
console.log(JSON.stringify(report.samples.map(s=>({kind:s.kind,rows:s.rows,legacyBytes:s.legacy.fileBytes,compactBytes:s.compact.fileBytes,reduction:s.fileReduction,maxWriteMs:s.compact.maxWriteMs,autocommitWAL:[s.legacy.walBytesBeforeCheckpoint,s.compact.walBytesBeforeCheckpoint],batchedWAL:[s.batchedLegacy.walBytesBeforeCheckpoint,s.batchedCompact.walBytesBeforeCheckpoint]})),null,2));
