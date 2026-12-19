# Guarded original-forecast read index

`experimental_forecast_target_first.sql` changes only a source-database access path. It does not change rows, first-forecast ordering, prediction inputs or qualification.

The existing M1 worker asks:

```sql
SELECT body FROM experimental_forecasts
WHERE event_id=? AND player_id=? AND prop=?
ORDER BY at,id LIMIT 1;
```

A live read-only plan on 8 December showed a full scan and temporary sort; one warm lookup took 0.890 seconds. A separate metadata-only fixture containing 11,248 authentic source identities preserved every first ID before/after indexing (55.808 vs 0.366 seconds for the entire fixture lookup set). These fixture timings are not deployed latency or conclusive attribution of an earlier lease expiry.

Apply only through the repository's established guarded source-schema maintenance procedure: current verified recovery, adequate storage, legitimate ownership, protected-window exclusion, normal drain/stopped-writer checks, transactional DDL, index integrity and result-equivalence verification, followed by normal resume. Do not execute this SQL opportunistically against active production. Do not replace the database, delete leases or change acquisition schedules to make it pass.

No application startup migration applies this index automatically. It targets the source database, not the M1 engineering journal. SQLite can use the index without altering model code. The separately staged operation trace helps identify any remaining blocking operation; it does not claim to repair or extend an expired lease.
