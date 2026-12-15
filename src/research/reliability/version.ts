import{Worker}from'node:worker_threads';
/** Exact metadata fingerprint off the source owner's event loop. Timeout never
 * publishes a fabricated version; acquisition and renewal keep priority. */
export function sourceVersion(database:string,signal:AbortSignal,timeoutMs=15000):Promise<string|null>{
 if(signal.aborted)return Promise.resolve(null);
 return new Promise(resolve=>{let done=false;const worker=new Worker(new URL('./version-thread.mjs',import.meta.url),{workerData:{database},execArgv:[]});const finish=(value:string|null)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);void worker.terminate();resolve(value);},cancel=()=>finish(null),timer=setTimeout(cancel,timeoutMs);signal.addEventListener('abort',cancel,{once:true});worker.once('message',value=>finish(typeof value==='string'?value:null));worker.once('error',cancel);worker.once('exit',()=>finish(null));if(signal.aborted)cancel();});
}
