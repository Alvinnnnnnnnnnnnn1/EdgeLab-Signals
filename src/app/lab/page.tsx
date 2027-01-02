import { LabPage } from '../lab-page';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
type Query = Record<string, string | string[] | undefined>;
/** Strategy Lab on the current forecaster. */
export default function CurrentForecaster({ searchParams }: { searchParams: Promise<Query> }) { return <LabPage searchParams={searchParams} group="current" />; }
