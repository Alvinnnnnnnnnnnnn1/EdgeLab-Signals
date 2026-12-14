import test from 'node:test';import assert from 'node:assert/strict';
import {activateCompactStorage,storageMetrics} from '../src/storage/database.mjs';
import {fixture} from './support/suggestions-fixture';
import {generateExperimentalForecasts,experimentalForecasts} from '../src/suggestions/forecasts';
import {probabilities} from '../src/core/models';
import {hash} from '../src/core/domain';
import {installFence} from '../src/research/reliability/store';
import {Store} from '../src/core/store';
import {evaluateOpportunities} from '../src/opportunities/engine';
import {DatabaseSync} from '../src/storage/database.mjs';

test('actual forecast pipeline under a real SQLite ownership fence keeps model probabilities identical',()=>{
 const d=fixture(),compact=new Store(':memory:');try{
  for(const table of ['meta','receipts','source_receipts','logs','research_models'])for(const row of d.store.db.prepare('SELECT *FROM '+table).all()){
   const cols=Object.keys(row);compact.db.prepare('INSERT INTO '+table+'('+cols.join(',')+')VALUES('+cols.map(()=>'?').join(',')+')').run(...Object.values(row));
  }
  const before=d.fs;activateCompactStorage(compact.db,()=>{});
  const token=compact.acquire('TEST-ONLY-storage',d.at,3600)!;
  const fence=installFence(compact,[{name:'TEST-ONLY-storage',token}],d.clock);
  const result=generateExperimentalForecasts(compact,d.event.id,d.at,d.clock);assert.ok(result.inserted>0);
  const after=experimentalForecasts(compact);assert.deepEqual(after,before);
  for(const f of after){const old=before.find(x=>x.prop===f.prop)!;assert.equal(hash(f.inputs),f.inputHash);for(const line of[.5,1.5,5.5,20.5])for(const side of['over','under']as const)assert.deepEqual(probabilities(f.distribution,line,side),probabilities(old.distribution,line,side));}
  assert.deepEqual(evaluateOpportunities(compact,d.config,d.quotes,d.terms,d.at,after),evaluateOpportunities(d.store,d.config,d.quotes,d.terms,d.at,before));
  assert.ok(Number(storageMetrics(fence.raw).days[0].records)>0);assert.ok(compact.leaseValid('TEST-ONLY-storage',token,d.clock()));fence.restore();
 }finally{compact.close();d.close();}
});
