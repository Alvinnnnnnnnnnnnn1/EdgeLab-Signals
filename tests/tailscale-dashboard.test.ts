import test from 'node:test'; import assert from 'node:assert/strict'; import { request } from 'node:http'; import { once } from 'node:events';
import { tailscaleConfiguration, loginVerifier, tailscaleGateway, TAILSCALE_GATEWAY_PORT } from '../scripts/tailscale-dashboard.mjs';
// TEST-ONLY hostnames and logins; the upstream dashboard is a mock.
const config = tailscaleConfiguration({ version: 'tailscale-gateway/1', hostname: 'test-mac.tail0000.ts.net', ownerLogin: 'test-owner@example.test' });

test('configuration: a ts.net hostname and a lower-case owner login, nothing else', () => {
  assert.equal(TAILSCALE_GATEWAY_PORT, 3401);
  for (const bad of [{ hostname: 'test-mac.example.test' }, { hostname: 'test-mac.tail0000.ts.net.attacker.test' }, { ownerLogin: 'Test-Owner@example.test' }, { ownerLogin: '' }, { ownerLogin: 'test-owner' }, { ownerLogin: 'a@b@github' }, { ownerLogin: 'test owner@github' }, { version: 'x' }, { extra: 1 }])
    assert.throws(() => tailscaleConfiguration({ version: 'tailscale-gateway/1', hostname: 'test-mac.tail0000.ts.net', ownerLogin: 'test-owner@example.test', ...bad }));
});

test('a GitHub-style Tailscale login (name@github) is accepted', () => {
  assert.equal(tailscaleConfiguration({ version: 'tailscale-gateway/1', hostname: 'test-mac.tail0000.ts.net', ownerLogin: 'test-owner@github' }).ownerLogin, 'test-owner@github');
});

test('only the owner login passes', async () => {
  const v = loginVerifier(config);
  await v('test-owner@example.test'); await v('Test-Owner@Example.test');
  for (const bad of ['other@example.test', '', undefined, ['test-owner@example.test']]) await assert.rejects(v(bad as never));
});

async function fixture(t: any, fetcher: any) {
  const s = tailscaleGateway(config, { fetcher }); s.listen(0, '127.0.0.1'); await once(s, 'listening');
  t.after(() => { s.closeAllConnections(); s.close(); });
  const port = (s.address() as any).port;
  return (path: string, headers: any = {}, method = 'GET') => new Promise<{ status: number; headers: any; body: string }>((res, rej) => {
    const q = request({ host: '127.0.0.1', port, path, method, headers: { host: config.hostname, ...headers } }, r => { const c: Buffer[] = []; r.on('data', x => c.push(x)); r.on('end', () => res({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(c).toString() })); });
    q.on('error', rej); q.end();
  });
}

test('gateway: the owner reads pages; missing, wrong or duplicate identities, other hosts, writes and unrouted pages are refused', async t => {
  const seen: any[] = [];
  const get = await fixture(t, async (url: string, init: any) => { seen.push([url, init.headers]); return new Response('TEST-ONLY page', { headers: { 'content-type': 'text/html' } }); });
  const me = { 'tailscale-user-login': 'test-owner@example.test' };
  const ok = await get('/live', me); assert.equal(ok.status, 200); assert.equal(ok.body, 'TEST-ONLY page'); assert.match(String(ok.headers['cache-control']), /no-store/);
  assert.equal((await get('/live')).status, 401, 'no identity');
  assert.equal((await get('/live', { 'tailscale-user-login': 'other@example.test' })).status, 401, 'another tailnet user');
  assert.equal((await get('/live', { 'tailscale-user-login': ['test-owner@example.test', 'test-owner@example.test'] })).status, 401, 'duplicate identity');
  assert.equal((await get('/live', { ...me, 'x-edgelab-gateway-token': 'ab'.repeat(32) })).status, 200, 'an ngrok credential adds nothing');
  assert.equal((await get('/live', { ...me, host: 'evil.example.test' })).status, 403, 'other host');
  assert.equal((await get('/live', me, 'POST')).status, 403, 'writes');
  assert.equal((await get('/api/reader/summary', { ...me, 'x-edgelab-reader-token': 'cd'.repeat(32) })).status, 401, 'no reader route on the tailnet');
  assert.deepEqual(seen.map(s => s[0]), ['http://127.0.0.1:3000/live', 'http://127.0.0.1:3000/live']);
  for (const [, h] of seen) { assert.equal(h['x-edgelab-remote-dashboard'], undefined, '30-second refresh, no remote throttle'); assert.equal(h['tailscale-user-login'], undefined, 'identity not forwarded'); }
});
