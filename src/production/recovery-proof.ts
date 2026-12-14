import {readFileSync,statSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {startupCapacityBytes} from '../storage/capacity';
const digest=(s:Buffer)=>createHash('sha256').update(s).digest('hex');
export function deploymentRecoveryVerified(review:any,at:string,root=process.cwd()){
 // Historical backup-backed activations retain their existing contract.
 if(review.freshBackupIntegrityVerified===true)return true;
 if(!review.noCopyRecovery)return false;
 try{
  const bound=(ref:{path:string;sha256:string})=>{const path=resolve(root,ref.path),rel=relative(resolve(root),path),st=statSync(path);if(!rel.startsWith('.local/')||isAbsolute(rel)||rel.startsWith('..')||st.uid!==process.getuid?.()||st.mode&0o022||st.size>4*1024**2)throw Error('PRIVATE_RECOVERY_REFERENCE_REQUIRED');const raw=readFileSync(path);if(digest(raw)!==ref.sha256)throw Error('RECOVERY_REFERENCE_DRIFT');return JSON.parse(raw.toString());};
  const p=bound(review.noCopyRecovery),age=Date.parse(at)-Date.parse(p.at);
  if(p.version!=='owner-authorised-additive-no-copy/1'||!Number.isFinite(age)||age<0||age>600000||p.commit!==review.commit||p.codeHash!==review.codeHash||p.operation!=='ADDITIVE_FORMAT_ONLY'||p.historicalMigration!==false||p.databaseReplacement!==false||p.newBackup!==false||p.mediaLossRecoveryClaimed!==false||p.rollback!=='DISABLE_WRITES_KEEP_COMPATIBLE_READERS')return false;
  const owner=bound(p.owner);if(owner.version!=='explicit-owner-no-full-copy/1'||owner.fullDatabaseCopiesAuthorised!==false||owner.additiveStorageRecoveryAuthorised!==true)return false;
  if(p.capacity.requiredBytes!==startupCapacityBytes()||p.capacity.freeBytes<p.capacity.requiredBytes||p.capacity.baselineFiles!==4)return false;
  const all=bound(p.integrity),required=['.local/signals.sqlite','.local/high-volume-20261128/opportunities.sqlite','.local/v16-20261129/performance.sqlite','.local/trial-20261124/production-v4/engineering-shadow.sqlite'];
  if(!Array.isArray(all)||all.length!==4)return false;
  for(const path of required){const entry=all.find((x:any)=>x.path===path),st=statSync(resolve(root,path));if(!entry?.ok||entry.exit!==0||entry.errors?.length||entry.beforeStat.device!==st.dev||entry.beforeStat.inode!==st.ino||!entry.noBackup)return false;
   for(const pragma of ['quick_check','integrity_check','foreign_key_check']){
    const r=entry.results.find((r:any)=>r.state==='RESULT'&&r.pragma===pragma);
    if(r?.ok!==true||!Array.isArray(r.rows)||(pragma==='foreign_key_check'?r.rows.length!==0:r.rows.length!==1||r.rows[0][pragma]!=='ok'))return false;
   }
   if(!entry.results.some((r:any)=>r.state==='COMPLETE'&&r.ok===true))return false;
  }
  const replay=bound(p.rollbackReplay),renewal=bound(p.renewalReplay);
  return replay.ok===true&&replay.completeContiguousStage===true&&replay.rows>0&&replay.exactReopenedBodyHashes.length===replay.rows&&replay.retryWritesAddedObjects===0&&replay.compatibleRollbackVerified===true&&renewal.ok===true&&renewal.renewals>0&&renewal.maximumSuccessfulRenewalGapMs<renewal.leaseLifetimeMs;
 }catch{return false;}
}
