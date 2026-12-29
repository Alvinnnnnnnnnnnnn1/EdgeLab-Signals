import{livePause}from'../strategy-lab/pause';
import { z } from 'zod';
import type { Config } from './config';
import { Store } from './store';
import { hash,ms,nowISO } from './domain';
import { TransportFailure } from './messaging';
import type { Fetcher } from '../providers/http';
import { notificationWindow,liveAlertWindow } from '../research/schedule';
import { liveSwitchOn } from '../delivery/switch';

export class TelegramFailure extends TransportFailure {constructor(kind:string,uncertain:boolean,public retryAfter:number|null=null,public deferUntil:string|null=null){super(kind,uncertain);}}
export const telegramBinding=()=>hash([process.env.TELEGRAM_BOT_TOKEN??'',process.env.TELEGRAM_CHAT_ID??'']);
// The Telegram transport. It sends to one allowlisted private chat only, never during Melbourne quiet hours, and
// never while live issuance is paused. Bet alerts are HTML (src/delivery/alert.ts); operational warnings are plain text.
export class Telegram{
  constructor(private config:Config,private store:Store,private fetcher:Fetcher=fetch,private clock=nowISO){}
  private notificationAllowed(text:string,category:string){
    const at=this.clock(),window=category==='live-alert'?liveAlertWindow(at):notificationWindow(at);if(!window.quiet)return;
    const evidence={at,reason:'MELBOURNE_QUIET_HOURS_SUPPRESSED',timeZone:window.timeZone,quietHours:window.quietHours,category,textHash:hash(text),binding:telegramBinding()};
    try{this.store.db.prepare('INSERT OR IGNORE INTO meta(key,value)VALUES(?,?)').run('telegram:suppression:'+hash(evidence),JSON.stringify(evidence));}
    catch{console.error(JSON.stringify({type:'TELEGRAM_SUPPRESSION',...evidence}));}
    throw new TelegramFailure('telegram_quiet_hours',false,null,window.nextAt);
  }
  private async request(method:'getMe'|'getChat'|'sendMessage',body:unknown={},category='automated'){
    // Final HTTP boundary includes legacy, status and canary send paths.
    if(method==='sendMessage')this.notificationAllowed(String((body as {text?:string}).text??''),category);
    const token=process.env.TELEGRAM_BOT_TOKEN;if(!token)throw new TelegramFailure('telegram_credentials_missing',false);
    const sending=method==='sendMessage';
    try{
      const response=await this.fetcher(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
      const data=await response.json() as {ok?:boolean;result?:unknown;error_code?:number;parameters?:{retry_after?:number}};
      if(!response.ok||data.ok!==true){const code=Number.isInteger(data.error_code)?data.error_code!:response.status;if(code===429){const delay=data.parameters?.retry_after;throw new TelegramFailure('telegram_rate_limited',false,Math.max(1,Math.min(3600,typeof delay==='number'&&Number.isFinite(delay)?delay:60)));}throw new TelegramFailure(`telegram_rejected_${code}`,sending&&code>=500);}
      return data.result;
    }catch(e){if(e instanceof TelegramFailure)throw e;throw new TelegramFailure('telegram_transport_or_parse_failure',sending);}
  }
  private destination(){const chat=process.env.TELEGRAM_CHAT_ID;if(!chat||!this.config.telegram.allowlist.includes(chat)||! /^[1-9]\d*$/.test(chat))throw new TelegramFailure('telegram_private_destination_not_allowlisted',false);return chat;}
  async verify(){
    if(!this.config.networkEnabled)throw new TelegramFailure('network_disabled',false);const chat=this.destination();
    const bot=await this.request('getMe') as {id?:number;is_bot?:boolean};if(bot?.is_bot!==true||!Number.isSafeInteger(bot.id))throw new TelegramFailure('telegram_bot_verification_failed',false);
    const destination=await this.request('getChat',{chat_id:chat}) as {id?:number;type?:string};
    if(destination?.type!=='private'||String(destination.id)!==chat)throw new TelegramFailure('telegram_private_destination_verification_failed',false);
    const result={binding:telegramBinding(),at:this.clock(),verified:true,privateDestination:true};this.store.set('telegram:verification',result);return result;
  }
  verified(at=this.clock()){
    const v=this.store.get<{binding:string;at:string}>('telegram:verification');
    return!!process.env.TELEGRAM_BOT_TOKEN&&!!process.env.TELEGRAM_CHAT_ID&&this.config.telegram.allowlist.includes(process.env.TELEGRAM_CHAT_ID)&&!!v&&v.binding===telegramBinding()&&ms(v.at)<=ms(at)&&ms(at)-ms(v.at)<30*86400000;
  }
  private async submit(text:string,category:string,parseHtml:boolean){
    if(!this.config.networkEnabled||!this.verified())throw new TelegramFailure('telegram_unverified_or_network_disabled',false);
    const chat=this.destination(),data=await this.request('sendMessage',{chat_id:chat,text,...(parseHtml?{parse_mode:'HTML' as const}:{}),protect_content:true},category) as {message_id?:number;chat?:{id?:number;type?:string}};
    if(!Number.isSafeInteger(data?.message_id)||String(data.chat?.id)!==chat||data.chat?.type!=='private')throw new TelegramFailure('telegram_submission_identity_uncertain',true);
    return{guid:String(data.message_id),deliveredAt:null};
  }
  async sendSuggestions(text:string){if(livePause())throw new TelegramFailure('live_issuance_paused',false);if(!this.config.liveSuggestionsEnabled||this.config.operatingMode==='disabled')throw new TelegramFailure('live_suggestions_disabled',false);return this.submit(text,'core',true);}
  /** The owner-approved live strategy's bet alert (src/delivery/live-alerts.ts): only from the live-alerts service with its switch on.
   * Not stopped by the M2 live pause, which keeps M2 issuance paused; quiet hours for these are 00:00–07:00. */
  async sendAlert(text:string){if(!liveSwitchOn()||this.config.operatingMode==='disabled')throw new TelegramFailure('live_alerts_disabled',false);return this.submit(text,'live-alert',true);}
  async sendResearch(text:string){if(!this.config.telegram.statusEnabled)throw new TelegramFailure('research_status_delivery_disabled',false);return this.submit(text,'research',false);}
}

export function enqueueOperationalWarning(store:Store,identity:string,text:string,at:string,occurredAt=at){const id=enqueueTelegram(store,'research-status',hash(['operational-warning',identity,telegramBinding()]),text,at,{occurredAt});if(notificationWindow(occurredAt).quiet||notificationWindow(at).quiet)store.db.prepare("UPDATE telegram_outbox SET state='rejected',error='MELBOURNE_QUIET_HOURS_SUPPRESSED'WHERE id=?AND state IN('pending','retryable_failed')").run(id);return id;}
function enqueueTelegram(store:Store,kind:'research-status',id:string,text:string,at:string,evidence?:unknown){
  store.db.prepare("INSERT OR IGNORE INTO telegram_outbox(id,kind,state,next_at,binding,body,created_at) VALUES (?,?,'pending',?,?,?,?)").run(id,kind,at,telegramBinding(),JSON.stringify({text,...(evidence?{evidence}:{})}),at);return id;
}
export async function dispatchTelegramStatus(store:Store,config:Config,transport=new Telegram(config,store),options:{clock?:()=>string}={}){
  const clock=options.clock??nowISO,lease=store.acquire('telegram-status',clock(),60);if(!lease)return{accepted:0,state:'busy'};
  let accepted=0;
  try{
    // An interrupted send has an unknown outcome. Telegram cannot reconcile it.
    store.db.prepare("UPDATE telegram_outbox SET state='uncertain',error='Interrupted send; no blind resend' WHERE state='sending'").run();
    const rows=store.db.prepare("SELECT * FROM telegram_outbox WHERE state IN ('pending','retryable_failed') AND next_at<=? ORDER BY created_at LIMIT 5").all(clock()) as {id:string;kind:string;created_at:string;attempts:number;binding:string;body:string}[];
    for(const row of rows){
      if(!store.renew('telegram-status',lease,clock(),60))break;
      if(row.kind!=='research-status'||!config.telegram.statusEnabled||row.binding!==telegramBinding()||row.attempts>=3)continue;
      if(notificationWindow(clock()).quiet||notificationWindow(row.created_at).quiet){store.db.prepare("UPDATE telegram_outbox SET state='rejected',error='MELBOURNE_QUIET_HOURS_SUPPRESSED' WHERE id=?").run(row.id);continue;}
      if(!store.db.prepare("UPDATE telegram_outbox SET state='sending',attempts=attempts+1 WHERE id=? AND state IN ('pending','retryable_failed')").run(row.id).changes)continue;
      try{const result=await transport.sendResearch(JSON.parse(row.body).text);store.db.prepare("UPDATE telegram_outbox SET state='accepted',message_id=?,error=NULL WHERE id=?").run(result.guid,row.id);accepted++;}
      catch(e){const failure=e instanceof TelegramFailure?e:new TelegramFailure('telegram_unknown_failure',true),retry=failure.retryAfter!==null;
        if(failure.kind==='telegram_quiet_hours'){store.db.prepare("UPDATE telegram_outbox SET state='rejected',attempts=attempts-1,error='MELBOURNE_QUIET_HOURS_SUPPRESSED' WHERE id=?").run(row.id);continue;}
        store.db.prepare('UPDATE telegram_outbox SET state=?,error=?,next_at=? WHERE id=?').run(failure.uncertain?'uncertain':retry?'retryable_failed':'rejected',failure.kind,new Date(ms(clock())+(failure.retryAfter??60)*1000).toISOString(),row.id);}
    }
    return{accepted,state:'completed',deviceDelivery:'unobservable'};
  }finally{store.release('telegram-status',lease);}
}
