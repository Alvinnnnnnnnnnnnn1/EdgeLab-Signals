import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync as Native} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync,activateCompactStorage,storageMetrics} from '../src/storage/database.mjs';

test('standalone compact writes reserve the writer before identity reads, including ignored retries',()=>{
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-storage-lock-')),path=join(dir,'test.sqlite');
 const original=Native.prototype.prepare;let db:Native|undefined,other:Native|undefined,interleaves=0,blocked=0;
 try{
  // Force the exact interleaving that occurred under a concurrent renewal:
  // another connection attempts a commit immediately after the identity read.
  Native.prototype.prepare=function(this:Native,sql:string){
   const statement=original.call(this,sql);
   if(sql==='SELECT id FROM "experimental_forecasts" WHERE id=?')return new Proxy(statement,{get(target,key){
    if(key==='get')return(...args:unknown[])=>{const row=target.get(...args as any);interleaves++;try{other!.exec('UPDATE heartbeat SET n=n+1');}catch(e){assert.match(String(e),/locked/);blocked++;}return row;};
    const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
   }});
   return statement;
  } as typeof Native.prototype.prepare;
  db=new DatabaseSync(path);Native.prototype.prepare=original;
  db.exec('PRAGMA journal_mode=WAL;CREATE TABLE experimental_forecasts(id TEXT PRIMARY KEY,body TEXT);CREATE TABLE heartbeat(n);INSERT INTO heartbeat VALUES(0)');
  activateCompactStorage(db,()=>{});other=new Native(path);other.exec('PRAGMA busy_timeout=0');
  const body=JSON.stringify({id:'TEST_ONLY',inputs:Array(100).fill({source:'TEST_ONLY',value:123})});
  const insert=db.prepare('INSERT OR IGNORE INTO experimental_forecasts VALUES(?,?)');
  assert.equal(insert.run('TEST_ONLY',body).changes,1);const before=storageMetrics(db);
  assert.equal(insert.run('TEST_ONLY',body).changes,0);assert.deepEqual(storageMetrics(db),before);
  assert.equal(interleaves,2);assert.equal(blocked,2);
  assert.equal(db.isTransaction,false);other.exec('UPDATE heartbeat SET n=n+1');
  assert.equal(db.prepare('SELECT body FROM experimental_forecasts').get()!.body,body);
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok');
 }finally{Native.prototype.prepare=original;other?.close();db?.close();rmSync(dir,{recursive:true,force:true});}
});

test('outer deferred snapshots still fail closed without taking ownership of their rollback',()=>{
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-storage-outer-')),path=join(dir,'test.sqlite');
 const db=new DatabaseSync(path);let other:Native|undefined;
 try{
  db.exec('PRAGMA journal_mode=WAL;CREATE TABLE experimental_forecasts(id TEXT PRIMARY KEY,body TEXT);CREATE TABLE heartbeat(n);INSERT INTO heartbeat VALUES(0)');activateCompactStorage(db,()=>{});
  other=new Native(path);db.exec('BEGIN');db.prepare('SELECT n FROM heartbeat').get();other.exec('UPDATE heartbeat SET n=n+1');
  assert.throws(()=>db.prepare('INSERT INTO experimental_forecasts VALUES(?,?)').run('TEST_ONLY',JSON.stringify({values:Array(100).fill('TEST_ONLY')})),/locked/);
  assert.equal(db.isTransaction,true);db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*)n FROM experimental_forecasts').get()!.n,0);
  assert.equal(db.prepare('SELECT count(*)n FROM edgelab_objects').get()!.n,0);
 }finally{if(db.isTransaction)db.exec('ROLLBACK');other?.close();db.close();rmSync(dir,{recursive:true,force:true});}
});
