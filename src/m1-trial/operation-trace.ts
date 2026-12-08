/** Diagnostic clocks only; never renew ownership or alter a forecasting clock. */
export function trialOperationTrace(emit:(value:Record<string,unknown>)=>void,elapsed=()=>performance.now(),slowMs=30000){
 let phase='START',started=elapsed(),lastCompleted:string|null=null,lastDuration=0,lastRenewed:number|null=null,progress:unknown=null;
 const report=(value:Record<string,unknown>)=>{try{emit(value);}catch{/* Diagnostics cannot alter ownership or forecast execution. */}};
 const snapshot=()=>({phase,operationAgeMs:elapsed()-started,lastCompletedPhase:lastCompleted,lastCompletedDurationMs:lastDuration,ownerAgeMs:lastRenewed===null?null:elapsed()-lastRenewed,lastActualProgress:progress});
 return{snapshot,renewed(){lastRenewed=elapsed();},progress(value:unknown){progress=value;},failure(reason:string){report({type:'M1_OPERATION_FAILURE',reason,...snapshot()});},run<T>(name:string,work:()=>T):T{phase=name;started=elapsed();try{const value=work();lastDuration=elapsed()-started;lastCompleted=name;if(lastDuration>=slowMs)report({type:'M1_SLOW_OPERATION',...snapshot()});return value;}catch(e){report({type:'M1_OPERATION_THROW',reason:e instanceof Error?e.message:'UNKNOWN',...snapshot()});throw e;}}};
}
