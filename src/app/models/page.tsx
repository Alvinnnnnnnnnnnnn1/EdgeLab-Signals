import{m1MasterSnapshot}from'../../dashboard/m1-master';import{M1MasterPanel}from'../m1-master-panel';import{Heading}from'../ui';
export const dynamic='force-dynamic';export const runtime='nodejs';
export default function Models(){return<div className="analytics"><Heading title="M1 intelligence" eyebrow="EDGELAB SIGNALS" description="M1 → Fixtures → Acquisition coverage → CORE alerts → Results → System health" tag="Read-only"/><M1MasterPanel data={m1MasterSnapshot()}/></div>;}
