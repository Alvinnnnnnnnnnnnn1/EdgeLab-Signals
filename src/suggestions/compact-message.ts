import{selectionText}from'../v16/markets';
import {marketMessage} from '../multi-bookmaker/message';
import{hash}from'../core/domain';import{type Suggestion}from'./engine';
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
const statistic={points:'Points',rebounds:'Rebounds',assists:'Assists',threes:'Made threes'};
/** New outbox formatter. Legacy suggestionMessage still decides pagination.
 * Plain Telegram text, no parse_mode; IDs stay alongside the immutable text. */
export function compactMessages(rows:Suggestion[],limit=3500){if(limit<600||limit>4096)throw new Error('BOUNDED_TELEGRAM_LENGTH_REQUIRED');const groups=new Map<string,Suggestion[]>(),families=new Set<string>(),events=new Map<string,string>();for(const s of rows){const q=s.quote,key=hash([q.event.id,q.playerId,q.prop]);if(families.has(key))throw new Error('DUPLICATE_RECOMMENDATION_FAMILY');families.add(key);if(!Number.isFinite(s.win)||s.win<0||s.win>1||!Number.isFinite(q.decimalOdds)||q.decimalOdds<=1)throw new Error('INVALID_FROZEN_PROBABILITY_OR_PRICE');if(events.has(q.event.id)&&events.get(q.event.id)!==hash(q.event))throw new Error('AMBIGUOUS_FIXTURE_REVISION');events.set(q.event.id,hash(q.event));const g=groups.get(q.event.id)??[];g.push(s);groups.set(q.event.id,g);}const output:{ids:string[];text:string;eventId:string}[]=[];
 for(const[eventId,group]of groups){const q=group[0].quote,header=`EDGELAB | NBA\n${clean(q.event.away)} at ${clean(q.event.home)} · ${new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',dateStyle:'medium',timeStyle:'short'}).format(new Date(q.event.startsAt))} Melbourne`,footer='Experimental · No bet automatically placed';let parts:string[]=[],ids:string[]=[];const flush=()=>{if(ids.length)output.push({eventId,ids,text:[header,...parts,footer].join('\n\n')});parts=[];ids=[];};for(const s of group){const q=s.quote,part=`${clean(q.player)}\n${selectionText(q,statistic[q.prop])}\n\n${s.marketComparison?marketMessage(s):`Sportsbet: @${q.decimalOdds.toFixed(2)}`}\n${s.alternatePolicy?'Conservative paper probability':'Model'}: ${(s.win*100).toFixed(1)}% (if playing)${s.marketComparison?'':`\n\nReason: Estimated ${s.forecast.expectedMinutes.toFixed(1)} minutes from ${s.forecast.n} earlier complete games; ${clean(s.forecast.model)} supports this side.`}`;if([header,...parts,part,footer].join('\n\n').length>limit)flush();if([header,part,footer].join('\n\n').length>limit)throw new Error('SINGLE_RECOMMENDATION_TOO_LONG');parts.push(part);ids.push(s.id);}flush();}return output;
}

/** Future market-only integration seam: render precisely one already-decided
 * batch, preserving its order/identity and refusing any required split. This
 * never reads/writes an outbox or alters accepted/retry/uncertain deliveries. */
export function compactExistingBatch(rows:Suggestion[],ids:string[]){
 if(hash(rows.map(r=>r.id))!==hash(ids))throw new Error('IMMUTABLE_BATCH_IDENTITIES_REQUIRED');
 const messages=compactMessages(rows);if(messages.length!==1||hash(messages[0].ids)!==hash(ids))throw new Error('EXISTING_BATCH_WOULD_CHANGE');
 return{id:hash(['suggestion-batch',ids]),ids:ids.slice(),text:messages[0].text};
}
