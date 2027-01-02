'use client';
// Strategy Lab table (sortable) and per-strategy detail pieces. Presentation only: data comes from the server page.
import { useMemo, useState } from 'react';

export interface LabRowView {
  id: string; n: number; name: string; rule: string; tests: string; control: boolean; retired: { at: string; reason: string } | null; policyHash: string;
  picks: number; today: number; picksPerSlate: number | null; record: { won: number; lost: number; push: number; void: number; pending: number };
  claimedPct: number | null; realisedPct: number | null; flatUnits: number; flatROI: number | null; stakeProfitAUD: number; stakeROI: number | null;
  paperBalanceAUD: number; paperBalanceBasis: string; meanCLV: number | null; clvN: number; status: string;
}
type Key = 'n' | 'name' | 'picks' | 'picksPerSlate' | 'realisedPct' | 'flatUnits' | 'flatROI' | 'stakeProfitAUD' | 'stakeROI' | 'paperBalanceAUD' | 'meanCLV' | 'status';
const columns: { key: Key; label: string }[] = [
  { key: 'n', label: '#' }, { key: 'name', label: 'Strategy' }, { key: 'picks', label: 'Picks' }, { key: 'picksPerSlate', label: 'Picks a day' },
  { key: 'realisedPct', label: 'Expected vs actual win %' }, { key: 'flatUnits', label: 'Units won (1 per bet)' }, { key: 'flatROI', label: 'Return per bet' },
  { key: 'stakeProfitAUD', label: 'Profit ($)' }, { key: 'stakeROI', label: 'Return on $ staked' }, { key: 'paperBalanceAUD', label: 'Balance (from $5,000)' },
  { key: 'meanCLV', label: 'Price vs same book’s close' }, { key: 'status', label: 'Review status' },
];
const num = (n: number | null | undefined, d = 2) => n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(d);
const pctPts = (n: number | null) => n === null ? '—' : `${n.toFixed(1)}%`;
const signedPct = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(1)}%`;
const units = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}u`;
const aud = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(0)}`;
const tone = (n: number | null) => n === null ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';

export function LabTable({ rows, selected, base = '/lab' }: { rows: LabRowView[]; selected: string | null; base?: string }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: 'n', dir: 1 });
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key];
    if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1;
    return (typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number)) * sort.dir || a.n - b.n;
  }), [rows, sort]);
  const header = (c: { key: Key; label: string }) => <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
    <button type="button" className="sort" onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : (c.key === 'n' || c.key === 'name' ? 1 : -1) }))}>{c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</button></th>;
  return <div className="table-scroll"><table className="lab-table"><thead><tr>{columns.map(header)}<th>Won-Lost-Push</th></tr></thead><tbody>
    {sorted.map(r => <tr key={r.id} className={[selected === r.id ? 'selected' : '', r.control ? 'control' : ''].filter(Boolean).join(' ') || undefined}>
      <td className="rank">{r.n}</td>
      <td><a className="inline-link" href={`${base}?strategy=${r.id}#detail`}><strong>{r.name}</strong></a>{r.control && <span className="tag">Control</span>}{r.retired && <span className="tag" title={r.retired.reason}>Retired {r.retired.at}</span>}<small>{r.rule}</small><small className="muted">Tests: {r.tests}</small></td>
      <td>{r.picks}<small>{r.today} today</small></td>
      <td>{num(r.picksPerSlate, 1)}</td>
      <td>{pctPts(r.claimedPct)} vs {pctPts(r.realisedPct)}</td>
      <td className={tone(r.flatUnits)}>{units(r.flatUnits)}</td>
      <td className={tone(r.flatROI)}>{signedPct(r.flatROI)}</td>
      <td className={tone(r.stakeProfitAUD)}>{aud(r.stakeProfitAUD)}</td>
      <td className={tone(r.stakeROI)}>{signedPct(r.stakeROI)}</td>
      <td title={r.paperBalanceBasis}>{aud(r.paperBalanceAUD)}{r.paperBalanceBasis.startsWith('original') && <small>original allocation</small>}</td>
      <td className={tone(r.meanCLV)}>{signedPct(r.meanCLV)}<small>{r.clvN} with a closing price</small></td>
      <td><span className={`badge status-${r.status.replace(/[^a-z0-9]+/gi, '-').toLowerCase()} ${r.status === 'flagged' ? 'good' : ''}`}>{r.status}</span></td>
      <td>{r.record.won}-{r.record.lost}-{r.record.push}{r.record.void ? <small>{r.record.void} void</small> : null}{r.record.pending ? <small>{r.record.pending} pending</small> : null}</td>
    </tr>)}
  </tbody></table></div>;
}
