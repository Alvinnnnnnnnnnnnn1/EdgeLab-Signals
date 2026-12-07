import type {ExperimentalForecast} from './forecasts';
import {quoteFresh,type Quote} from '../core/domain';
export class ForecastRefreshHandoff extends Error {constructor(){super('M1_MATERIAL_CONTEXT_REFRESH_HANDOFF');}}
/** Yield only a demonstrated operational M1 context refresh, once per retained
 * receipt. Valid current forecasts proceed immediately; injury/role holds never
 * become probabilities or permission to issue. Original clocks remain binding. */
export function shouldHandoffForecastRefresh(routing:{decisions?:{route?:string;reason?:string}[]}|null,forecasts:ExperimentalForecast[],quotes:Quote[],at:string,alreadyYielded:boolean){
 if(alreadyYielded||!routing?.decisions?.some(d=>d.route==='m1-hold'&&d.reason==='M1_MATERIAL_CONTEXT_CHANGED_REFRESH_REQUIRED'))return false;
 if(forecasts.some(f=>(f.inputs as any).injuryPaper?.state!=='HELD'&&quotes.some(q=>q.playerId===f.playerId&&q.prop===f.prop)))return false;
 return quotes.some(q=>q.prop!=='threes'&&quoteFresh(q,new Date(Date.parse(at)+60000).toISOString(),180,120));
}
