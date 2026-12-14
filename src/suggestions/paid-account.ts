import{deploymentRecoveryVerified}from'../production/recovery-proof';
import {readFileSync,statSync} from 'node:fs';
import {hash,ms} from '../core/domain';
import type {Store} from '../core/store';
import type {RecurringPolicy} from './recurring-policy';
export function installPaidAccount(s:Store) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS odds_paid_accounts(id TEXT PRIMARY KEY,at TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS odds_paid_requests(quota_id TEXT PRIMARY KEY REFERENCES quota(id),account_id TEXT NOT NULL REFERENCES odds_paid_accounts(id));`);
  for(const t of ['odds_paid_accounts','odds_paid_requests'])for(const op of ['UPDATE','DELETE'])s.db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${t}_${op} BEFORE ${op} ON ${t} BEGIN SELECT RAISE(ABORT,'Account lineage is immutable');END;`);
}
export function activatePaidAccount(s:Store,p:RecurringPolicy,policyPath:string,owner:string,at:string) {
  if(!p.account)return null;
  if(!s.leaseValid('recurring-market-worker',owner,at))throw Error('PAID_ACCOUNT_OWNER_REQUIRED');
  const path=process.env.EDGELAB_V16_ACTIVATION;if(!path||(statSync(path).mode&0o077))throw Error('PAID_ACCOUNT_DEPLOYMENT_REVIEW_REQUIRED');
  const review=JSON.parse(readFileSync(path,'utf8'));installPaidAccount(s);
  const prior=s.db.prepare('SELECT body FROM odds_paid_accounts WHERE id=?').get(p.account.id);
  const binding={id:p.account.id,policyId:p.id,policyBinding:hash(p),fingerprint:p.apiKeyFingerprint,expiresAt:p.expiresAt,planCredits:p.planCredits};
  if(prior){if(hash(JSON.parse(String(prior.body)).binding)!==hash(binding))throw Error('PAID_ACCOUNT_BINDING_CHANGED');}
  else if(review.accountId!==p.account.id||review.policyBinding!==hash(p)||!deploymentRecoveryVerified(review,at)||!review.protectionGatePassed||ms(at)-ms(review.reviewedAt)>600000||ms(review.reviewedAt)>ms(at))throw Error('PAID_ACCOUNT_DEPLOYMENT_REVIEW_REQUIRED');
  s.transaction(()=>{if(!s.leaseValid('recurring-market-worker',owner,at))throw Error('PAID_ACCOUNT_OWNER_LOST');s.db.prepare('INSERT OR IGNORE INTO odds_paid_accounts VALUES(?,?,?)').run(p.account!.id,at,JSON.stringify({at,binding,reviewHash:hash(review),predecessorPolicy:s.get('recurring:active-policy')}));s.set('recurring:active-policy',{id:p.id,binding:hash(p),path:policyPath,at,approvalReference:p.approvalReference});});
  return binding;
}
