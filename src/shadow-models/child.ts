import{ShadowStore}from'./store';import{loadConfig}from'../core/config';import{shadowStep}from'./acquisition';
const[path,token,policyPath]=process.argv.slice(2);if(!path||!token||!policyPath)throw Error('SHADOW_PARENT_OWNER_REQUIRED');
// A dedicated ephemeral task of the existing market supervisor, with no
// Telegram credentials or transport. It can only use the existing Odds origin.
const original=globalThis.fetch;globalThis.fetch=(input,init)=>{const url=new URL(String(input));if(url.origin!=='https://api.the-odds-api.com')throw Error('SHADOW_NON_ODDS_NETWORK_FORBIDDEN');return original(input,init);};
const s=new ShadowStore(path,token);try{const result=await shadowStep(s,loadConfig(),policyPath,token);s.set('shadow:last-run',{at:new Date().toISOString(),...result});}catch(e){s.set('shadow:last-run',{at:new Date().toISOString(),state:'operational_hold',reason:(e as Error).message});process.exitCode=1;}finally{s.fence.restore();s.close();}
