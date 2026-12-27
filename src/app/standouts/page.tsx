import { labData } from '../../strategy-lab/read';
import { LAB_STANDOUTS, standouts } from '../../strategy-lab/standouts';
import { LAB_STRATEGIES } from '../../strategy-lab/policy';
import { PROMOTION_CHECKPOINT } from '../../strategy-lab/review';
import { alertText } from '../../delivery/alert';
import { labPickAlert } from '../../delivery/live-alerts';
import { Heading } from '../ui';
import { aud, units } from '../tabs-view';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';

const tone = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';
const pctx = (n: number | null | undefined, d = 1) => n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(d)}%`;

/** Standouts (Strategy Lab amendment 13): the three strongest prospects for live betting, by profit a person could actually take. */
export default function Standouts() {
  const d = labData(), S = LAB_STANDOUTS;
  return <div className="analytics">
    <div className="notice warning" role="status"><strong>PAUSED: no live picks or Telegram.</strong> These are paper results only. Going live needs your approval.</div>
    <Heading eyebrow="STANDOUTS" title="Standouts: the top three prospects" description="The three strategies, from either forecaster, that have made the most profit you could realistically bet each day. They balance profit per bet (from the hit rate and the odds) against how many bets a day they make, counting at most 15 a day so a strategy can’t rank on volume nobody would bet. Updated with every graded result." tag="Paper" />
    {!d.available ? <section className="panel padded"><p className="note muted">No results yet.</p></section> : <Body d={d} />}
  </div>;
}

function Body({ d }: { d: Extract<ReturnType<typeof labData>, { available: true }> }) {
  const S = LAB_STANDOUTS, top = standouts(d.strategies);
  return <>
    {top.length ? <div className="standouts">{top.map(s => {
      const decided = s.record.won + s.record.lost, hit = decided ? s.record.won / decided * 100 : null, v = s.stakeVariants, rule = LAB_STRATEGIES.find(x => x.id === s.id)!.rule;
      const days = s.daily.filter(x => x.picks > 0).slice(-8).reverse();
      const latest = [...(d.picksByStrategy.get(s.id as any) ?? [])].filter(p => !p.aggressiveSkipped && p.aggressiveAUD).sort((a, b) => b.at.localeCompare(a.at))[0];
      let preview: string | null = null; try { preview = latest ? alertText(labPickAlert(latest, s.name)) : null; } catch { preview = null; }
      return <section key={s.id} className="panel padded standout">
        <header><span className="rank">#{s.rank}</span><div><h2>{s.name}</h2><small>{s.group === 'opus' ? 'Opus v2 forecaster' : 'Current forecaster'} · {decided} bets graded over {s.daily.filter(x => x.picks > 0).length} slates</small></div></header>
        <p className="note">{rule}</p>
        <div className="metrics kpis">
          <div className="tile"><span>Record</span><strong>{s.record.won}–{s.record.lost}</strong><small>hit rate {hit === null ? '—' : `${hit.toFixed(1)}%`}</small></div>
          <div className="tile"><span>Bets a day</span><strong>{(s.picksPerSlate ?? 0).toFixed(1)}</strong><small>busiest {Math.max(0, ...s.daily.map(x => x.picks))}</small></div>
          <div className="tile"><span>Flat units</span><strong className={tone(s.flatUnits)}>{units(s.flatUnits)}</strong><small>{pctx((s.flatROI ?? 0) * 100)} per bet</small></div>
          <div className="tile"><span>$10 flat</span><strong className={tone(v.flat.profitAUD)}>{aud(v.flat.profitAUD, 2)}</strong><small>on {aud(v.flat.stakedAUD)} staked</small></div>
          <div className="tile"><span>Suggested stake</span><strong className={tone(v.current.profitAUD)}>{aud(v.current.profitAUD, 2)}</strong><small>avg bet {aud(v.current.averageStakeAUD)}</small></div>
          <div className="tile"><span>Aggressive earned</span><strong className={tone(v.earned.profitAUD)}>{aud(v.earned.profitAUD, 2)}</strong><small>avg bet {aud(v.earned.averageStakeAUD)} · drop {v.earned.maxDrawdownPct.toFixed(1)}%</small></div>
          <div className="tile"><span>Aggressive, $500 a day</span><strong className={tone(s.aggressive.profitAUD)}>{aud(s.aggressive.profitAUD, 2)}</strong><small>{s.aggressive.bets} bets, {s.aggressive.skipped} skipped · avg {s.aggressive.averageStakeAUD === null ? '—' : aud(s.aggressive.averageStakeAUD)}</small></div>
        </div>
        <div className="table-scroll"><table><thead><tr><th>Slate</th><th>Bets</th><th>Won–Lost</th><th>Flat units</th><th>Suggested stake $</th></tr></thead><tbody>
          {days.map(x => <tr key={x.slate}><td>{x.slate}</td><td>{x.picks}{x.pending ? <small>{x.pending} pending</small> : null}</td><td>{x.won}–{x.lost}</td><td className={tone(x.units)}>{units(x.units)}</td><td className={tone(x.stakeProfitAUD)}>{aud(x.stakeProfitAUD, 2)}</td></tr>)}
        </tbody></table></div>
        {preview && <details className="alert-preview"><summary><strong>Its Telegram alert</strong> (the latest bet, as it would arrive if this went live)</summary>
          {/* alertText escapes every field; its only markup is its own bold tags. */}
          <pre dangerouslySetInnerHTML={{ __html: preview }} />
        </details>}
        <p className="note muted">How reliable so far: the model claimed {s.claimedPct === null ? '—' : `${s.claimedPct.toFixed(1)}%`} wins and hit {s.realisedPct === null ? '—' : `${s.realisedPct.toFixed(1)}%`} ({s.claimedMinusRealisedPts === null ? '—' : `${Math.abs(s.claimedMinusRealisedPts).toFixed(1)} points ${s.claimedMinusRealisedPts > 0 ? 'over-confident' : 'under-confident'}`}). Review: {decided} of {PROMOTION_CHECKPOINT} graded bets ({s.status}). Score {s.score.toFixed(2)} expected units a day.</p>
      </section>;
    })}</div> : <section className="panel padded"><p className="note muted">No strategy has {S.minimumDecided} graded bets and a profit yet.</p></section>}
    <section className="panel padded"><details className="how-to-read"><summary><strong>How the standouts are chosen</strong></summary><ul className="glossary">
      <li><strong>Score:</strong> expected flat units a day. Profit per bet (flat units ÷ bets) is pulled towards zero for small samples by adding {S.shrinkPseudoBets} pretend break-even bets, then multiplied by bets a day, counting at most {S.dailyBetCap}.</li>
      <li><strong>Why flat units:</strong> they measure the picks themselves, whatever the stake. The suggested-stake and Aggressive earned columns show what the same picks made at bigger stakes.</li>
      <li><strong>Who can qualify:</strong> {S.eligible}.</li>
      <li><strong>Not a promotion:</strong> going live still needs the pre-registered review at {PROMOTION_CHECKPOINT} graded bets and your approval. Early results are noisy, and the top three will change.</li>
    </ul></details></section>
  </>;
}
