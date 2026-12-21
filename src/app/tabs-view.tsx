// Shared, server-rendered building blocks for the five dashboard tabs. Presentation only.
import { percent, time } from './ui';

type CI = [number, number] | null;
export const aud = (n: number | null | undefined, d = 0) => n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(d)}`;
export const units = (n: number | null | undefined) => n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}u`;
export const pct = (n: number | null | undefined, d = 1) => n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(d)}%`;
export const ci = (x: CI) => x ? `${pct(x[0])} to ${pct(x[1])}` : 'needs 5+ dates';
const tone = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';
const resultText = (r: string | null) => r === null ? 'Pending' : r[0].toUpperCase() + r.slice(1);

export function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) { return <div className="metric"><span>{label}</span><strong>{value}</strong>{sub && <small>{sub}</small>}</div>; }

export interface PickView { id: string; issuedAt?: string; at?: string; player: string; fixture?: string; startsAt: string; prop?: string; market?: string; side: string; line: number; bookmaker: string; odds: number; claimed?: number | null; result: string | null; flatUnits: number | null; suggestedStakeAUD?: number | null; stakeAUD?: number | null; stakeProfitAUD: number | null; stakeNote?: string | null }
export function PicksTable({ rows, empty }: { rows: readonly PickView[]; empty: string }) {
  if (!rows.length) return <p className="note muted">{empty}</p>;
  return <div className="table-scroll"><table><thead><tr><th>Issued</th><th>Player and game</th><th>Pick</th><th>Book and odds</th><th>Claimed</th><th>Result</th><th>Flat result</th><th>Suggested stake</th><th>Stake result</th></tr></thead><tbody>
    {rows.map(r => { const stake = r.suggestedStakeAUD ?? r.stakeAUD ?? null; return <tr key={r.id}><td>{time(r.issuedAt ?? r.at)}</td><td><strong>{r.player}</strong>{r.fixture && <small>{r.fixture}</small>}<small>{time(r.startsAt)}</small></td><td>{r.side.toUpperCase()} {r.line} {r.prop ?? r.market}</td><td>{r.bookmaker}<small>{r.odds.toFixed(2)}</small></td><td>{r.claimed === undefined || r.claimed === null ? '—' : percent(r.claimed)}</td><td>{resultText(r.result)}</td><td className={tone(r.flatUnits)}>{units(r.flatUnits)}</td><td>{stake === null ? <span title={r.stakeNote ?? ''}>Flat only{r.stakeNote === 'FIXTURE_CAP_EXHAUSTED' ? ' (game cap)' : ''}</span> : <>{aud(stake)}{r.stakeNote === 'FIXTURE_CAP_REDUCED' && <small>reduced by game cap</small>}</>}</td><td className={tone(r.stakeProfitAUD)}>{aud(r.stakeProfitAUD, 2)}</td></tr>; })}
  </tbody></table></div>;
}

interface StakeVsFlat { decided: number; staked: number; clusters: number; flatROI: number; stakeROI: number; difference: number; flatUnits: number; stakeProfitAUD: number; stakeTurnoverAUD: number; flatCI95: CI; stakeCI95: CI; differenceCI95: CI }
export function FlatVsStake({ x, drawdown }: { x: StakeVsFlat; drawdown?: { flatUnits: number; stakeAUD: number } }) {
  return <div className="metrics">
    <Tile label="Flat result" value={units(x.flatUnits)} sub={`${pct(x.flatROI)} per pick · 95% CI ${ci(x.flatCI95)}`} />
    <Tile label="Suggested-stake result" value={aud(x.stakeProfitAUD, 2)} sub={`ROI ${pct(x.stakeROI)} on ${aud(x.stakeTurnoverAUD)} · 95% CI ${ci(x.stakeCI95)}`} />
    <Tile label="Stake ROI minus flat ROI" value={pct(x.difference)} sub={`95% CI ${ci(x.differenceCI95)} · ${x.decided} decided picks, ${x.clusters} dates`} />
    {drawdown && <Tile label="Largest drawdown" value={units(-drawdown.flatUnits)} sub={`Suggested stake: ${aud(-drawdown.stakeAUD)}`} />}
  </div>;
}

export function Reviews({ reviews }: { reviews: readonly any[] }) {
  return <div className="table-scroll"><table><thead><tr><th>Pre-registered review</th><th>Progress</th><th>Stake ROI minus flat ROI</th><th>95% CI (date-clustered)</th><th>Owner flag</th></tr></thead><tbody>
    {reviews.map(r => <tr key={r.n}><td>{r.n} decided picks</td><td>{Math.min(r.progress, r.n)} / {r.n}</td><td>{r.reached ? pct(r.difference) : '—'}</td><td>{r.reached ? ci(r.differenceCI95) : 'not reached'}</td><td>{r.reached && r.ownerFlag ? <strong className="negative">Flagged for owner review: interval entirely below zero</strong> : r.n === 250 ? 'Flags only if the interval is entirely below zero (no automatic change)' : 'Report only'}</td></tr>)}
  </tbody></table></div>;
}

export function Calibration({ bins }: { bins: readonly { from: number; to: number; n: number; predicted: number | null; observed: number | null }[] }) {
  const used = bins.filter(b => b.n > 0), W = 260, H = 160, x = (p: number) => 20 + p * (W - 30), y = (p: number) => H - 20 - p * (H - 30);
  return <figure className="calibration"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Calibration: claimed against realised hit rate"><line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="currentColor" strokeOpacity=".3" strokeDasharray="4 3" />
    {used.map(b => <circle key={b.from} cx={x(b.predicted!)} cy={y(b.observed!)} r={Math.min(9, 2 + Math.sqrt(b.n))} fill="currentColor" fillOpacity=".55"><title>{`${(b.from * 100).toFixed(0)}–${(b.to * 100).toFixed(0)}%: claimed ${percent(b.predicted)}, realised ${percent(b.observed)}, n=${b.n}`}</title></circle>)}
    <text x={x(0)} y={H - 4} fontSize="9">0%</text><text x={x(1) - 18} y={H - 4} fontSize="9">100%</text><text x="2" y={y(1) + 8} fontSize="9">100%</text></svg>
    <figcaption>Claimed (across) against realised (up). Points on the dashed line are well calibrated.{!used.length && ' No decided picks yet.'}</figcaption></figure>;
}

const GROUP_LABEL: Record<string, string> = { side: 'Side', bookmaker: 'Bookmaker', oddsBand: 'Odds band', prop: 'Prop' };
export function Breakdowns({ b }: { b: Record<string, readonly any[]> }) {
  return <>{Object.entries(b).map(([k, rows]) => <div key={k} className="table-scroll"><table><thead><tr><th>{GROUP_LABEL[k] ?? k}</th><th>Picks</th><th>Claimed vs realised</th><th>Flat result</th><th>Stake ROI</th><th>CLV</th></tr></thead><tbody>
    {rows.map(r => <tr key={r.key}><td>{r.key}</td><td>{r.n}<small>{r.decided} decided</small></td><td>{percent(r.claimed)} vs {percent(r.realised)}</td><td className={tone(r.flatUnits)}>{units(r.flatUnits)}</td><td>{pct(r.stakeROI)}</td><td>{r.meanCLV === null ? '—' : pct(r.meanCLV)}<small>n={r.clvN}</small></td></tr>)}
  </tbody></table></div>)}</>;
}

export function Equity({ points, start }: { points: readonly { at: string; balanceCents: number }[]; start: number }) {
  if (!points.length) return <p className="note muted">No settled positions yet. The paper balance starts at {aud(start / 100)}.</p>;
  const vals = [start, ...points.map(p => p.balanceCents)], lo = Math.min(...vals), hi = Math.max(...vals), W = 520, H = 140, x = (i: number) => 10 + i * (W - 20) / Math.max(1, vals.length - 1), y = (v: number) => H - 10 - (hi === lo ? .5 : (v - lo) / (hi - lo)) * (H - 20);
  return <figure className="equity"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Paper balance over time"><polyline fill="none" stroke="currentColor" strokeWidth="2" points={vals.map((v, i) => `${x(i)},${y(v)}`).join(' ')} /></svg><figcaption>Paper balance from {aud(start / 100)} to {aud(vals.at(-1)! / 100, 2)} (low {aud(lo / 100)}, high {aud(hi / 100)}).</figcaption></figure>;
}

/** Same-quote comparison (live vs v2.2.2-noCons vs v2.2.2-w0.3): every live evaluation, judged by each rule set. */
export function SameQuoteTable({ rows }: { rows: readonly any[] }) {
  return <div className="table-scroll"><table><thead><tr><th>Rule set</th><th>Difference from live</th><th>Would-qualify picks</th><th>Today</th><th>Per slate</th><th>Decided</th><th>Claimed vs realised</th><th>Flat result</th><th>Flat per pick (95% CI)</th><th>Mean CLV (95% CI)</th><th>Stake ROI</th></tr></thead><tbody>
    {rows.map(r => <tr key={r.column}><td><strong>{r.label}</strong></td><td>{r.difference}</td><td>{r.picks}</td><td>{r.today}</td><td>{r.picksPerSlate === null ? '—' : r.picksPerSlate.toFixed(1)}</td><td>{r.decided}</td><td>{r.claimedPct === null ? '—' : `${r.claimedPct.toFixed(1)}% vs ${r.realisedPct.toFixed(1)}%`}</td><td className={tone(r.flatUnits)}>{units(r.flatUnits)}</td><td>{pct(r.flatPerPick)} ({ci(r.flatCI95)})</td><td>{pct(r.meanCLV)} ({ci(r.clvCI95)})</td><td>{pct(r.stakeROI)}</td></tr>)}
  </tbody></table></div>;
}

/** The pre-registered variant review at 50 and 100 decided picks (never applied automatically). */
export function VariantReviews({ checkpoints, label }: { checkpoints: readonly any[]; label: string }) {
  const yes = (v: boolean | null) => v === null ? 'not measurable yet' : v ? 'yes' : 'no';
  return <div className="table-scroll"><table><thead><tr><th>{label}</th><th>Progress</th><th>Mean CLV &gt; 0, CI excludes 0</th><th>|Claimed − realised| ≤ 5 pts</th><th>Flat not worse than live</th><th>Outcome</th></tr></thead><tbody>
    {checkpoints.map(r => <tr key={r.n}><td>{r.n} decided picks</td><td>{r.reached ? `${r.n} / ${r.n}` : `${r.decided} / ${r.n}`}</td><td>{r.reached ? yes(r.criteria.meanCLVAboveZeroWithCIExcludingZero) : '—'}</td><td>{r.reached ? yes(r.criteria.claimedMinusRealisedWithin5Points) : '—'}</td><td>{r.reached ? yes(r.criteria.flatUnitsNotWorseThanLive) : '—'}</td><td>{!r.reached ? 'not reached' : r.proposePromotion ? <strong>Propose promotion to the owner (needs owner approval)</strong> : 'Report; live stays as is'}</td></tr>)}
  </tbody></table></div>;
}
