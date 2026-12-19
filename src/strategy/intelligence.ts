import{hash,ms,type Prop}from'../core/domain';
import type{Store}from'../core/store';
import type{ExperimentalForecast}from'../suggestions/forecasts';
export interface Appearance{id:string;eventId:string;gameAt:string;minutes:number|null;}
export function minutesReliability(rows:readonly Appearance[],projected:number,cutoff:string,unresolved:string[]=[]){
 const recent=[...new Map(rows.filter(r=>ms(r.gameAt)<ms(cutoff)&&r.minutes!==null&&Number.isFinite(r.minutes)&&r.minutes!>0).sort((a,b)=>ms(a.gameAt)-ms(b.gameAt)).map(r=>[r.eventId,r])).values()].slice(-5),values=recent.map(r=>r.minutes!),mean=values.length?values.reduce((s,v)=>s+v,0)/values.length:null,SD=mean===null?null:Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length),atLeast15=values.filter(v=>v>=15).length,reasons:string[]=[];
 if(values.length<5)reasons.push('FEWER_THAN_FIVE_VERIFIED_APPEARANCES');if(mean===null||mean<20)reasons.push('LAST_FIVE_MINUTES_BELOW_20');if(!Number.isFinite(projected)||projected<20)reasons.push('PROJECTED_MINUTES_BELOW_20');if(atLeast15<3)reasons.push('FEWER_THAN_THREE_APPEARANCES_AT_15_MINUTES');reasons.push(...unresolved);
 return{version:'minutes-reliability-candidate/1',candidateOnly:true,coreGateActivated:false,appearances:values.length,lastFiveAverage:mean,projectedMinutes:projected,lastFiveSD:SD,atLeast15,reliableCandidate:!reasons.length,reasons,historyRefs:recent.map(r=>r.id),cutoff,participation:'CONDITIONAL_ON_PLAYING; DNP is not a zero-minute appearance',overtime:'Actual recorded minutes include any overtime; no invented regulation adjustment',underPolicy:'No unvalidated binary exclusion of UNDERs; candidate failures remain explicit diagnostics'};
}
export interface DefensiveObservation{id:string;eventId:string;gameAt:string;availableAt:string;expectedAsOf:string;sourceHash:string;defenderId:string;market:Prop|'pra';possessions:number;allowed:number;expectedPregame:number;}
export interface DefensiveCalibration{id:string;trainedThrough:string;validatedThrough:string;validationPassed:boolean;neutralPriorPossessions:number;scale:number;}
export interface RotationExposure{defenderId:string;share:number;sourceHash:string;availableAt:string;}
/** Expected offense must itself be pregame. A team on-court rating, blocks or
 * steals cannot be substituted for these assignment/possession observations. */
export function defensiveMatchup(observations:readonly DefensiveObservation[],rotation:readonly RotationExposure[],market:Prop|'pra',at:string,calibration:DefensiveCalibration|null){
 const unavailable=(reason:string)=>({version:'defensive-matchup/1',score:null as number|null,confidence:0,sampleGames:0,trend3:null as number|null,trend5:null as number|null,baseline:null as number|null,expectedExposure:rotation.map(r=>({defenderId:r.defenderId,share:r.share})),sourceRefs:[]as string[],observationRefs:[]as string[],numericalAdjustmentActivated:false,reason});
 if(!calibration||![calibration.trainedThrough,calibration.validatedThrough,at].every(t=>Number.isFinite(ms(t)))||!Number.isFinite(calibration.scale+calibration.neutralPriorPossessions)||!calibration.validationPassed||ms(calibration.trainedThrough)>=ms(calibration.validatedThrough)||ms(calibration.validatedThrough)>ms(at)||!(calibration.scale>0)||!(calibration.neutralPriorPossessions>0))return unavailable('NO_INDEPENDENTLY_VALIDATED_DEFENSIVE_CALIBRATION');
 const{id,...body}=calibration;if(id!==hash(body))return unavailable('DEFENSIVE_CALIBRATION_HASH_MISMATCH');
 if(!rotation.length||Math.abs(rotation.reduce((n,r)=>n+r.share,0)-1)>1e-8||rotation.some(r=>!(r.share>=0&&r.share<=1)||!r.sourceHash||!Number.isFinite(ms(r.availableAt))||ms(r.availableAt)>ms(at))||new Set(rotation.map(r=>r.defenderId)).size!==rotation.length)return unavailable('VERIFIED_ROTATING_ASSIGNMENT_EXPOSURE_REQUIRED');
 if(new Set(observations.map(o=>o.id)).size!==observations.length)return unavailable('DUPLICATE_DEFENSIVE_OBSERVATIONS');
 const accepted=observations.filter(o=>o.market===market&&ms(o.gameAt)<ms(at)&&ms(o.availableAt)<=ms(at)&&ms(o.expectedAsOf)<ms(o.gameAt)&&o.possessions>0&&o.allowed>=0&&o.expectedPregame>=0&&Number.isFinite(o.allowed+o.expectedPregame+o.possessions)&&!!o.sourceHash),refs=new Set<string>(),ids=new Set<string>();let combined=0,confidence=0,games=0,t3=0,t5=0,base=0;
 for(const exposure of rotation){const rows=accepted.filter(o=>o.defenderId===exposure.defenderId).sort((a,b)=>ms(b.gameAt)-ms(a.gameAt));const gameIds=[...new Set(rows.map(o=>o.eventId))].slice(0,20);if(gameIds.length<15)return unavailable('INSUFFICIENT_DEFENDER_ASSIGNMENT_HISTORY');const select=(n:number)=>rows.filter(o=>gameIds.slice(0,n).includes(o.eventId));const estimate=(rs:DefensiveObservation[])=>{const p=rs.reduce((n,r)=>n+r.possessions,0),suppression=rs.reduce((n,r)=>n+r.expectedPregame-r.allowed,0);return{effect:suppression/(p+calibration.neutralPriorPossessions),confidence:p/(p+calibration.neutralPriorPossessions)};};
  const long=estimate(select(20)),recent3=estimate(select(3)),recent5=estimate(select(5));
  // Recent precision controls its contribution; the longer baseline remains
  // explicit. These are presentation effects, never arbitrary forecast haircuts.
  const weight=recent5.confidence/(1+recent5.confidence),effect=long.effect+weight*(recent5.effect-long.effect);
  combined+=exposure.share*effect;confidence+=exposure.share*long.confidence;t3+=exposure.share*recent3.effect;t5+=exposure.share*recent5.effect;base+=exposure.share*long.effect;games+=gameIds.length;
  select(20).forEach(o=>{refs.add(o.sourceHash);ids.add(o.id);});refs.add(exposure.sourceHash);
 }
 return{...unavailable('DISPLAY_ONLY_VALIDATED_ASSIGNMENT_EVIDENCE; CORE effect remains disabled'),score:50+50*Math.tanh(combined/calibration.scale),confidence,sampleGames:games,trend3:t3,trend5:t5,baseline:base,sourceRefs:[...refs],observationRefs:[...ids],calibrationId:calibration.id};
}
/** Disposable derived cache only: bounded entries, clock-bound expiry and
 * explicit release. Original decision inputs remain immutable in the ledger. */
export class RotatingDmiCache<T>{private values=new Map<string,{until:number;value:T}>();constructor(private maxEntries=128,private ttlMs=3600000){if(maxEntries<1||maxEntries>256||ttlMs<1||ttlMs>3600000)throw Error('BOUNDED_DMI_CACHE_REQUIRED');}get(key:string,now:number){this.prune(now);return this.values.get(key)?.value;}set(key:string,value:T,now:number,fixtureAt:number){this.prune(now);if(fixtureAt<=now)return;this.values.delete(key);while(this.values.size>=this.maxEntries)this.values.delete(this.values.keys().next().value!);this.values.set(key,{until:Math.min(now+this.ttlMs,fixtureAt),value});}release(key:string){this.values.delete(key);}prune(now:number){for(const[k,v]of this.values)if(v.until<=now)this.values.delete(k);}get size(){return this.values.size;}}
export function selectionIntelligence(s:Store,f:ExperimentalForecast,history:readonly Appearance[],at:string){
 // There is no authorised assignment-tracking feed in the current source
 // contract. Missing data stays null and cannot alter the predictive PMF.
 const key=hash([f.id,f.inputHash,at]),cache=new RotatingDmiCache<ReturnType<typeof defensiveMatchup>>(1,1);
 const defense=defensiveMatchup([],[],f.prop,at,null);cache.set(key,defense,ms(at),ms(f.event.startsAt));
 const injury=(f.inputs as any).injuryPaper,unresolved=injury?.state==='HELD'?injury.holds??['UNRESOLVED_INJURY_OR_ROLE']:!injury?['VERIFIED_INJURY_CONTEXT_REQUIRED']:[];
 try{return{version:'M2-intelligence/1',minutes:minutesReliability(history,f.expectedMinutes,f.inputs.cutoff,unresolved),defense:{...defense,score:null,confidence:0,available:false,reason:'VERIFIED_DEFENDER_POSSESSIONS_ROTATING_ASSIGNMENTS_AND_VALIDATED_EFFECTS_UNAVAILABLE',sourceCapability:'Retained ALL-STAR box scores do not establish GOAT matchup/tracking entitlement',numericalAdjustmentActivated:false},originalExpectedMinutes:f.expectedMinutes,originalProbabilityUnchanged:true,defensiveAdjustment:null,provenance:{forecastId:f.id,inputHash:f.inputHash,forecastGeneratedAt:f.at,featureAsOf:f.inputs.cutoff},retention:'Temporary DMI calculations are released after use; only minimal frozen decision features and original canonical source references are retained'};}finally{cache.release(key);}
}
