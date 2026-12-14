import test from 'node:test';import assert from 'node:assert/strict';
import {Store} from '../src/core/store';import {configSchema} from '../src/core/config';
import {reliableWorker} from '../src/research/reliability/worker';
test('unavailable required storage policy prevents new source/analytics work while leases renew and shutdown drains',async()=>{
 const old=process.env.EDGELAB_STORAGE_POLICY;process.env.EDGELAB_STORAGE_POLICY='/definitely-missing-TEST_ONLY-storage-policy.json';
 const s=new Store(':memory:'),stop=new AbortController();let calls=0,renewals=0;
 const renew=s.renew.bind(s);s.renew=(...args)=>{renewals++;return renew(...args);};
 const timer=setTimeout(()=>stop.abort(),120);
 try{
  await reliableWorker(s,()=>configSchema.parse({database:':memory:',networkEnabled:false,operatingMode:'shadow'}),stop.signal,{heartbeatMs:10,tickMs:10,spawn:()=>{calls++;throw Error('TEST_ONLY_UNEXPECTED_SOURCE');},metadataVersion:()=>{calls++;throw Error('TEST_ONLY_UNEXPECTED_METADATA');}});
  assert.equal(calls,0);assert.ok(renewals>2);assert.deepEqual(s.get<{reasons:string[]}>('reliable:storage-hold')!.reasons,['STORAGE_POLICY_OR_OBSERVATION_UNAVAILABLE']);
  assert.equal(s.db.prepare("SELECT name FROM leases WHERE name='live-worker'").get(),undefined);
 }finally{clearTimeout(timer);if(old===undefined)delete process.env.EDGELAB_STORAGE_POLICY;else process.env.EDGELAB_STORAGE_POLICY=old;s.close();}
});
