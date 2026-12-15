import{BOOK_NAMES,type Bookmaker}from'../multi-bookmaker/contracts';
import{hash}from'../core/domain';import{type Suggestion}from'./engine';
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
const statistic={points:'Points',rebounds:'Rebounds',assists:'Assists',threes:'Three-Pointers'};
const html=(s:string)=>clean(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const corePaper=(s:Suggestion)=>['ALT_ONLY_PAPER','UNIFIED_PAPER'].includes(s.recommendationExperiment?.mode??'')&&s.recommendationExperiment?.paperOnly===true&&s.alternatePolicy?.paperOnly===true&&s.alternatePolicy.pass===true&&['CORE_ALT','CORE_UNIFIED'].includes(s.alternatePolicy.classification);
function paperSignal(s:Suggestion){
 const q=s.quote,p=s.alternatePolicy?.projection,matched=p&&typeof s.forecastId==='string'&&typeof s.forecast?.inputHash==='string'&&typeof p.historyHash==='string'&&p.forecastId===s.forecastId&&p.forecastInputHash===s.forecast.inputHash&&p.historyHash===s.alternatePolicy?.history?.hash;
 let why='Passed the existing CORE price, median-support and positive central/conservative EV checks.';
 if(matched&&Number.isFinite(p.projection?.mean)&&p.projection.mean>=0){why=`Projected mean ${p.projection.mean.toFixed(1)} ${statistic[q.prop].toLowerCase()}`;if(p.last10&&Number.isInteger(p.last10.games)&&p.last10.games>0&&p.last10.games<=10&&p.last10.average!==null&&Number.isFinite(p.last10.average)&&p.last10.average>=0)why+=`; last ${p.last10.games}-game average ${p.last10.average.toFixed(1)}`;why+='. CORE criteria passed.';}
 if(!Number.isFinite(Date.parse(q.event.startsAt)))throw Error('INVALID_FROZEN_FIXTURE_TIME');
 const time=new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hour12:true,timeZoneName:'short'}).format(new Date(q.event.startsAt));
 return[s.strategy?.name==='M2'?'🏀 <b>EdgeLab M2 | NBA Signal</b>':'🏀 <b>EdgeLab | NBA Signal</b>',`Fixture: ${html(q.event.away)} vs ${html(q.event.home)} · ${html(time)}`,`<b>${html(q.player)} — ${q.side.toUpperCase()} ${q.line} ${statistic[q.prop]}</b>`,`<b>${html(BOOK_NAMES[q.bookmaker as Bookmaker]??q.bookmaker)} @ ${q.decimalOdds.toFixed(2)}</b>`,'✅ <b>CORE</b>',`<b>Model probability:</b> ${(s.win*100).toFixed(1)}%`,`<b>Why:</b> ${html(why)}`,...(s.strategy?.name==='M2'?[`<b>Reference:</b> ${html(s.id)} · ${html(s.strategy.strategyVersion)}`]:[])].join('\n\n');
}
/** New outbox formatter. Legacy suggestionMessage still decides pagination.
 * CORE PAPER uses escaped HTML; legacy plain messages and immutable IDs remain unchanged. */
export function compactMessages(rows:Suggestion[],limit=3500){if(limit<600||limit>4096)throw new Error('BOUNDED_TELEGRAM_LENGTH_REQUIRED');const groups=new Map<string,Suggestion[]>(),families=new Set<string>(),events=new Map<string,string>();for(const s of rows){const q=s.quote,key=hash([q.event.id,q.playerId,q.prop]);if(families.has(key))throw new Error('DUPLICATE_RECOMMENDATION_FAMILY');families.add(key);if(!Number.isFinite(s.win)||s.win<0||s.win>1||!Number.isFinite(q.decimalOdds)||q.decimalOdds<=1)throw new Error('INVALID_FROZEN_PROBABILITY_OR_PRICE');if(events.has(q.event.id)&&events.get(q.event.id)!==hash(q.event))throw new Error('AMBIGUOUS_FIXTURE_REVISION');events.set(q.event.id,hash(q.event));const g=groups.get(q.event.id)??[];g.push(s);groups.set(q.event.id,g);}const output:{ids:string[];text:string;eventId:string}[]=[];
 for(const[eventId,group]of groups){let parts:string[]=[],ids:string[]=[];const flush=()=>{if(ids.length)output.push({eventId,ids,text:parts.join('\n\n')});parts=[];ids=[];};for(const s of group){const q=s.quote,alternate=q.marketKey?.endsWith('_alternate'),line=alternate&&q.side==='over'&&!Number.isInteger(q.line)?`${Math.ceil(q.line)}+`:`${q.side==='over'?'Over':'Under'} ${q.line}`,part=corePaper(s)?paperSignal(s):[`🏀 ${clean(q.event.away)} vs ${clean(q.event.home)}`,`Player / Line: ${clean(q.player)} — ${line} ${statistic[q.prop]}`,`Bookmaker: ${BOOK_NAMES[q.bookmaker as Bookmaker]??clean(q.bookmaker)}`,`EV: ${s.estimatedEV>=0?'+':''}${(s.estimatedEV*100).toFixed(1)}%`].join('\n');if([...parts,part].join('\n\n').length>limit)flush();if(part.length>limit)throw new Error('SINGLE_RECOMMENDATION_TOO_LONG');parts.push(part);ids.push(s.id);}flush();}return output;
}

/** Future market-only integration seam: render precisely one already-decided
 * batch, preserving its order/identity and refusing any required split. This
 * never reads/writes an outbox or alters accepted/retry/uncertain deliveries. */
export function compactExistingBatch(rows:Suggestion[],ids:string[]){
 if(hash(rows.map(r=>r.id))!==hash(ids))throw new Error('IMMUTABLE_BATCH_IDENTITIES_REQUIRED');
 const messages=compactMessages(rows);if(messages.length!==1||hash(messages[0].ids)!==hash(ids))throw new Error('EXISTING_BATCH_WOULD_CHANGE');
 return{id:hash(['suggestion-batch',ids]),ids:ids.slice(),text:messages[0].text};
}
