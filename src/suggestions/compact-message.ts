import{hash}from'../core/domain';import{type Suggestion}from'./engine';
import{alertText,playerTeam,type AlertInput}from'../delivery/alert';
// M2 outbox text (owner request of 27 December 2026): every recommendation is one alert in the shared format
// (src/delivery/alert.ts). Presentation only: IDs, prices, probabilities and stakes are read, never changed.
const corePaper=(s:Suggestion)=>['ALT_ONLY_PAPER','UNIFIED_PAPER'].includes(s.recommendationExperiment?.mode??'')&&s.recommendationExperiment?.paperOnly===true&&s.alternatePolicy?.paperOnly===true&&s.alternatePolicy.pass===true&&['CORE_ALT','CORE_UNIFIED'].includes(s.alternatePolicy.classification);
/** The projection only when its lineage matches this recommendation's own forecast; otherwise none is shown. */
function projection(s:Suggestion){
 const p=s.alternatePolicy?.projection,matched=p&&typeof s.forecastId==='string'&&typeof s.forecast?.inputHash==='string'&&typeof p.historyHash==='string'&&p.forecastId===s.forecastId&&p.forecastInputHash===s.forecast.inputHash&&p.historyHash===s.alternatePolicy?.history?.hash;
 if(!matched||!Number.isFinite(p.projection?.mean)||p.projection.mean<0)return{projectionMean:null,last10:null};
 const l=p.last10,last10=l&&Number.isInteger(l.games)&&l.games>0&&l.games<=10&&l.average!==null&&Number.isFinite(l.average)&&l.average>=0?{games:l.games,average:l.average}:null;
 return{projectionMean:p.projection.mean as number,last10};
}
export function suggestionAlert(s:Suggestion):AlertInput{
 const q=s.quote;
 return{source:s.strategy?.name==='M2'?'M2':'EdgeLab',lead:corePaper(s)?'CORE criteria passed':'Model edge',player:q.player,team:playerTeam(q),side:q.side,line:q.line,alternate:!!q.marketKey?.endsWith('_alternate'),prop:q.prop,away:q.event.away,home:q.event.home,startsAt:q.event.startsAt,bookmaker:q.bookmaker,odds:q.decimalOdds,stakeAUD:s.suggestedStake?.stakeAUD??null,probability:s.win,...projection(s)};
}
/** One alert message per recommendation, in input order. */
export function compactMessages(rows:Suggestion[]){
 const families=new Set<string>(),events=new Map<string,string>();
 for(const s of rows){const q=s.quote,key=hash([q.event.id,q.playerId,q.prop]);if(families.has(key))throw new Error('DUPLICATE_RECOMMENDATION_FAMILY');families.add(key);if(!Number.isFinite(s.win)||s.win<0||s.win>1||!Number.isFinite(q.decimalOdds)||q.decimalOdds<=1)throw new Error('INVALID_FROZEN_PROBABILITY_OR_PRICE');if(events.has(q.event.id)&&events.get(q.event.id)!==hash(q.event))throw new Error('AMBIGUOUS_FIXTURE_REVISION');events.set(q.event.id,hash(q.event));}
 return rows.map(s=>({eventId:s.quote.event.id,ids:[s.id],text:alertText(suggestionAlert(s))}));
}
/** Render one already-decided batch, preserving its order and identity. A batch of several (from before one alert
 * per recommendation) is the alerts joined by a blank line, within Telegram's 4,096 characters. */
export function compactExistingBatch(rows:Suggestion[],ids:string[]){
 if(hash(rows.map(r=>r.id))!==hash(ids))throw new Error('IMMUTABLE_BATCH_IDENTITIES_REQUIRED');
 const text=compactMessages(rows).map(m=>m.text).join('\n\n');if(text.length>4096)throw new Error('EXISTING_BATCH_TOO_LONG');
 return{id:hash(['suggestion-batch',ids]),ids:ids.slice(),text};
}
