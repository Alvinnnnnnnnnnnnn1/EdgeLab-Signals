import{gzip as gzipCallback}from'node:zlib';import{promisify}from'node:util';const gzip=promisify(gzipCallback);
/** Independent loopback-only, fail-closed read gateway. No DB or worker imports. */
import {createServer} from 'node:http';
import {createPublicKey,verify,timingSafeEqual} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const pages=new Set(['/','/lab','/opus','/live','/standouts','/parlays','/models','/status']);
/** Read-only machine feed (owner decision 20 Dec 2026). */
export const readerPaths=new Set(['/api/reader/summary','/api/reader/picks','/api/reader/shadow','/api/reader/performance','/api/reader/models','/api/reader/alternates','/api/reader/diagnostics','/api/reader/lab']);
export const READER_DAILY_CAP=300;
export function configuration(x){
 if(!x||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(x.hostname??'')||!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(x.teamName??'')||!/^[A-Za-z0-9_-]{16,128}$/.test(x.audience??''))throw Error('Invalid pinned Cloudflare application');
 if(!Array.isArray(x.emails)||!x.emails.length||x.emails.length>10||x.emails.some(e=>typeof e!=='string'||!/^\S+@[^@\s]+\.[^@\s]+$/.test(e)||e!==e.toLowerCase()))throw Error('Exact lowercase owner emails required');
 return Object.freeze({hostname:x.hostname,teamName:x.teamName,audience:x.audience,emails:Object.freeze([...new Set(x.emails)]),issuer:`https://${x.teamName}.cloudflareaccess.com`});
}
export function permitted(method,target,headers={}){
 if(!['GET','HEAD'].includes(method)||typeof target!=='string'||target.length>4096||headers['next-action']||headers['next-router-prefetch']||/prefetch/i.test(headers.purpose??headers['sec-purpose']??''))return false;
 const path=target.split('?')[0];if(!path.startsWith('/')||path.includes('//')||/[%\\\x00-\x20#]/.test(path)||path.split('/').some(s=>s==='.'||s==='..'))return false;
 return pages.has(path)||readerPaths.has(path)||path==='/api/picks'||path==='/favicon.ico'||/^\/_next\/static\/[a-zA-Z0-9_./-]+\.(?:js|css|woff2?|png|svg)$/.test(path);
}
async function bounded(response,max){const chunks=[];let n=0;if(!response.body)return Buffer.alloc(0);for await(const chunk of response.body){n+=chunk.length;if(n>max)throw Error('Response bound');chunks.push(chunk);}return Buffer.concat(chunks);}
export function accessVerifier(config,fetcher=fetch,clock=()=>Date.now()){
 let keys=[],until=0,loading;
 async function load(){if(clock()<until)return keys;if(!loading)loading=(async()=>{const r=await fetcher(config.issuer+'/cdn-cgi/access/certs',{redirect:'error',signal:AbortSignal.timeout(3000)});if(!r.ok)throw Error('Unavailable identity keys');const data=JSON.parse((await bounded(r,65536)).toString());if(!Array.isArray(data.keys)||!data.keys.length||data.keys.length>16||new Set(data.keys.map(k=>k.kid)).size!==data.keys.length)throw Error('Invalid keys');keys=data.keys;until=clock()+300000;return keys;})().finally(()=>loading=undefined);return loading;}
 return async token=>{if(typeof token!=='string'||token.length>8192||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(token))throw Error('Authentication required');const [a,b,c]=token.split('.'),h=JSON.parse(Buffer.from(a,'base64url')),p=JSON.parse(Buffer.from(b,'base64url'));if(h.alg!=='RS256'||!h.kid||h.jku||h.jwk||h.x5u||h.crit)throw Error('Untrusted key instruction');const k=(await load()).find(k=>k.kid===h.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));if(!k)throw Error('Unknown key');const key=createPublicKey({key:k,format:'jwk'});if(key.asymmetricKeyDetails.modulusLength<2048||!verify('RSA-SHA256',Buffer.from(a+'.'+b),key,Buffer.from(c,'base64url')))throw Error('Invalid signature');const now=Math.floor(clock()/1000);if(p.iss!==config.issuer||!(Array.isArray(p.aud)?p.aud:[p.aud]).includes(config.audience)||!Number.isInteger(p.exp)||p.exp<=now||!Number.isInteger(p.iat)||p.iat>now+30||p.iat>=p.exp||p.nbf!==undefined&&(!Number.isInteger(p.nbf)||p.nbf>now)||typeof p.sub!=='string'||!p.sub||typeof p.email!=='string'||!config.emails.includes(p.email.toLowerCase()))throw Error('Owner identity denied');return p.email.toLowerCase();};
}
/** A reader request carries exactly one x-edgelab-reader-token equal to the private token, is a GET to a reader path,
 * and counts against the daily cap. Anything else carrying the header is denied. */
export function readerAccess(readerToken,method,target,rawHeaders){const values=rawHeaders.filter((_,i)=>i%2===0&&rawHeaders[i].toLowerCase()==='x-edgelab-reader-token').length;if(!values)return'none';const value=rawHeaders[rawHeaders.findIndex((h,i)=>i%2===0&&h.toLowerCase()==='x-edgelab-reader-token')+1];if(values!==1||typeof readerToken!=='string'||!/^[0-9a-f]{64}$/.test(readerToken)||typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value)||!timingSafeEqual(Buffer.from(value,'hex'),Buffer.from(readerToken,'hex')))return'denied';return method==='GET'&&readerPaths.has(String(target).split('?')[0])?'reader':'denied';}
export function createGateway(config,{authenticate=accessVerifier(config),fetcher=fetch,origin='http://127.0.0.1:3000',clock=()=>Date.now(),authenticationHeader='cf-access-jwt-assertion',compress=false,remoteRefresh=false,readerToken=null,readerDailyCap=READER_DAILY_CAP}={}){
 // Dependency overrides are only for isolated tests; CLI pins the real origin.
 let dynamic=0,assets=0,tokens=30,last=clock(),readerDay='',readerCount=0;
 const server=createServer({maxHeaderSize:16384},async(req,res)=>{
  const deny=(code,text)=>{res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(text);};
  const now=clock();tokens=Math.min(30,tokens+(now-last)*3/1000);last=now;if(tokens<1)return deny(429,'Too many requests; retry shortly.');tokens--;
  if(req.headers.host!==config.hostname||req.headers.origin&&req.headers.origin!==`https://${config.hostname}`||!permitted(req.method,req.url,req.headers))return deny(403,'Remote route or method denied.');
  const reader=readerAccess(readerToken,req.method,req.url,req.rawHeaders);if(reader==='denied')return deny(401,'Reader access denied.');
  const assertions=req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()===authenticationHeader);if(assertions.length!==1)return deny(401,'Owner authentication required.');
  try{await authenticate(req.headers[authenticationHeader]);}catch{return deny(401,'Owner authentication required.');}
  if(reader==='reader'){const day=new Date(now).toISOString().slice(0,10);if(day!==readerDay){readerDay=day;readerCount=0;}if(readerCount>=readerDailyCap)return deny(429,'Reader daily request cap reached.');readerCount++;}
  const asset=req.url.startsWith('/_next/static/');if(asset?assets>=4:dynamic>=1)return deny(503,'Dashboard busy; retry shortly.');if(asset)assets++;else dynamic++;
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),15000);res.on('close',()=>abort.abort());
  try{
   const headers={...(remoteRefresh?{'x-edgelab-remote-dashboard':'1'}:{}),accept:req.headers.accept??'*/*','accept-encoding':'identity'};
   for(const name of ['rsc','next-router-state-tree','next-router-prefetch','next-router-segment-prefetch','next-url'])if(typeof req.headers[name]==='string')headers[name]=req.headers[name];
   const upstream=await fetcher(origin+req.url,{method:req.method,headers,redirect:'manual',signal:abort.signal});
   if(upstream.status>=300&&upstream.status<400){const u=new URL(upstream.headers.get('location')??'',origin);if(u.origin!==origin)throw Error('Untrusted redirect');res.writeHead(upstream.status,{Location:`https://${config.hostname}${u.pathname}${u.search}${u.hash}`,'Cache-Control':'private, no-store'});res.end();return;}
   let body=await bounded(upstream,12*1024*1024);const type=upstream.headers.get('content-type')??'';
   if(/text|json|javascript|xml|csv/.test(type)&&/(?:\/Users\/|\/Volumes\/|file:\/\/|BEGIN (?:RSA )?PRIVATE KEY|ODDS_API_KEY|TELEGRAM_BOT_TOKEN|api_key=)/i.test(body.toString().replaceAll('\\/','/')))throw Error('Private response material');
   const output={'Content-Type':type,'Cache-Control':'private, no-store, max-age=0','Pragma':'no-cache','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'none'; base-uri 'self'; form-action 'self'",'Vary':'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Url'};
   const disposition=upstream.headers.get('content-disposition');if(disposition)output['Content-Disposition']=disposition;
   if(compress&&body.length>=1024&&/text|json|javascript|xml|svg/.test(type)&&String(req.headers['accept-encoding']??'').split(',').some(v=>/^gzip(?:\s*;\s*q=(?:0?\.[0-9]+|1(?:\.0+)?))?$/i.test(v.trim())&&!/q=0(?:\.0+)?$/.test(v.trim()))){body=await gzip(body);output['Content-Encoding']='gzip';output.Vary+=', Accept-Encoding';}
   res.writeHead(upstream.status,output);res.end(req.method==='HEAD'?undefined:body);
  }catch{if(!res.headersSent)deny(503,'Live dashboard unavailable. No cached copy is being presented.');else res.destroy();}finally{clearTimeout(timer);if(asset)assets--;else dynamic--;}
 });server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=3000;server.maxConnections=16;server.on('upgrade',(_,socket)=>socket.destroy());server.on('connect',(_,socket)=>socket.destroy());return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const path=process.argv[2];if(!path)throw Error('Private owner-config file required');const st=statSync(path);if(st.uid!==process.getuid()||st.mode&0o077)throw Error('Owner-only config permissions required');const config=configuration(JSON.parse(readFileSync(path,'utf8'))),server=createGateway(config);server.listen(3400,'127.0.0.1',()=>process.stdout.write('Authenticated read-only gateway listening on loopback3400\n'));for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{server.close();setTimeout(()=>server.closeAllConnections(),1000).unref();});}
