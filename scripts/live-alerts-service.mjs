// launchd entry for the live-alerts service: redacts credentials from its own output, then runs src/delivery/live-service.ts.
import { mkdirSync, existsSync, statSync, renameSync, appendFileSync } from 'node:fs';
mkdirSync('.local/logs', { recursive: true, mode: 0o700 });
const secrets = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ODDS_API_KEY', 'BALLDONTLIE_API_KEY'].map(k => process.env[k]).filter(Boolean);
function output(stream, chunk) {
  const path = '.local/logs/live-alerts.jsonl'; if (existsSync(path) && statSync(path).size > 1_000_000) renameSync(path, `${path}.1`);
  let text = String(chunk); for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
  appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), stream, text: text.slice(0, 4000) }) + '\n', { mode: 0o600 });
}
for (const stream of ['stdout', 'stderr']) process[stream].write = (chunk, encoding, callback) => { output(stream, chunk); const done = typeof encoding === 'function' ? encoding : callback; done?.(); return true; };
const { runLiveService } = await import('../src/delivery/live-service.ts');
await runLiveService();
