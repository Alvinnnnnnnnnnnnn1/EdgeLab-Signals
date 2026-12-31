// Fresh review of the reviewed terms bundle (terms-review/1). Reads public rule pages; writes only the --out file (0600).
//   node --import tsx scripts/terms-review.ts --from <old bundle> --owner <owner instruction json> --out <new bundle>
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { hash } from '../src/core/domain';
import { reviewBundle } from '../src/v16/terms-review';
const a = process.argv.slice(2), arg = (k: string) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
const from = arg('from'), owner = arg('owner'), out = arg('out');
if (!from || !owner || !out) throw Error('usage: --from <bundle> --owner <owner json> --out <new bundle>');
if (existsSync(out)) throw Error('OUT_EXISTS');
const r = await reviewBundle(JSON.parse(readFileSync(from, 'utf8')), { instructionHash: hash(JSON.parse(readFileSync(owner, 'utf8'))) });
for (const x of r.report) console.log([x.status.padEnd(18), x.provider.padEnd(46), x.detail, x.expiresAt ? 'expires ' + x.expiresAt : ''].join(' '));
if (!r.ok) { console.log('BLOCKED: nothing written'); process.exitCode = 1; }
else { writeFileSync(out, JSON.stringify(r.bundle), { mode: 0o600 }); console.log(JSON.stringify({ written: out, reviewedAt: r.at, bundleHash: r.bundleHash, sources: r.bundle.sources.length, terms: r.bundle.terms.length })); }
