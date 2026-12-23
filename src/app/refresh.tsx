'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
export const refreshInterval=(remote:boolean)=>remote?300000:30000;
/** Remote refresh is checked first with one cheap request: a busy gateway (503) skips the cycle and retries shortly, and an
 * expired sign-in (redirect or 401/403) stops refreshing with a note, instead of the refresh failing into the error page. */
export type ProbeVerdict='refresh'|'busy'|'signed-out';
export function probeVerdict(r:{type:string;status:number}|null):ProbeVerdict{if(!r)return'busy';if(r.type==='opaqueredirect'||r.status===401||r.status===403||(r.status>=300&&r.status<400))return'signed-out';return r.status===429||r.status>=500?'busy':'refresh';}
export function Refresh({remote=false}:{remote?:boolean}){
 const router=useRouter(),[signedOut,setSignedOut]=useState(false),busy=useRef(false);
 useEffect(()=>{
  let stopped=false,retry:ReturnType<typeof setTimeout>|undefined;
  const tick=async()=>{
   if(stopped||busy.current||document.visibilityState!=='visible')return;
   if(!remote){router.refresh();return;}
   busy.current=true;
   try{
    const r=await fetch('/favicon.ico',{method:'HEAD',cache:'no-store',redirect:'manual',credentials:'same-origin'}).catch(()=>null),v=probeVerdict(r);
    if(stopped)return;
    if(v==='signed-out'){setSignedOut(true);stopped=true;return;}
    if(v==='busy'){retry=setTimeout(()=>{void tick();},20000);return;}
    router.refresh();
   }finally{busy.current=false;}
  };
  const id=setInterval(()=>{void tick();},refreshInterval(remote));
  return()=>{stopped=true;clearInterval(id);if(retry)clearTimeout(retry);};
 },[router,remote]);
 if(signedOut)return<div className="refresh-note" role="status">Sign-in expired · automatic updates stopped · <button type="button" onClick={()=>location.reload()}>Reload to sign in</button></div>;
 return remote?<div className="refresh-note" role="status">Remote view · updates every 5 minutes while visible · stored data only · <button type="button" onClick={()=>router.refresh()}>Update now</button></div>:<div className="refresh-note" role="status">Live view · refreshes every 30s while visible · stored data only</div>;
}
