/** No-copy authoritative verification. A global quick_check covers page use,
 * freelists and cross-table allocation; native per-table integrity_check adds
 * every UNIQUE and table/index consistency check omitted by quick_check.
 * See https://www.sqlite.org/pragma.html#pragma_quick_check .
 * Individual table results are checkpoints, never a complete proof alone.
 */
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,statSync,existsSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
const sha=x=>createHash('sha256').update(x).digest('hex');
const quote=s=>"'"+s.replaceAll("'","''")+"'";
export const fileIdentity=path=>{
 const st=statSync(path,{bigint:true}),wal=existsSync(path+'-wal')?statSync(path+'-wal',{bigint:true}):null;
 return{device:Number(st.dev),inode:Number(st.ino),bytes:Number(st.size),mtimeNS:st.mtimeNs.toString(),wal:wal?{bytes:Number(wal.size),mtimeNS:wal.mtimeNs.toString()}:null};
};
export async function compositeIntegrity(db,{prior=[],checkpoint=()=>{},guard=()=>{}}={}){
 db.exec('PRAGMA query_only=ON;PRAGMA cache_size=-65536;PRAGMA mmap_size=268435456;PRAGMA temp_store=MEMORY;BEGIN');
 const tables=db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' ORDER BY name").all();
 if(tables.some(t=>/^CREATE\s+VIRTUAL/i.test(t.sql??''))){db.exec('ROLLBACK');throw Error('COMPOSITE_VIRTUAL_TABLE_REQUIRES_FULL_NATIVE_CHECK');}
 // Read rightmost b-tree metadata only, to complete small components first.
 // This is scheduling, never a claim that max(rowid) is a population count.
 const order=new Map(tables.map(t=>{try{const q=db.prepare('SELECT max(rowid)n FROM "'+t.name.replaceAll('"','""')+'"');q.setReadBigInts(true);return[t.name,q.get().n??0n];}catch{return[t.name,0n];}}));
 tables.sort((a,b)=>order.get(a.name)<order.get(b.name)?-1:order.get(a.name)>order.get(b.name)?1:a.name.localeCompare(b.name));
 const scope=[{name:'sqlite_schema',sql:null},...tables].map(t=>({...t,sqlHash:sha(t.sql??'SQLITE_INTERNAL_SCHEMA')}));
 const schemaCatalogue=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all();
 const results=[],tasks=[{pragma:'quick_check',sql:'PRAGMA quick_check'},...scope.map(t=>({pragma:'integrity_check_table',table:t.name,sql:'PRAGMA integrity_check('+quote(t.name)+')'})),{pragma:'foreign_key_check',sql:'PRAGMA foreign_key_check'}];
 const ok=r=>r.ok===true&&Array.isArray(r.rows)&&(r.pragma==='foreign_key_check'?r.rows.length===0:r.rows.length===1&&r.rows[0][r.pragma==='quick_check'?'quick_check':'integrity_check']==='ok');
 try{for(const task of tasks){
  guard();const previous=prior.find(r=>r.pragma===task.pragma&&r.table===task.table&&ok(r));
  if(previous){results.push({...previous,reusedIdenticalSnapshot:true});checkpoint({state:'CHECKPOINT',results,scope});continue;}
  checkpoint({state:'BEGIN_COMPONENT',pragma:task.pragma,table:task.table,at:new Date().toISOString()});
  const start=performance.now(),rows=db.prepare(task.sql).all(),result={state:'RESULT',pragma:task.pragma,...(task.table?{table:task.table}:{}),rows,ok:false,seconds:(performance.now()-start)/1000,at:new Date().toISOString()};result.ok=ok({...result,ok:true});results.push(result);
  checkpoint({state:result.ok?'CHECKPOINT':'FAILED',results,scope});if(!result.ok)throw Error('AUTHORITATIVE_INTEGRITY_FAILED:'+task.pragma+':'+(task.table??'global'));
  await new Promise(setImmediate);
 }
 return{method:'COMPLETE_NATIVE_COMPOSITE',ok:true,equivalentComplete:true,fullIntegrityPragmaPassed:false,scope,schemaCatalogue,results,explanation:'Global structural/page/freelist check plus all native table/index/UNIQUE checks and foreign-key check; no omitted tables, no approximation.'};
 }finally{db.exec('ROLLBACK');}
}
async function main(){
 const[pathArg,outArg,legacyArg]=process.argv.slice(2),root=process.cwd(),path=resolve(pathArg??''),out=resolve(outArg??'');
 if(!pathArg||!outArg||![path,out].every(p=>{const r=relative(root,p);return r.startsWith('.local/')&&!r.startsWith('..')&&!isAbsolute(r);}))throw Error('PRIVATE_EXACT_SOURCE_AND_PROOF_PATHS_REQUIRED');
 const before=fileIdentity(path),key=sha(JSON.stringify(before));let prior=[],legacyQuickReused=false;
 if(existsSync(out)){const old=JSON.parse(readFileSync(out));if(old.identityHash===key&&old.engine==='3.53.4')prior=old.results??[];}
 if(!prior.length&&legacyArg&&(!before.wal||before.wal.bytes===0)){
  const old=JSON.parse(readFileSync(legacyArg)).find(x=>resolve(root,x.path)===path),b=old?.beforeStat;
  if(b?.device===before.device&&b?.inode===before.inode&&b?.bytes===before.bytes&&Number(b?.mtimeNS)===Number(before.mtimeNS)&&old.results?.some(r=>r.state==='START'&&r.engine==='3.53.4')){
   const q=old.results.find(r=>r.state==='RESULT'&&r.pragma==='quick_check'&&r.ok&&r.rows?.[0]?.quick_check==='ok');if(q){prior=[q];legacyQuickReused=true;}
  }
 }
 const db=new DatabaseSync(path,{readOnly:true}),engine=db.prepare('SELECT sqlite_version()v').get().v;
 const base={path:relative(root,path),beforeStat:{device:before.device,inode:before.inode,bytes:before.bytes,mtimeNS:before.mtimeNS},identityHash:key,fileIdentity:before,engine,noBackup:true,legacyQuickReused,verifierSHA256:sha(readFileSync(fileURLToPath(import.meta.url)))};
 const save=value=>{writeFileSync(out+'.tmp',JSON.stringify({...base,...value},null,2),{mode:0o600});renameSync(out+'.tmp',out);};
 try{const result=await compositeIntegrity(db,{prior,checkpoint:x=>{console.log(JSON.stringify(x.state==='BEGIN_COMPONENT'?x:{state:x.state,completed:x.results?.length,last:x.results?.at(-1)}));if(x.results)save({...x,ok:false});}});save({...result,at:new Date().toISOString(),exit:0,errors:[]});console.log(JSON.stringify({state:'COMPLETE',path,method:result.method,ok:true,components:result.results.length,legacyQuickReused}));}finally{db.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
