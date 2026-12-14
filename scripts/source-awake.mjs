import{spawn as nativeSpawn}from'node:child_process';
/** Process-bound, AC-only availability. No power-setting writes or service.
 * Battery, lid-close and explicit system sleep retain their normal semantics.
 */
export function sourceAwakeCommand(platform,pid){
 if(platform!=='darwin')return null;
 if(!Number.isSafeInteger(pid)||pid<=0)throw Error('SOURCE_AWAKE_REAL_PID_REQUIRED');
 return{file:'/usr/bin/caffeinate',args:['-s','-w',String(pid)]};
}
export function bindSourceAwake({platform=process.platform,pid=process.pid,spawn=nativeSpawn,onWarning=(_value)=>{}}={}){
 const command=sourceAwakeCommand(platform,pid);if(!command)return null;
 const child=spawn(command.file,command.args,{stdio:'ignore'});child.unref();
 let reported=false;const warning=()=>{if(!reported){reported=true;onWarning({state:'SOURCE_AC_AWAKE_ASSERTION_UNAVAILABLE'});}};
 child.once('error',warning);child.once('exit',code=>{if(code!==0)warning();});
 // -w exits with this real process, and unref prevents a shutdown deadlock.
 return child;
}
