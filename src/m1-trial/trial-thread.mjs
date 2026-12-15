import{parentPort,workerData}from'node:worker_threads';import{tsImport}from'tsx/esm/api';
let stopping=false;const stop=m=>{if(m?.type==='stop'){stopping=true;process.emit('SIGTERM');}};parentPort.on('message',stop);
try{const{trialService}=await tsImport('./service.ts',import.meta.url);if(!stopping)await trialService(workerData.plan,workerData.once);}finally{parentPort.off('message',stop);parentPort.close();}
