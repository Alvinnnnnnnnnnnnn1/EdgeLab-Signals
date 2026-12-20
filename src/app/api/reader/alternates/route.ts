import { readerJSON, readerAlternates } from '../../../../dashboard/reader';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export function GET(request: Request) { return readerJSON(request, p => readerAlternates(p)); }
