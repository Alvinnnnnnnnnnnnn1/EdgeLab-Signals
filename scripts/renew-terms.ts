// Settlement-terms renewal (terms-renewal/2, src/v16/terms-renewal.ts).
//   node --import tsx scripts/renew-terms.ts <signals.sqlite> [--within-days N] [--section-review] [--apply]
// --section-review (owner-approved): also renew a source whose page changed elsewhere when its NBA settlement section is unchanged.
// One public GET per distinct source endpoint whose retained copy is within N days (default 7) of its 30-day limit, or
// already past it. Dry run by default: prints each decision. --apply writes new receipts and swaps the sources in one
// transaction. Unchanged settlement content only; anything else is reported and left for owner review.
// The daily job (scripts/terms-renewal-job.mjs) runs the exact renewal only, applied.
import { Store } from '../src/core/store';
import { renewDue } from '../src/v16/terms-renewal';

const args = process.argv.slice(2), path = args[0], apply = args.includes('--apply'), sectionReview = args.includes('--section-review');
const withinDays = Number(args[args.indexOf('--within-days') + 1] ?? 7) || 7;
if (!path) throw Error('usage: renew-terms.ts <signals.sqlite> [--within-days N] [--section-review] [--apply]');
const store = new Store(path, !apply);
try {
  const r = await renewDue(store, { withinDays, apply, sectionReview });
  for (const f of r.failures) console.log('FETCH_FAILED', f.reason, f.endpoint);
  for (const d of r.decisions) console.log(d.status.padEnd(22), d.old.provider.padEnd(34), d.old.retrievedAt, '->', d.next?.retrievedAt ?? '-', d.old.endpoint);
  console.log(apply ? 'APPLIED ' + JSON.stringify(r.applied) : 'DRY_RUN: nothing written; rerun with --apply');
} finally { store.close(); }
