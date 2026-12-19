import {hash,ms} from '../core/domain';
import {countDistribution,probabilities} from '../core/models';
import type {ExperimentalForecast} from '../suggestions/forecasts';
import type {ProjectionHistory,projectOutput} from '../alternate-policy/projection';
import {ALTERNATE_POLICY} from '../alternate-policy/policy';

/** Research contract, deliberately independent of the frozen CORE policy hash. */
export const EVIDENCE_PROTOCOL=Object.freeze({version:'actual-evidence-role-mixture/1',standaloneGames:ALTERNATE_POLICY.minHistory,minimumComputableGames:2,rolePriorGames:ALTERNATE_POLICY.minHistory,recencyHalfLife:10,ratePriorCount:.5,coreEnabled:false,automaticPromotion:false,variants:['evidence-pooled','role-joint-pooled']as const});
export const EVIDENCE_PROTOCOL_HASH=hash(EVIDENCE_PROTOCOL);
type Projection=ReturnType<typeof projectOutput>['report'];
type Row=ProjectionHistory['refs'][number]&{value:number;minutes:number};
const note='CONDITIONAL_MINUTES_AND_PER_MINUTE_RATE_REPLACE_BASELINE_DATA; NO_ADDITIVE_ABSENCE_BONUS';
const weights=(rows:readonly Row[])=>{const w=rows.map((_,i)=>2**(-(rows.length-1-i)/10)),sum=w.reduce((a,b)=>a+b,0);return{values:w.map(x=>x/sum),effective:sum*sum/w.reduce((a,b)=>a+b*b,0)};};
function assertPMF(p:readonly number[]){if(!p.length||p.length>501||p.some(x=>!Number.isFinite(x)||x<0)||Math.abs(p.reduce((a,b)=>a+b,0)-1)>1e-8)throw Error('EVIDENCE_INVALID_PMF');}
function mix(a:readonly number[],b:readonly number[],weight:number){assertPMF(a);assertPMF(b);return Array.from({length:501},(_,k)=>(1-weight)*(a[k]??0)+weight*(b[k]??0));}

/** Counts describe THIS projection, never the broader frozen artifact's n.
 * No outcomes, prices, future observations or inferred injury effects enter. */
export function projectionEvidence(h:ProjectionHistory,f:ExperimentalForecast,p:Projection){
 if(f.inputHash!==hash(f.inputs)||p.forecastId!==f.id||p.forecastInputHash!==f.inputHash||p.expectedMinutes!==f.expectedMinutes||p.historyHash!==h.hash||p.cutoff!==h.cutoff||h.cutoff!==f.inputs.cutoff||ms(h.cutoff)>ms(f.at)||!Number.isFinite(ms(h.cutoff)))throw Error('EVIDENCE_FROZEN_INPUT_MISMATCH');
 const all=h.refs.map((r,i)=>({...r,value:h.values[i]})).filter((r):r is Row=>r.minutes!==null&&r.minutes>0&&r.minutes<=75&&Number.isInteger(r.value)&&r.value>=0).sort((a,b)=>ms(a.gameAt)-ms(b.gameAt)||a.id.localeCompare(b.id));
 if(new Set(all.map(r=>r.id)).size!==all.length||new Set(all.map(r=>r.eventId)).size!==all.length||all.some(r=>!Number.isFinite(ms(r.gameAt))||ms(r.gameAt)>=ms(h.cutoff)))throw Error('EVIDENCE_AMBIGUOUS_OR_POST_CUTOFF_HISTORY');
 const allowed=new Set(p.historyIds),rows=all.filter(r=>allowed.has(r.id));
 if(rows.length!==p.activeHistoryGames||rows.length!==allowed.size||rows.length<2||rows.length>120)throw Error('EVIDENCE_ACTUAL_HISTORY_MISMATCH');
 const w=weights(rows);if(Math.abs(w.effective-p.effectiveGames)>1e-7)throw Error('EVIDENCE_EFFECTIVE_SIZE_MISMATCH');
 const injury=(f.inputs as any).injuryPaper,declared=(injury?.matchedHistory??[])as {id:string;eventId:string;minutes:number;stat:number}[],byId=new Map(all.map(r=>[r.id,r]));
 if(new Set(declared.map(r=>r.id)).size!==declared.length||declared.some(r=>{const x=byId.get(r.id);return !x||x.eventId!==r.eventId||Math.abs(x.minutes-r.minutes)>1e-8||x.value!==r.stat;}))throw Error('EVIDENCE_ROLE_REFERENCE_MISMATCH');
 const matchedIds=new Set(declared.map(r=>r.id)),matched=rows.filter(r=>matchedIds.has(r.id)),material=Array.isArray(injury?.materialAbsences)&&injury.materialAbsences.length>0;
 const supported=rows.length>=EVIDENCE_PROTOCOL.standaloneGames,roleEffective=matched.length?weights(matched).effective:0;
 return{rows,matched,summary:{version:EVIDENCE_PROTOCOL.version,forecastId:f.id,forecastInputHash:f.inputHash,historyHash:h.hash,cutoff:h.cutoff,baselineArtifactGames:f.n,baselineCurrentSeasonGames:f.currentSeasonGames,actualProjectionGames:rows.length,effectiveProjectionGames:w.effective,standaloneRequiredGames:EVIDENCE_PROTOCOL.standaloneGames,standaloneSupported:supported,shortfall:Math.max(0,EVIDENCE_PROTOCOL.standaloneGames-rows.length),evidenceStatus:supported?'SUPPORTED_STANDALONE_HISTORY':'PARTIAL_POOLING_REQUIRED',matchedRoleGames:matched.length,matchedRoleEffectiveGames:roleEffective,materialAvailabilityChange:material,roleContextState:injury?.state??null,productionUsedMatchedRole:!!p.conditionalRoleHistory,baselineSupportIsNotRateValidation:!!injury?.notes?.some((n:string)=>n.startsWith('BASELINE_HAS_VERIFIED_POST_NEWS')),sourceContextHash:injury?.contextSemanticHash??null,actualHistoryRefs:rows.map(r=>r.id),matchedRoleRefs:matched.map(r=>r.id),noSampleInflation:true,productionQualificationChanged:false,coreEnabled:false}};
}

/** A predictive mixture, not independent likelihood observations. Overlapping
 * inputs NEVER increase the reported sample size. Between-component variance
 * remains in the PMF instead of becoming a deterministic injury bonus. */
export function evidenceCandidates(h:ProjectionHistory,f:ExperimentalForecast,p:Projection){
 assertPMF(p.distribution);assertPMF(f.distribution);const e=projectionEvidence(h,f,p),shortfall=e.summary.shortfall,effective=e.summary.effectiveProjectionGames;
 if((f.inputs as any).injuryPaper?.state==='HELD')throw Error('EVIDENCE_ORIGINAL_INJURY_HOLD_PRESERVED');
 const originalWeight=shortfall?effective/(effective+shortfall):1,pooled=mix(f.distribution,p.distribution,originalWeight);
 const injury=(f.inputs as any).injuryPaper,material=e.summary.materialAvailabilityChange,contextReady=injury&&['ADJUSTED','BASELINE_WITH_VERIFIED_CONTEXT'].includes(injury.state),alreadyMatched=injury?.notes?.includes(note);
 let roleWeight=0,role: number[]|null=null,reason='NO_VERIFIED_MATERIAL_AVAILABILITY_CHANGE';
 if(material&&contextReady&&!alreadyMatched&&e.matched.length){
  const cap=p.minutesCap??75,baseMinuteMean=p.minutesPMF.reduce((n,v,k)=>n+v*k,0),w=weights(e.matched);role=Array(501).fill(0);
  // A matched game is one JOINT rate/minutes observation. Its Gamma-Poisson
  // posterior predictive accounts for finite counts (including zeros). The
  // original minutes residual kernel preserves uncertainty for singleton roles.
  e.matched.forEach((r,i)=>{const shape=r.value+.5,rate=shape/r.minutes;for(let m=0;m<p.minutesPMF.length;m++){const weight=w.values[i]*p.minutesPMF[m];if(!weight)continue;const minutes=Math.max(0,Math.min(cap,r.minutes+m-baseMinuteMean)),d=countDistribution(rate*minutes,shape);d.forEach((v,k)=>role![k]+=weight*v);}});
  assertPMF(role);roleWeight=w.effective/(w.effective+EVIDENCE_PROTOCOL.rolePriorGames);reason='JOINT_MATCHED_ROLE_PREDICTIVE_MIXTURE';
 }else if(material)reason=alreadyMatched?'EXISTING_ROLE_CONDITIONING_PRESERVED':!contextReady?'UNRESOLVED_ROLE_CONTEXT_NO_ADJUSTMENT':'NO_MATCHED_ROLE_EVIDENCE_NO_ADJUSTMENT';
 const rolePooled=role?mix(pooled,role,roleWeight):pooled;
 return{evidence:e.summary,variants:{'evidence-pooled':pooled,'role-joint-pooled':rolePooled},weights:{originalProjection:originalWeight,matchedRole:roleWeight},roleReason:reason,interpretation:'Unvalidated research-only predictive mixtures; no injury bonus, outcome fitting, direction gate, added acquisition or CORE authority'};
}

/** Proper directional scores from one coherent count PMF, including pushes. */
export function directionalScores(pmf:number[],value:number,lines:readonly number[]){
 assertPMF(pmf);if(!Number.isInteger(value)||value<0||!lines.length||lines.some(x=>!Number.isFinite(x)||x<0))throw Error('EVIDENCE_SCORE_INPUT');
 return Object.fromEntries((['over','under']as const).map(side=>{const scored=lines.map(line=>{const p=probabilities(pmf,line,side),outcome=value===line?null:Number(side==='over'?value>line:value<line),probability=p.push<1?p.win/(1-p.push):null;return{line,probability,outcome};}).filter(x=>x.outcome!==null&&x.probability!==null),mean=(fn:(r:typeof scored[number])=>number)=>scored.length?scored.reduce((n,r)=>n+fn(r),0)/scored.length:null;
  return[side,{thresholds:scored.length,meanProbability:mean(r=>r.probability!),observed:mean(r=>r.outcome!),brier:mean(r=>(r.probability!-r.outcome!)**2),logLoss:mean(r=>-Math.log(Math.max(1e-9,r.outcome?r.probability!:1-r.probability!))),calibration:scored.map(r=>({line:r.line,p:r.probability,y:r.outcome}))}];}));
}
