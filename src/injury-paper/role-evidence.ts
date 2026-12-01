import {hash,ms,type GameLog} from '../core/domain';
import type {Store} from '../core/store';
import type {ExperimentalForecast} from '../suggestions/forecasts';

/** Role evidence is not an injury diagnosis or a licence to infer DNP.
 * Resolve append-only corrections before deciding whether a player has earlier
 * current-team participation. Every accepted receipt must exist at the cutoff.
 */
export function priorRoleEvidence(s:Store,f:ExperimentalForecast,playerId:string){
 const rows=s.db.prepare('SELECT id,body FROM logs WHERE player_id=? AND julianday(observed_at)<=julianday(?) ORDER BY observed_at DESC,id DESC').all(playerId,f.inputs.cutoff).map(r=>({id:String(r.id),log:JSON.parse(String(r.body))as GameLog})).filter(r=>ms(r.log.observedAt)<=ms(f.inputs.cutoff)).sort((a,b)=>ms(b.log.observedAt)-ms(a.log.observedAt)||b.id.localeCompare(a.id));
 const latest=new Map<string,typeof rows[number]>(),ambiguous=new Set<string>(),positive=new Set<string>(),reasons:Record<string,number>={},refs:{id:string;eventId:string;minutes:number;sourceHashes:string[]}[]=[];
 const relevant=(g:GameLog)=>g.playerId===playerId&&g.teamId===f.teamId&&g.event.league===f.event.league&&g.event.season===f.event.season;
 for(const r of rows){const g=r.log;if(relevant(g)&&g.participated===true&&g.minutes!==null&&g.minutes>0)positive.add(g.event.id);const prior=latest.get(g.event.id);if(!prior)latest.set(g.event.id,r);else if(ms(prior.log.observedAt)===ms(g.observedAt)&&hash([prior.log.teamId,prior.log.final,prior.log.participated,prior.log.minutes])!==hash([g.teamId,g.final,g.participated,g.minutes]))ambiguous.add(g.event.id);}
 for(const r of latest.values()){
  const g=r.log;if(!relevant(g)||!positive.has(g.event.id))continue;
  let reason:string|null=ambiguous.has(g.event.id)?'AMBIGUOUS_SAME_CLOCK_ROLE_HISTORY':null;
  if(!g.final||g.event.id===f.event.id||ms(g.event.startsAt)>=ms(f.inputs.cutoff))reason??='NOT_AN_EARLIER_FINAL_GAME';
  if(g.participated===null)reason??='UNKNOWN_PARTICIPATION';
  const sources=[g.source,...g.supportingSources??[]];
  if(sources.some(x=>x.simulated||ms(x.retrievedAt)>ms(f.inputs.cutoff)||x.publishedAt!==null&&ms(x.publishedAt)>ms(f.inputs.cutoff)||!s.hasReceipt(x)))reason??='UNVERIFIED_OR_POST_CUTOFF_ROLE_SOURCE';
  if(reason){reasons[reason]=(reasons[reason]??0)+1;continue;}
  if(g.participated===true&&g.minutes!==null&&Number.isFinite(g.minutes)&&g.minutes>0)refs.push({id:r.id,eventId:g.event.id,minutes:g.minutes,sourceHashes:sources.map(x=>x.hash)});
 }
 return{playerId,cutoff:f.inputs.cutoff,games:refs.length,unresolved:Object.keys(reasons).length>0,reasons,refs,interpretation:'Verified earlier participation only; minutes alone never establish DNP or injury irrelevance'};
}
