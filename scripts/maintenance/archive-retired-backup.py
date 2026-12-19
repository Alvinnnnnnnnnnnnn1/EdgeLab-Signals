"""Lossless, bounded retirement of explicitly reviewed *private* old backups.

No database connection, live-file discovery, recursive deletion, or production
configuration changes. The operator supplies a fresh external safety guard.
One verified previous-production recovery point must be retained separately.
"""
import gzip
import hashlib
import json
import os
import pathlib
import time

CHUNK = 256 * 1024


def file_sha(path, guard):
    digest = hashlib.sha256()
    start, n = time.monotonic(), 0
    with path.open('rb') as f:
        while data := f.read(CHUNK):
            if time.monotonic()-start > 120:
                raise TimeoutError('BOUNDED_ARCHIVE_HASH_EXPIRED')
            guard()
            digest.update(data)
            n += len(data)
            time.sleep(max(0, min(.1, n/(32*1024**2)-(time.monotonic()-start))))
    return digest.hexdigest()


def signature(path):
    s = path.stat()
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns]


def save(path, value):
    tmp = path.with_suffix(path.suffix + '.tmp')
    with tmp.open('w') as f:
        json.dump(value, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    tmp.chmod(0o600)
    os.replace(tmp, path)


def archive(source, destination, expected_sha, guard, *, timeout=120, rate=32*1024**2):
    """A checkpoint is a fully independently decompressed and hashed file.

    Every byte is preserved, including evidence unknown to the current schema.
    An interrupted current file is retried; completed files need no recompress.
    Deletion is a separate operation, after a fresh ownership/dependency guard.
    """
    source, destination = pathlib.Path(source), pathlib.Path(destination)
    if source.is_symlink() or destination.is_symlink() or not source.is_file():
        raise ValueError('REGULAR_PRIVATE_BACKUP_REQUIRED')
    if len(expected_sha) != 64 or any(c not in '0123456789abcdef' for c in expected_sha):
        raise ValueError('VERIFIED_ORIGINAL_SHA256_REQUIRED')
    if not 0 < timeout <= 120 or not 0 < rate <= 32*1024**2:
        raise ValueError('BOUNDED_RESOURCE_LIMIT_REQUIRED')
    if destination.exists():
        raise ValueError('ARCHIVE_EXISTS_REVIEW_RECEIPT_BEFORE_RESUME')
    guard()
    before = signature(source)
    if before[2] > 512*1024**2:
        raise ValueError('SMALL_ARCHIVE_LIMIT_EXCEEDED')
    for suffix in ('-wal', '-shm', '-journal'):
        if pathlib.Path(str(source) + suffix).exists():
            raise ValueError('PRIVATE_BACKUP_HAS_SQLITE_SIDECAR')
    start = time.monotonic()
    partial = destination.with_suffix(destination.suffix + '.partial')
    if partial.exists():
        raise ValueError('INTERRUPTED_PARTIAL_REQUIRES_EXPLICIT_REVIEW')
    digest = hashlib.sha256()
    n = 0

    def checkpoint():
        if time.monotonic() - start >= timeout:
            raise TimeoutError('BOUNDED_ARCHIVE_ATTEMPT_EXPIRED')
        guard()

    with partial.open('xb') as output:
        partial.chmod(0o600)
        with source.open('rb') as original, gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0, compresslevel=1) as compressed:
            while data := original.read(CHUNK):
                checkpoint()
                compressed.write(data)
                digest.update(data)
                n += len(data)
                time.sleep(max(0, min(.1, n/rate-(time.monotonic()-start))))
        output.flush()
        os.fsync(output.fileno())
    if digest.hexdigest() != expected_sha or signature(source) != before:
        raise ValueError('ORIGINAL_BACKUP_CHANGED_OR_WRONG_HASH')
    # Independent reopen, full gzip CRC and decompressed SHA verification.
    restored = hashlib.sha256()
    restored_n = 0
    with gzip.open(partial, 'rb') as restored_file:
        while data := restored_file.read(CHUNK):
            checkpoint()
            restored.update(data)
            restored_n += len(data)
            time.sleep(max(0, min(.1, (n+restored_n)/rate-(time.monotonic()-start))))
    if restored.hexdigest() != expected_sha or restored_n != n:
        raise ValueError('INDEPENDENT_ARCHIVE_RESTORE_MISMATCH')
    checkpoint()
    if signature(source) != before:
        raise ValueError('SOURCE_CHANGED_BEFORE_ARCHIVE_COMMIT')
    os.replace(partial, destination)
    receipt = {'source': str(source), 'sourceSignature': before, 'originalSHA256': expected_sha,
               'archive': str(destination), 'archiveSignature': signature(destination),
               'archiveSHA256': file_sha(destination, checkpoint),
               'originalBytes': n, 'compressedBytes': destination.stat().st_size,
               'independentFullDecompressionVerified': True, 'integrityRequirementUnchanged': True,
               'elapsedSeconds': time.monotonic()-start, 'originalRetired': False}
    save(destination.with_suffix(destination.suffix+'.json'), receipt)
    return receipt


def retire(receipt, guard):
    """Only the exact original represented by a verified, unchanged archive."""
    source, destination = pathlib.Path(receipt['source']), pathlib.Path(receipt['archive'])
    guard()
    if not receipt.get('independentFullDecompressionVerified') or receipt.get('originalRetired'):
        raise ValueError('VERIFIED_UNRETIRED_ARCHIVE_REQUIRED')
    if source.is_symlink() or destination.is_symlink() or signature(source) != receipt['sourceSignature'] or signature(destination) != receipt['archiveSignature']:
        raise ValueError('REVIEWED_FILES_CHANGED')
    if any(pathlib.Path(str(source)+s).exists() for s in ('-wal', '-shm', '-journal')):
        raise ValueError('SQLITE_SIDECAR_APPEARED')
    if file_sha(destination, guard) != receipt['archiveSHA256']:
        raise ValueError('ARCHIVE_CHANGED')
    guard()
    source.unlink()
    receipt['originalRetired'] = True
    save(destination.with_suffix(destination.suffix+'.json'), receipt)
    return receipt
