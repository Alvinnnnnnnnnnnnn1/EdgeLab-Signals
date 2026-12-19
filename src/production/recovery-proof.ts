import{researchRetirementVerified}from'../storage/retirement-proof';
import {readFileSync,statSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {startupCapacityBytes} from '../storage/capacity';
const digest=(s:Buffer)=>createHash('sha256').update(s).digest('hex');
export function completeNativeComposite(entry:any,path:string){
 if(entry.method!=='COMPLETE_NATIVE_COMPOSITE'||entry.equivalentComplete!==true||!Array.isArray(entry.scope)||!Array.isArray(entry.schemaCatalogue)||!entry.scope.length||entry.results?.length!==entry.scope.length+2)return false;
 if(entry.verifierSHA256!==digest(readFileSync(fileURLToPath(new URL('../../scripts/maintenance/verify-current.mjs',import.meta.url)))))return false;
 const expected=['sqlite_schema',...entry.schemaCatalogue.filter((r:any)=>r.type==='table').map((r:any)=>r.name)].sort();
 if(JSON.stringify(entry.scope.map((r:any)=>r.name).sort())!==JSON.stringify(expected))return false;
 for(const table of expected){const matches=entry.results.filter((r:any)=>r.pragma==='integrity_check_table'&&r.table===table);if(matches.length!==1||matches[0].ok!==true||matches[0].rows?.length!==1||matches[0].rows[0].integrity_check!=='ok')return false;}
 const db=new DatabaseSync(path,{readOnly:true});try{
  db.exec('PRAGMA query_only=ON;PRAGMA busy_timeout=100');if(db.prepare('SELECT sqlite_version()v').get()!.v!==entry.engine)return false;
  const current=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all(),names=new Set(entry.schemaCatalogue.map((r:any)=>r.name));
  if(JSON.stringify(current.filter(r=>names.has(r.name)))!==JSON.stringify(entry.schemaCatalogue))return false;
  const extra=current.filter(r=>!names.has(r.name)),tables=['edgelab_storage_schema','edgelab_objects','edgelab_storage_daily'];
  for(const r of extra)if(!(r.type==='table'&&tables.includes(String(r.name))&&/WITHOUT ROWID/i.test(String(r.sql)))&&!(r.type==='trigger'&&r.tbl_name==='edgelab_objects'&&['immutable_edgelab_objects_UPDATE','immutable_edgelab_objects_DELETE'].includes(String(r.name))))return false;
  return true;
 }finally{db.close();}
}
export function deploymentRecoveryVerified(review:any,at:string,root=process.cwd()){
 // Historical backup-backed activations retain their existing contract.
 if(review.freshBackupIntegrityVerified===true)return true;
 if(!review.noCopyRecovery)return false;
 try{
  const bound=(ref:{path:string;sha256:string})=>{const path=resolve(root,ref.path),rel=relative(resolve(root),path),st=statSync(path);if(!rel.startsWith('.local/')||isAbsolute(rel)||rel.startsWith('..')||st.uid!==process.getuid?.()||st.mode&0o022||st.size>4*1024**2)throw Error('PRIVATE_RECOVERY_REFERENCE_REQUIRED');const raw=readFileSync(path);if(digest(raw)!==ref.sha256)throw Error('RECOVERY_REFERENCE_DRIFT');return JSON.parse(raw.toString());};
  const p=bound(review.noCopyRecovery),age=Date.parse(at)-Date.parse(p.at);
  if(p.version!=='owner-authorised-additive-no-copy/1'||!Number.isFinite(age)||age<0||age>600000||p.commit!==review.commit||p.codeHash!==review.codeHash||!(['ADDITIVE_FORMAT_ONLY','VERIFIED_NON_ISSUING_WATCH_RETIREMENT'].includes(p.operation))||(p.operation==='ADDITIVE_FORMAT_ONLY'?p.historicalMigration!==false:p.historicalMigration!==true||!p.retirement)||p.databaseReplacement!==false||p.newBackup!==false||p.mediaLossRecoveryClaimed!==false||p.rollback!=='DISABLE_WRITES_KEEP_COMPATIBLE_READERS')return false;
  if(p.operation==='VERIFIED_NON_ISSUING_WATCH_RETIREMENT'&&!researchRetirementVerified(root,bound(p.retirement)))return false;
  const owner=bound(p.owner);if(owner.version!=='explicit-owner-no-full-copy/1'||owner.fullDatabaseCopiesAuthorised!==false||owner.additiveStorageRecoveryAuthorised!==true)return false;
  if(p.capacity.requiredBytes!==startupCapacityBytes()||p.capacity.freeBytes<p.capacity.requiredBytes||p.capacity.baselineFiles!==4)return false;
  const all=bound(p.integrity),required=['.local/signals.sqlite','.local/high-volume-20261128/opportunities.sqlite','.local/v16-20261129/performance.sqlite','.local/trial-20261124/production-v4/engineering-shadow.sqlite'];
  if(!Array.isArray(all)||all.length!==4)return false;
  for(const path of required){const entry=all.find((x:any)=>x.path===path),st=statSync(resolve(root,path));if(!entry?.ok||entry.exit!==0||entry.errors?.length||entry.beforeStat.device!==st.dev||entry.beforeStat.inode!==st.ino||!entry.noBackup)return false;
   for(const pragma of ['quick_check','foreign_key_check']){
    const r=entry.results.find((r:any)=>r.state==='RESULT'&&r.pragma===pragma);
    if(r?.ok!==true||!Array.isArray(r.rows)||(pragma==='foreign_key_check'?r.rows.length!==0:r.rows.length!==1||r.rows[0][pragma]!=='ok'))return false;
   }
   const full=entry.results.some((r:any)=>r.state==='RESULT'&&r.pragma==='integrity_check'&&r.ok===true&&r.rows?.length===1&&r.rows[0].integrity_check==='ok')&&entry.results.some((r:any)=>r.state==='COMPLETE'&&r.ok===true);
   if(!full&&!completeNativeComposite(entry,resolve(root,path)))return false;
  }
  const replay=bound(p.rollbackReplay),renewal=bound(p.renewalReplay);
  return replay.ok===true&&replay.completeContiguousStage===true&&replay.rows>0&&replay.exactReopenedBodyHashes.length===replay.rows&&replay.retryWritesAddedObjects===0&&replay.compatibleRollbackVerified===true&&renewal.ok===true&&renewal.renewals>0&&renewal.maximumSuccessfulRenewalGapMs<renewal.leaseLifetimeMs;
 }catch{return false;}
}
