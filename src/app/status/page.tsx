import { operationsSnapshot } from '../../dashboard/operations';
import { m1MasterSnapshot } from '../../dashboard/m1-master';
import { forecastScoreboard, withStore } from '../../dashboard/tabs';
import { livePause, LIVE_PAUSE_DECISION } from '../../strategy-lab/pause';
import { termsExpiry, TERMS_RENEWAL_JOB } from '../../v16/terms-renewal';
import { Heading, time } from '../ui';
import { OperationsPanel } from '../operations-panel';
import { M1MasterPanel } from '../m1-master-panel';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export default function Status() {
  const d = operationsSnapshot(), m = m1MasterSnapshot(), f = forecastScoreboard(), pause = livePause();
  let recorded: { since?: string } | null = null; try { recorded = withStore(s => s.get<{ since?: string }>('live:issuance-pause') ?? null); } catch { recorded = null; }
  return <div className="analytics"><Heading eyebrow="STATUS" title="Status" description="Service health, data freshness and quotas." tag="Read-only" />
    <section className="panel padded"><h2>Live issuance</h2><p><strong>{pause ? 'PAUSED' : 'No pause file on the dashboard service'}</strong>: owner decision of {LIVE_PAUSE_DECISION.ownerDecision}. {LIVE_PAUSE_DECISION.scope}. The markets service {recorded?.since ? `recorded the pause at ${time(recorded.since)}` : 'has not recorded the pause yet (it does so at its next market decision)'}. Evaluation continues for the Strategy Lab.</p></section>
    <TermsPanel />
    <OperationsPanel data={d} />
    <section className="panel padded"><h2>Forecast-shadow worker</h2>{f.available ? <p className="note">Last cycle {time(f.heartbeat?.at)} · {f.heartbeat?.state ?? '—'} · journal {(f.bytes / 1e6).toFixed(1)} MB of 2 GiB · network requests {f.heartbeat?.networkRequests ?? 0}</p> : <p className="note muted">Not available on this host.</p>}</section>
    {m && <M1MasterPanel data={m} />}
    <p className="note muted">Read from stored data only; refreshing never triggers a market scan or a quota check. Local processing can pause while this Mac sleeps.</p></div>;
}

type JobStatus = { at: string; renewed: number; needsReview: { provider: string; status: string; expiresAt: string }[]; failures: { endpoint: string; reason: string }[] };
/** Bookmaker settlement terms: every market check needs each saved copy to be under 30 days old (terms-renewal-job/1 renews them daily). */
function TermsPanel() {
  let t: { status: JobStatus | null; expiry: ReturnType<typeof termsExpiry> } | null = null;
  try { t = withStore(s => ({ status: s.get<JobStatus>(TERMS_RENEWAL_JOB.statusKey), expiry: termsExpiry(s) })); } catch { t = null; }
  if (!t) return <section className="panel padded"><h2>Bookmaker terms</h2><p className="note muted">Not available on this host.</p></section>;
  const next = t.expiry[0], days = next ? (Date.parse(next.expiresAt) - Date.now()) / 86400000 : null, st = t.status;
  const stale = !st || Date.now() - Date.parse(st.at) > 36 * 3600000, warn = days === null || days < 7 || stale || !!st?.needsReview.length || !!st?.failures.length;
  return <section className="panel padded"><h2>Bookmaker terms</h2>
    {warn ? <div className="notice warning" role="status"><strong>{days !== null && days < 0 ? 'Expired: market checks are blocked until the terms are renewed.' : st?.needsReview.length ? `Needs review: ${st.needsReview.map(x => x.provider.split('-')[0]).join(', ')} changed and cannot renew automatically.` : stale ? 'The daily renewal has not run in the last 36 hours.' : st?.failures.length ? `The last renewal could not fetch ${st.failures.length} source(s).` : 'A saved copy expires within 7 days.'}</strong></div> : null}
    <p className="note">Every market check needs each bookmaker's saved settlement rules to be under 30 days old; one expired copy blocks all checks. {next ? <>Next expiry: <strong>{next.provider.split('-')[0]}</strong> on {time(next.expiresAt)} ({days!.toFixed(1)} days).</> : 'No saved terms.'} Daily renewal: {st ? <>last run {time(st.at)}, {st.renewed} renewed{st.needsReview.length ? `, ${st.needsReview.length} need review` : ''}.</> : 'not run yet.'}</p>
  </section>;
}
