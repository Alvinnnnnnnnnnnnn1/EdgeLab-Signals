import { readerJSON, readerPerformance } from '../../../../dashboard/reader';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
export function GET(request: Request) { return readerJSON(request, () => readerPerformance()); }
