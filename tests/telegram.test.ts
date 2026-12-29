import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/core/store';
import { configSchema } from '../src/core/config';
import { Telegram, dispatchTelegramStatus, enqueueOperationalWarning } from '../src/core/telegram';
import { melbourneInstant } from '../src/research/schedule';

// TEST-ONLY: every HTTP call is answered by a local stub; nothing reaches Telegram.
function setup(opts: { send?: (n: number) => Promise<Response>; at?: string; config?: Record<string, unknown> } = {}) {
  const store = new Store(':memory:'), config = configSchema.parse({ networkEnabled: true, liveSuggestionsEnabled: true, operatingMode: 'shadow', telegram: { allowlist: ['123'], statusEnabled: true }, ...opts.config });
  const old = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID, pause: process.env.EDGELAB_LIVE_PAUSE, live: process.env.EDGELAB_LIVE_ALERTS };
  process.env.EDGELAB_LIVE_ALERTS = 'on';
  process.env.TELEGRAM_BOT_TOKEN = 'TEST_ONLY_TOKEN'; process.env.TELEGRAM_CHAT_ID = '123';
  let at = opts.at ?? '2026-11-21T01:00:00.000Z', sends = 0; const bodies: any[] = [];
  const transport = new Telegram(config, store, async (input, init) => {
    const method = new URL(String(input)).pathname.split('/').at(-1);
    if (method === 'getMe') return Response.json({ ok: true, result: { id: 7, is_bot: true } });
    if (method === 'getChat') return Response.json({ ok: true, result: { id: 123, type: 'private' } });
    sends++; bodies.push(JSON.parse(String(init?.body)));
    return opts.send ? opts.send(sends) : Response.json({ ok: true, result: { message_id: 88, chat: { id: 123, type: 'private' } } });
  }, () => at);
  return { store, config, transport, bodies, clock: () => at, set: (x: string) => { at = x; }, sends: () => sends,
    close: () => { store.close(); for (const [k, v] of [['TELEGRAM_BOT_TOKEN', old.token], ['TELEGRAM_CHAT_ID', old.chat], ['EDGELAB_LIVE_PAUSE', old.pause], ['EDGELAB_LIVE_ALERTS', old.live]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

test('verification checks the exact allowlisted private chat; another chat fails and nothing is sent', async () => {
  const d = setup(); try {
    await d.transport.verify(); assert.equal(d.transport.verified(), true); assert.equal(d.sends(), 0);
    process.env.TELEGRAM_CHAT_ID = '456'; await assert.rejects(d.transport.verify(), /not_allowlisted/); assert.equal(d.transport.verified(), false);
  } finally { d.close(); }
});

test('bet alerts are HTML and protected; operational warnings are plain text; both go only to the verified chat', async () => {
  const d = setup(); try {
    await d.transport.verify(); await d.transport.sendSuggestions('🏀 <b>BET</b> · TEST ONLY'); await d.transport.sendResearch('TEST ONLY warning');
    assert.deepEqual(d.bodies.map(b => [b.chat_id, b.parse_mode ?? null, b.protect_content]), [['123', 'HTML', true], ['123', null, true]]);
  } finally { d.close(); }
});

test('operational warnings: one send per identity, records immutable, unknown outcomes never resent, no credentials kept', async () => {
  const d = setup({ send: async () => { throw new Error('https://api.telegram.org/botTEST_ONLY_TOKEN/sendMessage private chat 123'); } }); try {
    await d.transport.verify();
    const id = enqueueOperationalWarning(d.store, 'TEST-ONLY-job', 'TEST ONLY warning', d.clock());
    assert.equal(enqueueOperationalWarning(d.store, 'TEST-ONLY-job', 'TEST ONLY warning', d.clock()), id);
    await dispatchTelegramStatus(d.store, d.config, d.transport, { clock: d.clock });
    await dispatchTelegramStatus(d.store, d.config, d.transport, { clock: d.clock });
    assert.equal(d.sends(), 1); assert.equal(d.store.db.prepare('SELECT state FROM telegram_outbox WHERE id=?').get(id)!.state, 'uncertain');
    const row = JSON.stringify(d.store.db.prepare('SELECT * FROM telegram_outbox').get()); assert.ok(!row.includes('TEST_ONLY_TOKEN')); assert.ok(!row.includes('private chat 123'));
    assert.throws(() => d.store.db.prepare('UPDATE telegram_outbox SET body=?').run('{}'), /immutable/);
  } finally { d.close(); }
});

test('Telegram 429 is a bounded retry, not a failure', async () => {
  const d = setup({ send: async n => n === 1 ? Response.json({ ok: false, error_code: 429, parameters: { retry_after: 2 } }, { status: 429 }) : Response.json({ ok: true, result: { message_id: 89, chat: { id: 123, type: 'private' } } }) }); try {
    await d.transport.verify(); const id = enqueueOperationalWarning(d.store, 'TEST-ONLY-429', 'TEST ONLY', d.clock());
    await dispatchTelegramStatus(d.store, d.config, d.transport, { clock: d.clock });
    assert.equal(d.store.db.prepare('SELECT state FROM telegram_outbox WHERE id=?').get(id)!.state, 'retryable_failed');
    d.set(new Date(Date.parse(d.clock()) + 3000).toISOString()); await dispatchTelegramStatus(d.store, d.config, d.transport, { clock: d.clock });
    assert.equal(d.store.db.prepare('SELECT state FROM telegram_outbox WHERE id=?').get(id)!.state, 'accepted'); assert.equal(d.sends(), 2);
  } finally { d.close(); }
});

test('Melbourne quiet hours stop sends at the final HTTP boundary (23:00–07:00; live bet alerts 00:00–07:00), across daylight-saving changes', async () => {
  for (const date of ['2026-12-09', '2026-10-04', '2027-04-04']) for (const [time, quiet, liveQuiet] of [['22:59', false, false], ['23:00', true, false], ['23:59', true, false], ['00:00', true, true], ['06:59', true, true], ['07:00', false, false]] as const) {
    const d = setup({ at: melbourneInstant(date, time) }); try {
      await d.transport.verify();
      for (const send of [() => d.transport.sendSuggestions('TEST ONLY'), () => d.transport.sendResearch('TEST ONLY')]) {
        if (quiet) await assert.rejects(send(), /telegram_quiet_hours/); else await send();
      }
      if (liveQuiet) await assert.rejects(d.transport.sendAlert('TEST ONLY'), /telegram_quiet_hours/); else await d.transport.sendAlert('TEST ONLY');
      assert.equal(d.sends(), (quiet ? 0 : 2) + (liveQuiet ? 0 : 1), `${date} ${time}`);
    } finally { d.close(); }
  }
});

test('the M2 live pause stops M2 sends but not the approved live alerts; the live-alerts switch stops live alerts before any HTTP send', async () => {
  const paused = setup(); try { await paused.transport.verify(); process.env.EDGELAB_LIVE_PAUSE = '1'; await assert.rejects(paused.transport.sendSuggestions('TEST ONLY'), /live_issuance_paused/); await paused.transport.sendAlert('TEST ONLY'); assert.equal(paused.sends(), 1); } finally { paused.close(); }
  const off = setup(); try { await off.transport.verify(); delete process.env.EDGELAB_LIVE_ALERTS; await assert.rejects(off.transport.sendAlert('TEST ONLY'), /live_alerts_disabled/); process.env.EDGELAB_LIVE_ALERTS = 'yes'; await assert.rejects(off.transport.sendAlert('TEST ONLY'), /live_alerts_disabled/, 'only the exact value on'); assert.equal(off.sends(), 0); } finally { off.close(); }
});
