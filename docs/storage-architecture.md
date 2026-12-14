# Owner-authorised no-copy activation — controlling update,14December2026

This section supersedes the historical copy/retention proposals below. The owner prohibits automatic production database backups/clones/snapshots and has removed obsolete generations. Do not recreate them.

The supported proposed rollout is additive only: stop actual incompatible readers normally; verify current databases fully; seal compatible software; activate small object/schema tables transactionally; never migrate/delete/rewrite old evidence. A schema failure rolls back its SQLite transaction. A subsequent software rollback disables future compaction and retains compatible readers plus all original and object records; never restore an older DB or start an unaware reader. This proves software/transaction rollback, not recovery from a failed physical disk. No independent media-loss recovery is claimed.

Capacity startup budget27.5625GiB =10GiB untouched reserve +8GiB WAL reserve(2GiB per authoritative family) +1GiB build +0.5GiB compatible code/rollback +64MiB disposable test scratch +8GiB bounded new extents. No full-copy reservation, historical migration or VACUUM. Runtime admission holds NEW work below20GiB free, any WAL above2GiB or positive extent growth above8GiB from the pinned activation baseline. Existing work drains normally; ownership renewal continues; holds do not crash/restart workers. Policy/observation uncertainty fails closed. Deployment must install EDGELAB_STORAGE_POLICY in all three worker environments; no policy is silently manufactured at startup. These are bounded operating limits, not a claimed daily growth rate.

Validation: full retained2427-evaluation stage lossless reopen/retry/rollback, synthetic concurrent lease renewal, existing probability/qualification/ledger/Telegram equivalence tests. Full production SQLite integrity and guarded cold start remain mandatory; tests do not certify live deployment. Per-db component proofs are saved individually. Temporary test output has a64MiB ceiling and is removed in finally. Only one tested current dashboard build is retained; new releases contain code/build assets, never databases or private config.

Legacy private copy/replay operators fail closed. The old independent verifier may clone only<=16MiB test fixtures under an OS temporary edgelab-test-recovery-* directory; authoritative files cannot use that exception. There is no production-copy enabling environment variable. New substantial copies require a separately reviewed owner-approved procedure with exact size, need and deletion plan. No scheduled backup job is permitted.

---

# Historical design notes (superseded where conflicting)

# Lossless storage format 2 — activation and recovery contract

Status: implementation and bounded validation, **writes disabled by default**.
This changes persistence, never the M2 model, probabilities, 1.75 floor,
qualification, acquisition windows, delivery, budgets or experiment lineage.

## Representation and compatibility

`src/storage/database.mjs` is the common SQLite connection for application
readers/writers. Ordinary startup creates no schema and leaves legacy writes
unchanged. A separate guarded maintenance operator must call
`activateCompactStorage` only after its authorisation callback passes all real
capacity, recovery, ownership and stopped-compatible-reader gates. There is no
environment variable, startup hook or public HTTP route to activate it.

Format 2 keeps SQL-identifying columns, record identities and indexed fixture,
expiry and cohort fields inline. Repeated arrays and selected large evidence
objects are SHA256-addressed once **within the same database**. Object bytes are
losslessly gzip-compressed; child references allow identical manifests to be
shared across different forecasts, lines, books and decision windows. A root
hash and original byte length prove exact JSON reconstruction. Encoded payload
hash, decompressed length and reconstructed content hash are verified on reads.
Unknown schemas, missing objects and corrupt payloads fail closed.

The object store, referencing body and daily counters commit under one SQLite
savepoint inside any existing ownership-fenced outer transaction. WITHOUT ROWID
internal tables preserve native last_insert_rowid. Ignored retries do not add
objects or counters; an interrupted uncommitted transaction leaves neither rows
nor objects. Immutable object triggers prohibit update/delete. No garbage
collector runs and no historical row is migrated or removed.

Raw provider receipts, issued selections, settlement/Bet Log evidence, Telegram
outbox, quota, schedules and leases are excluded from compaction. The JSON
interface reconstructs original records for existing application readers. SQL
JSON expressions on compact body tables use a registered expansion function;
existing indexed scalar paths retain their exact expressions. Exact archival
readers intentionally remain native: they must copy **all** object tables too.

Only canonical JSON object bodies in known append-only tables using the actual
positional INSERT patterns are compacted. Other SQL, noncanonical JSON, binary
manifests, bodies over 64 MiB and unlisted tables remain legacy. No claim is made
that every possible SQLite consumer or arbitrary SQL expression is compatible.
Custom native readers must use the compatible connection or remain offline
before activation. A SQL inspection utility must not mistake references for
original evidence. Shared objects do not cross database atomicity boundaries.

## Recovery and rollout — not yet executed

1. Provide safe physical working and independent restore capacity. A 10 GiB
   warning floor is not the existing fresh-backup deployment gate (about 42 GiB
   locally at the measured database size). Do not weaken that gate because new
   rows might become smaller. Current-state records/WAL need verified recovery.
2. Inventory every active and rollback reader, including private pinned workers,
   dashboard, reporting children and administrative scripts. Deploy compatible
   **readers with legacy writes** first. No old executable may encounter format
   2 rows. Existing market/source/M1 ownership and scheduling guards still apply.
3. On an appropriately sized independent physical volume, take current-state
   SQLite-consistent recovery copies of all four database families. Preserve
   original pins/config/model artifact and independent integrity/hash/restore
   proofs. Throttle/resume verification between bounded attempts; never mark an
   incomplete integrity proof complete. Do not copy only the main file of a
   live WAL database. Do not spend paid credits to test a deployment.
4. On frozen recovery snapshots run the full representative grading, reporting,
   forecast and selection workload; measure throughput, event-loop delay, lease
   renewal, peak WAL/scratch and physical free space. Run required full tests and
   production build only with adequate capacity. The small tests are not this
   gate. Review additional SQL consumers and large (>sample) decision bodies.
5. Guardedly drain all write/read processes that share these databases. Prepare
   a cold-start operator proving the real unloaded/disabled Market/M1 state;
   do not substitute dummy PIDs in an operator requiring live incumbents. The
   existing isolated M1 and market backup, hash, quota, delivery and ownership
   predicates remain mandatory. Activate each database only in this window;
   no automatic reader refresh or concurrent schema activation is supported.
6. Start exactly the authorised source/M1/market instances through established
   supervisors, with format-compatible rollback releases. Observe >=165 seconds
   awake and multiple real cycles, then natural acquisition. Verify immutable
   IDs, source clocks, data parity, delivery eligibility and credit accounting.

Rollback after format 2 is **reader-compatible code rollback**, not restoration
of an older database or use of an old unaware binary. `suspendCompactWrites`
under guarded maintenance returns future writes to legacy while continuing to
read both formats. Preserve the complete object store and original evidence.
Test this rollback and an independent restored copy before activation.

Native SQLite online backup copies WITHOUT ROWID object tables correctly (small
independent-restore test included). The older `EvidenceArchive` implementation
rejects WITHOUT ROWID source tables; it remains suitable only for its approved
legacy retirement set. Do not use it to retire a format 2 database until that
specific archival path has been extended and independently verified. A whole
SQLite backup/restore path is required meanwhile. No retirement proof exists for
the large remaining legacy recovery set merely because a catalogue exists.

## Lifecycle and capacity budget

No automatic immutable-data deletion. The existing explicit retirement tool
requires a sealed archive, independent restore, full table/source proofs,
unchanged signatures, no active dependencies/open files and a durable retirement
receipt. It must retain current recovery plus one compatible previous release.
Owner approval and those proofs precede retiring recovery artifacts. APFS clones
may pin blocks; logical deletion is not a measured physical recovery result.

Disposable retention policy for a future guarded maintenance run:

| Class | Bound | Required before retirement |
| --- | --- | --- |
| Regenerable build/cache | Current build + one compatible rollback | No active process/plist, reproducible dependencies and pinned source |
| Temporary isolated test journals | Delete on test completion | Explicit test-owned path, no unique authentic evidence; bounded cleanup in finally |
| Routine diagnostic summaries | 14 days hot; identical evidence not rewritten | Preserve incident evidence; immutable underlying inputs remain accessible |
| Recovery copies | Current verified recovery + one compatible previous deployment | Independent current-state recovery/restore proof and complete retirement proof |
| Raw odds/forecasts/selections/outcomes | Indefinite evidence retention | Verified off-device archival and transparent readers before any approved hot removal |

Proposed acceptance target: <=0.5 GiB/day **total new derived data**, not just one
journal. A 14-day incremental hot budget is 7 GiB, 30 days 15 GiB and 90 days
45 GiB before baseline, indexes, WAL and recovery. This is **not validated** by
three forecasts and 128 evaluations. Existing 109 GiB databases do not shrink
when writes change. Use measured per-family growth, peak workload and archival
proofs to approve a final budget; reserve capacity for failures and recovery.

The operations/status panel integrates metadata-only main/WAL size, physical
free space, sampled extent deltas and compact-write counters. No table-body scan,
provider call, persistent per-refresh log, worker or Telegram notification is
added. Counters include <=8 recorded source counter days; they exclude legacy
and other-database writes and are labelled accordingly. Physical free space is
reported separately from logical bytes avoided. Critical below 10 GiB, recovery
capacity limited below largest observed database+1 GiB; neither state certifies
backup integrity. Archival state is explicitly unattested.

## Validation and practical capacity action

Use `tests/storage-format.test.ts`, `tests/storage-pipeline.test.ts`, existing
hold-idempotence, M2, dashboard, Telegram and V16 regressions. The bounded
`scripts/storage/benchmark.mjs` reads 3 frozen forecast IDs and at most 128
pregame evaluation records, writes two small isolated representations, verifies
all original bytes after reopen, and removes only its own temporary journals.
It reads no outcomes and makes no network requests. Private results retain exact
source IDs/hashes. Do not extrapolate sample compression to whole-slate physical
savings or claim a deployed version from these tests.

With the measured legacy footprint, an independent recovery workspace requires
approximately 241 GiB (four current databases, rollback set, largest independent
restore, existing archives and working reserve); allow >=250 GiB actually free.
Allow >=300 GiB free if also retaining the planned 90-day incremental archive.
An existing external SSD of at least 500 GB nominal is a practical option; APFS
Encrypted, normal case-insensitive formatting and a securely stored recovery
password are preferred for this Mac. Do not reformat an existing volume without
owner approval. ExFAT is unsuitable for active SQLite/WAL recovery work. Encryption
is not a backup: keep an independently verified recoverable copy and avoid
retiring the sole surviving original. Disconnect/power-loss handling must fail
closed and leave originals intact.

Owner action: connect an existing suitably sized physical drive and identify its
mount path and available capacity. Inspection can then be read-only; copying,
independent verification, any original retirement and backup destination changes
must follow the guarded procedure. Moving within the internal APFS container
will not create independent capacity or free shared extents. No purchase,
formatting, evidence retirement or production reactivation has been performed.

### Measured caveats and incumbent release bases

The authentic 128-evaluation benchmark showed 65.6% smaller database extent,
50.4% fewer WAL bytes with the existing **32-record** transaction groups, but
23.8% **more** WAL in one-row autocommit mode. Forecast database extent fell
80.8%, with roughly 79–80% less WAL. Automatic checkpoints were disabled only
inside isolated benchmark databases so WAL frames could be measured without
file recycling. Preserve the production bounded-write groups; do not replace
them with per-row commits. Compression/reconstruction adds CPU: this is a space
repair, not proof of improved throughput. Full representative lease/latency
validation remains an activation gate.

Compatible readers have also been prepared/tested separately on the actual M1
repair base 691b6bf (retaining b2ace04 operational fixes), source base 2158887 and
dashboard/gateway base 2ecdf0e6. Do not deploy an older market tree as the M1 or
secure gateway release. Candidate commits and exact checks are recorded privately
in the continuation checkpoint. No production reader has been switched.

The owner confirmed no external drive is available. No external transfer is
scheduled. The internal capture guard still requires about 41.88 GiB free;
roughly 39 GiB additional internal space is needed at the latest measurement
merely to reach that existing guard. Recalculate all-family recovery/restore
workspace separately before activation. Without an adequate destination or
verified internal capacity, stop. Do not trade away unique evidence, sole
backups, integrity proofs or ownership to manufacture headroom.
