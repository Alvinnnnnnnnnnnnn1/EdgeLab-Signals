import type{V16Journal}from'./journal';
export type GradingTable='paper_population'|'paper_quote_evaluations';
/** Existing journals must be prepared during guarded maintenance, before a
 * worker is started. Index construction is not a lease-renewal workaround. */
export function prepareGradingReads(j:V16Journal){for(const table of['paper_population','paper_quote_evaluations']as const)j.db.exec(`CREATE INDEX IF NOT EXISTS ${table}_grade_start ON ${table}(json_extract(body,'$.event.startsAt'))`);}
/** First select compact indexed identities, then fetch only the selected bodies.
 * The predicate, rowid ordering, limit and original bytes are unchanged. */
export function gradingRows(j:V16Journal,table:GradingTable,cursor:number,at:string,limit:number){return j.db.prepare(`SELECT rowid,body FROM ${table} WHERE rowid IN(SELECT rowid FROM ${table} INDEXED BY ${table}_grade_start WHERE rowid>? AND json_extract(body,'$.event.startsAt')<? ORDER BY rowid LIMIT ?) ORDER BY rowid`).all(cursor,at,limit);}
