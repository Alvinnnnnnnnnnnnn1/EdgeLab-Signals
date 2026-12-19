import{modelName,publicModel}from'../../dashboard/model-identity';
import Link from 'next/link';
import {performanceSnapshot} from '../../dashboard/performance';
import {Heading,time,percent} from '../ui';
export const dynamic='force-dynamic';export const runtime='nodejs';
export default function ResearchHistory(){
 const d=performanceSnapshot({},'research');
 return <div className="analytics"><Heading eyebrow="RESEARCH / AUDIT" title="Recorded selection history" description="All recorded selections, including blocked and undelivered notifications. This population is separate from the delivered CORE Bet Log and its performance statistics." tag="Audit history"/>
 <p><Link href="/ledger">Delivered CORE Bet Log</Link> · {d.rows.length} immutable records. Telegram acceptance confirms API delivery, not a wager or device read.</p>
 <section className="panel padded"><div className="table-scroll"><table><thead><tr><th>Recorded / reference</th><th>Selection</th><th>Result</th><th>Telegram status</th><th>Message ID</th><th>Delivery hold / rejection</th></tr></thead><tbody>{[...d.rows].reverse().map(r=><tr key={r.id}><td>{time(r.at)}<small><code>{r.id.slice(0,12)}</code></small></td><td>{r.quote.player} — {r.quote.side.toUpperCase()} {r.quote.line} {r.quote.prop}<small>{modelName(publicModel(r.origin))} · {r.quote.bookmaker} @ {r.quote.decimalOdds.toFixed(2)} · {percent(r.probability)}</small></td><td>{r.result??'pending'}{r.value!==null&&<small>Actual: {r.value}</small>}</td><td>{r.delivery?.state??'not_queued'}</td><td>{r.delivery?.messageId??'—'}</td><td>{r.delivery?.error??'—'}</td></tr>)}</tbody></table></div></section></div>;
}
