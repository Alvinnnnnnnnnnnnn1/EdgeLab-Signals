import { hash, ms, nowISO, quoteFresh, type Decision } from './domain';
import type { Config } from './config';
import { Store, type Signal } from './store';
import type { Fetcher } from '../providers/http';
export interface NotificationTransport {
  deliveryWindow?(signal:Signal,at:string):{state:'ready'|'deferred'|'expired';nextAt:string;reason?:string};
  send(signal:Signal,text:string):Promise<{guid:string;deliveredAt:string|null}>;
  reconcile?(signal:Signal,text:string):Promise<{guid:string}|null>;
  status(guid:string):Promise<{deliveredAt:string|null;failed:boolean}>;
}
export class TransportFailure extends Error { constructor(public kind:string,public uncertain:boolean){super(kind);} }
const pct=(n:number)=>(100*n).toFixed(1)+'%';
export function message(signal:Signal) {
  const {quote:q,forecast:f,ev:estimated}=signal.decision;
  if(!f)throw new Error('Forecast missing');
  return[
    `${signal.simulated?'[SIMULATED] ':''}EdgeLab Signals${signal.supersedes?' · Market update':''}`,
    `${q.event.league} · ${q.event.away} at ${q.event.home}`,
    new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',dateStyle:'medium',timeStyle:'short'}).format(new Date(q.event.startsAt))+' · Melbourne',
    `${q.player} · ${q.side.toUpperCase()} ${q.line} ${q.prop}`,
    `${q.bookmaker} @ ${q.decimalOdds.toFixed(2)}`,
    `Model ${pct(f.win)} · break-even ${pct(1/q.decimalOdds)} · estimated EV ${pct(estimated!)}`,
    ...(f.push>0?[`Push ${pct(f.push)} · conditional break-even ${pct((1-f.push-(f.voidProbability??0))/q.decimalOdds)}`]:[]),
    ...((f.voidProbability??0)>0?[`DNP void ${(100*f.voidProbability!).toFixed(1)}%`]:[]),
    `Reasons: ${f.n} complete games; ${f.expectedMinutes.toFixed(1)} expected minutes; stressed EV ${pct(f.robustEV)}.`,
    `Availability: ${f.inputs.context.status}; roster ${f.inputs.context.rosterVerified?'verified':'unverified'}.`,
    `Validation: ${f.artifactHash?.slice(0,16)??f.version}.`,
    `Uncertainties: ${f.limitations.join(' ')}`,
    `Quote ${q.quotedAt} · expires ${q.expiresAt}`,
    'Research recommendation · 1 hypothetical unit for analysis.',
    `Ref ${signal.id.slice(0,12)}`,
  ].join('\n');
}
// The BlueBubbles iMessage relay was removed on 27 December 2026 (Telegram is the only bet channel). dispatch and
// message remain for the isolated synthetic demo only.
export interface Revalidation {decision:Decision|null;checkedAt:string;}
export async function dispatch(store:Store,transport:NotificationTransport,config:Config,revalidate:(signal:Signal)=>Promise<Revalidation>,clock=nowISO,simulated=false) {
  if(!config.deliveryEnabled)return{sent:0,disabled:true};
  const lockAt=clock(),lease=store.acquire('delivery',lockAt,90);if(!lease)return{sent:0,busy:true};
  let sent=0;
  try{
    for(const out of store.outboxes()){
      const signal=store.signals().find(s=>s.id===out.signalId)!;
      let at=clock();
      if(signal.simulated!==simulated)continue;
      if(['submitted','uncertain','sending'].includes(out.state)){
        if(!out.guid){
          if(transport.reconcile){try{const found=await transport.reconcile(signal,message(signal));if(found){store.transition(out.id,'submitted',clock(),'Recovered exact outbound message GUID',found.guid);continue;}}catch{store.set('relay:health',{at:clock(),state:'reconciliation_failed'});}}
          if(out.state==='sending')store.transition(out.id,'uncertain',at,'Recovered interrupted send; no blind resend');continue;
        }
        try{
          const state=await transport.status(out.guid);
          if(state.deliveredAt&&ms(state.deliveredAt)>=ms(signal.issuedAt))store.transition(out.id,'delivered',at,'Provider confirmed delivery',out.guid);
          else if(state.failed)store.transition(out.id,'uncertain',at,'Relay reports failure after submission; reconcile before retry',out.guid);
        }catch{store.set('relay:health',{at,state:'status_query_failed'});}
        continue;
      }
      if(!['pending','failed'].includes(out.state)||out.attempts>=3||ms(out.nextAt)>ms(at))continue;
      if(!quoteFresh(signal.decision.quote,at,config.screen.maxQuoteAgeSeconds,config.scan.minBeforeStartSeconds)){store.transition(out.id,'expired',at,'Original signal quote expired');continue;}
      const permitted=transport.deliveryWindow?.(signal,at);
      if(permitted?.state==='expired'){store.transition(out.id,'expired',at,permitted.reason??'Opportunity expires before permitted notification window');continue;}
      if(permitted?.state==='deferred'){store.transition(out.id,'pending',at,'Telegram quiet hours',null,Math.ceil((ms(permitted.nextAt)-ms(at))/1000));continue;}
      let refreshed:Revalidation;
      try{refreshed=await revalidate(signal);}catch{store.transition(out.id,'failed',clock(),'Pre-send source refresh failed',null,60);continue;}
      at=clock();
      const latest=refreshed.decision,original=signal.decision.quote;
      // Preserve immutable quoted terms. A changed price/line requires a newly screened recommendation.
      if(!latest?.qualified||latest.quote.playerId!==original.playerId||latest.quote.event.id!==original.event.id||latest.quote.bookmaker!==original.bookmaker||latest.quote.side!==original.side||latest.quote.prop!==original.prop||latest.quote.line!==original.line||latest.quote.decimalOdds!==original.decimalOdds
        ||ms(refreshed.checkedAt)>ms(at)||ms(at)-ms(refreshed.checkedAt)>30000||!quoteFresh(latest.quote,at,config.screen.maxQuoteAgeSeconds,config.scan.minBeforeStartSeconds)){
        store.transition(out.id,'expired',at,'Market/evidence no longer qualifies at original terms');continue;
      }
      if(!store.leaseValid('delivery',lease,at))break;
      if(!store.claimDelivery(out.id,at))continue;
      try{
        const result=await transport.send(signal,message(signal));
        store.transition(out.id,'submitted',clock(),'API accepted; delivery unconfirmed',result.guid);
        sent++;store.set('relay:health',{at:clock(),state:'submitted'});
      }catch(e){if(e instanceof TransportFailure&&e.kind==='telegram_quiet_hours'){store.transition(out.id,'expired',clock(),'MELBOURNE_QUIET_HOURS_SUPPRESSED');continue;}const uncertain=!(e instanceof TransportFailure)||e.uncertain;store.transition(out.id,uncertain?'uncertain':'failed',clock(),e instanceof TransportFailure?e.kind:'Unknown transport failure',null,Math.min(900,60*2**out.attempts));store.set('relay:health',{at:clock(),state:uncertain?'uncertain':'failed'});}
    }
  }finally{store.release('delivery',lease);}
  return{sent,disabled:false};
}
