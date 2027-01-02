import { existsSync } from 'node:fs';
import { labData, gradeAtLine, type LabPick } from '../../strategy-lab/read';
import { latestPlacements, placedLedger, isPlacement } from '../../delivery/live-placements';
import { LAB_STRATEGIES } from '../../strategy-lab/policy';
import { Store } from '../../core/store';
import { LIVE_ALERTS, liveApproval, liveMaxOdds, readLiveLedger, type LiveApproval, type LiveLedger } from '../../delivery/live-alerts';
type Placed = ReturnType<typeof placedLedger>;
import { Heading } from '../ui';
import { aud } from '../tabs-view';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';

const tone = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 0 ? 'positive' : n < 0 ? 'negative' : '';
const signed = (n: number) => `${n > 0 ? '+' : ''}${aud(n, 2)}`;
const HELD: Record<string, string> = {
  NO_OWNER_LIVE_APPROVAL: 'Not live: there is no owner approval.',
  LIVE_ALERTS_SWITCHED_OFF: 'Not live: the live-alerts service is switched off.',
  TELEGRAM_NOT_VERIFIED: 'Held: Telegram needs re-verifying (the owner runs verify-telegram). No alerts are sent until then.',
  LIVE_STOP_LOSS_REACHED: 'Stopped: the bankroll reached its stop-loss. No more alerts until the owner approves again.',
};
const STATE: Record<string, string> = { accepted: 'Sent', pending: 'Queued', sending: 'Sending', uncertain: 'Sent? (uncertain)', retryable_failed: 'Retrying', rejected: 'Not sent', expired: 'Not sent in time' };

/** Live (owner decision of 29 Dec 2026): the approved strategy's real alerts on their own A$5,000 bankroll. */
export default function Live() {
  let approval: LiveApproval | null = null, invalid = false;
  try { approval = liveApproval(); } catch { invalid = true; }
  const at = new Date().toISOString(), path = process.env.EDGELAB_LIVE_DB ?? LIVE_ALERTS.databasePath;
  const d = labData(), picks: LabPick[] = approval && d.available ? (d.picksByStrategy.get(approval.strategy as never) ?? []) : [];
  let ledger: LiveLedger | null = null, suggested: LiveLedger | null = null, dual = false, status: { at: string; held: string | null } | null = null, placed: Placed | null = null;
  if (approval && existsSync(path)) {
    const s = new Store(path, true);
    try {
      const r = readLiveLedger(s, picks, approval, at, false); ledger = r.ledger; suggested = r.suggested; dual = r.dual; status = s.get('live:status');
      const ps = latestPlacements(s), byId = new Map(r.rows.map(a => [a.id, a]));
      const grades = gradeAtLine([...ps.values()].filter(isPlacement).filter(p => byId.has(p.alert_id)).map(p => ({ key: p.id, evaluationId: byId.get(p.alert_id)!.evaluation_id!, issuedAt: byId.get(p.alert_id)!.registered_at!, side: p.side, line: p.line, odds: p.odds })), at);
      placed = placedLedger(r.ledger.list, ps, grades);
    } finally { s.close(); }
  }
  const name = approval ? LAB_STRATEGIES.find(s => s.id === approval!.strategy)?.name ?? approval.strategy : null;
  const fresh = status && Date.parse(at) - Date.parse(status.at) < 5 * 60000, held = invalid ? 'The approval file is invalid: nothing is sent.' : !approval ? HELD.NO_OWNER_LIVE_APPROVAL : !status ? 'Not running yet: the live-alerts service has not reported.' : !fresh ? 'The live-alerts service has not reported for over 5 minutes.' : status.held ? HELD[status.held] ?? status.held : null;
  return <div className="analytics">
    <div className={`notice ${held ? 'warning' : 'info'}`} role="status"><strong>{held ?? `LIVE: ${name} alerts are on.`}</strong> {approval ? `From the ${approval.firstSlate} slate · bankroll ${aud(approval.startingBankrollAUD)} · up to ${aud(approval.dailyLimitAUD)} a day · stop-loss ${approval.stopLossPct}% · ${Number.isFinite(liveMaxOdds(approval, at)) ? `odds up to ${liveMaxOdds(approval, at).toFixed(2)}` : 'no price limit'}.` : ''}</div>
    <Heading eyebrow="LIVE" title={name ? `Live: ${name}` : 'Live'} description="Every bet alerted to Telegram, at the alerted price, on its own bankroll. Each alert carries two stakes, Suggested (the Lab's ¼ Kelly, $10–$150) and Aggressive (the earned rule on this bankroll), and each is tracked here as its own record from the same starting bankroll, with the daily limit applied to each on its own. Which one you place changes nothing in what is alerted or recorded. The stop-loss follows the Aggressive record. Everything else in the Lab stays paper." />
    {!approval || !ledger ? <section className="panel padded"><p className="note muted">No live bets yet.</p></section> : <>
      {dual && suggested ? <Body l={suggested} a={approval} placed={null} title="Suggested stake" other="Aggressive" stopLoss={false} /> : null}
      <Body l={ledger} a={approval} placed={placed} title={dual ? 'Aggressive stake' : null} other={dual ? 'Suggested' : null} stopLoss alerts={dual && suggested ? merged(ledger, suggested) : ledger.list} />
    </>}
  </div>;
}

type Row = LiveLedger['list'][number] & { aggressiveAUD?: number; suggestedShownAUD?: number | null; suggestedResult?: { settled: boolean; profitAUD: number | null } };
/** Every alert of both records, once each, newest first: an alert can carry only one of the stakes when the other's daily limit is used up. */
function merged(aggr: LiveLedger, sugg: LiveLedger): Row[] {
  const byId = new Map<string, Row>();
  for (const b of sugg.list) byId.set(b.id, { ...b, aggressiveAUD: 0, suggestedShownAUD: b.stakeAUD, suggestedResult: { settled: b.settled, profitAUD: b.profitAUD }, stakeAUD: 0, profitAUD: b.settled ? 0 : null });
  for (const b of aggr.list) { const s = byId.get(b.id); byId.set(b.id, { ...b, aggressiveAUD: b.stakeAUD, suggestedShownAUD: s?.suggestedShownAUD ?? b.suggestedAUD ?? null, suggestedResult: s?.suggestedResult }); }
  return [...byId.values()].sort((x, y) => y.registeredAt.localeCompare(x.registeredAt) || x.id.localeCompare(y.id));
}

function Body({ l, a, placed, title, other, stopLoss, alerts }: { l: LiveLedger; a: LiveApproval; placed: Placed | null; title: string | null; other: string | null; stopLoss: boolean; alerts?: Row[] }) {
  const mine = new Map((placed?.list ?? []).map(p => [p.alert_id, p]));
  const settled = l.won + l.lost, left = Math.max(0, l.balanceAUD - l.stopLossAUD);
  return <>
    {title ? <h2 className="live-record-title">{title}</h2> : null}
    <section className="panel padded"><div className="tiles">
      <div className="tile"><span>Balance</span><strong className={tone(l.profitAUD)}>{aud(l.balanceAUD, 2)}</strong><small>from {aud(l.bankrollAUD)}</small></div>
      <div className="tile"><span>Profit</span><strong className={tone(l.profitAUD)}>{signed(l.profitAUD)}</strong><small>ROI {l.roiPct === null ? '—' : `${l.roiPct > 0 ? '+' : ''}${l.roiPct.toFixed(1)}%`}</small></div>
      <div className="tile"><span>Bets</span><strong>{l.won}–{l.lost}</strong><small>{settled ? `${(l.won / settled * 100).toFixed(0)}% won · ` : ''}{l.pending} pending · {l.skipped} skipped</small></div>
      <div className="tile"><span>Open stakes</span><strong>{aud(l.openAUD)}</strong><small>total staked {aud(l.stakedAUD)}</small></div>
      {placed?.bets && !other ? <div className="tile"><span>What you placed</span><strong className={tone(placed.profitAUD)}>{signed(placed.profitAUD)}</strong><small>{placed.won}–{placed.lost} · {placed.pending} pending · {placed.asAlerted} as alerted{placed.different ? ` · ${placed.different} different` : ''}{placed.notPlaced ? ` · ${placed.notPlaced} not placed` : ''}</small></div> : null}
      {!stopLoss ? null : <div className="tile"><span>Stop-loss</span><strong className={l.stopped ? 'negative' : ''}>{aud(l.stopLossAUD)}</strong><small>{l.stopped ? 'reached: stopped' : `${aud(left, 0)} above it`}</small></div>}
    </div></section>
    <section className="panel padded"><h3>By day</h3>
      {l.days.length ? <table className="table"><thead><tr><th>Slate</th><th>Bets</th><th>Won–lost</th><th>Pending</th><th>Skipped</th><th>Staked</th><th>Profit</th><th>Balance</th></tr></thead><tbody>
        {l.days.map(d => <tr key={d.slate}><td>{d.slate}</td><td>{d.bets}</td><td>{d.won}–{d.lost}</td><td>{d.pending}</td><td>{d.skipped}</td><td>{aud(d.stakedAUD)}</td><td className={tone(d.profitAUD)}>{signed(d.profitAUD)}</td><td>{aud(d.balanceAUD, 2)}</td></tr>)}
      </tbody></table> : <p className="note muted">No live bets yet. The first come from the {a.firstSlate} slate&apos;s checks.</p>}
    </section>
    {title && !stopLoss ? null : <section className="panel padded"><h3>Alerts</h3>
      {(alerts ?? l.list).length ? <div className="live-alerts">{(alerts ?? l.list).map((b: Row) => <div key={b.id} className="live-alert">
        {/* alertText escapes every field; its only markup is its own bold tags. */}
        <pre className="alert-preview-text" dangerouslySetInnerHTML={{ __html: b.text }} />
        {other ? <p className="note">{STATE[b.state] ?? b.state} · {b.settled || b.suggestedResult?.settled ? (b.result ?? '') : 'pending'}
          {' · '}Suggested {b.suggestedShownAUD ? <>{aud(b.suggestedShownAUD)}{b.suggestedResult?.settled ? <> <span className={tone(b.suggestedResult.profitAUD)}>{signed(b.suggestedResult.profitAUD!)}</span></> : null}</> : '— (limit)'}
          {' · '}Aggressive {b.aggressiveAUD ? <>{aud(b.aggressiveAUD)}{b.settled ? <> <span className={tone(b.profitAUD)}>{signed(b.profitAUD!)}</span></> : null}</> : '— (limit)'}</p>
          : <p className="note">{STATE[b.state] ?? b.state} · stake {aud(b.stakeAUD)} · {b.settled ? <span className={tone(b.profitAUD)}>{b.result} {signed(b.profitAUD!)}</span> : 'pending'}</p>}
        {(m => !m ? null : m.how === 'as-alerted' ? <p className="note muted">You placed: as alerted (assumed)</p> : m.how === 'not-placed' ? <p className="note"><strong>You placed:</strong> not placed</p>
          : <p className="note"><strong>You placed:</strong> {m.side!.toUpperCase()} {m.line} @ {m.odds.toFixed(2)} ({m.bookmaker!.replace(/_au$/, '')}) · stake {aud(m.stake_aud)} · {m.settled ? <span className={tone(m.profitAUD)}>{m.result} {signed(m.profitAUD!)}</span> : 'pending'}</p>)(mine.get(b.id))}
      </div>)}</div> : <p className="note muted">None yet.</p>}
    </section>}
  </>;
}
