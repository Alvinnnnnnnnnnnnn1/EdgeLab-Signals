import {betLogSnapshot,betLogCSV} from '../../../suggestions/bet-log';
import {localOriginAllowed} from '../../../core/local-request';
import {performanceSnapshot} from '../../../dashboard/performance';
import {versionedExport} from '../../../dashboard/export';
export const dynamic='force-dynamic';export const runtime='nodejs';
export async function GET(request:Request){if(!localOriginAllowed(request))return new Response('Origin denied',{status:403});return new Response(betLogCSV(versionedExport(betLogSnapshot(),performanceSnapshot(Object.fromEntries(new URL(request.url).searchParams)))),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="edgelab-signals-ledger.csv"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
