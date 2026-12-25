import { LabPage } from '../lab-page';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';
type Query = Record<string, string | string[] | undefined>;
/** Parlays: every paper multi, plus the Steady parlay leg pool (Strategy Lab amendment 9). */
export default function Parlays({ searchParams }: { searchParams: Promise<Query> }) { return <LabPage searchParams={searchParams} group="parlay" />; }
