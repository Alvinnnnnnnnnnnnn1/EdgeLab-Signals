import{Worker}from'node:worker_threads';import type{Store}from'../core/store';import type{Config}from'../core/config';import{nowISO}from'../core/domain';
/** Same process/PID and same lease TTL. Only computation moves off this event
 * loop. The execution thread acquires/releases normally; this coordinator may
 * renew only its genuine unexpired token. No lease replacement or resurrection. */
export async function marketController(store:Store,readConfig:()=>Config,policyPath:string,signal:AbortSignal){
 if(signal.aborted)return;readConfig();const database=String(store.db.prepare('PRAGMA database_list').all().find(r=>r.name==='main')?.file??'');if(!database)throw Error('MARKET_THREAD_FILE_DATABASE_REQUIRED');
 const thread=new Worker(new URL('./market-thread.mjs',import.meta.url),{workerData:{database,policyPath,configPath:process.env.EDGELAB_CONFIG??'config/local.json'},execArgv:[]});return coordinateMarketThread(store,thread,signal);
}
/** Coordinate only this process's execution thread; conditional renewal never acquires ownership. */
export async function coordinateMarketThread(store:Store,thread:Worker,signal:AbortSignal){let token:string|null=null,failure:Error|null=null;const subleases=new Map<string,{token:string;ttl:number}>();
 const stop=()=>thread.postMessage({type:'stop'});signal.addEventListener('abort',stop,{once:true});
 const timer=setInterval(()=>{if(!token||failure||signal.aborted)return;try{const at=nowISO();if(!store.renew('recurring-market-worker',token,at,150))throw Error('Recurring worker lease expired');for(const[name,lease]of subleases)if(!store.renew(name,lease.token,at,lease.ttl))subleases.delete(name);const h=store.get<any>('recurring:worker');store.set('recurring:worker',{...h,at,pid:process.pid,controller:'worker-thread',lastWorkProgressAt:store.get<any>('recurring:progress')?.at??null});}catch(e){failure=e as Error;stop();}},20000);
 try{await new Promise<void>((resolve,reject)=>{thread.on('message',m=>{if(m?.type==='owner'&&typeof m.token==='string'&&m.pid===process.pid)token=m.token;if(m?.type==='released'&&m.token===token)token=null;if(m?.type==='lease-owner'&&m.pid===process.pid&&typeof m.token==='string'&&((m.name==='experimental-cycle'&&m.ttl===150)||(m.name==='experimental-delivery'&&m.ttl===90)))subleases.set(m.name,{token:m.token,ttl:m.ttl});if(m?.type==='lease-released'&&subleases.get(m.name)?.token===m.token)subleases.delete(m.name);});thread.once('error',reject);thread.once('exit',code=>{if(failure)reject(failure);else if(code!==0)reject(Error('MARKET_EXECUTION_THREAD_EXITED:'+code));else resolve();});});}finally{clearInterval(timer);signal.removeEventListener('abort',stop);}
}
