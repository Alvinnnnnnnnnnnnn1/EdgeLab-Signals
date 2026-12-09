import{eventInV16Scope}from'../v16/authority';
import type{Store}from'../core/store';import{hash,ms}from'../core/domain';import{upcomingFixtures}from'../suggestions/forecasts';import{auScope,acquisitionAttempts,AU_POLICY_HASH}from'./policy';
export function seedAU(s:Store,g:any,at:string){if(!auScope(g))return false;const fixtures=upcomingFixtures(s,at).filter(f=>eventInV16Scope(g,f.event)&&ms(f.event.startsAt)>ms(g.approvedAt));const credits=Math.min(600,g.maxCreditsPerMonth),requests=Math.min(120,g.maxRequestsPerMonth);for(const {event}of fixtures){const day=event.startsAt.slice(0,10),count=fixtures.filter(f=>f.event.startsAt.slice(0,10)===day).length;for(const c of acquisitionAttempts(event.startsAt,count,credits,requests)){if(!g.stages.includes(c.key))continue;const id=(['T-90','T-20'].includes(c.key)?hash([hash(event),c.minutes]):hash(['au-fixture-stage/1',hash(event),AU_POLICY_HASH,c.key]));if(ms(c.dueAt)<ms(g.approvedAt))continue;
 // Expanded early stages must have the same genuine fixture proof required
 // by native acquisition. Queue through the existing source owner, never fetch here.
 const refreshAt=new Date(ms(c.dueAt)-5*60000).toISOString();
 if(ms(at)>=ms(refreshAt)&&ms(at)<ms(c.deadline)&&ms(c.deadline)-ms(fixtures.find(f=>f.event.id===event.id)!.source.retrievedAt)>=6*3600000){
  const sourceId=hash(['au-stage-fixture-refresh/1',hash(event),c.key]);
  s.db.prepare("INSERT OR IGNORE INTO research_jobs(id,kind,state,next_at,deadline,body)VALUES(?,'fixtures','queued',?,?,?)").run(sourceId,refreshAt,c.deadline,JSON.stringify({pregame:{event,window:c.minutes},acquisitionStage:c.key,reason:'Existing six-hour fixture proof expired before expanded acquisition stage'}));
 }
 s.db.prepare("INSERT OR IGNORE INTO recurring_market_jobs VALUES(?,?,?,?,?,'queued',?,NULL)").run(id,event.id,c.key,c.dueAt,c.deadline,JSON.stringify({event,acquisitionVersion:g.acquisition.version,researchOnly:!!c.researchOnly,fundingPlanned:c.fundingPlanned}));}}return true;}

/** Prevent an already-priced fixture repeatedly preceding uncovered fixtures.
 * Closing research cannot displace an actionable checkpoint. */
export function fairJobs(s:Store,jobs:any[]){const seen=new Map<string,number>();for(const j of jobs){const at=s.get<any>('au:last-fixture:'+j.event_id)?.retrievedAt;seen.set(j.event_id,at&&Number.isFinite(Date.parse(at))?Date.parse(at):0);}return[...jobs].sort((a,b)=>Number(a.stage==='T-3m')-Number(b.stage==='T-3m')||(Date.parse(s.get<any>('au:last-attempt:'+a.id)?.at??'1970-01-01T00:00:00Z')-Date.parse(s.get<any>('au:last-attempt:'+b.id)?.at??'1970-01-01T00:00:00Z'))||(seen.get(a.event_id)!-seen.get(b.event_id)!)||Date.parse(a.deadline)-Date.parse(b.deadline)||String(a.id).localeCompare(String(b.id)));}
