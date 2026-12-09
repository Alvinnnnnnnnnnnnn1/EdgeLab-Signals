# Recovery and disposable storage

Retain one independently verified previous-production recovery point, separately
from active SQLite files. A code rollback must keep current live databases and
post-capture evidence. A previous point is not a current-state backup. Its capture
time must remain explicit even when unchanged proof bindings are reviewed again.

The six-file verifier commits each complete integrity/hash phase independently.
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
