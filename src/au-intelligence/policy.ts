import{hash,ms}from'../core/domain';
export const ACQUISITION_VERSION='au-expanded-acquisition/1.0.0';
export const AU_POLICY=Object.freeze({version:ACQUISITION_VERSION,regions:'au',league:'NBA',workingCredits:18000,reserve:2000,dailyCredits:600,dailyRequests:120,monthlyRequests:3000,markets:8,stages:[{key:'T-12h',minutes:720,priority:7},{key:'T-6h',minutes:360,priority:4},{key:'T-3h',minutes:180,priority:5},{key:'T-90',minutes:90,priority:1},{key:'T-45m',minutes:45,priority:3},{key:'T-20',minutes:20,priority:0},{key:'T-10m',minutes:10,priority:2},{key:'T-3m',minutes:3,priority:6,researchOnly:true}],scheduling:'Actionable checkpoints before closing research; oldest observed fixture first; all native guards retained',selection:'UNCHANGED',settlement:'Only individually verified books may issue; others research-only',exchange:'Separate; no commission/liquidity assumptions'});
export const AU_POLICY_HASH=hash(AU_POLICY);
export const AU_STAGES=AU_POLICY.stages.map(s=>s.key);
/** Reserve a complete stage across the slate before lower-priority checks.
 * This is planning, not spending authority: native headers/reservations still gate every request. */
export function checkpoints(startsAt:string,fixtures:number,credits:number,requests:number){if(!Number.isFinite(ms(startsAt))||fixtures<1)return[];const capacity=Math.max(0,Math.min(Math.floor(credits/8),Math.floor(requests))),n=Math.min(8,Math.floor(capacity/fixtures)),funded=new Set([...AU_POLICY.stages].sort((a,b)=>a.priority-b.priority).slice(0,n).map(s=>s.key));return AU_POLICY.stages.filter(s=>funded.has(s.key)).map(s=>({...s,dueAt:new Date(ms(startsAt)-s.minutes*60000).toISOString(),deadline:new Date(stageDeadline(startsAt,s.key)).toISOString()}));}
/** Persist every authorised actionable window even when an indicative planning
 * envelope cannot fund all of them. Native reservations/primary-stage protection
 * still decide acquisition; budget-held windows must remain visible evidence. */
export function acquisitionAttempts(startsAt:string,fixtures:number,credits:number,requests:number){
 if(!Number.isFinite(ms(startsAt))||fixtures<1)return[];
 const funded=new Set(checkpoints(startsAt,fixtures,credits,requests).map(s=>s.key));
 return AU_POLICY.stages.filter(s=>!s.researchOnly||funded.has(s.key)).map(s=>({...s,fundingPlanned:funded.has(s.key),dueAt:new Date(ms(startsAt)-s.minutes*60000).toISOString(),deadline:new Date(stageDeadline(startsAt,s.key)).toISOString()}));
}
export function auScope(g:any){return g?.acquisition?.version===ACQUISITION_VERSION&&g.acquisition.policyHash===AU_POLICY_HASH&&g.acquisition.regions==='au';}
export function acquisitionQuery(g:any,books:string[],markets:string[]){return{...(auScope(g)?{regions:'au'}:{bookmakers:books.join(',')}),markets:markets.join(','),oddsFormat:'decimal',dateFormat:'iso'};}

export function stageDeadline(startsAt:string,key:string){const stage=AU_POLICY.stages.find(s=>s.key===key);if(!stage)return NaN;const next=AU_POLICY.stages.filter(s=>s.minutes<stage.minutes).sort((a,b)=>b.minutes-a.minutes)[0];return Math.min(ms(startsAt)-(stage.researchOnly?1000:120000),stage.key==='T-20'?ms(startsAt)-120000:ms(startsAt)-stage.minutes*60000+15*60000,stage.key==='T-20'?Infinity:next?ms(startsAt)-next.minutes*60000:Infinity);}
export function stageCurrent(job:{stage:string;body:string;due_at:string},at:string){try{return ms(at)>=ms(job.due_at)&&ms(at)<stageDeadline(JSON.parse(job.body).event.startsAt,job.stage);}catch{return false;}}
