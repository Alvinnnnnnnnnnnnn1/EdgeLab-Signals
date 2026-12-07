import {execFileSync} from 'node:child_process';
/** The controller's event loop remains responsive even while the execution
 * thread is inside SQLite. Only its registered direct diagnostic child may
 * receive the same normal SIGTERM used by the existing timeout procedure. */
export function diagnosticIdentity(pid:number){
 try{const ppid=Number(execFileSync('ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8'}).trim());return ppid===process.pid?execFileSync('ps',['-p',String(pid),'-o','lstart=,command='],{encoding:'utf8'}).trim():null;}catch{return null;}
}
export function watchDiagnostic(pid:number,timeoutMs:number,identify=diagnosticIdentity,stop=(p:number)=>process.kill(p,'SIGTERM')){
 const identity=identify(pid);if(!identity)return()=>{};
 const timer=setTimeout(()=>{if(identify(pid)===identity)try{stop(pid);}catch{/* Already exited; never signal a replacement PID. */}},timeoutMs);
 return()=>clearTimeout(timer);
}
