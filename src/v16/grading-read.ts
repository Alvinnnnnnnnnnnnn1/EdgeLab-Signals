import type{V16Journal}from'./journal';
export type GradingTable='paper_population'|'paper_quote_evaluations';
/** Existing journals must be prepared during guarded maintenance, before a
 * worker is started. Index construction is not a lease-renewal workaround. */
export function prepareGradingReads(j:V16Journal){for(const table of['paper_population','paper_quote_evaluations']as const)j.db.exec(`CREATE INDEX IF NOT EXISTS ${table}_grade_start ON ${table}(json_extract(body,'$.event.startsAt'))`);}
/** Shared report predicates and correlated first/latest lookups. Prepare these
 * on existing journals during the same stopped-worker maintenance transaction. */
export function prepareReportReads(j:V16Journal){j.db.exec(`
 CREATE INDEX IF NOT EXISTS paper_population_cohort ON paper_population(json_extract(body,'$.cohortId'));
 CREATE INDEX IF NOT EXISTS paper_population_first_raw ON paper_population(target_key) WHERE json_extract(body,'$.raw')IS NOT NULL;
 CREATE INDEX IF NOT EXISTS paper_checks_forecast ON paper_population_checks(forecast_id);
 CREATE INDEX IF NOT EXISTS paper_checks_latest ON paper_population_checks(target_key);
 CREATE INDEX IF NOT EXISTS paper_grades_latest ON paper_study_grades(ref_id);
 CREATE INDEX IF NOT EXISTS paper_grades_kind_ref ON paper_study_grades(kind,ref_id);
 CREATE INDEX IF NOT EXISTS paper_selections_cohort ON paper_policy_selections(json_extract(body,'$.cohortId'));
 `);}
/** First select compact indexed identities, then fetch only the selected bodies.
 * The predicate, rowid ordering, limit and original bytes are unchanged. */
export function gradingRows(j:V16Journal,table:GradingTable,cursor:number,at:string,limit:number){return j.db.prepare(`SELECT rowid,body FROM ${table} WHERE rowid IN(SELECT rowid FROM ${table} INDEXED BY ${table}_grade_start WHERE rowid>? AND json_extract(body,'$.event.startsAt')<? ORDER BY rowid LIMIT ?) ORDER BY rowid`).all(cursor,at,limit);}
