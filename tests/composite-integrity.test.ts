import test from 'node:test';import assert from 'node:assert/strict';
import{DatabaseSync}from'node:sqlite';import{compositeIntegrity}from'../scripts/maintenance/verify-current.mjs';
import{completeNativeComposite}from'../src/production/recovery-proof';import{mkdtempSync,rmSync,readFileSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{createHash}from'node:crypto';
test('composite proof includes global allocation, every native table/index check and foreign keys',async()=>{
 const db=new DatabaseSync(':memory:');try{db.exec('CREATE TABLE parent(id TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE INDEX value_lookup ON parent(value);CREATE TABLE child(id TEXT PRIMARY KEY,p TEXT REFERENCES parent(id));INSERT INTO parent VALUES(\'TEST_ONLY\',\'value\');INSERT INTO child VALUES(\'TEST_CHILD\',\'TEST_ONLY\')');
 const result=await compositeIntegrity(db);assert.equal(result.ok,true);assert.equal(result.fullIntegrityPragmaPassed,false);assert.deepEqual(result.scope.map(t=>t.name),['sqlite_schema','child','parent']);assert.equal(result.results.length,5);assert.ok(result.results.every(r=>r.ok));
 assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok');
 }finally{db.close();}
});
test('activation accepts only complete matching native scope; omitted tables, checksum drift and changed schema are held',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'edgelab-test-composite-')),path=join(dir,'test.sqlite'),db=new DatabaseSync(path);
 try{db.exec("CREATE TABLE evidence(id TEXT PRIMARY KEY,value TEXT);CREATE INDEX value_lookup ON evidence(value);INSERT INTO evidence VALUES('TEST_ONLY','value')");
  const proof=await compositeIntegrity(db),entry={...proof,engine:db.prepare('SELECT sqlite_version()v').get()!.v,verifierSHA256:createHash('sha256').update(readFileSync('scripts/maintenance/verify-current.mjs')).digest('hex')};
  assert.equal(completeNativeComposite(entry,path),true);
  assert.equal(completeNativeComposite({...entry,scope:entry.scope.filter(t=>t.name!=='evidence')},path),false);
  assert.equal(completeNativeComposite({...entry,verifierSHA256:'TEST_ONLY_DRIFT'},path),false);
  db.exec('PRAGMA query_only=OFF;DROP INDEX value_lookup');assert.equal(completeNativeComposite(entry,path),false);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('a structural quick pass never substitutes for missing index-content or uniqueness verification',async()=>{
 const db=new DatabaseSync(':memory:');try{db.enableDefensive(false);db.exec("CREATE TABLE evidence(id TEXT PRIMARY KEY,value TEXT);CREATE INDEX value_lookup ON evidence(value);INSERT INTO evidence VALUES('TEST_ONLY','different');PRAGMA writable_schema=ON;UPDATE sqlite_schema SET sql='CREATE INDEX value_lookup ON evidence(id)' WHERE name='value_lookup';PRAGMA writable_schema=RESET");db.enableDefensive(true);
 assert.equal(db.prepare('PRAGMA quick_check').get()!.quick_check,'ok');
 await assert.rejects(compositeIntegrity(db),/AUTHORITATIVE_INTEGRITY_FAILED/);
 }finally{db.close();}
});
test('foreign-key failures remain fatal and interrupted components never claim completion',async()=>{
 const db=new DatabaseSync(':memory:');try{db.exec("PRAGMA foreign_keys=OFF;CREATE TABLE parent(id TEXT PRIMARY KEY);CREATE TABLE child(id TEXT,p TEXT REFERENCES parent(id));INSERT INTO child VALUES('TEST_ONLY','MISSING_TEST_PARENT')");
 await assert.rejects(compositeIntegrity(db),/foreign_key_check/);let completed=0;
 await assert.rejects(compositeIntegrity(db,{guard:()=>{if(++completed>1)throw Error('TEST_ONLY_INTERRUPTION');}}),/TEST_ONLY_INTERRUPTION/);assert.equal(db.isTransaction,false);
 }finally{db.close();}
});
