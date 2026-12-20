import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { rng } from '../src/research/distributions';
import { scoreOne } from '../src/research/scoring';
import * as lib from '../src/forecast-eval';
import { clusterInterval, clusterMean, scoreCount } from '../src/forecast-eval';

const randomPmf = (random: () => number, n: number) => {
  const w = Array.from({ length: n }, () => random() ** 3 + (random() < 0.1 ? 0 : 1e-6));
  const s = w.reduce((a, b) => a + b, 0); return w.map(x => x / s);
};

test('scoreCount CRPS and log score match src/research/scoring scoreOne on random PMFs', () => {
  const random = rng(20261220);
  for (let i = 0; i < 500; i++) {
    const pmf = randomPmf(random, 2 + Math.floor(random() * 60)), y = Math.floor(random() * pmf.length);
    const a = scoreCount(pmf, y), b = scoreOne(pmf, y, [0.5]);
    assert.ok(Math.abs(a.crps - b.crps) < 1e-9, `crps ${a.crps} vs ${b.crps}`);
    assert.ok(Math.abs(a.logScore - b.nll) < 1e-9, `log score ${a.logScore} vs ${b.nll}`);
    assert.ok(a.pitLow <= a.pitHigh && a.pitHigh <= 1 + 1e-12);
  }
});

test('the evaluation library is pure: no I/O or service imports, and only the selection gate sees market fields', () => {
  const dir = new URL('../src/forecast-eval/', import.meta.url);
  const files = readdirSync(dir).filter(f => f.endsWith('.ts'));
  assert.deepEqual(files.sort(), ['cluster.ts', 'gate.ts', 'index.ts', 'registry.ts', 'scoring.ts', 'selection-gate.ts']);
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    const imports = [...src.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    if (f !== 'selection-gate.ts') assert.ok(!imports.includes('./selection-gate'), `${f} imports the selection gate`);
    for (const i of imports) assert.ok(i.startsWith('./') || i === '../research/distributions', `${f} imports ${i}`);
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /\b(readFileSync|writeFileSync|readFile|writeFile|DatabaseSync|fetch|process\.env)\b/, `${f} contains I/O`);
    // The profitability criterion is defined against the market; every other module stays market-free.
    if (f !== 'selection-gate.ts') assert.doesNotMatch(code, /\b(odds|devig|quote|bookmaker|marketFair)\b/i, `${f} contains market code`);
  }
  for (const name of ['scoreCount', 'pitHistogram', 'clusterMean', 'clusterInterval', 'evidenceLabel', 'pairedEligible', 'validateModel', 'untouchedDates', 'forecastGate', 'DEFAULT_PLAN'])
    assert.ok(name in lib, `index exports ${name}`);
  assert.ok(!('selectionGate' in lib), 'the selection gate must be imported from ./selection-gate directly');
});

test('cluster helpers: ratio mean, robust SE, deterministic bootstrap and a five-cluster minimum', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ d: `d${i % 8}`, x: (i % 8) - 3.5 + (i % 2 ? 0.25 : -0.25) }));
  const m = clusterMean(rows, r => r.x, r => r.d);
  assert.ok(Math.abs(m.mean) < 1e-12); assert.equal(m.clusters, 8); assert.ok(m.se > 0 && Number.isFinite(m.se));
  const a = clusterInterval(rows, r => r.x, r => r.d), b = clusterInterval(rows, r => r.x, r => r.d);
  assert.deepEqual(a, b); assert.ok(a.interval95![0] < 0 && a.interval95![1] > 0);
  assert.equal(clusterInterval(rows.filter(r => ['d0', 'd1', 'd2', 'd3'].includes(r.d)), r => r.x, r => r.d).interval95, null);
  assert.equal(clusterMean(rows.slice(0, 1), r => r.x, r => r.d).se, Infinity);
});
