// Fresh review of the reviewed terms bundle (terms-review/1). Reads public rule pages; writes only the --out file (0600).
//   node --import tsx scripts/terms-review.ts --from <old bundle> --owner <owner instruction json> --out <new bundle> [--pypdf <python with pypdf>]
// --pypdf: a Python that has pypdf, used only to extract text from a newer Neds/Ladbrokes rules PDF (pages joined by newlines, as the original review).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { hash } from '../src/core/domain';
import { reviewBundle } from '../src/v16/terms-review';
const a = process.argv.slice(2), arg = (k: string) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
const from = arg('from'), owner = arg('owner'), out = arg('out');
if (!from || !owner || !out) throw Error('usage: --from <bundle> --owner <owner json> --out <new bundle>');
if (existsSync(out)) throw Error('OUT_EXISTS');
const py = arg('pypdf'), EXTRACT = "import sys,io,json,pypdf;r=pypdf.PdfReader(io.BytesIO(sys.stdin.buffer.read()));sys.stdout.write(json.dumps({'text':'\\n'.join([(p.extract_text() or '') for p in r.pages]),'version':pypdf.__version__}))";
const extractPdf = py ? async (bytes: Uint8Array) => { const o = JSON.parse(execFileSync(py, ['-I', '-W', 'ignore', '-c', EXTRACT], { input: Buffer.from(bytes), maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' })); return { text: String(o.text), extractor: 'pypdf ' + o.version + '; pages joined by newlines; derived text is not raw HTTP bytes' }; } : undefined;
const r = await reviewBundle(JSON.parse(readFileSync(from, 'utf8')), { instructionHash: hash(JSON.parse(readFileSync(owner, 'utf8'))), extractPdf });
for (const x of r.report) console.log([x.status.padEnd(18), x.provider.padEnd(46), x.detail, x.expiresAt ? 'expires ' + x.expiresAt : ''].join(' '));
if (!r.ok) { console.log('BLOCKED: nothing written'); process.exitCode = 1; }
else { writeFileSync(out, JSON.stringify(r.bundle), { mode: 0o600 }); console.log(JSON.stringify({ written: out, reviewedAt: r.at, bundleHash: r.bundleHash, sources: r.bundle.sources.length, terms: r.bundle.terms.length })); }
