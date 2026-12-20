// Aggregate analysis of the archived V1.5 shadow forecasts (E3, first step).
//   node --import tsx scripts/forecasting-review/analyse-v15.ts
// Reads .local/forecasting-review/v15-scores.jsonl.gz and scores.jsonl.gz (M1 journal and controls) and
// writes .local/forecasting-review/v15-analysis.json. Primary artifacts are the four V1.5 selected on
// 26 Nov 2026 before any of these outcomes existed (.local/v15/diagnostics.json selectedModels); the other
// 32 artifacts are secondary and reported with that label.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { clusterInterval, load, type Row } from './analyse';

const DIR = '.local/forecasting-review';
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
const r4 = (x: number) => Number.isFinite(x) ? +x.toFixed(4) : null;
interface S { m: number; v: number; crps: number; ls: number; c50: number; c80: number; c95: number }
interface V { d: string; fx: string; pl: string; prop: string; artifact: string; kind: string; calibration: string; freeze: string; hoursBefore: number; y: number; v15: S; control: S | null }

const summary = (rs: V[], pick: (r: V) => S) => ({ crps: r4(mean(rs.map(r => pick(r).crps))), logScore: r4(mean(rs.map(r => pick(r).ls))), bias: r4(mean(rs.map(r => pick(r).m - r.y))), varianceRatio: r4(mean(rs.map(r => pick(r).v)) / mean(rs.map(r => (pick(r).m - r.y) ** 2))), cover50: r4(mean(rs.map(r => pick(r).c50))), cover80: r4(mean(rs.map(r => pick(r).c80))), cover95: r4(mean(rs.map(r => pick(r).c95))) });
const paired = <T>(rs: T[], a: (r: T) => number, b: (r: T) => number, d: (r: T) => string) => {
  if (!rs.length) return null;
  const base = mean(rs.map(b)), diff = mean(rs.map(r => a(r) - b(r)));
  return { n: rs.length, dates: new Set(rs.map(d)).size, diff: r4(diff), pct: r4(100 * diff / base), date95: new Set(rs.map(d)).size >= 5 ? clusterInterval(rs, r => a(r) - b(r), d).interval95?.map(r4) ?? null : null };
};

export function analyseV15(rows: V[], scores: Row[], primary: Record<string, string>) {
  const journal = new Map(scores.map(r => [`${r.fx}|${r.pl}|${r.prop}`, r] as [string, Row]));
  const byArtifact = new Map<string, V[]>(); for (const r of rows) (byArtifact.get(r.artifact) ?? byArtifact.set(r.artifact, []).get(r.artifact)!).push(r);
  const out: Record<string, unknown>[] = [];
  for (const [artifact, rs] of byArtifact) {
    const withControl = rs.filter(r => r.control), joined = rs.map(r => ({ r, j: journal.get(`${r.fx}|${r.pl}|${r.prop}`) })).filter((x): x is { r: V; j: Row } => !!x.j);
    const isPrimary = primary[rs[0].prop] === artifact;
    out.push({
      artifact, prop: rs[0].prop, kind: rs[0].kind, calibration: rs[0].calibration, primary: isPrimary, freeze: rs[0].freeze,
      n: rs.length, dates: new Set(rs.map(r => r.d)).size, firstDate: rs.map(r => r.d).sort()[0], lastDate: rs.map(r => r.d).sort().at(-1), medianHoursBefore: r4(rs.map(r => r.hoursBefore).sort((a, b) => a - b)[Math.floor(rs.length / 2)]),
      v15: summary(rs, r => r.v15), sameInputM1: withControl.length ? summary(withControl, r => r.control!) : null,
      vsSameInputM1Crps: paired(withControl, r => r.v15.crps, r => r.control!.crps, r => r.d), vsSameInputM1LogScore: paired(withControl, r => r.v15.ls, r => r.control!.ls, r => r.d),
      journalMatched: joined.length,
      vsJournalM1Crps: paired(joined, x => x.r.v15.crps, x => x.j.s.M1.crps, x => x.r.d),
      vsEwaCrps: paired(joined.filter(x => x.j.s.ewa), x => x.r.v15.crps, x => x.j.s.ewa.crps, x => x.r.d),
      vsSeasonShrunkCrps: paired(joined.filter(x => x.j.s['season-shrunk']), x => x.r.v15.crps, x => x.j.s['season-shrunk'].crps, x => x.r.d),
      vsOriginalCrps: paired(joined.filter(x => x.j.s.original), x => x.r.v15.crps, x => x.j.s.original.crps, x => x.r.d),
      vsSeasonShrunkLogScore: paired(joined.filter(x => x.j.s['season-shrunk']), x => x.r.v15.ls, x => x.j.s['season-shrunk'].ls, x => x.r.d),
    });
  }
  return out.sort((a, b) => String(a.prop).localeCompare(String(b.prop)) || Number(b.primary) - Number(a.primary) || (Number((a.v15 as any).crps) - Number((b.v15 as any).crps)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = gunzipSync(readFileSync(`${DIR}/v15-scores.jsonl.gz`)).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const diag = JSON.parse(readFileSync('.local/v15/diagnostics.json', 'utf8'));
  const primary = Object.fromEntries(Object.entries(diag.selectedModels as Record<string, { artifactId: string }>).map(([p, x]) => [p, x.artifactId.slice(0, 8)]));
  const result = { at: new Date().toISOString(), primary, selectedAt: diag.at, artifacts: analyseV15(rows, load(), primary) };
  writeFileSync(`${DIR}/v15-analysis.json`, JSON.stringify(result, null, 1));
  console.log(JSON.stringify({ rows: rows.length, artifacts: result.artifacts.length, primary }));
}
