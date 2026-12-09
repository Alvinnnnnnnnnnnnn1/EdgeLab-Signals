import{parentPort,workerData}from'node:worker_threads';import{tsImport}from'tsx/esm/api';
const{EfficientStore}=await tsImport('./store.ts',import.meta.url),{evaluationVersion}=await tsImport('./analytics.ts',import.meta.url);const s=new EfficientStore(workerData.database,true);try{parentPort.postMessage(evaluationVersion(s));}finally{s.close();parentPort.close();}
