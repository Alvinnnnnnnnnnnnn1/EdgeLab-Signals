import{pendingShadowEvents,settleAvailableShadows}from'../../shadow-models/settlement';
import {z} from 'zod';
import {Store} from '../../core/store';
import {ms,hash,type Event,type Receipt} from '../../core/domain';
import {JsonHTTP} from '../../providers/http';
import {bdlEvent,normalizeBDLStats} from '../../providers/balldontlie';
import {labFinalEvents} from './lab-events';

export const FINAL_POLLING={firstAfterMinutes:105,fixtureTtlSeconds:60,statsTtlSeconds:30,activeRetrySeconds:90,longGameRetrySeconds:300}as const;
interface Progress {finalStatusObservedAt?:string;finalEvidenceObservedAt?:string;phase:'fixture'|'stats';nextAt:string;cursor?:number;seen?:number[];fixture?:unknown;source?:Receipt;lastCompleteAt?:string;reason?:string;}
export function registeredEvents(store:Store,at=new Date().toISOString()){
 // GROUP BY must sort identities, never multi-megabyte forecast bodies. Read
 // one canonical registration per event by rowid after the bounded grouping.
 const result=new Map<string,Event>();for(const t of ['shadow_forecasts','prospective_forecasts','experimental_forecasts']){
  const body=store.db.prepare(`SELECT json_extract(body,'$.event') AS event FROM ${t} WHERE rowid=?`);
  for(const r of store.db.prepare(`SELECT event_id,min(rowid) AS first_row FROM ${t} GROUP BY event_id`).iterate()){
   const record=body.get(r.first_row!)as{event:string}|undefined;if(record?.event)result.set(String(r.event_id),JSON.parse(record.event));
  }
 }
 for(const r of store.db.prepare("SELECT json_extract(body,'$.quote.event') AS event FROM experimental_suggestions").all()as{event:string}[])if(r.event){const e=JSON.parse(r.event)as Event;result.set(e.id,e);}for(const event of pendingShadowEvents())result.set(event.id,event);
 // Strategy Lab games (paper only): registered so their finals are collected while live issuance is paused.
 for(const event of labFinalEvents(at))if(!result.has(event.id))result.set(event.id,event);return[...result.values()];
}
export function finalSchedule(store:Store,at:string){const pending=new Set((store.db.prepare('SELECT json_extract(body,\'$.quote.event.id\') AS event FROM experimental_suggestions WHERE id NOT IN (SELECT signal_id FROM experimental_grades)').all()as{event:string}[]).map(r=>r.event));for(const event of pendingShadowEvents())pending.add(event.id);return registeredEvents(store,at).filter(e=>e.league==='NBA').map(event=>{
 const key=`reliable:final:${event.id}`,saved=store.get<Progress>(key),nextAt=saved?.nextAt??new Date(ms(event.startsAt)+FINAL_POLLING.firstAfterMinutes*60000).toISOString();return{event,key,progress:saved,nextAt};
}).filter(t=>ms(at)-ms(t.event.startsAt)<=4*86400000||!t.progress?.lastCompleteAt||t.progress.phase==='stats'||pending.has(t.event.id)).sort((a,b)=>Number(pending.has(b.event.id))-Number(pending.has(a.event.id))||Number(b.progress?.phase==='stats')-Number(a.progress?.phase==='stats')||ms(a.nextAt)-ms(b.nextAt)||a.event.id.localeCompare(b.event.id));}
/** When the finals job must next wake: the EARLIEST time any registered game is due. The schedule's first entry is the
 * highest-priority game, not the soonest; waking on it let one ungraded pick re-checked once a day hold back every other
 * game (22 Dec 2026: ten Strategy Lab games waited behind a pick due at 12:53Z). */
export const earliestFinalAt=(schedule:{nextAt:string}[])=>schedule.length?schedule.reduce((a,t)=>ms(t.nextAt)<ms(a)?t.nextAt:a,schedule[0].nextAt):null;
export function ensureFinalJob(store:Store,at:string){const schedule=finalSchedule(store,at),soonest=earliestFinalAt(schedule);if(soonest===null)return;const next={nextAt:soonest};const existing=store.db.prepare("SELECT next_at FROM research_jobs WHERE id='finals'").get()as{next_at:string}|undefined;if(!existing)store.db.prepare("INSERT INTO research_jobs(id,kind,next_at,state,body) VALUES ('finals','finals',?,'queued','{}')").run(next.nextAt);else if(ms(existing.next_at)>ms(next.nextAt))store.db.prepare("UPDATE research_jobs SET next_at=?,state='queued',error='REGISTERED_RESULTS_REQUIRE_RECONCILIATION' WHERE id='finals'").run(next.nextAt);}
export async function finalStep(store:Store,http:JsonHTTP,at:string){
 const all=finalSchedule(store,at),target=all.find(t=>ms(t.nextAt)<=ms(at));if(!target)return{nextAt:earliestFinalAt(all)??new Date(ms(at)+6*3600000).toISOString(),reason:'NO_REGISTERED_FINAL_DUE'};
 // Several games due at once: one request checks every fixture, or fetches statistics for several games. One request per step either way.
 const batch=batchTargets(all,at);if(batch.kind==='stats')return batchStatsStep(store,http,at,batch.targets);if(batch.kind==='fixtures')return batchFixtureStep(store,http,at,batch.targets);
 const{event,key}=target,native=event.id.split(':').at(-1)!;if(!/^[1-9]\d*$/.test(native))throw new Error('EXACT_FINAL_FIXTURE_ID_REQUIRED');
 const p=target.progress??{phase:'fixture',nextAt:at}as Progress;
 if(p.phase==='fixture'){
  const page=await http.get('balldontlie',`/nba/v1/games/${native}`,{},FINAL_POLLING.fixtureTtlSeconds,0),raw=z.object({data:z.object({id:z.number().int(),status:z.string(),postponed:z.boolean().optional()}).passthrough()}).parse(page.body).data,current=bdlEvent(raw);
  if(current.id!==event.id||current.homeId!==event.homeId||current.awayId!==event.awayId||current.season!==event.season||Math.abs(ms(current.startsAt)-ms(event.startsAt))>300000){store.set(key,{...p,nextAt:new Date(ms(at)+86400000).toISOString(),reason:'EXACT_FINAL_FIXTURE_CHANGED'});return{nextAt:at,reason:'EXACT_FINAL_FIXTURE_CHANGED'};}
  if(raw.status!=='Final'||raw.postponed){store.set(key,{...p,nextAt:new Date(ms(at)+(raw.postponed?15*60000:ms(at)-ms(event.startsAt)>5*3600000?FINAL_POLLING.longGameRetrySeconds*1000:FINAL_POLLING.activeRetrySeconds*1000)).toISOString(),reason:raw.postponed?'FIXTURE_POSTPONED':'FIXTURE_NOT_FINAL'});return{nextAt:at,reason:'FIXTURE_NOT_FINAL'};}
  store.set(key,{...p,phase:'stats',finalStatusObservedAt:p.finalStatusObservedAt??page.receipt.retrievedAt,nextAt:at,fixture:raw,source:page.receipt,cursor:undefined,seen:[]});
 }else{
  if(!p.fixture||!p.source||!store.hasReceipt(p.source))throw new Error('FINAL_FIXTURE_SOURCE_MISSING');
  const page=await http.get('balldontlie','/nba/v1/stats',{'game_ids[]':[native],per_page:'100',...(p.cursor?{cursor:String(p.cursor)}:{})},FINAL_POLLING.statsTtlSeconds,0),parsed=z.object({data:z.array(z.object({game:z.object({id:z.number().int()})}).passthrough()),meta:z.object({next_cursor:z.number().int().positive().nullable().optional()})}).parse(page.body);
  if(parsed.data.some(r=>r.game.id!==Number(native)))throw new Error('FINAL_STATISTICS_OUTSIDE_EXACT_FIXTURE');
  const normalized=normalizeBDLStats(page.body,page.receipt,[{body:p.fixture,receipt:p.source}]),cursor=parsed.meta.next_cursor??undefined;
  if(cursor&&(cursor===p.cursor||p.seen?.includes(cursor)))throw new Error('FINAL_STATS_CURSOR_CYCLE');
  // Immutable inserts precede cursor movement. A lost process replays cached
  // original bytes and exact row IDs; it cannot double a final or a grade.
  const observedAt=[at,page.receipt.retrievedAt].sort().at(-1)!;const inserted=store.ingest(normalized.logs,observedAt);try{settleAvailableShadows(store,at);}catch(e){store.set('shadow:settlement-hold',{at,reason:(e as Error).message});}
  if(cursor)store.set(key,{...p,cursor,seen:[...(p.seen??[]),cursor],nextAt:at,reason:normalized.exclusions.length?'SOURCE_ROWS_EXCLUDED':null});
  else store.set(key,{phase:'fixture',finalStatusObservedAt:p.finalStatusObservedAt??p.source.retrievedAt,finalEvidenceObservedAt:page.receipt.retrievedAt,nextAt:new Date(ms(at)+(normalized.exclusions.length?6:24)*3600000).toISOString(),lastCompleteAt:at,reason:normalized.exclusions.length?'SOURCE_ROWS_EXCLUDED':null});
  store.set('reliable:last-final-collection',{at,finalStatusObservedAt:p.finalStatusObservedAt??p.source.retrievedAt,providerCompletedAt:null,finalEvidenceObservedAt:page.receipt.retrievedAt,eventId:event.id,inserted,exclusions:normalized.exclusions.length,complete:!cursor,sourceHash:page.receipt.hash});
 }
 const next=earliestFinalAt(finalSchedule(store,at))??new Date(ms(at)+6*3600000).toISOString();return{nextAt:next,reason:null};
}
export function gradingVersion(store:Store){return hash(['hypothetical-grading/1.4.8.1',...['logs','experimental_suggestions','source_receipts','receipts'].map(t=>store.db.prepare(`SELECT count(*) AS n,max(rowid) AS last FROM ${t}`).get())]);}

/** Batched final collection (finals/2). Used only when two or more games are due together; a single due game keeps the
 * per-game path above. Same exact-identity checks, immutable inserts before any cursor moves, one provider request per step. */
export const FINAL_BATCH={maxFixtures:15,maxStatsGames:8,statsPerPage:100,key:'reliable:final-batch'}as const;
type Target=ReturnType<typeof finalSchedule>[number];
const nativeId=(t:Target)=>{const n=t.event.id.split(':').at(-1)!;if(!/^[1-9]\d*$/.test(n))throw new Error('EXACT_FINAL_FIXTURE_ID_REQUIRED');return n;};
function batchTargets(all:Target[],at:string):{kind:'stats'|'fixtures'|'single';targets:Target[]}{
 const due=all.filter(t=>ms(t.nextAt)<=ms(at)),stats=due.filter(t=>t.progress?.phase==='stats'),fresh=stats.filter(t=>!t.progress?.cursor);
 if(stats.length>=2&&fresh.length>=2)return{kind:'stats',targets:fresh};
 if(stats.length)return{kind:'single',targets:[]};
 const fixtures=due.filter(t=>(t.progress?.phase??'fixture')==='fixture');return fixtures.length>=2?{kind:'fixtures',targets:fixtures.slice(0,FINAL_BATCH.maxFixtures)}:{kind:'single',targets:[]};
}
const nextOf=(store:Store,at:string)=>({nextAt:earliestFinalAt(finalSchedule(store,at))??new Date(ms(at)+6*3600000).toISOString(),reason:null});
async function batchFixtureStep(store:Store,http:JsonHTTP,at:string,targets:Target[]){
 for(const t of targets)nativeId(t);
 const day=(x:number)=>new Date(x).toISOString().slice(0,10),starts=targets.map(t=>ms(t.event.startsAt));
 const page=await http.get('balldontlie','/nba/v1/games',{start_date:day(Math.min(...starts)-86400000),end_date:day(Math.max(...starts)),per_page:'100'},FINAL_POLLING.fixtureTtlSeconds,0);
 const games=z.object({data:z.array(z.object({id:z.number().int(),status:z.string(),postponed:z.boolean().optional()}).passthrough())}).parse(page.body).data;
 for(const t of targets){
  const p=t.progress??{phase:'fixture',nextAt:at}as Progress,raw=games.find(g=>g.id===Number(nativeId(t)));
  if(!raw){store.set(t.key,{...p,nextAt:new Date(ms(at)+FINAL_POLLING.activeRetrySeconds*1000).toISOString(),reason:'FIXTURE_NOT_LISTED'});continue;}
  const current=bdlEvent(raw),event=t.event;
  if(current.id!==event.id||current.homeId!==event.homeId||current.awayId!==event.awayId||current.season!==event.season||Math.abs(ms(current.startsAt)-ms(event.startsAt))>300000){store.set(t.key,{...p,nextAt:new Date(ms(at)+86400000).toISOString(),reason:'EXACT_FINAL_FIXTURE_CHANGED'});continue;}
  if(raw.status!=='Final'||raw.postponed){store.set(t.key,{...p,nextAt:new Date(ms(at)+(raw.postponed?15*60000:ms(at)-ms(event.startsAt)>5*3600000?FINAL_POLLING.longGameRetrySeconds*1000:FINAL_POLLING.activeRetrySeconds*1000)).toISOString(),reason:raw.postponed?'FIXTURE_POSTPONED':'FIXTURE_NOT_FINAL'});continue;}
  store.set(t.key,{...p,phase:'stats',finalStatusObservedAt:p.finalStatusObservedAt??page.receipt.retrievedAt,nextAt:at,fixture:raw,source:page.receipt,cursor:undefined,seen:[]});
 }
 return nextOf(store,at);
}
async function batchStatsStep(store:Store,http:JsonHTTP,at:string,eligible:Target[]){
 const saved=store.get<{ids:string[];cursor?:number;seen:number[]}>(FINAL_BATCH.key),byId=new Map(eligible.map(t=>[t.event.id,t]));
 // A saved batch resumes while every game in it is still due in the statistics phase, judged against all such games (not a slice).
 const resume=saved&&saved.ids.length&&saved.ids.length<=FINAL_BATCH.maxStatsGames&&saved.ids.every(id=>byId.has(id))?saved:null,targets=resume?resume.ids.map(id=>byId.get(id)!):eligible.slice(0,FINAL_BATCH.maxStatsGames),batch=resume??{ids:targets.map(t=>t.event.id),cursor:undefined,seen:[]as number[]};
 for(const t of targets){const p=t.progress!;if(!p.fixture||!p.source||!store.hasReceipt(p.source))throw new Error('FINAL_FIXTURE_SOURCE_MISSING');}
 const natives=targets.map(nativeId),allowed=new Set(natives.map(Number));
 const page=await http.get('balldontlie','/nba/v1/stats',{'game_ids[]':natives,per_page:String(FINAL_BATCH.statsPerPage),...(batch.cursor?{cursor:String(batch.cursor)}:{})},FINAL_POLLING.statsTtlSeconds,0),parsed=z.object({data:z.array(z.object({game:z.object({id:z.number().int()})}).passthrough()),meta:z.object({next_cursor:z.number().int().positive().nullable().optional()})}).parse(page.body);
 if(parsed.data.some(r=>!allowed.has(r.game.id)))throw new Error('FINAL_STATISTICS_OUTSIDE_EXACT_FIXTURE');
 const normalized=normalizeBDLStats(page.body,page.receipt,targets.map(t=>({body:t.progress!.fixture,receipt:t.progress!.source!}))),cursor=parsed.meta.next_cursor??undefined;
 if(cursor&&(cursor===batch.cursor||batch.seen.includes(cursor)))throw new Error('FINAL_STATS_CURSOR_CYCLE');
 // Immutable inserts precede cursor movement, as on the per-game path.
 const observedAt=[at,page.receipt.retrievedAt].sort().at(-1)!;const inserted=store.ingest(normalized.logs,observedAt);try{settleAvailableShadows(store,at);}catch(e){store.set('shadow:settlement-hold',{at,reason:(e as Error).message});}
 if(cursor){store.set(FINAL_BATCH.key,{ids:batch.ids,cursor,seen:[...batch.seen,cursor]});for(const t of targets)store.set(t.key,{...t.progress!,reason:normalized.exclusions.length?'SOURCE_ROWS_EXCLUDED':null});}/* due time held while the batch is in progress */
 else{store.set(FINAL_BATCH.key,null);for(const t of targets){const p=t.progress!;store.set(t.key,{phase:'fixture',finalStatusObservedAt:p.finalStatusObservedAt??p.source!.retrievedAt,finalEvidenceObservedAt:page.receipt.retrievedAt,nextAt:new Date(ms(at)+(normalized.exclusions.length?6:24)*3600000).toISOString(),lastCompleteAt:at,reason:normalized.exclusions.length?'SOURCE_ROWS_EXCLUDED':null});}}
 store.set('reliable:last-final-collection',{at,batch:batch.ids,inserted,exclusions:normalized.exclusions.length,complete:!cursor,sourceHash:page.receipt.hash});
 return nextOf(store,at);
}
