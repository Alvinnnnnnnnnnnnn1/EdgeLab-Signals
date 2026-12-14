import {readFileSync,statSync,statfsSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
export const GiB=1024**3;
/** Additive format activation: no historical migration, database clone or
 * database replacement. Reserve WAL space separately from bounded new writes.
 * Compatible code rollback retains every committed record and shared object. */
export const STORAGE_BUDGET=Object.freeze({version:'additive-storage/1',untouchedFloor:10*GiB,walReserve:8*GiB,build:GiB,compatibleCodeRollback:.5*GiB,testScratch:64*1024**2,boundedNewExtents:8*GiB,admissionFloor:20*GiB,perDatabaseWalLimit:2*GiB});
export const startupCapacityBytes=()=>STORAGE_BUDGET.untouchedFloor+STORAGE_BUDGET.walReserve+STORAGE_BUDGET.build+STORAGE_BUDGET.compatibleCodeRollback+STORAGE_BUDGET.testScratch+STORAGE_BUDGET.boundedNewExtents;
export function assessStorageCapacity(freeBytes:number,wals:number[],extentGrowth=0){
 if(![freeBytes,extentGrowth,...wals].every(Number.isFinite)||freeBytes<0||wals.some(n=>n<0))throw Error('STORAGE_OBSERVATION_INVALID');
 const reasons:string[]=[];
 if(freeBytes<STORAGE_BUDGET.admissionFloor)reasons.push('PHYSICAL_FREE_BELOW_ADMISSION_FLOOR');
 if(wals.some(n=>n>STORAGE_BUDGET.perDatabaseWalLimit))reasons.push('WAL_RESERVE_EXCEEDED');
 if(extentGrowth>STORAGE_BUDGET.boundedNewExtents)reasons.push('MONITORED_EXTENT_BUDGET_EXHAUSTED');
 return{safe:reasons.length===0,reasons,freeBytes,extentGrowth,wals,startupRequiredBytes:startupCapacityBytes(),startupCapacityAvailable:freeBytes>=startupCapacityBytes(),budget:STORAGE_BUDGET};
}
let cached:{key:string;at:number;value:ReturnType<typeof evaluatePolicy>}|undefined;
function evaluatePolicy(root:string,path:string){
 const p=JSON.parse(readFileSync(path,'utf8')) as {version:string;files:{path:string;baselineExtentBytes:number}[]};
 if(p.version!==STORAGE_BUDGET.version||p.files.length!==4)throw Error('STORAGE_POLICY_INVALID');
 const wals:number[]=[];let growth=0;
 for(const f of p.files){const file=resolve(root,f.path),rel=relative(root,file);if(!rel.startsWith('.local/')||rel.startsWith('..')||isAbsolute(rel)||!Number.isSafeInteger(f.baselineExtentBytes)||f.baselineExtentBytes<0)throw Error('STORAGE_POLICY_PATH_OR_BASELINE_INVALID');
  const main=statSync(file).size;let wal=0;try{wal=statSync(file+'-wal').size;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  wals.push(wal);growth+=Math.max(0,main+wal-f.baselineExtentBytes);
 }
 const fs=statfsSync(root);return assessStorageCapacity(fs.bavail*fs.bsize,wals,growth);
}
/** Called only before new work. Existing tasks drain normally; heartbeats,
 * ownership renewal and delivery records keep their existing control paths.
 * The guarded operator pins this private policy in all execution environments.
 * No JSON body scans, copies, persistent samples or provider calls occur here. */
export function productionStorageAdmission(root=process.cwd()){
 const path=process.env.EDGELAB_STORAGE_POLICY;if(!path)return{enabled:false,safe:true,reasons:[] as string[]};
 const key=resolve(root)+'\0'+resolve(path),now=performance.now();
 try{if(!cached||cached.key!==key||now-cached.at>=5000)cached={key,at:now,value:evaluatePolicy(resolve(root),path)};return{enabled:true,...cached.value};}
 catch{return{enabled:true,safe:false,reasons:['STORAGE_POLICY_OR_OBSERVATION_UNAVAILABLE']};}
}
