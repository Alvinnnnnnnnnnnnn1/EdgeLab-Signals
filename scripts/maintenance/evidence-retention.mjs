/** Explicit allowlist retirement. Never discovers or deletes unknown files. */
import{readFileSync,statSync,existsSync,unlinkSync,lstatSync,openSync,writeSync,closeSync,fsyncSync}from'node:fs';
import{createHash}from'node:crypto';import{execFileSync,spawnSync}from'node:child_process';import{resolve,sep}from'node:path';
import{EvidenceArchive,signature}from'./evidence-archive.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
export function eligibleRetirement({path,root,protectedPaths,source,proofs,catalogue,archiveProof,archiveSignature}){
 const p=resolve(path),base=resolve(root)+sep;if(!p.startsWith(base)||lstatSync(p).isSymbolicLink())throw Error('EXACT_PRIVATE_REGULAR_FILE_REQUIRED');if(!statSync(p).isFile())throw Error('REGULAR_FILE_REQUIRED');
 if(protectedPaths.some(x=>p===resolve(x)||p.startsWith(resolve(x)+sep)))throw Error('PROTECTED_PATH');
 if(!/^[a-f0-9]{64}$/.test(archiveProof.sha256)||!archiveProof.independentInodes||archiveProof.sha256!==archiveProof.restoredSHA256||archiveProof.integrity!=='ok'||JSON.stringify(archiveSignature)!==JSON.stringify(archiveProof.signature))throw Error('SEALED_INDEPENDENT_ARCHIVE_REQUIRED');
 if(!source||source.path!==p||!['verified','retired'].includes(source.state)||source.signature!==JSON.stringify(signature(p)))throw Error('SOURCE_NOT_EXACTLY_VERIFIED');
 const tables=JSON.parse(source.schema_json);if(proofs.length!==tables.length||tables.some(t=>!proofs.some(x=>x.table_name===t.name)))throw Error('COMPLETE_SOURCE_PROOFS_REQUIRED');
 if(!catalogue||sha(catalogue.body)!==catalogue.sha256)throw Error('ORIGINAL_PROVENANCE_REQUIRED');return true;
}
export function retireBatch({archivePath,archiveProof,entries,protectedPaths,root,receiptPath,maximumFiles=4,activeReferences,apply=false}){
 if(!Number.isInteger(maximumFiles)||maximumFiles<1||maximumFiles>8)throw Error('BOUNDED_BATCH_REQUIRED');if(typeof activeReferences!=='function')throw Error('FRESH_DEPENDENCY_GUARD_REQUIRED');const a=new EvidenceArchive(archivePath,()=>{},true),receipts=[];let fd;
 try{const sealSignature=signature(archivePath);if(JSON.stringify(signature(archiveProof.restoredPath))!==JSON.stringify(archiveProof.restoredSignature)||sealSignature.main.slice(0,2).join()===archiveProof.restoredSignature.main.slice(0,2).join())throw Error('INDEPENDENT_RESTORE_CHANGED');
 for(const entry of entries.slice(0,maximumFiles)){const p=resolve(entry.source);if(!existsSync(p)){receipts.push({path:p,state:'ALREADY_ABSENT_NO_ACTION'});continue;}
 const source=a.db.prepare('SELECT *FROM sources WHERE path=?').get(p),proofs=source?a.db.prepare('SELECT *FROM proofs WHERE source_id=?').all(source.id):[],catalogue=source?a.db.prepare('SELECT *FROM source_catalogue WHERE source_id=?').get(source.id):null;
 eligibleRetirement({path:p,root,protectedPaths,source,proofs,catalogue,archiveProof,archiveSignature:sealSignature});
 if(activeReferences().some(x=>x===p||x.startsWith(p+'/')))throw Error('ACTIVE_REFERENCE:'+p);
 const open=spawnSync('/usr/sbin/lsof',['-t','--',p,p+'-wal',p+'-shm',p+'-journal'],{encoding:'utf8'});if(open.status!==1||open.stdout.trim())throw Error('OPEN_FILE_OR_LSOF_UNCERTAIN:'+p);
 if(existsSync(p+'-journal')&&statSync(p+'-journal').size)throw Error('ROLLBACK_JOURNAL_PRESERVE_ORIGINAL:'+p);
 if(existsSync(p+'-wal')&&statSync(p+'-wal').size&&!JSON.parse(source.signature).wal)throw Error('UNARCHIVED_WAL_PRESERVE_ORIGINAL:'+p);
 const receipt={at:new Date().toISOString(),path:p,bytes:statSync(p).size,signature:signature(p),archivePath,archiveSHA256:archiveProof.sha256,sourceID:source.id,tableProofs:proofs,state:apply?'RETIRE_AUTHORISED':'DRY_RUN'};
 if(apply){fd=openSync(receiptPath,'a',0o600);writeSync(fd,JSON.stringify(receipt)+'\n');fsyncSync(fd);closeSync(fd);fd=undefined;eligibleRetirement({path:p,root,protectedPaths,source,proofs,catalogue,archiveProof,archiveSignature:signature(archivePath)});unlinkSync(p);for(const suffix of['-wal','-shm'])if(existsSync(p+suffix))unlinkSync(p+suffix);}
 receipts.push(receipt);
 }return receipts;
 }finally{if(fd!==undefined)closeSync(fd);a.close();}
}
