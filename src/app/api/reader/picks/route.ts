import { readerJSON, readerPicks } from '../../../../dashboard/reader';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export function GET(request: Request) { return readerJSON(request, p => readerPicks(p)); }
