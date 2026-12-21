import { operationsSnapshot } from '../../dashboard/operations';
import { m1MasterSnapshot } from '../../dashboard/m1-master';
import { forecastScoreboard, withStore } from '../../dashboard/tabs';
import { livePause, LIVE_PAUSE_DECISION } from '../../strategy-lab/pause';
import { Heading, time } from '../ui';
import { OperationsPanel } from '../operations-panel';
import { M1MasterPanel } from '../m1-master-panel';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export default function Status() {
  const d = operationsSnapshot(), m = m1MasterSnapshot(), f = forecastScoreboard(), pause = livePause();
  let recorded: { since?: string } | null = null; try { recorded = withStore(s => s.get<{ since?: string }>('live:issuance-pause') ?? null); } catch { recorded = null; }
  return <div className="analytics"><Heading eyebrow="STATUS" title="Status" description="Service health, data freshness and quotas." tag="Read-only" />
    <section className="panel padded"><h2>Live issuance</h2><p><strong>{pause ? 'PAUSED' : 'No pause file on the dashboard service'}</strong>: owner decision of {LIVE_PAUSE_DECISION.ownerDecision}. {LIVE_PAUSE_DECISION.scope}. The markets service {recorded?.since ? `recorded the pause at ${time(recorded.since)}` : 'has not recorded the pause yet (it does so at its next market decision)'}. Evaluation continues for the Strategy Lab.</p></section>
    <OperationsPanel data={d} />
    <section className="panel padded"><h2>Forecast-shadow worker</h2>{f.available ? <p className="note">Last cycle {time(f.heartbeat?.at)} · {f.heartbeat?.state ?? '—'} · journal {(f.bytes / 1e6).toFixed(1)} MB of 2 GiB · network requests {f.heartbeat?.networkRequests ?? 0}</p> : <p className="note muted">Not available on this host.</p>}</section>
    {m && <M1MasterPanel data={m} />}
    <p className="note muted">Read from stored data only; refreshing never triggers a market scan or a quota check. Local processing can pause while this Mac sleeps.</p></div>;
}
