// Settlement-terms renewal (terms-renewal/1, src/v16/terms-renewal.ts).
//   node --import tsx scripts/renew-terms.ts <signals.sqlite> [--within-days N] [--section-review] [--apply]
// --section-review (owner-approved): also renew a source whose page changed elsewhere when its NBA settlement section is unchanged.
// One public GET per distinct source endpoint whose retained copy is within N days (default 7) of its 30-day limit, or
// already past it. Dry run by default: prints each decision. --apply writes new receipts and swaps the sources in one
// transaction. Unchanged settlement content only; anything else is reported and left for owner review.
import { Store } from '../src/core/store';
import { ms } from '../src/core/domain';
import { planRenewal, applyRenewal, termSources, TERMS_RENEWAL_POLICY, type Fetched } from '../src/v16/terms-renewal';

const args = process.argv.slice(2), path = args[0], apply = args.includes('--apply'), sectionReview = args.includes('--section-review');
const within = Number(args[args.indexOf('--within-days') + 1] ?? 7) || 7;
if (!path) throw Error('usage: renew-terms.ts <signals.sqlite> [--within-days N] [--apply]');
const now = new Date().toISOString(), limit = TERMS_RENEWAL_POLICY.maxAgeDays * 86400000;
const store = new Store(path, !apply);
try {
  const due = termSources(store).filter(r => ms(now) - ms(r.retrievedAt) > limit - within * 86400000 && /^https:\/\//.test(r.endpoint));
  const fetched: Fetched[] = [], seen = new Set<string>();
  for (const r of due) {
    const key = r.provider + '|' + r.endpoint; if (seen.has(key)) continue; seen.add(key);
    try {
      const res = await fetch(r.endpoint, { headers: { accept: 'application/json, text/html;q=0.9, application/pdf;q=0.8', 'user-agent': 'edgelab-terms-renewal/1' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
      const bytes = new Uint8Array(await res.arrayBuffer()), body = new TextDecoder().decode(bytes);
      if (res.ok) fetched.push({ provider: r.provider, endpoint: r.endpoint, body, bytes, retrievedAt: new Date().toISOString() }); else console.log('FETCH_STATUS', res.status, r.endpoint);
    } catch (e) { console.log('FETCH_FAILED', r.endpoint, (e as Error).message); }
  }
  const at = new Date().toISOString(), decisions = planRenewal(store, fetched, at, { sectionReview }).filter(d => due.some(r => r.hash === d.old.hash));
  for (const d of decisions) console.log(d.status.padEnd(22), d.old.provider.padEnd(34), d.old.retrievedAt, '->', d.next?.retrievedAt ?? '-', d.old.endpoint);
  if (apply) console.log('APPLIED', JSON.stringify(applyRenewal(store, decisions, at)));
  else console.log('DRY_RUN: nothing written; rerun with --apply');
} finally { store.close(); }
