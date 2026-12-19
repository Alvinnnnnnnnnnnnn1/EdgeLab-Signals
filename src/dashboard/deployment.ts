import type{EfficientStore}from'../research/reliability/store';
type Owner={pid:number;token:string;expiresAt:string};
export interface DashboardOwners{source:{pid:number;token:string};market:{pid:number;token:string};m1:{owner:Owner;heartbeat:any;expectedCodeHash:string};}
/** Dashboard-only process replacement. No writer admission, source/market signal,
 * migration or provider/delivery capability. Queued non-deadline periodic work is
 * preserved; active work and protected deadlines still block this operation. */
export function dashboardReadOnlyGate(s:EfficientStore,at:string,e:DashboardOwners){
 if(!s.physicalReadOnly)throw Error('DASHBOARD_GATE_PHYSICAL_READ_ONLY_REQUIRED');
 const now=Date.parse(at),soon=new Date(now+600000).toISOString(),blocks:string[]=[];
 for(const[name,key,leaseName,expected]of[['source','reliable:worker','live-worker',e.source],['market','recurring:worker','recurring-market-worker',e.market]]as const){const h=s.get<any>(key),lease=s.db.prepare('SELECT token,expires_at FROM leases WHERE name=?').get(leaseName)as any;if(!h||h.pid!==expected.pid||!Number.isFinite(Date.parse(h.at))||Date.parse(h.at)>now||now-Date.parse(h.at)>45000||h.state!=='waiting'||name==='source'&&h.source)blocks.push('CURRENT_'+name.toUpperCase()+'_NOT_OWNED_IDLE');if(!lease||lease.token!==expected.token||!(Date.parse(lease.expires_at)>now))blocks.push(name.toUpperCase()+'_LEASE_CHANGED_OR_EXPIRED');}
 const marker=s.get<any>('production:m1-trial'),h=e.m1.heartbeat,o=e.m1.owner;if(!h||!o||!marker?.enabled||h.pid!==o.pid||h.token!==o.token||!(Date.parse(o.expiresAt)>now)||!Number.isFinite(Date.parse(h.at))||now-Date.parse(h.at)>45000||Date.parse(h.at)>now||h.codeHash!==e.m1.expectedCodeHash||h.protocolId!==marker.protocol.id||h.modelId!==marker.protocol.modelId||h.result?.state==='HELD')blocks.push('CURRENT_M1_OWNER_OR_FORECAST_HELD');
 if(s.db.prepare("SELECT name FROM leases WHERE name IN('experimental-cycle','experimental-delivery','live-cycle')AND(julianday(expires_at) IS NULL OR julianday(expires_at)>julianday(?))LIMIT 1").get(at))blocks.push('ACTIVE_SOURCE_MARKET_OR_DELIVERY_ADMISSION');
 if(s.db.prepare("SELECT id FROM research_jobs WHERE state='running'OR(state IN('queued','deferred')AND((deadline IS NOT NULL AND(julianday(deadline) IS NULL OR julianday(deadline)>julianday(?))AND(julianday(next_at) IS NULL OR julianday(next_at)<=julianday(?)))OR(deadline IS NULL AND(id!=kind OR kind NOT IN('fixtures','roster','injuries','history','finals','score','monitor','digest')))))LIMIT 1").get(at,soon))blocks.push('ACTIVE_OR_IMMINENT_PROTECTED_SOURCE_WORK');
 if(s.db.prepare("SELECT id FROM recurring_market_jobs WHERE state='requesting'OR(state IN('queued','deferred','observed')AND(julianday(deadline) IS NULL OR julianday(deadline)>julianday(?))AND(julianday(due_at) IS NULL OR julianday(due_at)<=julianday(?)))LIMIT 1").get(at,soon))blocks.push('ACTIVE_OR_IMMINENT_PROTECTED_MARKET_STAGE');
 if(s.db.prepare("SELECT id FROM experimental_outbox WHERE state IN('pending','retryable_failed','sending','uncertain')LIMIT 1").get())blocks.push('CORE_DELIVERY_PRIORITY');
 if(s.db.prepare("SELECT id FROM quota WHERE provider='odds'AND outcome='reserved'LIMIT 1").get()||s.get('recurring:uncertain-debit'))blocks.push('UNRESOLVED_PAID_REQUEST');
 return{at,safe:blocks.length===0,blocks,scope:'DASHBOARD_ONLY_PHYSICAL_READ_ONLY_NO_SOURCE_OR_MARKET_CONTROL',queuedPeriodicJobsPreserved:s.db.prepare("SELECT id,kind,state,next_at FROM research_jobs WHERE state IN('queued','deferred')AND deadline IS NULL").all()};
}
