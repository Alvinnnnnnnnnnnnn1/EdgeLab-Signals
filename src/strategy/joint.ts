import{hash,ms,type Prop}from'../core/domain';
import{countDistribution}from'../core/models';
import{summary}from'../research/distributions';
export const JOINT_VERSION='shared-minutes-paired-rate-mixture/1';
export const PRA_MARKETS=['player_points_rebounds_assists','player_points_rebounds_assists_alternate']as const;
export interface JointGame{id:string;eventId:string;gameAt:string;availableAt:string;sourceHash:string;minutes:number;points:number;rebounds:number;assists:number;}
/** Same-player, same-game vectors retain rate covariance. Each mixture component
 * uses ONE minutes value for all three rates; component probabilities are never
 * added. Independent-Poisson summation is conditional on that shared latent
 * vector, not an assertion of marginal independence. This candidate remains
 * research-only until its chronological release gate passes. */
export function jointPRA(games:readonly JointGame[],minutesPMF:readonly number[],cutoff:string){
 const seen=new Set<string>(),rows=games.filter(r=>{if(ms(r.gameAt)>=ms(cutoff)||ms(r.availableAt)>ms(cutoff)||!r.sourceHash||!r.id||!(r.minutes>0&&r.minutes<=75)||![r.points,r.rebounds,r.assists].every(x=>Number.isInteger(x)&&x>=0))return false;if(seen.has(r.eventId))throw Error('JOINT_AMBIGUOUS_OR_DUPLICATED_GAME');seen.add(r.eventId);return true;}).sort((a,b)=>ms(a.gameAt)-ms(b.gameAt)).slice(-40);
 if(rows.length<10||minutesPMF.length>76||minutesPMF.some(p=>!Number.isFinite(p)||p<0)||Math.abs(minutesPMF.reduce((a,b)=>a+b,0)-1)>1e-8)throw Error('JOINT_MATCHED_HISTORY_AND_MINUTES_REQUIRED');
 const weights=rows.map((_,i)=>2**(-(rows.length-1-i)/10)),W=weights.reduce((a,b)=>a+b,0),distribution=Array(501).fill(0)as number[];
 for(let i=0;i<rows.length;i++){const r=rows[i],rate=(r.points+r.rebounds+r.assists)/r.minutes;for(let m=0;m<minutesPMF.length;m++){const w=weights[i]/W*minutesPMF[m];if(!w)continue;countDistribution(rate*m,null).forEach((p,k)=>distribution[k]+=w*p);}}
 const expected=(p:Prop)=>rows.reduce((n,r,i)=>n+weights[i]*(r[p as 'points'|'rebounds'|'assists']/r.minutes),0)/W;
 const rates={points:expected('points'),rebounds:expected('rebounds'),assists:expected('assists')},covariance=Object.fromEntries((['points','rebounds','assists']as const).flatMap(a=>(['points','rebounds','assists']as const).map(b=>[a+':'+b,rows.reduce((n,r,i)=>n+weights[i]*(r[a]/r.minutes-rates[a])*(r[b]/r.minutes-rates[b]),0)/W])));
 const body={version:JOINT_VERSION,cutoff,historyRefs:rows.map(r=>r.id),sourceHashes:[...new Set(rows.map(r=>r.sourceHash))],jointGames:rows.length,minutesPMF:[...minutesPMF],rates,covariance,distribution,summary:summary(distribution),coreEnabled:false,calibrated:false,limitation:'Conditional count-mixture candidate; authentic shared minutes and observed rate covariance. No independent validation or profitability claim.'};return{id:hash(body),...body};
}
/** No hidden increase to the finite acquisition envelope. At most two added
 * markets per AU request; provider charging depends on markets returned. */
export function praAcquisitionBudget(fixtures:number,windows=4){if(!Number.isInteger(fixtures)||fixtures<0||windows!==4)throw Error('EXACT_FOUR_WINDOW_BUDGET_REQUIRED');return{existingMaximumCredits:fixtures*windows*8,withPRAMaximumCredits:fixtures*windows*10,additionalMaximumCredits:fixtures*windows*2,maximumRequestIncrease:0,enabled:false,requires:'Exact finite owner grant, authentic terms/quotes and independent joint-outcome validation; existing hard monthly limits remain unchanged'};}
