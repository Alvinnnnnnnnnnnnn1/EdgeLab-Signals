import{hash,ms}from'../core/domain';
export const ACQUISITION_VERSION='au-expanded-acquisition/1.0.0';
export const AU_POLICY=Object.freeze({version:ACQUISITION_VERSION,regions:'au',league:'NBA',workingCredits:18000,reserve:2000,dailyCredits:600,dailyRequests:120,monthlyRequests:3000,markets:8,stages:[{key:'T-12h',minutes:720,priority:7},{key:'T-6h',minutes:360,priority:4},{key:'T-3h',minutes:180,priority:5},{key:'T-90',minutes:90,priority:1},{key:'T-45m',minutes:45,priority:3},{key:'T-20',minutes:20,priority:0},{key:'T-10m',minutes:10,priority:2},{key:'T-3m',minutes:3,priority:6,researchOnly:true}],scheduling:'Actionable checkpoints before closing research; oldest observed fixture first; all native guards retained',selection:'UNCHANGED',settlement:'Only individually verified books may issue; others research-only',exchange:'Separate; no commission/liquidity assumptions'});
export const M2_ACQUISITION_VERSION='m2-acquisition/2.0.0';
export const M2_STAGES=[{key:'T-120',minutes:120,priority:3},{key:'T-60',minutes:60,priority:2},{key:'T-30',minutes:30,priority:1},{key:'T-15',minutes:15,priority:0}]as const;
export const M2_POLICY=Object.freeze({...AU_POLICY,version:M2_ACQUISITION_VERSION,stages:M2_STAGES,scheduling:'Exactly120/60/30/15; authoritative fixture assignments; deadline-first bounded execution',selection:'Independently versioned active M2 CORE price policy; existing M1 engine and other safeguards unchanged'});
export const M2_POLICY_HASH=hash(M2_POLICY);
/** Strategy Lab full-slate checks (Lab amendment 4, owner decision of 24 Dec 2026): one price snapshot of every M2 game
 * still at least 10 minutes from tip at 09:00 and 11:00 Melbourne on its slate date. Paper only: never issued or delivered.
 * Separate from M2_STAGES, so the M2 acquisition policy and its hash are unchanged; a grant authorises them by listing the keys. */
/** Lab amendment 8 (owner request of 25 Dec 2026): three earlier full-slate checks, where stored prices were most often 3%+
 * better than the closing price (19:00 and 23:00 Melbourne the evening before the slate, 05:00 on the slate date). */
/** Lab amendment 15 (owner request of 28 Dec 2026): the 05:00 check moves to 07:30 Melbourne, a time the owner can act on.
 * C-0500 stays defined only so jobs queued before the change still validate (a grant without it closes them unrequested);
 * new checks are seeded only for LAB_ACTIVE_CHECKPOINT_KEYS. */
export const LAB_CHECKPOINTS=Object.freeze({version:'lab-slate-checkpoints/4',timezone:'Australia/Melbourne',stages:[{key:'C-1900',minutesOfDay:1140,dayOffset:-1},{key:'C-2300',minutesOfDay:1380,dayOffset:-1},{key:'C-0500',minutesOfDay:300,dayOffset:0,retired:'2026-12-28'},{key:'C-0730',minutesOfDay:450,dayOffset:0},{key:'C-0900',minutesOfDay:540,dayOffset:0},{key:'C-1100',minutesOfDay:660,dayOffset:0}],windowMinutes:60,minLeadMinutes:10,paperOnly:true});
export const LAB_CHECKPOINTS_HASH=hash(LAB_CHECKPOINTS);
export const LAB_CHECKPOINT_KEYS=['C-1900','C-2300','C-0500','C-0730','C-0900','C-1100']as const;
export const LAB_ACTIVE_CHECKPOINT_KEYS=['C-1900','C-2300','C-0730','C-0900','C-1100']as const;
export const isLabCheckpoint=(key:string)=>(LAB_CHECKPOINT_KEYS as readonly string[]).includes(key);
const melbourneParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const wall=(t:number)=>{const p=Object.fromEntries(melbourneParts.formatToParts(new Date(t)).map(x=>[x.type,x.value]));return{y:+p.year,m:+p.month,d:+p.day,minutes:+p.hour*60+ +p.minute};};
/** The UTC instant of a checkpoint on the Melbourne date of the game's start (daylight saving handled by the zone). */
export function checkpointDue(startsAt:string,key:string){const stage=LAB_CHECKPOINTS.stages.find(x=>x.key===key);if(!stage)return NaN;const{y,m,d}=wall(ms(startsAt)),naive=Date.UTC(y,m-1,d+stage.dayOffset,0,stage.minutesOfDay);let t=naive;for(let i=0;i<3;i++){const w=wall(t),shown=Date.UTC(w.y,w.m-1,w.d,0,w.minutes);t+=naive-shown;}return t;}
type AcquisitionPolicy={stages:readonly{key:string;minutes:number;priority:number;researchOnly?:boolean}[]};
export const AU_POLICY_HASH=hash(AU_POLICY);
export const AU_STAGES=AU_POLICY.stages.map(s=>s.key);
/** Reserve a complete stage across the slate before lower-priority checks.
 * This is planning, not spending authority: native headers/reservations still gate every request. */
export function checkpoints(startsAt:string,fixtures:number,credits:number,requests:number,policy:AcquisitionPolicy=AU_POLICY){if(!Number.isFinite(ms(startsAt))||fixtures<1)return[];const capacity=Math.max(0,Math.min(Math.floor(credits/8),Math.floor(requests))),n=Math.min(policy.stages.length,Math.floor(capacity/fixtures)),funded=new Set([...policy.stages].sort((a,b)=>a.priority-b.priority).slice(0,n).map(s=>s.key));return policy.stages.filter(s=>funded.has(s.key)).map(s=>({...s,dueAt:new Date(ms(startsAt)-s.minutes*60000).toISOString(),deadline:new Date(stageDeadline(startsAt,s.key)).toISOString()}));}
/** Persist every authorised actionable window even when an indicative planning
 * envelope cannot fund all of them. Native reservations/primary-stage protection
 * still decide acquisition; budget-held windows must remain visible evidence. */
export function acquisitionAttempts(startsAt:string,fixtures:number,credits:number,requests:number,policy:AcquisitionPolicy=AU_POLICY){
 if(!Number.isFinite(ms(startsAt))||fixtures<1)return[];
 const funded=new Set(checkpoints(startsAt,fixtures,credits,requests,policy).map(s=>s.key));
 return policy.stages.filter(s=>!s.researchOnly||funded.has(s.key)).map(s=>({...s,fundingPlanned:funded.has(s.key),dueAt:new Date(ms(startsAt)-s.minutes*60000).toISOString(),deadline:new Date(stageDeadline(startsAt,s.key)).toISOString()}));
}
export function auScope(g:any){return g?.acquisition?.regions==='au'&&(g.acquisition.version===ACQUISITION_VERSION&&g.acquisition.policyHash===AU_POLICY_HASH||g.acquisition.version===M2_ACQUISITION_VERSION&&g.acquisition.policyHash===M2_POLICY_HASH);}
export function acquisitionQuery(g:any,books:string[],markets:string[]){return{...(auScope(g)?{regions:'au'}:{bookmakers:books.join(',')}),markets:markets.join(','),oddsFormat:'decimal',dateFormat:'iso'};}

/** lab-slate-checkpoints/3's 20-minute window: checks seeded before Amendment 17 keep it and stay valid. */
export const LEGACY_CHECKPOINT_WINDOW_MINUTES=20;
export function stageDeadline(startsAt:string,key:string,windowMinutes:number=LAB_CHECKPOINTS.windowMinutes){if(isLabCheckpoint(key)){const due=checkpointDue(startsAt,key);return Math.min(due+windowMinutes*60000,ms(startsAt)-120000);}const policy:AcquisitionPolicy=M2_STAGES.some(s=>s.key===key)?M2_POLICY:AU_POLICY;const stage=policy.stages.find(s=>s.key===key);if(!stage)return NaN;const next=policy.stages.filter(s=>s.minutes<stage.minutes).sort((a,b)=>b.minutes-a.minutes)[0];return Math.min(ms(startsAt)-(stage.researchOnly?1000:120000),stage.key==='T-20'?ms(startsAt)-120000:ms(startsAt)-stage.minutes*60000+15*60000,stage.key==='T-20'?Infinity:next?ms(startsAt)-next.minutes*60000:Infinity);}
export function stageCurrent(job:{stage:string;body:string;due_at:string},at:string){try{return ms(at)>=ms(job.due_at)&&ms(at)<stageDeadline(JSON.parse(job.body).event.startsAt,job.stage);}catch{return false;}}
