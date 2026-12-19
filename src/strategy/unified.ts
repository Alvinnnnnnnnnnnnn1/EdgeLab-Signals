import{hash,type Quote}from'../core/domain';
import{retainedProviderMarkets,STANDARD_KEYS,ALTERNATE_KEYS}from'../v16/markets';
import type{Store}from'../core/store';
export const UNIFIED_POLICY=Object.freeze({version:'M2/unified-paper/1',minimumCoreDecimalOdds:1.75,markets:['points','rebounds','assists','threes'],sides:['over','under'],families:['STANDARD','ALTERNATE'],qualification:'Existing projection/median/positive central and lower-quartile EV; injury-policy-v3; existing source, settlement, exposure and delivery safeguards',ranking:'Existing conservative expected return / same-scenario return SD',paperOnly:true,praCore:false,dmiAdjustment:false,minutesCandidateCoreGate:false,independentCalibration:false});
export const UNIFIED_POLICY_HASH=hash(UNIFIED_POLICY);
export function capturedUnifiedMarket(s:Store,q:Quote){return retainedProviderMarkets(s,q).some(e=>e.marketKey===(q.marketKey??STANDARD_KEYS[q.prop])&&(e.marketKey===STANDARD_KEYS[q.prop]||e.marketKey===ALTERNATE_KEYS[q.prop]));}
export function marketFamily(q:{marketKey?:string;prop:string;side:'over'|'under'}){return(q.prop as string)==='pra'?'PRA_'+q.side.toUpperCase():(q.marketKey===ALTERNATE_KEYS[q.prop as Quote['prop']]?'ALTERNATE':'STANDARD')+'_'+q.side.toUpperCase();}
export function economicSelection(q:Quote){return hash([q.event.id,q.playerId,q.teamId,q.prop,q.line,q.side,q.bookmaker,q.termsId]);}
