import test from 'node:test';import assert from 'node:assert/strict';
import {assessStorageCapacity,startupCapacityBytes,GiB} from '../src/storage/capacity';
test('no-copy capacity budgets WAL, build, code rollback, bounded writes and untouched reserve independently',()=>{
 assert.equal(startupCapacityBytes(),27.5625*GiB);
 const result=assessStorageCapacity(36.9*GiB,[.22*GiB,0,0,0]);assert.equal(result.startupCapacityAvailable,true);assert.equal(result.safe,true);
 assert.equal(assessStorageCapacity(27*GiB,[0,0,0,0]).startupCapacityAvailable,false);
});
test('operating admission fails closed for real capacity, pinned WAL, growth and ambiguous observations',()=>{
 assert.deepEqual(assessStorageCapacity(19*GiB,[0,0,0,0]).reasons,['PHYSICAL_FREE_BELOW_ADMISSION_FLOOR']);
 assert.deepEqual(assessStorageCapacity(36*GiB,[0,2.1*GiB,0,0]).reasons,['WAL_RESERVE_EXCEEDED']);
 assert.deepEqual(assessStorageCapacity(36*GiB,[0,0,0,0],8.1*GiB).reasons,['MONITORED_EXTENT_BUDGET_EXHAUSTED']);
 assert.throws(()=>assessStorageCapacity(NaN,[0]),/INVALID/);assert.throws(()=>assessStorageCapacity(36*GiB,[-1]),/INVALID/);
});
