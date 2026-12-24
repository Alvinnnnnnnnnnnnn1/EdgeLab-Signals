import { LabPage } from '../lab-page';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
type Query = Record<string, string | string[] | undefined>;
/** Opus v2 challenger: the five best current strategies on the audited forecaster (Strategy Lab amendment 6). */
export default function OpusChallenger({ searchParams }: { searchParams: Promise<Query> }) { return <LabPage searchParams={searchParams} group="opus" />; }
