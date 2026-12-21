import{VARIANT_POLICY,VARIANT_POLICY_HASH,variantFor}from'../alternate-policy/variants';
import {hash, ms} from '../core/domain';
import {STAKE_POLICY, STAKE_POLICY_HASH} from '../alternate-policy/stake-policy';
export type Strategy = 'A'|'B';
export const SHADOW_POLICY = Object.freeze({version:'shadow-strategies/1',startingCents:500000,stakeCents:500,maximumStakeCents:10000,dailyLimitB:10,timezone:'Australia/Melbourne',hoursA:[9,10],coreStrategy:'M2/2.1.0',minimumOdds:1.75,telegram:false,automaticPromotion:false});
export const SHADOW_POLICY_HASH=hash(SHADOW_POLICY);
/** Owner decision of 20 Dec 2026: the v2.1.0 cohorts (policy 1, frozen above) are closed to new registrations and kept
 * intact; new paper cohorts follow M2 v2.2.2 selection with the same suggested-stake rule and $150 fixture cap as live.
 * A null stake (fixture cap left less than $10) counts in flat results only. */
export const SHADOW_POLICY_V2 = Object.freeze({version:'shadow-strategies/2',startingCents:500000,coreStrategy:'M2/2.2.2',stakePolicy:STAKE_POLICY.version,stakePolicyHash:STAKE_POLICY_HASH,minimumStakeCents:1000,maximumStakeCents:10000,fixtureCapCents:15000,flatUnitCents:500,dailyLimitB:10,timezone:'Australia/Melbourne',hoursA:[9,10],minimumOdds:1.75,reviews:[100,250],previousPolicyHash:SHADOW_POLICY_HASH,telegram:false,automaticPromotion:false});
export const SHADOW_POLICY_V2_HASH=hash(SHADOW_POLICY_V2);
/** Policy 3 (owner decision 21 Dec 2026): policy 2 with one loosened selection variant per cohort, tested in the
 * Shadow cohorts only (src/alternate-policy/variants.ts). Live M2 v2.2.2 is unchanged. */
export const SHADOW_POLICY_V3 = Object.freeze({...SHADOW_POLICY_V2,version:'shadow-strategies/3',variants:Object.freeze({A:variantFor('A'),B:variantFor('B')}),variantPolicyHash:VARIANT_POLICY_HASH,variantReviews:VARIANT_POLICY.review.checkpoints,previousPolicyHash:SHADOW_POLICY_V2_HASH});
export const SHADOW_POLICY_V3_HASH=hash(SHADOW_POLICY_V3);
/** The policy accepting new registrations. */
export const CURRENT_SHADOW_POLICY=SHADOW_POLICY_V3,CURRENT_SHADOW_POLICY_HASH=SHADOW_POLICY_V3_HASH;
export type ShadowPolicy=typeof SHADOW_POLICY|typeof SHADOW_POLICY_V2|typeof SHADOW_POLICY_V3;
export function shadowPolicyFor(policyHash:string):ShadowPolicy{if(policyHash===SHADOW_POLICY_HASH)return SHADOW_POLICY;if(policyHash===SHADOW_POLICY_V2_HASH)return SHADOW_POLICY_V2;if(policyHash===SHADOW_POLICY_V3_HASH)return SHADOW_POLICY_V3;throw Error('UNKNOWN_SHADOW_POLICY');}
/** Policies 2 and 3 use the suggested-stake rule (null stake = flat only). */
const v2=(policy:ShadowPolicy)=>policy.version!=='shadow-strategies/1';
const validStake=(policy:ShadowPolicy,stake:number|null)=>v2(policy)?stake===null||Number.isSafeInteger(stake)&&stake>=SHADOW_POLICY_V2.minimumStakeCents&&stake<=policy.maximumStakeCents:Number.isInteger(stake)&&stake!>0&&stake!<=policy.maximumStakeCents;
export function localDay(at:string){return new Intl.DateTimeFormat('en-CA',{timeZone:SHADOW_POLICY.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms(at)));}
export function nextWindow(at:string){const start=Math.floor(ms(at)/60000)*60000;for(let t=start;t<=start+72*3600000;t+=60000){if(t<=ms(at))continue;const p=Object.fromEntries(new Intl.DateTimeFormat('en-AU',{timeZone:SHADOW_POLICY.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(t)).map(x=>[x.type,x.value]));if(['09','10'].includes(p.hour)&&p.minute==='00')return new Date(t).toISOString();}throw Error('NO_LOCAL_WINDOW');}
export interface Position {id:string;at:string;fixture:string;playerId:string;player:string;market:string;side:'over'|'under';line:number;odds:number;probability:number;/** Null only in policy-2 cohorts, when the fixture cap left less than $10: flat result only. */
stakeCents:number|null;decisionId:string;forecastId:string;receiptHash:string;startsAt:string;}
export interface Revision {id:string;positionId:string;at:string;result:'won'|'lost'|'push'|'void';evidenceHash:string;}
export function account(positions:readonly Position[],revisions:readonly Revision[],policy:ShadowPolicy=SHADOW_POLICY){
 const ids=new Set<string>();for(const p of positions){if(ids.has(p.id)||!validStake(policy,p.stakeCents)||!Number.isFinite(p.odds)||p.odds<policy.minimumOdds)throw Error('INVALID_IMMUTABLE_POSITION');ids.add(p.id);}
 const latest=new Map<string,Revision>(),seen=new Map<string,string>();for(const r of revisions){if(!['won','lost','push','void'].includes(r.result))throw Error('INVALID_SETTLEMENT_RESULT');if(seen.has(r.id)){if(seen.get(r.id)!==hash(r))throw Error('SETTLEMENT_IDENTITY_DRIFT');continue;}seen.set(r.id,hash(r));if(!ids.has(r.positionId)||!r.evidenceHash)throw Error('UNKNOWN_SETTLEMENT');const old=latest.get(r.positionId);if(old&&ms(r.at)<=ms(old.at)){if(hash(r)!==hash(old))throw Error('AMBIGUOUS_OR_OLDER_CORRECTION');continue;}latest.set(r.positionId,r);}
 let reserved=0,profit=0,turnover=0,flatProfit=0,flatUnits=0,won=0,lost=0,voided=0,push=0;
 // Corrections change the result prospectively at their recorded revision clock.
 // Keeping the full transaction path preserves earlier peaks and drawdowns.
 const byId=new Map(positions.map(p=>[p.id,p])),applied=new Map<string,number>();
 const timeline=[...new Map(revisions.map(r=>[r.id,r])).values()].sort((a,b)=>ms(a.at)-ms(b.at)||a.id.localeCompare(b.id));const equity:{at:string;balanceCents:number}[]=[];let running:number=policy.startingCents,peak:number=running,drawdown=0;
 for(const r of timeline){const p=byId.get(r.positionId)!,units=r.result==='won'?p.odds-1:r.result==='lost'?-1:0,next=Math.round((p.stakeCents??0)*units),delta=next-(applied.get(p.id)??0);applied.set(p.id,next);running+=delta;peak=Math.max(peak,running);drawdown=Math.max(drawdown,peak-running);equity.push({at:r.at,balanceCents:running});}
 for(const r of latest.values()){const p=byId.get(r.positionId)!,units=r.result==='won'?p.odds-1:r.result==='lost'?-1:0;profit+=Math.round((p.stakeCents??0)*units);flatProfit+=Math.round(500*units);flatUnits+=units;if(r.result!=='void')turnover+=p.stakeCents??0;if(r.result==='won')won++;else if(r.result==='lost')lost++;else if(r.result==='void')voided++;else push++;}
 for(const p of positions)if(!latest.has(p.id))reserved+=p.stakeCents??0;
 const balance=policy.startingCents+profit;return{startingCents:policy.startingCents,flatUnits,balanceCents:balance,availableCents:Math.max(0,balance-reserved),reservedCents:reserved,profitCents:profit,turnoverCents:turnover,flatProfitCents:flatProfit,equity,peakCents:peak,drawdownCents:drawdown,correctionDeficitCents:Math.max(0,reserved-balance),won,lost,voided,push,pending:positions.length-latest.size,total:positions.length,winRate:won+lost?won/(won+lost):null,roi:turnover?profit/turnover:null};
}
/** Call only after independent current-price, full CORE and exposure validation.
 * This reducer cannot authorise acquisition, qualify a quote or send messages. */
export function registrationReason(strategy:Strategy,positions:readonly Position[],revisions:readonly Revision[],p:Position,at:string,variable=false,policy:ShadowPolicy=SHADOW_POLICY){
 if(ms(p.at)!==ms(at)||ms(at)>=ms(p.startsAt)-120000)return 'NOT_CURRENT_PREGAME';
 if(!p.decisionId||!p.forecastId||!p.receiptHash||!p.id||!p.fixture||!p.playerId||!Number.isFinite(p.probability)||p.probability<0||p.probability>1||!Number.isFinite(p.line)||p.line<0||!Number.isFinite(p.odds)||p.odds<1.75||!['over','under'].includes(p.side))return 'INVALID_PROVENANCE_OR_PRICE';
 if(v2(policy)){if(!validStake(policy,p.stakeCents))return 'INVALID_SUGGESTED_STAKE';}else if(variable?(!Number.isSafeInteger(p.stakeCents)||p.stakeCents!<1||p.stakeCents!>SHADOW_POLICY.maximumStakeCents):p.stakeCents!==SHADOW_POLICY.stakeCents)return variable?'ZERO_OR_INVALID_BOUNDED_ALLOCATION':'FROZEN_FLAT_FIVE_ALLOCATION_REQUIRED';
 if(positions.some(x=>x.id===p.id||x.fixture===p.fixture&&x.playerId===p.playerId))return 'DUPLICATE_OR_CONFLICTING_PLAYER_FIXTURE';
 if(strategy==='B'&&positions.filter(x=>localDay(x.at)===localDay(at)).length>=policy.dailyLimitB)return 'DAILY_CAP';
 if(p.stakeCents!==null&&account(positions,revisions,policy).availableCents<p.stakeCents)return 'INSUFFICIENT_VIRTUAL_BALANCE';return null;
}
