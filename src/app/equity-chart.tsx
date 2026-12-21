// Paper-balance equity curve: one series, a reference line at the A$5,000 start, recessive axes and a native
// tooltip on each settlement point. The picks ledger below it is the table view.
const W = 720, H = 220, L = 56, R = 12, T = 12, B = 28;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-AU')}`;
const day = (at: string) => new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', day: '2-digit', month: 'short' }).format(new Date(at));

export function EquityChart({ points, start, label }: { points: readonly { at: string; balanceAUD: number }[]; start: number; label: string }) {
  if (!points.length) return <p className="note muted">No settled picks yet, so the balance is still {money(start)}.</p>;
  const series = [{ at: points[0].at, balanceAUD: start }, ...points], t = series.map(p => Date.parse(p.at)), v = series.map(p => p.balanceAUD);
  const t0 = Math.min(...t), t1 = Math.max(...t, t0 + 1), lo = Math.min(...v, start), hi = Math.max(...v, start), pad = Math.max(1, (hi - lo) * 0.08);
  const y0 = lo - pad, y1 = hi + pad, x = (ms: number) => L + (ms - t0) / (t1 - t0) * (W - L - R), y = (b: number) => T + (y1 - b) / (y1 - y0) * (H - T - B);
  const path = series.map((p, i) => `${i ? 'L' : 'M'}${x(t[i]).toFixed(1)},${y(p.balanceAUD).toFixed(1)}`).join(' ');
  const ticks = [y0 + pad, (y0 + y1) / 2, y1 - pad];
  return <figure className="equity">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: paper balance from ${money(start)} to ${money(v.at(-1)!)} over ${points.length} settled picks`}>
      {ticks.map((b, i) => <g key={i}><line x1={L} x2={W - R} y1={y(b)} y2={y(b)} className="grid" /><text x={L - 6} y={y(b) + 4} textAnchor="end" className="axis">{money(b)}</text></g>)}
      <line x1={L} x2={W - R} y1={y(start)} y2={y(start)} className="reference" />
      <text x={W - R} y={y(start) - 4} textAnchor="end" className="axis">start {money(start)}</text>
      <text x={L} y={H - 8} className="axis">{day(series[0].at)}</text><text x={W - R} y={H - 8} textAnchor="end" className="axis">{day(series.at(-1)!.at)}</text>
      <path d={path} className="line" />
      {series.slice(1).map((p, i) => <circle key={i} cx={x(t[i + 1])} cy={y(p.balanceAUD)} r={6} className="hit"><title>{`${day(p.at)}: ${money(p.balanceAUD)}`}</title></circle>)}
    </svg>
    <figcaption className="note muted">{label}. Each point is a settled pick; hover for the balance.</figcaption>
  </figure>;
}
