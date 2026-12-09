# Recovery and disposable storage

Retain one independently verified previous-production recovery point, separately
from active SQLite files. A code rollback must keep current live databases and
post-capture evidence. A previous point is not a current-state backup. Its capture
time must remain explicit even when unchanged proof bindings are reviewed again.

The active M1-only recovery scope is four core databases (source, opportunities,
performance and M1), plus the exact frozen statistical-input cache. The cache
requires its own independent restore, hashes and original lookup-contract proof.
Retired V1.5 and comparator journals belong in independently verified historical
archives; they are not required runtime or rollback databases. Preserve their
original six-role recovery manifests as historical receipts. Do not run the old
six-role capture CLI after retirement or recreate retired model databases to
satisfy it. A fresh unchanged-point review must bind all four raw proofs, the
frozen-input restore, the recorded restore overlay and the sealed retired archive.
A code rollback keeps current live data; it does not restore the older point.

The verifier commits each complete integrity/hash phase independently.
Reuse a phase only while its capture, exact private inode/size/mtime, and proof
bindings remain valid. Never substitute an incomplete phase for integrity proof.
One private child, a maximum 900-second maintenance attempt, explicit admission,
ownership/deadline checks, rate limits, and child cancellation before admission
release keep maintenance bounded. Resume after normal production operation; do
not restart a completed six-file proof set from zero.

Retire a previous point only after its replacement is independently verified and
unique immutable evidence is retained separately. Old recovery manifests and
deployment receipts remain audit evidence. Neither age nor a matching primary key
proves historical row contents redundant. Until a byte/content-level archive or
superset proof exists, an older copy stays on hold, not automatically deleted.

`scripts/maintenance/archive-retired-backup.py` is an operator library for a
reviewed small private backup (maximum 512 MiB). It opens no SQLite connection.
It preserves every original byte in gzip, independently decompresses and compares
the complete original SHA256, writes a durable receipt, and only then permits a
separate guarded unlink of the exact unchanged original. It requires an external
fresh process/dependency/ownership/acquisition/recovery guard. No production or
retained recovery path belongs in its candidate list. Each file has a 120-second
attempt bound, 256 KiB reads and 32 MiB/s pacing. An interrupted current partial
needs explicit review; previously completed file receipts remain reusable.

APFS allocated-byte counts are upper bounds, not exclusive physical ownership.
Use actual filesystem free bytes before and after each retirement. Do not compress
shared clones merely to reduce logical usage: a new compressed copy can consume
more physical storage than unlinking the original would release. Stop a cleanup
category when physical benefit is negligible or cannot be established.

Keep temporary recovery storage to one planned private restore at a time; retire
that scratch only after its independent proof is durable. For staging/build caches,
require an exact reviewed manifest, Git/source reproducibility and no active
process, launchd, frozen-input or rollback reference before removal. Retain unique
operational incidents and immutable decision logs. Do not rotate arbitrary logs or
delete SQLite WAL/SHM. A new deployment should record free bytes, logical active
database sizes, its temporary budget and the canonical recovery pointer; warn on
unexpected physical consumption rather than launching another full backup.

This local rollback policy does not protect against loss of the physical volume,
long-undetected corruption, or unlimited loss of records created after capture.
Independent off-volume archival remains a separate recovery requirement. No
automatic old-backup purge is enabled until evidence-preservation proofs exist.

## Exact historical archive and bounded retirement

For large frozen historical SQLite copies, `evidence-archive.mjs` retains exact
user-table rowids, ordered membership, SQL schemas (including views, indexes and
triggers), typed cells, distinct versions of equal primary keys, original manifest
bytes and prior raw-hash attestations. Gzip cells are transformed only when exact
recompression reproduces their original bytes and hash; preserve the recorded
Node/zlib codec for access. Internal SQLite statistics and free-page layout are
not historical betting evidence and are excluded. This is a logical evidence
archive, not a replacement operational database or a page-identical raw backup.

Export and independent typed-record decoding checkpoint separately. Each source
gets an ordered per-table digest proof. No original is disposable until all its
proofs and provenance are complete and a separate-inode archive restore passes
full integrity and SHA256 equality. `read-evidence.mjs` provides bounded offline
access to the verified original-source/table rows, preserving unknowns and exact
large integers. The archive has no production-read or network capability.

`evidence-retention.mjs` retires at most eight explicitly registered files per
invocation (four by default), after a fresh external production/dependency guard,
no open file descriptors, exact unchanged source signatures and a sealed archive
proof. It writes and fsyncs the authorisation receipt before unlinking. Only then
can inactive source sidecars be retired with their archived main/WAL contents.
Protected live paths and the single previous recovery point are always excluded.
No age-based discovery or recursive arbitrary deletion is permitted. Run only
under the existing production health/deadline/I/O admission controller. A failing
guard stops the private cleanup; completed receipts remain durable and a later
explicit continuation processes only remaining files. Future backups require a
new reviewed allowlist and complete evidence/recovery proofs, never an automatic
assumption that an older database is redundant.

Closed main-file snapshots are read through SQLite's explicit read-only immutable
URI, with their own schema, so archive reads create no WAL/SHM in retained
recovery files. Nonempty committed WALs use ordinary read-only WAL semantics;
unresolved rollback journals block extraction and retirement. Exact main/WAL
identity binding and independent decoded-record verification remain mandatory.

Ordered source-membership digest verification also checkpoints the exact last
rowid/hash, count and digest. Completed per-table proofs are reused unchanged;
an interrupted long source-chain pass resumes rather than rescanning every
previous source. Payload decoding and source-chain proofs remain separate gates.

Preserve the exact Node/zlib decoder as a private compressed runtime capsule,
including its licence, full original/restored hashes and an executable restore
check. Bind that capsule to the final archive seal. This keeps exact transformed
gzip bytes readable after a future runtime upgrade; archive access uses only
built-in modules and does not require a running legacy model or service.

Large-record export and independent decoding target a checkpoint after two
seconds of completed-record work or1,000records, whichever comes first. One
bounded record can take longer. An aborted export clears uncommitted payload
cache entries before the same object resumes; completed proofs remain reusable.
