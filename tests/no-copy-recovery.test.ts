import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,statSync}from'node:fs';import{tmpdir}from'node:os';import{join,dirname}from'node:path';import{createHash}from'node:crypto';
import{deploymentRecoveryVerified}from'../src/production/recovery-proof';import{startupCapacityBytes}from'../src/storage/capacity';
test('explicit additive recovery requires complete integrity, immutable identity, capacity, owner authority and rollback proofs',()=>{
 const root=mkdtempSync(join(tmpdir(),'edgelab-test-no-copy-')),at='2026-12-14T12:00:00.000Z';
 const write=(path:string,value:any)=>{const p=join(root,path);mkdirSync(dirname(p),{recursive:true});const body=JSON.stringify(value);writeFileSync(p,body,{mode:0o600});return{path,sha256:createHash('sha256').update(body).digest('hex')};};
 try{
  const paths=['.local/signals.sqlite','.local/high-volume-20261128/opportunities.sqlite','.local/v16-20261129/performance.sqlite','.local/trial-20261124/production-v4/engineering-shadow.sqlite'];
  // TEST_ONLY identities, not database or production integrity claims.
  const entries=paths.map(path=>{write(path,{TEST_ONLY:true});const st=statSync(join(root,path));return{path,ok:true,exit:0,errors:[],beforeStat:{device:st.dev,inode:st.ino},noBackup:true,results:[...['quick_check','integrity_check'].map(pragma=>({state:'RESULT',pragma,ok:true,rows:[{[pragma]:'ok'}]})),{state:'RESULT',pragma:'foreign_key_check',ok:true,rows:[]},{state:'COMPLETE',ok:true}]};});
  const owner=write('.local/owner.json',{version:'explicit-owner-no-full-copy/1',fullDatabaseCopiesAuthorised:false,additiveStorageRecoveryAuthorised:true});
  const integrity=write('.local/integrity.json',entries),rollbackReplay=write('.local/replay.json',{ok:true,completeContiguousStage:true,rows:1,exactReopenedBodyHashes:[['TEST_ONLY','TEST_ONLY']],retryWritesAddedObjects:0,compatibleRollbackVerified:true});
  const renewalReplay=write('.local/renewal.json',{ok:true,renewals:5,maximumSuccessfulRenewalGapMs:100,leaseLifetimeMs:10000});
  const proof={version:'owner-authorised-additive-no-copy/1',at,commit:'TEST_ONLY_COMMIT',codeHash:'TEST_ONLY_CODE',operation:'ADDITIVE_FORMAT_ONLY',historicalMigration:false,databaseReplacement:false,newBackup:false,mediaLossRecoveryClaimed:false,rollback:'DISABLE_WRITES_KEEP_COMPATIBLE_READERS',owner,integrity,rollbackReplay,renewalReplay,capacity:{requiredBytes:startupCapacityBytes(),freeBytes:36*1024**3,baselineFiles:4}};
  const review=()=>({commit:proof.commit,codeHash:proof.codeHash,freshBackupIntegrityVerified:false,noCopyRecovery:write('.local/proof.json',proof)});
  assert.equal(deploymentRecoveryVerified(review(),at,root),true);
  assert.equal(deploymentRecoveryVerified({},at,root),false);
  assert.equal(deploymentRecoveryVerified(review(),'2026-12-14T12:11:00Z',root),false);
  proof.mediaLossRecoveryClaimed=true;assert.equal(deploymentRecoveryVerified(review(),at,root),false);proof.mediaLossRecoveryClaimed=false;
  proof.capacity.freeBytes=0;assert.equal(deploymentRecoveryVerified(review(),at,root),false);proof.capacity.freeBytes=36*1024**3;
  entries[0].results=entries[0].results.filter(r=>!('pragma'in r)||r.pragma!=='integrity_check');proof.integrity=write('.local/integrity.json',entries);assert.equal(deploymentRecoveryVerified(review(),at,root),false);
  entries[0].results.push({state:'RESULT',pragma:'integrity_check',ok:true,rows:[{integrity_check:'corrupt TEST_ONLY'}]});proof.integrity=write('.local/integrity.json',entries);assert.equal(deploymentRecoveryVerified(review(),at,root),false);
  const r=review();writeFileSync(join(root,'.local/proof.json'),'TEST_ONLY_DRIFT');assert.equal(deploymentRecoveryVerified(r,at,root),false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
