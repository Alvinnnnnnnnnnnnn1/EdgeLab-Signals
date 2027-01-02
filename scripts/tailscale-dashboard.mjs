/** Tailscale Serve front for the read-only dashboard (owner decision of 2 Jan 2027: no ngrok warning screen).
 * Tailscale Serve, on the owner's own tailnet only (never Funnel), terminates HTTPS and adds the signed-in
 * Tailscale-User-Login header, removing any copy a client sent. This loopback gateway accepts a request only when that
 * header occurs once and equals the private ownerLogin, then applies the same checked read-only gateway as the ngrok
 * route: the page allowlist, GET/HEAD only, no prefetch, rate limits, private no-store responses. The dashboard stays
 * on 127.0.0.1:3000; this gateway listens on 127.0.0.1:3401 and is reachable only through Serve. */
import{readFileSync,statSync}from'node:fs';import{pathToFileURL}from'node:url';import{createGateway}from'./dashboard-gateway.mjs';
export const TAILSCALE_GATEWAY_PORT=3401;
export function tailscaleConfiguration(x){
 const keys=['version','hostname','ownerLogin'];
 if(!x||typeof x!=='object'||Object.keys(x).some(k=>!keys.includes(k))||x.version!=='tailscale-gateway/1')throw Error('Invalid Tailscale gateway configuration');
 if(typeof x.hostname!=='string'||!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*\.ts\.net$/.test(x.hostname))throw Error('A tailnet ts.net hostname is required');
 if(typeof x.ownerLogin!=='string'||!/^\S+@[^@\s]+\.[^@\s]+$/.test(x.ownerLogin)||x.ownerLogin!==x.ownerLogin.toLowerCase())throw Error('A lower-case owner login is required');
 return Object.freeze({hostname:x.hostname,ownerLogin:x.ownerLogin});
}
/** Only the owner's Tailscale login, compared case-insensitively (Tailscale reports the login as the identity provider gives it). */
export function loginVerifier(c){return async login=>{if(typeof login!=='string'||login.trim().toLowerCase()!==c.ownerLogin)throw Error('Owner Tailscale identity required');};}
/** No reader route here (the cloud reader keeps its own authenticated route); no 5-minute remote throttle, since a
 * tailnet has no transfer allowance, so pages refresh every 30 seconds as on the Mac itself. */
export function tailscaleGateway(c,options={}){return createGateway(c,{...options,authenticate:loginVerifier(c),authenticationHeader:'tailscale-user-login',compress:true,remoteRefresh:false,readerToken:null});}
function privateJSON(path){const s=statSync(path);if(!s.isFile()||s.uid!==process.getuid()||s.mode&0o077)throw Error('Owner-only private file required');try{return JSON.parse(readFileSync(path,'utf8'));}catch{throw Error('Invalid private JSON file');}}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(!process.argv[2])throw Error('Private Tailscale gateway config required');
 const c=tailscaleConfiguration(privateJSON(process.argv[2])),server=tailscaleGateway(c);
 server.listen(TAILSCALE_GATEWAY_PORT,'127.0.0.1',()=>process.stdout.write(`Tailscale owner-only read-only gateway listening on loopback ${TAILSCALE_GATEWAY_PORT} for ${c.hostname}\n`));
 for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{server.close();setTimeout(()=>server.closeAllConnections(),1000).unref();});
}
