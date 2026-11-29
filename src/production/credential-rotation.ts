import {readFileSync,statSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {hash,ms} from '../core/domain';
/** Authorises only an evidenced credential replacement, never a model/config edit. */
export function assertCredentialRotation(path:string,originalDigest:string,protocolId:string,at=new Date().toISOString()) {
  const file=process.env.EDGELAB_CREDENTIAL_ROTATION;
  if(!file||(statSync(file).mode&0o077))throw Error('TRIAL_FROZEN_CONFIGURATION_CHANGED');
  const a=JSON.parse(readFileSync(file,'utf8')),current=readFileSync(path,'utf8');
  if(a.version!=='odds-credential-rotation/1'||a.ownerApproved!==true||a.purpose!=='ODDS_API_KEY_ONLY'||a.path!==path||!path.endsWith('/.env.local')||a.protocolId!==protocolId||a.originalDigest!==originalDigest||a.newDigest!==hash(current)||ms(a.approvedAt)>ms(at)||ms(a.expiresAt)<=ms(at)||ms(a.expiresAt)-ms(a.approvedAt)>90*86400000||hash(readFileSync(a.ownerReference,'utf8'))!==a.instructionHash||(statSync(a.originalEnvPath).mode&0o077))throw Error('TRIAL_CREDENTIAL_ROTATION_INVALID');
  const old=readFileSync(a.originalEnvPath,'utf8'),before=parseEnv(old),after=parseEnv(current),mask=(v:string)=>{if((v.match(/^ODDS_API_KEY\s*=/gm)??[]).length!==1)throw Error('TRIAL_CREDENTIAL_ROTATION_AMBIGUOUS');return v.replace(/(^ODDS_API_KEY\s*=)[^\r\n]*/m,'$1<ROTATED>');};
  if(hash(old)!==originalDigest||mask(old)!==mask(current)||!before.ODDS_API_KEY||!after.ODDS_API_KEY||before.ODDS_API_KEY===after.ODDS_API_KEY||hash(after.ODDS_API_KEY)!==a.newKeyFingerprint)throw Error('TRIAL_CREDENTIAL_ROTATION_NON_CREDENTIAL_CHANGE');
}
