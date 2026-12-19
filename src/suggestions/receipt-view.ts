import{hash,type Receipt}from'../core/domain';import type{Store}from'../core/store';
/** One synchronous evaluation only. Reuse positive immutable receipt proofs;
 * keep all current metadata, ownership, timestamp and freshness checks live. */
export function receiptView(s:Store,metrics?:{checks:number;verifications:number}):Store{const valid=new Set<string>();let view:Store;view=new Proxy(s,{get(t,k){if(k==='hasReceipt')return(r:Receipt)=>{if(metrics)metrics.checks++;const id=hash(r);if(valid.has(id))return true;if(metrics)metrics.verifications++;const ok=t.hasReceipt(r);if(ok)valid.add(id);return ok;};const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(view):v;}});return view;}
