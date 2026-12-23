'use client';
import { useEffect } from 'react';
import { AUTO_RELOAD, allowReload } from './reload-policy';
/** Root error page. A failure here is almost always a refresh that could not reach the dashboard (busy gateway, expired
 * sign-in, the Mac waking). Reload by itself a few seconds later, at most 3 times in 10 minutes, so it never loops. */
export default function GlobalError({reset}:{error:Error&{digest?:string};reset:()=>void}){
 useEffect(()=>{
  let history:number[]=[];try{history=JSON.parse(sessionStorage.getItem('edgelab-auto-reload')??'[]');}catch{history=[];}
  const now=Date.now(),r=allowReload(Array.isArray(history)?history:[],now);if(!r.allowed)return;
  const id=setTimeout(()=>{try{sessionStorage.setItem('edgelab-auto-reload',JSON.stringify([...r.history,Date.now()]));}catch{}location.reload();},AUTO_RELOAD.delayMs);
  return()=>clearTimeout(id);
 },[]);
 return<html lang="en-AU"><body style={{background:'#0a0a0a',color:'#ededed',fontFamily:'system-ui, sans-serif',display:'grid',placeItems:'center',minHeight:'100vh',margin:0}}><main style={{maxWidth:460,padding:24}}><h1 style={{fontSize:24}}>Dashboard briefly unavailable</h1><p>The last update could not reach the dashboard. Retrying in a few seconds.</p><p><button type="button" onClick={()=>location.reload()}>Reload now</button> <button type="button" onClick={reset}>Try again</button></p></main></body></html>;
}
