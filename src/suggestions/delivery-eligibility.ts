import type {Store} from '../core/store';

export type HistoryScope='delivered'|'research';
export interface DeliveryEvidence {state:string;messageId:string|null;error:string|null;}
const table=(s:Store,name:string)=>!!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
/** Read retained dispatch results only. Acceptance with a message ID is the
 * eligibility event; annotations and later source/grade changes are irrelevant.
 * Only the Telegram recommendation outbox is authoritative; relay GUIDs and
 * research/status notifications cannot confer eligibility. Consolidated batches are not deliveries. Any confirmed batch wins over other
 * attempts for the same immutable selection ID. Never send or repair an outbox. */
export function selectionDeliveries(s:Store){
  const result=new Map<string,DeliveryEvidence>();
  const record=(id:string,e:DeliveryEvidence)=>{if(!confirmedDelivery(result.get(id)))result.set(id,e);};
  if(table(s,'experimental_outbox'))for(const r of s.db.prepare('SELECT body,state,message_id,error FROM experimental_outbox ORDER BY at,rowid').all()){
    if(r.state==='consolidated')continue;
    const b=JSON.parse(String(r.body));
    for(const id of b.ids??[])if(typeof id==='string')record(id,{state:String(r.state),messageId:r.message_id===null?null:String(r.message_id),error:r.error===null?null:String(r.error)});
  }
  return result;
}
export function confirmedDelivery(e:DeliveryEvidence|undefined){return e?.state==='accepted'&&!!e.messageId?.trim();}
/** Before alternate classification existed, immutable qualified issues were the
 * production recommendation class. Explicit WATCH/HOLD/research classes never
 * become CORE just because a batch was accepted. */
export function coreSelection(s:{alternatePolicy?:{classification?:string};simulated?:boolean;quote:{source:{simulated:boolean}}}){
  return !s.simulated&&!s.quote.source.simulated&&(!s.alternatePolicy||['CORE','CORE_ALT','CORE_UNIFIED'].includes(s.alternatePolicy.classification??''));
}
export function betLogEligible(s:Parameters<typeof coreSelection>[0],e:DeliveryEvidence|undefined){return coreSelection(s)&&confirmedDelivery(e);}
