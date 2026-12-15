import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync as Native} from 'node:sqlite';
import {DatabaseSync, activateCompactStorage, suspendCompactWrites, storageMetrics} from '../src/storage/database.mjs';
const refs=Array.from({length:80},(_,i)=>({id:`authentic-input-identity-${i}`,hash:'a'.repeat(64),knownAt:'2026-12-01T01:00:00Z'}));
const body=(id:string)=>JSON.stringify({id,at:'2026-12-14T00:00:00Z',event:{startsAt:'2026-12-15T01:00:00Z'},quote:{expiresAt:'2026-12-14T00:03:00Z',decimalOdds:1.95,line:2.5},cohortId:'frozen',forecast:{inputs:{inputRefs:refs},distribution:[.1,.2,.3,.4]},projection:{history:refs,central:.7},raw:{snapshots:refs},reasons:['UNCHANGED_POLICY']});
function db(){const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE experimental_forecasts(id TEXT PRIMARY KEY,body TEXT NOT NULL, UNIQUE(body));CREATE INDEX fixture ON experimental_forecasts(json_extract(body,\'$.event.startsAt\'));');return d;}
const activate=(d:InstanceType<typeof DatabaseSync>)=>activateCompactStorage(d,()=>{});
test('ordinary startup has no DDL, legacy bodies/metadata/receipts remain unchanged',()=>{
 const d=db();d.exec('CREATE TABLE receipts(id TEXT PRIMARY KEY,body TEXT)');const raw=body('old');
 d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('old',raw);
 assert.equal(storageMetrics(d).version,1);assert.equal(d.prepare("SELECT 1 FROM sqlite_master WHERE name='edgelab_objects'").get(),undefined);
 activate(d);d.prepare('INSERT INTO receipts VALUES(?,?)').run('r',raw);
 assert.equal(d.prepare('SELECT body FROM experimental_forecasts').get()!.body,raw);
 assert.equal(d.prepare('SELECT length(body)n FROM receipts').get()!.n,raw.length);d.close();
});
test('lossless mixed rows, identical manifest stored once, distinct windows retained',()=>{
 const d=db();activate(d);const insert=d.prepare('INSERT OR IGNORE INTO experimental_forecasts VALUES(?,?)');
 for(const id of ['first','second'])insert.run(id,body(id));
 assert.equal(d.prepare('SELECT count(*)n FROM edgelab_objects WHERE logical_bytes=?').get(Buffer.byteLength(JSON.stringify(refs)))!.n,1); // one exact shared reference list
 assert.equal(d.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('second')!.body,body('second'));
 assert.deepEqual([...d.prepare('SELECT body FROM experimental_forecasts ORDER BY id').iterate()].map(r=>r.body),[body('first'),body('second')]);
 const metric=storageMetrics(d).days[0];assert.equal(metric.records,2);assert.ok(Number(metric.inline_bytes)+Number(metric.object_bytes)<Number(metric.logical_bytes));
 const count=d.prepare('SELECT count(*)n FROM edgelab_objects').get()!.n;insert.run('second',body('other'));assert.equal(d.prepare('SELECT count(*)n FROM edgelab_objects').get()!.n,count);assert.equal(storageMetrics(d).days[0].records,2);d.close();
});
test('JSON SQL and partial projections reconstruct arrays, probabilities and indexed fixture ordering',()=>{
 const d=db();activate(d);d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('one',body('one'));
 const r=d.prepare("SELECT json_array_length(body,'$.forecast.inputs.inputRefs')n,json_extract(body,'$.projection.central')p,json_extract(body,'$.projection')projection,json_type(body,'$.raw.snapshots')t FROM experimental_forecasts").get()!;
 assert.equal(r.n,80);assert.equal(r.p,.7);assert.equal(r.t,'array');assert.deepEqual(JSON.parse(String(r.projection)),JSON.parse(body('one')).projection);
 assert.equal(d.prepare("SELECT count(*)n FROM experimental_forecasts,json_each(body,'$.forecast.inputs.inputRefs')").get()!.n,80);
 assert.ok(JSON.stringify(d.prepare("EXPLAIN QUERY PLAN SELECT id FROM experimental_forecasts WHERE json_extract(body,'$.event.startsAt')=?").all('2026-12-15T01:00:00Z')).includes('fixture'));
 assert.deepEqual(JSON.parse(String(d.prepare("SELECT json_extract(body,'$.event.startsAt','$.projection')x FROM experimental_forecasts").get()!.x)),['2026-12-15T01:00:00Z',JSON.parse(body('one')).projection]);
 assert.equal(d.prepare("SELECT 'json_extract(body,''$.projection'')'s").get()!.s,"json_extract(body,'$.projection')");d.close();
});
test('objects, row, metrics atomic on outer rollback and abort; native lastInsertRowid preserved',()=>{
 const d=db();activate(d);const i=d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)');
 d.exec('BEGIN');i.run('one',body('one'));assert.equal(d.prepare('SELECT body FROM experimental_forecasts').get()!.body,body('one'));d.exec('ROLLBACK');
 assert.equal(d.prepare('SELECT count(*)n FROM edgelab_objects').get()!.n,0);assert.equal(storageMetrics(d).days.length,0);
 const result=i.run('good',body('good'));assert.equal(d.prepare('SELECT last_insert_rowid()n').get()!.n,result.lastInsertRowid);
 assert.throws(()=>i.run('good',body('different')),/UNIQUE/);assert.equal(d.prepare('SELECT last_insert_rowid()n').get()!.n,result.lastInsertRowid);
 d.exec("CREATE TRIGGER abort_record BEFORE INSERT ON experimental_forecasts WHEN NEW.id='bad' BEGIN SELECT RAISE(ABORT,'FAULT');END;");
 const before=storageMetrics(d);assert.throws(()=>i.run('bad',body('bad')),/FAULT/);assert.deepEqual(storageMetrics(d),before);d.close();
});
test('reopen read-only, compatible rollback mode, immutable objects, forbidden keys and schema failure',()=>{
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-storage-')),path=join(dir,'test.sqlite');try{
 let d=new DatabaseSync(path);d.exec('CREATE TABLE experimental_forecasts(id TEXT PRIMARY KEY,body TEXT)');activate(d);d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('one',body('one'));
 assert.throws(()=>d.exec("UPDATE edgelab_objects SET logical_bytes=1"),/immutable/);assert.throws(()=>d.exec('DELETE FROM edgelab_objects'),/immutable/);
 assert.throws(()=>d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('reserved',JSON.stringify({$edgelabRef:'reserved'})),/RESERVED_KEY/);
 suspendCompactWrites(d,()=>{});d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('plain',body('plain'));d.close();
 const native=new Native(path,{readOnly:true});assert.equal(native.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('plain')!.body,body('plain'));assert.ok(String(native.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('one')!.body).includes('$edgelabStorage'));native.close();
 d=new DatabaseSync(path,{readOnly:true});assert.equal(d.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('one')!.body,body('one'));assert.equal(storageMetrics(d).compactWrites,false);d.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('missing object and changed encoded payload fail closed; no guessed fallback',()=>{
 const d=db();activate(d);d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('one',body('one'));
 d.exec('DROP TRIGGER immutable_edgelab_objects_DELETE;DELETE FROM edgelab_objects');
 assert.throws(()=>d.prepare('SELECT body FROM experimental_forecasts').get(),/STORAGE_OBJECT_MISSING/);d.close();
});
test('SQLite independent backup restores objects, indexes and exact records; uncommitted crash writes vanish',async()=>{
 const {backup}=await import('node:sqlite');const {spawnSync}=await import('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-recovery-')),path=join(dir,'before.sqlite'),copy=join(dir,'restored.sqlite');
 try{
  const d=new DatabaseSync(path);d.exec('PRAGMA journal_mode=WAL;CREATE TABLE experimental_forecasts(id TEXT PRIMARY KEY,body TEXT)');activate(d);
  d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('committed',body('committed'));
  await backup(d,copy);d.close();const restored=new DatabaseSync(copy,{readOnly:true});assert.equal(restored.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok');assert.equal(restored.prepare('SELECT body FROM experimental_forecasts').get()!.body,body('committed'));restored.close();
  const module=new URL('../src/storage/database.mjs',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','--eval',`import {DatabaseSync} from ${JSON.stringify(module)};const d=new DatabaseSync(${JSON.stringify(path)});d.exec('BEGIN IMMEDIATE');d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('uncommitted',${JSON.stringify(body('uncommitted'))});process.exit(9);`],{encoding:'utf8',timeout:5000});
  assert.equal(child.status,9);const reopened=new DatabaseSync(path,{readOnly:true});assert.equal(reopened.prepare('SELECT count(*)n FROM experimental_forecasts').get()!.n,1);assert.equal(storageMetrics(reopened).days[0].records,1);assert.equal(reopened.prepare('SELECT body FROM experimental_forecasts').get()!.body,body('committed'));reopened.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('corrupt payload, unknown schema and denied maintenance authority fail closed',()=>{
 const d=db();assert.throws(()=>activateCompactStorage(d,()=>{throw Error('NO_PROOF');}),/NO_PROOF/);assert.equal(storageMetrics(d).version,1);
 activate(d);d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('one',body('one'));
 d.exec("DROP TRIGGER immutable_edgelab_objects_UPDATE;UPDATE edgelab_objects SET encoded_sha='wrong'");assert.throws(()=>d.prepare('SELECT body FROM experimental_forecasts').get(),/STORAGE_OBJECT_CORRUPT/);d.close();
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-schema-'));try{const path=join(dir,'invalid.sqlite'),native=new Native(path);native.exec("CREATE TABLE edgelab_storage_schema(id TEXT PRIMARY KEY,version,write_enabled);INSERT INTO edgelab_storage_schema VALUES('active',999,1)");native.close();assert.throws(()=>new DatabaseSync(path),/STORAGE_SCHEMA_UNSUPPORTED/);}finally{rmSync(dir,{recursive:true,force:true});}
});
test('raw receipt bodies and literal source-marker text are never interpreted as compact evidence',()=>{
 const d=db();activate(d);d.exec('CREATE TABLE receipts(id TEXT PRIMARY KEY,body TEXT)');const raw=JSON.stringify({$edgelabRef:'not-an-object-id'});
 d.prepare('INSERT INTO receipts VALUES(?,?)').run('receipt',raw);assert.equal(d.prepare('SELECT body FROM receipts').get()!.body,raw);assert.equal(d.prepare("SELECT json_extract(body,'$.$edgelabRef')x FROM receipts").get()!.x,'not-an-object-id');d.close();
});
test('repeated unified intelligence shares one exact object without duplicating per-quote diagnostic payloads',()=>{const d=db();try{activate(d);const intelligence={version:'TEST-ONLY-intelligence',minutes:{projectedMinutes:24,historyRefs:refs.slice(0,5)},defense:{score:null,reason:'TEST-ONLY verified unavailable evidence; no adjustment. '.repeat(40)}},raw:string[]=[];for(let i=0;i<80;i++){const value=JSON.stringify({id:'TEST-ONLY-'+i,intelligence});raw.push(value);d.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('TEST-ONLY-'+i,value);}assert.equal(d.prepare('SELECT count(*)n FROM edgelab_objects WHERE logical_bytes=?').get(Buffer.byteLength(JSON.stringify(intelligence)))!.n,1);assert.equal(d.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('TEST-ONLY-17')!.body,raw[17]);const physicalInline=Number(d.prepare('SELECT sum(length(body))n FROM experimental_forecasts').get()!.n);assert.ok(physicalInline<raw.reduce((n,x)=>n+Buffer.byteLength(x),0)/5);suspendCompactWrites(d,()=>{});assert.equal(d.prepare('SELECT body FROM experimental_forecasts WHERE id=?').get('TEST-ONLY-17')!.body,raw[17]);}finally{d.close();}});
