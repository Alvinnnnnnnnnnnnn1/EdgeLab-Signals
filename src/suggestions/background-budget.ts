import type {Store} from '../core/store';
/** Local wake-up/admission calculations only. They never create jobs, change
 * their original due times, override retries or make provider requests. */
export function protectedMarketWork(s:Store,at:string,horizonMs=900000){
 return !!s.db.prepare("SELECT 1 FROM recurring_market_jobs WHERE state IN('queued','deferred','observed','requesting','blocked') AND deadline>? AND due_at<=? LIMIT 1").get(at,new Date(Date.parse(at)+horizonMs).toISOString())||!!s.db.prepare("SELECT 1 FROM experimental_outbox WHERE state IN('pending','retryable_failed','sending','uncertain') LIMIT 1").get();
}
export function nextMarketDelay(s:Store,at:string,ordinary:number,drainReady=false){
 const r=s.db.prepare("SELECT min(max(julianday(due_at),coalesce(julianday(json_extract(body,'$.retryAt')),julianday(due_at)))) due FROM recurring_market_jobs WHERE state IN('queued','deferred','observed') AND deadline>?").get(at);
 const next=r?.due===null?NaN:(Number(r?.due)-2440587.5)*86400000;
 // Drain another ready fixture after completion; cooldown/error cycles retain
 // their existing pacing. Every provider call still passes the native quota,
 // reservation and minimum-interval checks in recurringCycle.
 if(!Number.isFinite(next))return ordinary;
 if(next<=Date.parse(at))return drainReady?1000:ordinary;
 return Math.max(1000,Math.min(ordinary,next-Date.parse(at)));
}
