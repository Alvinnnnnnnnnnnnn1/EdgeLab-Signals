import{activeStrategy,assignFixtureStrategy,retireCancelledM2}from'../strategy/m2';
import{eventInV16Scope}from'../v16/authority';
import type{Store}from'../core/store';import{hash,ms}from'../core/domain';import{upcomingFixtures}from'../suggestions/forecasts';import{auScope,acquisitionAttempts,AU_POLICY_HASH,M2_POLICY,M2_POLICY_HASH,M2_ACQUISITION_VERSION,AU_POLICY,LAB_CHECKPOINTS,LAB_ACTIVE_CHECKPOINT_KEYS,checkpointDue,stageDeadline}from'./policy';
export function seedAU(s:Store,g:any,at:string){if(!auScope(g))return false;if(g.acquisition.version===M2_ACQUISITION_VERSION&&activeStrategy(s)?.name!=='M2')throw Error('M2_REVIEWED_ACTIVATION_REQUIRED');retireCancelledM2(s,at);const fixtures=upcomingFixtures(s,at).filter(f=>eventInV16Scope(g,f.event)&&ms(f.event.startsAt)>ms(g.approvedAt));const credits=Math.min(600,g.maxCreditsPerMonth),requests=Math.min(120,g.maxRequestsPerMonth);for(const {event}of fixtures){const assignment=assignFixtureStrategy(s,event,at),policy=assignment?.strategy==='M2'?M2_POLICY:AU_POLICY;const day=event.startsAt.slice(0,10),count=fixtures.filter(f=>f.event.startsAt.slice(0,10)===day).length;for(const c of acquisitionAttempts(event.startsAt,count,credits,requests,policy)){if(!g.stages.includes(c.key))continue;const id=assignment?.strategy==='M2'?hash(['M2-fixture-stage/1',assignment.acquisitionAssignmentId??assignment.id,c.key]):(['T-90','T-20'].includes(c.key)?hash([hash(event),c.minutes]):hash(['au-fixture-stage/1',hash(event),AU_POLICY_HASH,c.key]));if(ms(c.dueAt)<ms(assignment?.strategy==='M2'?assignment.activatedAt:g.approvedAt)||assignment?.strategy==='M2'&&ms(c.deadline)<=ms(at))continue;
 // Expanded early stages must have the same genuine fixture proof required
 // by native acquisition. Queue through the existing source owner, never fetch here.
 const refreshAt=new Date(ms(c.dueAt)-(assignment?.strategy==='M2'&&c.minutes===120?30:5)*60000).toISOString();
 if(ms(at)>=ms(refreshAt)&&ms(at)<ms(c.deadline)&&ms(c.deadline)-ms(fixtures.find(f=>f.event.id===event.id)!.source.retrievedAt)>=6*3600000){
  const sourceId=hash(['au-stage-fixture-refresh/1',hash(event),c.key]);
  s.db.prepare("INSERT OR IGNORE INTO research_jobs(id,kind,state,next_at,deadline,body)VALUES(?,'fixtures','queued',?,?,?)").run(sourceId,refreshAt,c.deadline,JSON.stringify({pregame:{event,window:c.minutes},acquisitionStage:c.key,reason:'Existing six-hour fixture proof expired before expanded acquisition stage'}));
 }
 s.db.prepare("INSERT OR IGNORE INTO recurring_market_jobs VALUES(?,?,?,?,?,'queued',?,NULL)").run(id,event.id,c.key,c.dueAt,c.deadline,JSON.stringify({event,acquisitionVersion:assignment?.strategy==='M1'?AU_POLICY.version:g.acquisition.version,researchOnly:!!c.researchOnly,fundingPlanned:c.fundingPlanned,...(assignment?{strategyName:assignment.strategy,strategyVersion:assignment.strategyVersion,fixtureStrategyId:assignment.id,cohortId:assignment.cohortId}:{})}));}
 if(assignment?.strategy==='M2')seedLabCheckpoints(s,g,event,assignment,fixtures.find(f=>f.event.id===event.id)!.source.retrievedAt,at);}return true;}

/** Lab amendment 4: the 09:00 and 11:00 Melbourne full-slate checks for an M2 fixture, when the grant lists them.
 * Same fixture-proof refresh as the regular stages; paper only (research-only bodies, never issued). */
export function seedLabCheckpoints(s:Store,g:any,event:any,assignment:any,sourceRetrievedAt:string,at:string){
 for(const key of LAB_ACTIVE_CHECKPOINT_KEYS){
  if(!g.stages.includes(key))continue;
  const due=checkpointDue(event.startsAt,key),deadline=stageDeadline(event.startsAt,key);
  if(!Number.isFinite(due)||ms(event.startsAt)-due<LAB_CHECKPOINTS.minLeadMinutes*60000||due<ms(assignment.activatedAt)||deadline<=ms(at))continue;
  const dueAt=new Date(due).toISOString(),deadlineAt=new Date(deadline).toISOString(),refreshAt=new Date(due-5*60000).toISOString();
  if(ms(at)>=ms(refreshAt)&&ms(at)<deadline&&deadline-ms(sourceRetrievedAt)>=6*3600000)s.db.prepare("INSERT OR IGNORE INTO research_jobs(id,kind,state,next_at,deadline,body)VALUES(?,'fixtures','queued',?,?,?)").run(hash(['au-stage-fixture-refresh/1',hash(event),key]),refreshAt,deadlineAt,JSON.stringify({pregame:{event,window:Math.round((ms(event.startsAt)-due)/60000)},acquisitionStage:key,reason:'Existing six-hour fixture proof expired before a Lab full-slate check'}));
  s.db.prepare("INSERT OR IGNORE INTO recurring_market_jobs VALUES(?,?,?,?,?,'queued',?,NULL)").run(hash(['M2-lab-checkpoint/1',assignment.acquisitionAssignmentId??assignment.id,key]),event.id,key,dueAt,deadlineAt,JSON.stringify({event,acquisitionVersion:g.acquisition.version,researchOnly:true,labCheckpoint:LAB_CHECKPOINTS.version,fundingPlanned:true,strategyName:assignment.strategy,strategyVersion:assignment.strategyVersion,fixtureStrategyId:assignment.id,cohortId:assignment.cohortId}));
 }
}

/** Prevent an already-priced fixture repeatedly preceding uncovered fixtures.
 * Closing research cannot displace an actionable checkpoint. */
export function fairJobs(s:Store,jobs:any[]){const seen=new Map<string,number>();for(const j of jobs){const at=s.get<any>('au:last-fixture:'+j.event_id)?.retrievedAt;seen.set(j.event_id,at&&Number.isFinite(Date.parse(at))?Date.parse(at):0);}return[...jobs].sort((a,b)=>Number(a.stage==='T-3m')-Number(b.stage==='T-3m')||Date.parse(a.deadline)-Date.parse(b.deadline)||(Date.parse(s.get<any>('au:last-attempt:'+a.id)?.at??'1970-01-01T00:00:00Z')-Date.parse(s.get<any>('au:last-attempt:'+b.id)?.at??'1970-01-01T00:00:00Z'))||(seen.get(a.event_id)!-seen.get(b.event_id)!)||Date.parse(a.deadline)-Date.parse(b.deadline)||String(a.id).localeCompare(String(b.id)));}
