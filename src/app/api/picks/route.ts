import { liveData, pickRow, READ_LIMIT } from '../../../dashboard/tabs';
import { localOriginAllowed } from '../../../core/local-request';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
const cell = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) || /^[=+\-@\t]/.test(s) ? `"${(/^[=+\-@\t]/.test(s) ? "'" : '') + s.replaceAll('"', '""')}"` : s; };
/** Issued picks as CSV (same filters as the Live tab), flat and suggested-stake columns. */
export async function GET(request: Request) {
  if (!localOriginAllowed(request)) return new Response('Origin denied', { status: 403 });
  const p = new URL(request.url).searchParams, get = (k: string) => p.get(k) ?? undefined;
  const rows = liveData({ from: get('from'), to: get('to'), version: get('version'), prop: get('prop'), side: get('side'), book: get('book'), result: get('result'), limit: READ_LIMIT }).ledger.map(pickRow);
  const cols = ['issuedAt', 'version', 'player', 'fixture', 'startsAt', 'prop', 'side', 'line', 'bookmaker', 'odds', 'claimed', 'result', 'flatUnits', 'suggestedStakeAUD', 'stakeProfitAUD', 'stakeNote', 'closingOdds', 'clv', 'id'] as const;
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n') + '\n';
  return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="edgelab-picks.csv"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
