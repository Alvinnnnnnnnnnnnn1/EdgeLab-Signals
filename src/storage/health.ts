import{STORAGE_BUDGET,startupCapacityBytes}from'./capacity';
import {statSync,statfsSync,existsSync,realpathSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import type {Store} from '../core/store';
import {storageMetrics} from './database.mjs';
const GiB=1024**3;
const previous=new Map<string,{at:number;bytes:number}>();
/** Metadata and <=8 daily counter rows, never table scans or dbstat. No writes.
 * Paths are local-only inputs; responses expose categories, never private paths.
 */
export function readStorageHealth(s:Store,root:string,at=new Date().toISOString()) {
 const marker=s.get<any>('production:m1-trial');
 const candidates:[string,string|undefined][]=[['Source',String(s.db.prepare('PRAGMA database_list').get()?.file??'')],['Opportunity',process.env.EDGELAB_OPPORTUNITY_JOURNAL],['Performance',process.env.EDGELAB_V16_JOURNAL],['M1',marker?.journalPath]];
 const files=candidates.flatMap(([category,path])=>{
  if(!path)return[];const full=resolve(root,path),rel=relative(resolve(root),full);
  if(!rel||rel.startsWith('..')||isAbsolute(rel)||!existsSync(full))return[];
  const physical=relative(realpathSync(root),realpathSync(full));if(!physical||physical.startsWith('..')||isAbsolute(physical))return[];
  const main=statSync(full).size,wal=existsSync(full+'-wal')?statSync(full+'-wal').size:0,now=Date.parse(at),prior=previous.get(full);
  if(!prior||now-prior.at>=60000){if(previous.size>=16)previous.clear();previous.set(full,{at:now,bytes:main+wal});}
  return[{category,mainBytes:main,walBytes:wal,extentDeltaBytes:prior&&now>prior.at?main+wal-prior.bytes:null,sampleSeconds:prior&&now>prior.at?(now-prior.at)/1000:null}];
 }).sort((a,b)=>b.mainBytes+b.walBytes-a.mainBytes-a.walBytes);
 const fs=statfsSync(root),physicalFreeBytes=fs.bavail*fs.bsize;
 const counters=storageMetrics(s.db),daily=counters.days[0]??null;
 const seven=counters.days.slice(0,7).reduce((n,d)=>n+Number(d.inline_bytes)+Number(d.object_bytes),0);
 const currentCaptureHeadroom=startupCapacityBytes();
 return{at,physicalFreeBytes,files,totalMainBytes:files.reduce((n,f)=>n+f.mainBytes,0),totalWalBytes:files.reduce((n,f)=>n+f.walBytes,0),
  recoveryHeadroomEstimateBytes:currentCaptureHeadroom,operatingFloorBytes:STORAGE_BUDGET.admissionFloor,recoveryMode:'owner-authorised additive activation; no full-database copy',
  state:physicalFreeBytes<10*GiB?'critical':physicalFreeBytes<STORAGE_BUDGET.admissionFloor?'storage admission held':physicalFreeBytes<currentCaptureHeadroom?'startup capacity limited':'operating capacity available; integrity and activation proof still required',
  counters:{...counters,scope:'source database compact writes only; other connections/legacy writes excluded',latestRecordedDay:daily?.day??null,sevenRecordedDaysStoredBytes:seven,
   logicalBytesAvoided:counters.days.reduce((n,d)=>n+Number(d.logical_bytes)-Number(d.inline_bytes)-Number(d.object_bytes),0)},
  budget:{targetDerivedBytesPerDay:.5*GiB,maximumHotDerivedBytes:7*GiB,hotDays:14,status:'validation target; no automatic evidence deletion'},
  archive:{state:'not attested by health endpoint',retention:'immutable evidence retained until independent restore and retirement proofs pass'},
  caveat:'File extents and cumulative write counters are not exclusive APFS allocation or projected full-production growth.'};
}
