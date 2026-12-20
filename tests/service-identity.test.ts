import test from 'node:test';
import assert from 'node:assert/strict';
import { sameServiceProcess, processStart, type ServiceSnapshot } from '../src/production/service-identity';

const release = '/TEST-ONLY/releases/unified/abc123';
const started: ServiceSnapshot = { pid: 4242, runs: 1, ppid: 1, plistHash: 'TEST-PLIST', identity: `Sun Dec 20 14:54:06 2026     /TEST-ONLY/node ${release}/node_modules/next/dist/bin/next start ${release} --hostname 127.0.0.1 --port 3000`, programArguments: ['/TEST-ONLY/node', `${release}/node_modules/next/dist/bin/next`, 'start', release, '--hostname', '127.0.0.1', '--port', '3000'] };

test('Next.js process rename keeps the same service identity', () => {
  const renamed = { ...started, identity: 'Sun Dec 20 14:54:06 2026     next-server (v16.4.6)' };
  assert.deepEqual(sameServiceProcess(started, renamed, release), { same: true, reason: null });
});

test('a restarted, replaced or re-pointed service is not the same process', () => {
  const renamed = { ...started, identity: 'Sun Dec 20 14:54:06 2026     next-server (v16.4.6)' };
  assert.equal(sameServiceProcess(started, { ...renamed, pid: 4243 }).reason, 'PID_CHANGED');
  assert.equal(sameServiceProcess(started, { ...renamed, runs: 2 }).reason, 'RUNS_CHANGED');
  assert.equal(sameServiceProcess(started, { ...renamed, plistHash: 'OTHER' }).reason, 'PLIST_CHANGED');
  assert.equal(sameServiceProcess(started, { ...renamed, identity: 'Sun Dec 20 14:54:07 2026     next-server (v16.4.6)' }).reason, 'START_TIME_CHANGED');
  assert.equal(sameServiceProcess(started, { ...renamed, identity: null }).reason, 'START_TIME_CHANGED');
  assert.equal(sameServiceProcess(started, { ...renamed, ppid: 999 }).reason, 'PARENT_CHANGED');
  assert.equal(sameServiceProcess(started, renamed, '/TEST-ONLY/releases/unified/other').reason, 'RELEASE_NOT_IN_PLIST');
  assert.equal(sameServiceProcess(started, renamed, release + '0').reason, 'RELEASE_NOT_IN_PLIST');
});

test('start time parses single-digit days and rejects malformed output', () => {
  assert.equal(processStart('Sun Dec  6 09:05:01 2026     node x'), 'Sun Dec  6 09:05:01 2026');
  assert.equal(processStart('garbage'), null);
});
