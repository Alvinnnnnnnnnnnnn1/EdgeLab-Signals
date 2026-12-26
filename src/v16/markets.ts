import{hash,ms,type Quote,type Prop}from'../core/domain';
import{probabilities}from'../core/models';
import type{Store}from'../core/store';
export const STANDARD_KEYS={points:'player_points',rebounds:'player_rebounds',assists:'player_assists',threes:'player_threes'}as const;
export const ALTERNATE_KEYS={points:'player_points_alternate',rebounds:'player_rebounds_alternate',assists:'player_assists_alternate',threes:'player_threes_alternate'}as const;
export const ALL_MARKET_KEYS=[...Object.values(STANDARD_KEYS),...Object.values(ALTERNATE_KEYS)];
/** Lab amendment 10: game spreads in the same event request (one more credit), for the blowout guard only. Never a quote. */
export const GAME_MARKET_KEYS=['spreads']as const;
export const REQUESTABLE_MARKET_KEYS:readonly string[]=[...ALL_MARKET_KEYS,...GAME_MARKET_KEYS];
export const MARKET_PROP=Object.fromEntries([...Object.entries(STANDARD_KEYS),...Object.entries(ALTERNATE_KEYS)].map(([prop,key])=>[key,prop]))as Record<string,Prop|undefined>;
export const isAlternate=(key:string)=>Object.values(ALTERNATE_KEYS).some(k=>k===key);
/** Integer OU lines push at equality. A half line is an inclusive integer
 * milestone mathematically; no provider label or unknown settlement is guessed. */
export function thresholdSemantics(q:Pick<Quote,'line'|'side'>){return Number.isInteger(q.line)?{condition:q.side==='over'?'greater-than':'less-than',threshold:q.line,pushAt:q.line}:{condition:q.side==='over'?'at-least':'at-most',threshold:q.side==='over'?Math.ceil(q.line):Math.floor(q.line),pushAt:null};}
export function thresholdProbability(pmf:number[],q:Pick<Quote,'line'|'side'>){return{...probabilities(pmf,q.line,q.side),...thresholdSemantics(q)};}
export interface ProviderMarketEvidence{marketKey:string;prop:Prop;kind:'STANDARD'|'ALTERNATE';threshold:number;side:string;quotedAt:string;receiptHash:string;}
/** Reproduce exact provider members without changing legacy Quote hashes.
 * Multiple equivalent provider keys are retained, never counted as independent
 * propositions. Prices/lines and original market clocks must match exactly. */
export function providerMarkets(raw:any,q:Quote):ProviderMarketEvidence[]{const rows:ProviderMarketEvidence[]=[];if(raw?.id!==q.mappingProof.event.oddsId||!Array.isArray(raw.bookmakers))return rows;for(const b of raw.bookmakers)if(b.key===q.bookmaker)for(const m of b.markets??[])if(m.key===(q.marketKey??STANDARD_KEYS[q.prop])&&MARKET_PROP[m.key]===q.prop&&m.last_update===q.quotedAt)for(const o of m.outcomes??[])if(o.description===q.mappingProof.player.description&&o.name===(q.side==='over'?'Over':'Under')&&o.point===q.line&&o.price===q.decimalOdds){const alternatives=(b.markets??[]).filter((x:any)=>x.key===m.key&&x.last_update===m.last_update).flatMap((x:any)=>x.outcomes??[]).filter((x:any)=>x.description===o.description&&x.name===o.name&&x.point===o.point);if(new Set(alternatives.map((x:any)=>x.price)).size>1)continue;rows.push({marketKey:m.key,prop:q.prop,kind:isAlternate(m.key)?'ALTERNATE':'STANDARD',threshold:q.line,side:q.side,quotedAt:m.last_update,receiptHash:q.source.hash});}return[...new Map(rows.map(x=>[hash(x),x])).values()];}
const cache=new Map<string,any>();
export function retainedProviderMarkets(s:Store,q:Quote){let raw=cache.get(q.source.hash);if(!raw){const r=s.db.prepare('SELECT body FROM receipts WHERE hash=?').get(q.source.hash);if(!r)return[];raw=JSON.parse(String(r.body));if(cache.size>=8)cache.delete(cache.keys().next().value!);cache.set(q.source.hash,raw);}return providerMarkets(raw,q);}
export function marketCoverage(raw:any,at:string){const books:Record<string,{standard:string[];alternate:string[];thresholds:number;quoteAgeSeconds:number|null}>={};for(const b of raw?.bookmakers??[]){const rows=(b.markets??[]).filter((m:any)=>MARKET_PROP[m.key]),clocks=rows.map((m:any)=>Date.parse(m.last_update)).filter(Number.isFinite);books[b.key]={standard:[...new Set(rows.filter((m:any)=>!isAlternate(m.key)).map((m:any)=>m.key))]as string[],alternate:[...new Set(rows.filter((m:any)=>isAlternate(m.key)).map((m:any)=>m.key))]as string[],thresholds:new Set(rows.flatMap((m:any)=>(m.outcomes??[]).filter((o:any)=>typeof o.point==='number').map((o:any)=>[m.key,o.description,o.point].join('|')))).size,quoteAgeSeconds:clocks.length?(ms(at)-Math.max(...clocks))/1000:null};}return{books,standardMarkets:[...new Set(Object.values(books).flatMap(b=>b.standard))],alternateMarkets:[...new Set(Object.values(books).flatMap(b=>b.alternate))],bookmakersActuallyReturned:Object.keys(books)};}
export function researchCategories(metrics:any){if(!metrics)return[];const p=metrics.probability.win/(1-metrics.probability.push);return[...(p>=.75&&metrics.estimatedEV>=0?['HIGH_PROBABILITY']:[]),...(metrics.estimatedEV>=.04?['POTENTIAL_VALUE']:[])];}
/** Pareto alternatives use probability AND conservative EV, within the SAME
 * fixture/player/statistic. This is research ranking, never issuance authority. */
export function defensibleAlternatives(rows:{quote:Quote;metrics:any}[]){return rows.filter(r=>r.metrics&&!rows.some(x=>x!==r&&x.metrics&&x.quote.event.id===r.quote.event.id&&x.quote.playerId===r.quote.playerId&&x.quote.prop===r.quote.prop&&x.metrics.probability.win>=r.metrics.probability.win&&x.metrics.conservativeEV>=r.metrics.conservativeEV&&(x.metrics.probability.win>r.metrics.probability.win||x.metrics.conservativeEV>r.metrics.conservativeEV)));}

/** No opposing price is inferred. Official alternate OU keys alone can use the actual single-offer price benchmark. */
export const singleAlternate=(q:Quote)=>q.marketKey===ALTERNATE_KEYS[q.prop];

export function selectionText(q:{marketKey?:string;side:'over'|'under';line:number;prop:string},label:string){const exact=q.side.toUpperCase()+' '+q.line+' '+label;if(!q.marketKey||!isAlternate(q.marketKey))return exact;if(!Number.isInteger(q.line)){const threshold=q.side==='over'?Math.ceil(q.line)+'+':Math.floor(q.line)+' or fewer';return 'ALTERNATE: '+threshold+' '+label+' ('+exact+')';}return 'ALTERNATE: '+exact+'; push at '+q.line;}

/** A rejected, stale or malformed opposing outcome is not an absent one. */
export function capturedSingleAlternate(s:Store,q:Quote){if(!singleAlternate(q))return false;let raw=cache.get(q.source.hash);if(!raw){const r=s.db.prepare('SELECT body FROM receipts WHERE hash=?').get(q.source.hash);if(!r||hash(String(r.body))!==q.source.hash)return false;raw=JSON.parse(String(r.body));if(cache.size>=8)cache.delete(cache.keys().next().value!);cache.set(q.source.hash,raw);}if(!providerMarkets(raw,q).length)return false;return!raw.bookmakers.filter((b:any)=>b.key===q.bookmaker).flatMap((b:any)=>b.markets??[]).filter((m:any)=>m.key===q.marketKey).flatMap((m:any)=>m.outcomes??[]).some((o:any)=>o.description===q.mappingProof.player.description&&o.point===q.line&&o.name===(q.side==='over'?'Under':'Over'));}
