'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
export const refreshInterval=(remote:boolean)=>remote?300000:30000;
export function Refresh({remote=false}:{remote?:boolean}){const router=useRouter();useEffect(()=>{const id=setInterval(()=>{if(document.visibilityState==='visible')router.refresh();},refreshInterval(remote));return()=>clearInterval(id);},[router,remote]);return remote?<div className="refresh-note" role="status">Remote view · updates every 5 minutes while visible · stored data only · <button type="button" onClick={()=>router.refresh()}>Update now</button></div>:<div className="refresh-note" role="status">Live view · refreshes every 30s while visible · stored data only</div>;}
