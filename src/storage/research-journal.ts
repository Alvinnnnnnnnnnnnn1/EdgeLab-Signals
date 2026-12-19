import{DatabaseSync}from'node:sqlite';import{gzipSync,gunzipSync}from'node:zlib';import{hash,ms}from'../core/domain';
export const researchRecordId=(record:any)=>hash([record.table,record.id,record.classification,record.issuedId]);
/** Optional diagnostic storage only. CORE evidence stays in its original ledger.
 * Fresh files support incremental vacuum. Never opens a legacy WATCH database. */
export class ResearchJournal{
 readonly db:DatabaseSync;
 constructor(path:string,wrap:(db:DatabaseSync)=>DatabaseSync=x=>x){this.db=new DatabaseSync(path);this.db.exec('PRAGMA busy_timeout=100');const legacy=this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evaluations'").get();if(legacy){this.db.close();throw Error('VERIFIED_WATCH_RETIREMENT_REQUIRED');}this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL;PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS research_records(id TEXT PRIMARY KEY,at TEXT NOT NULL,expires_at TEXT NOT NULL,permanent INTEGER NOT NULL,payload BLOB NOT NULL);
 CREATE INDEX IF NOT EXISTS research_expiry ON research_records(permanent,expires_at);
 CREATE TABLE IF NOT EXISTS research_counts(day TEXT,category TEXT,records INTEGER NOT NULL,PRIMARY KEY(day,category)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS research_state(key TEXT PRIMARY KEY,value TEXT NOT NULL) WITHOUT ROWID;`);if(this.db.prepare('PRAGMA auto_vacuum').get()!.auto_vacuum!==2)throw Error('INCREMENTAL_RESEARCH_STORAGE_REQUIRED');this.db=wrap(this.db);}
 append(record:any){const body=JSON.stringify(record),id=researchRecordId(record),category=record.classification??record.table,day=record.at?.slice(0,10)??'unknown';
 this.db.exec('BEGIN IMMEDIATE');try{if(this.db.prepare('SELECT 1 FROM research_records WHERE id=?').get(id)){this.db.exec('COMMIT');return false;}this.db.prepare('INSERT INTO research_counts VALUES(?,?,1) ON CONFLICT(day,category) DO UPDATE SET records=records+1').run(day,category);const size=this.db.prepare('PRAGMA page_count').get()!.page_count as number,free=this.db.prepare('PRAGMA freelist_count').get()!.freelist_count as number;
 if((size-free)*4096>256*1024**2&&!record.issuedId){this.db.prepare("INSERT INTO research_counts VALUES(?,'DETAIL_CAP_REACHED',1) ON CONFLICT(day,category) DO UPDATE SET records=records+1").run(day);this.db.exec('COMMIT');return false;}
 const base=record.quote?.startsAt??record.at;if(!base)throw Error('RESEARCH_CLOCK_REQUIRED');const expiry=new Date(ms(base)+7*86400000).toISOString();this.db.prepare('INSERT INTO research_records VALUES(?,?,?,?,?)').run(id,record.at??base,expiry,record.issuedId?1:0,gzipSync(Buffer.from(body),{level:1}));this.db.exec('COMMIT');return true;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 maintain(at:string,protectedIds:ReadonlySet<string>=new Set(),limit=256){if(!Number.isInteger(limit)||limit<1||limit>500)throw Error('BOUNDED_RESEARCH_MAINTENANCE_REQUIRED');const rows=this.db.prepare('SELECT id FROM research_records WHERE permanent=0 AND expires_at<? ORDER BY expires_at LIMIT ?').all(at,limit);let removed=0;this.db.exec('BEGIN IMMEDIATE');try{for(const r of rows)if(!protectedIds.has(String(r.id)))removed+=Number(this.db.prepare('DELETE FROM research_records WHERE id=?AND permanent=0').run(r.id).changes);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}this.db.exec('PRAGMA incremental_vacuum(256)');return{removed,protected:rows.length-removed};}
 get(id:string){const r=this.db.prepare('SELECT payload FROM research_records WHERE id=?').get(id);return r?JSON.parse(gunzipSync(r.payload as Uint8Array,{maxOutputLength:64*1024}).toString()):null;}
 close(){this.db.close();}
}
