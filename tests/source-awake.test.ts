import test from'node:test';import assert from'node:assert/strict';
import{sourceAwakeCommand,bindSourceAwake}from'../scripts/source-awake.mjs';
test('source awake assertion is AC-only, tied to the real process and leaves non-Mac hosts alone',()=>{
 assert.deepEqual(sourceAwakeCommand('darwin',12345),{file:'/usr/bin/caffeinate',args:['-s','-w','12345']});assert.equal(sourceAwakeCommand('linux',12345),null);assert.throws(()=>sourceAwakeCommand('darwin',0),/REAL_PID/);
});
test('awake child is unreferenced and failures emit one operational warning without respawn',()=>{
 let spawns=0,unrefs=0;const callbacks=new Map<string,Function>(),warnings:unknown[]=[];
 const child=bindSourceAwake({platform:'darwin',pid:12345,spawn:((file:string,args:string[],options:any)=>{spawns++;assert.equal(file,'/usr/bin/caffeinate');assert.deepEqual(args,['-s','-w','12345']);assert.equal(options.stdio,'ignore');return{unref:()=>{unrefs++;},once:(name:string,fn:Function)=>callbacks.set(name,fn)};})as any,onWarning:(warning:unknown)=>warnings.push(warning)});
 assert.ok(child);assert.equal(spawns,1);assert.equal(unrefs,1);callbacks.get('error')!();assert.deepEqual(warnings,[{state:'SOURCE_AC_AWAKE_ASSERTION_UNAVAILABLE'}]);assert.equal(spawns,1);
});
