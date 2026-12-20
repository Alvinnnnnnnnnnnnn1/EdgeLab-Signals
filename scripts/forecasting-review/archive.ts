// Read-only, batched reader for the private evidence archive
// (.local/historical-evidence/retired-models.sqlite, written by scripts/maintenance/evidence-archive.mjs).
// It verifies every node exactly as EvidenceArchive.read does (SHA-256 of kind + inflated bytes) and
// decodes cells as EvidenceArchive.decodeCell does, but reads records in short bounded batches instead of
// one long-lived iterator, so no read snapshot is held across batches.
import { createHash } from 'node:crypto';
import { gzipSync, inflateRawSync } from 'node:zlib';
import type { ReadOnlyDb } from './ro';

const LIMIT = 64 * 1024 ** 2;
const sha = (b: Buffer) => createHash('sha256').update(b).digest();

export interface ArchivedRow { ordinal: string; values: Record<string, string | null> }

export class ArchiveReader {
  nodeReads = 0;
  constructor(private db: ReadOnlyDb) {}

  private read(id: Buffer): Buffer {
    const n = this.db.get<{ kind: string; size: number; body: Uint8Array }>('SELECT kind, size, body FROM nodes WHERE hash=?', id);
    this.nodeReads++;
    if (!n) throw Error('MISSING_ARCHIVED_PAYLOAD');
    if (Number(n.size) > LIMIT) throw Error('BOUNDED_ARCHIVE_NODE_REQUIRED');
    const data = inflateRawSync(Buffer.from(n.body), { maxOutputLength: LIMIT });
    if (data.length !== Number(n.size) || !sha(Buffer.concat([Buffer.from(n.kind), data])).equals(id)) throw Error('ARCHIVED_PAYLOAD_HASH_MISMATCH');
    if (n.kind === 'r') return data;
    if (n.kind !== 'l' || data.length % 32) throw Error('ARCHIVE_NODE_FORMAT');
    const parts: Buffer[] = []; for (let i = 0; i < data.length; i += 32) parts.push(this.read(data.subarray(i, i + 32)));
    return Buffer.concat(parts);
  }

  decodeCell(d: any): Buffer {
    if (d.t === 'null') return Buffer.alloc(0);
    if (d.t === 'integer') return Buffer.from(d.value);
    if (d.t === 'real') return Buffer.from(d.value, 'hex');
    let raw = this.read(Buffer.from(d.root, 'hex'));
    if (d.gzipLevel !== undefined) { raw = gzipSync(raw, { level: d.gzipLevel }); if (sha(raw).toString('hex') !== d.gzipSHA256) throw Error('ARCHIVE_GZIP_CODEC_NOT_EXACT'); }
    if (raw.length !== d.size) throw Error('EXACT_ARCHIVED_CELL_LENGTH');
    return raw;
  }

  /** Source metadata and the table's column names; requires a verified proof for the table. */
  source(sourceId: number, table: string) {
    const s = this.db.get<{ id: number; family: string; state: string; schema_json: string }>('SELECT id, family, state, schema_json FROM sources WHERE id=?', sourceId);
    if (!s || !['verified', 'retired'].includes(s.state) || !this.db.get('SELECT 1 AS ok FROM proofs WHERE source_id=? AND table_name=?', sourceId, table)) throw Error('VERIFIED_ACCESS_REQUIRED');
    const columns: string[] | undefined = JSON.parse(s.schema_json).find((t: any) => t.name === table)?.columns;
    if (!columns) throw Error('UNKNOWN_ARCHIVED_TABLE');
    return { id: s.id, family: s.family, columns };
  }

  /** One bounded batch of a source's rows after the (ordinal, row_hash) cursor. Call inside a short read transaction. */
  batch(src: { id: number; family: string; columns: string[] }, table: string, after: { ordinal: string; rowHash: Buffer } | null, limit = 100) {
    const rows = after
      ? this.db.all<{ ordinal: number | bigint; row_hash: Uint8Array; descriptor: string; sources: Uint8Array }>('SELECT ordinal, row_hash, descriptor, sources FROM records WHERE family=? AND table_name=? AND (ordinal, row_hash) > (?, ?) ORDER BY ordinal, row_hash LIMIT ?', src.family, table, BigInt(after.ordinal), after.rowHash, limit)
      : this.db.all<{ ordinal: number | bigint; row_hash: Uint8Array; descriptor: string; sources: Uint8Array }>('SELECT ordinal, row_hash, descriptor, sources FROM records WHERE family=? AND table_name=? ORDER BY ordinal, row_hash LIMIT ?', src.family, table, limit);
    const out: ArchivedRow[] = [];
    for (const r of rows) {
      const bits = Buffer.from(r.sources); if (!(bits[src.id >> 3] & (1 << (src.id & 7)))) continue;
      const d = JSON.parse(r.descriptor);
      out.push({ ordinal: String(r.ordinal), values: Object.fromEntries(src.columns.map((name, i) => { const c = d.cells[i]; return [name, c.t === 'null' ? null : this.decodeCell(c).toString('utf8')]; })) });
    }
    const last = rows.at(-1);
    return { rows: out, next: last ? { ordinal: String(last.ordinal), rowHash: Buffer.from(last.row_hash) } : null, scanned: rows.length };
  }
}
