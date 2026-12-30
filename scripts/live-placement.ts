// Record what the owner placed for a sent live alert (edgelab-live-placements/1), beside the alert.
// A sent alert is assumed placed as alerted; record only a different bet, or one not placed:
//   node --import tsx scripts/live-placement.ts --alert <id or prefix> --side under --line 9.5 --odds 1.68 --stake 80 --bookmaker dabble_au [--note "..."] [--db .local/live/live-alerts.sqlite]
//   node --import tsx scripts/live-placement.ts --alert <id or prefix> --not-placed [--note "..."]
import { Store } from '../src/core/store';
import { LIVE_ALERTS } from '../src/delivery/live-alerts';
import { recordPlacement, recordNotPlaced } from '../src/delivery/live-placements';
const a = process.argv.slice(2), arg = (k: string) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
const s = new Store(arg('db') ?? process.env.EDGELAB_LIVE_DB ?? LIVE_ALERTS.databasePath);
try { console.log(JSON.stringify(a.includes('--not-placed') ? recordNotPlaced(s, { alert: arg('alert') ?? '', note: arg('note') }, new Date().toISOString()) : recordPlacement(s, { alert: arg('alert') ?? '', side: arg('side') as 'over' | 'under', line: Number(arg('line')), odds: Number(arg('odds')), stakeAUD: Number(arg('stake')), bookmaker: arg('bookmaker') ?? '', note: arg('note') }, new Date().toISOString()))); }
finally { s.close(); }
