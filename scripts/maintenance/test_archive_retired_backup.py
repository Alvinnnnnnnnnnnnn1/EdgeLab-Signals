import importlib.util
import hashlib
import gzip
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('archiver', pathlib.Path(__file__).with_name('archive-retired-backup.py'))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='TEST_ONLY_archive_')
        self.addCleanup(self.tmp.cleanup)
        self.source = pathlib.Path(self.tmp.name)/'TEST_ONLY_private_backup.sqlite'
        self.source.write_bytes(b'TEST_ONLY historical evidence\x00'*1000)
        self.sha = hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.dest = self.source.with_suffix('.sqlite.gz')

    def archive(self, guard=lambda: None, **kw):
        return a.archive(self.source, self.dest, self.sha, guard, **kw)

    def test_lossless_independent_restore_and_explicit_retirement(self):
        original = self.source.read_bytes()
        receipt = self.archive()
        self.assertTrue(self.source.exists())
        self.assertEqual(gzip.decompress(self.dest.read_bytes()), original)
        a.retire(receipt, lambda: None)
        self.assertFalse(self.source.exists())
        self.assertTrue(receipt['originalRetired'])

    def test_wrong_recorded_hash_keeps_original(self):
        self.sha = '0'*64
        with self.assertRaisesRegex(ValueError, 'WRONG_HASH'):
            self.archive()
        self.assertTrue(self.source.exists())
        self.assertFalse(self.dest.exists())

    def test_ownership_guard_loss_keeps_original(self):
        def lost():
            raise RuntimeError('TEST_ONLY_OWNER_CHANGED')
        with self.assertRaisesRegex(RuntimeError, 'OWNER_CHANGED'):
            self.archive(lost)
        self.assertTrue(self.source.exists())

    def test_changed_archive_cannot_retire_original(self):
        receipt = self.archive()
        self.dest.write_bytes(b'TEST_ONLY corruption')
        with self.assertRaisesRegex(ValueError, 'CHANGED'):
            a.retire(receipt, lambda: None)
        self.assertTrue(self.source.exists())

    def test_changed_original_cannot_be_removed(self):
        receipt = self.archive()
        self.source.write_bytes(b'TEST_ONLY new evidence')
        with self.assertRaisesRegex(ValueError, 'CHANGED'):
            a.retire(receipt, lambda: None)

    def test_sqlite_sidecar_prevents_archival(self):
        pathlib.Path(str(self.source)+'-wal').touch()
        with self.assertRaisesRegex(ValueError, 'SIDECAR'):
            self.archive()

    def test_unreviewed_partial_and_unbounded_limits_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'BOUNDED'):
            self.archive(timeout=121)
        self.dest.with_suffix('.gz.partial').touch()
        with self.assertRaisesRegex(ValueError, 'PARTIAL'):
            self.archive()

    def test_failed_retirement_guard_preserves_both_copies(self):
        receipt = self.archive()
        def lost():
            raise RuntimeError('TEST_ONLY_PROTECTED_ACQUISITION')
        with self.assertRaises(RuntimeError):
            a.retire(receipt, lost)
        self.assertTrue(self.source.exists())
        self.assertTrue(self.dest.exists())


if __name__ == '__main__':
    unittest.main()
