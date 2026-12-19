import type{DatabaseSync}from'node:sqlite';
/** Prepare evidence outside writer transactions; commit small ordered groups.
 * The existing fenced connection still checks its genuine owners on every
 * mutation and commit. No changed durability, timeout, IDs or body bytes. */
export function boundedWrites<T>(db:DatabaseSync,records:Iterable<T>,write:(record:T)=>void,size=32){
 if(!Number.isInteger(size)||size<1||size>64)throw Error('BOUNDED_WRITE_GROUP_REQUIRED');
 let batch:T[]=[];
 const flush=()=>{if(!batch.length)return;const outer=db.isTransaction;if(!outer)db.exec('BEGIN IMMEDIATE');try{for(const record of batch)write(record);if(!outer)db.exec('COMMIT');}catch(e){if(!outer&&db.isTransaction)db.exec('ROLLBACK');throw e;}batch=[];};
 for(const record of records){batch.push(record);if(batch.length===size)flush();}flush();
}
