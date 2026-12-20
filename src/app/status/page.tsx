import { operationsSnapshot } from '../../dashboard/operations';
import { m1MasterSnapshot } from '../../dashboard/m1-master';
import { forecastScoreboard } from '../../dashboard/tabs';
import { Heading, time } from '../ui';
import { OperationsPanel } from '../operations-panel';
import { M1MasterPanel } from '../m1-master-panel';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export default function Status() {
  const d = operationsSnapshot(), m = m1MasterSnapshot(), f = forecastScoreboard();
  return <div className="analytics"><Heading eyebrow="STATUS" title="Status" description="Service health, data freshness and quotas." tag="Read-only" />
    <OperationsPanel data={d} />
    <section className="panel padded"><h2>Forecast-shadow worker</h2>{f.available ? <p className="note">Last cycle {time(f.heartbeat?.at)} · {f.heartbeat?.state ?? '—'} · journal {(f.bytes / 1e6).toFixed(1)} MB of 2 GiB · network requests {f.heartbeat?.networkRequests ?? 0}</p> : <p className="note muted">Not available on this host.</p>}</section>
    {m && <M1MasterPanel data={m} />}
    <p className="note muted">Read from stored data only; refreshing never triggers a market scan or a quota check. Local processing can pause while this Mac sleeps.</p></div>;
}
