import {hash,ms} from '../core/domain';
import type {Store} from '../core/store';
import type {RecurringPolicy} from './recurring-policy';
/** Complete only an interrupted, independently observed ZERO-credit status
 * request. Never infer a paid debit, fabricate a response, or remove a claim.
 * Missing response bytes remain a failed request, not reusable market data. */
export function recoverZeroCreditStatus(s:Store,p:Pick<RecurringPolicy,'id'|'account'|'planCredits'>,owner:string,at:string){
 if(!s.leaseValid('experimental-cycle',owner,at))throw Error('ZERO_CREDIT_RECOVERY_OWNER_REQUIRED');
 if(!p.account||!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'AND name='odds_paid_requests'").get())return[];
 const rows=s.db.prepare("SELECT q.id,q.at,q.credits,q.outcome,a.account_id,o.id observation_id,o.at observation_at,o.body FROM quota q JOIN odds_paid_requests a ON a.quota_id=q.id JOIN odds_account_observations o ON o.quota_id=q.id WHERE q.provider='odds'AND q.outcome='reserved'AND q.credits=0 ORDER BY q.at,q.id LIMIT 8").all(),done:{quotaId:string;outcome:string}[]=[];
 for(const r of rows){
  let observation:any;try{observation=JSON.parse(String(r.body));}catch{continue;}
  try{ms(String(r.at));ms(String(r.observation_at));}catch{continue;}
  if(![ms(at),ms(String(r.at)),ms(String(r.observation_at))].every(Number.isFinite)||observation.at!==r.observation_at||!Number.isFinite(observation.used)||!Number.isFinite(observation.remaining)||ms(at)-ms(String(r.at))<120000||ms(at)<ms(String(r.observation_at))||ms(String(r.observation_at))<ms(String(r.at))||r.account_id!==p.account.id||observation.policyId!==p.id||observation.month!==String(r.at).slice(0,7)||observation.reserved!==0||observation.charged!==0||observation.status!==200||observation.endpoint!=='/v4/sports'||observation.used+observation.remaining!==p.planCredits||hash([r.id,observation])!==r.observation_id)continue;
  const original={id:r.id,at:r.at,credits:r.credits,outcome:r.outcome},outcome=observation.receiptHash===null?'transport_or_parse_failure':null;
  // Non-null response hashes need their own exact receipt reconciliation. This
  // path deliberately handles only missing-body, zero-charge status failures.
  if(!outcome)continue;
  s.transaction(()=>{if(!s.leaseValid('experimental-cycle',owner,at))throw Error('ZERO_CREDIT_RECOVERY_OWNER_LOST');const current=s.db.prepare('SELECT provider,at,credits,outcome FROM quota WHERE id=?').get(r.id);if(current?.provider!=='odds'||current.at!==r.at||current.credits!==0||current.outcome!=='reserved')throw Error('ZERO_CREDIT_RECOVERY_RESERVATION_CHANGED');const evidence={at,originalReservation:original,observationId:r.observation_id,observation,reason:'Completed zero-credit status response; original result bytes unavailable after interruption. No market evidence or additional credit authority created.',outcome,owner};s.db.prepare('INSERT INTO meta(key,value)VALUES(?,?)').run('recurring:zero-credit-recovery:'+String(r.id),JSON.stringify(evidence));s.finishReservation(String(r.id),outcome);});done.push({quotaId:String(r.id),outcome});
 }
 return done;
}
