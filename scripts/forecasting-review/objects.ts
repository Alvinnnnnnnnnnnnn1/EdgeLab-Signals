// Read-only expansion of EdgeLab compact storage records ($edgelabRef /
// $edgelabStorage, see src/storage/database.mjs) through a ReadOnlyDb.
// Every object is verified exactly as production verifies it: the payload
// hash, the decoded logical size and the SHA-256 of the expanded JSON.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { ReadOnlyDb } from './ro';

const ROOT = '$edgelabStorage', REF = '$edgelabRef', LIMIT = 64 * 1024 * 1024;
const sha = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');

export class ObjectReader {
  private cache = new Map<string, string>();
  private cacheBytes = 0;
  reads = 0;
  constructor(private db: ReadOnlyDb, private maxCacheBytes = 32 * 1024 * 1024) {}

  private object(id: string, trail: Set<string>): string {
    if (!/^[a-f0-9]{64}$/.test(id) || trail.has(id) || trail.size >= 64) throw Error('STORAGE_OBJECT_REFERENCE_INVALID');
    const hit = this.cache.get(id); if (hit !== undefined) return hit;
    const r = this.db.get<{ payload: Uint8Array; encoded_sha: string; logical_bytes: number }>('SELECT payload, encoded_sha, logical_bytes FROM edgelab_objects WHERE id=?', id);
    this.reads++;
    if (!r) throw Error('STORAGE_OBJECT_MISSING:' + id);
    if (r.logical_bytes > LIMIT || sha(r.payload) !== r.encoded_sha) throw Error('STORAGE_OBJECT_CORRUPT');
    const next = new Set(trail); next.add(id);
    const raw = JSON.stringify(this.expand(JSON.parse(gunzipSync(r.payload, { maxOutputLength: LIMIT }).toString('utf8')), next));
    if (Buffer.byteLength(raw) !== r.logical_bytes || sha(raw) !== id) throw Error('STORAGE_OBJECT_HASH_MISMATCH');
    if (raw.length <= 4 * 1024 * 1024) {
      if (this.cacheBytes + raw.length > this.maxCacheBytes) { this.cache.clear(); this.cacheBytes = 0; }
      this.cache.set(id, raw); this.cacheBytes += raw.length;
    }
    return raw;
  }

  expand(value: unknown, trail = new Set<string>()): any {
    if (!value || typeof value !== 'object') return value;
    if (!Array.isArray(value)) { const keys = Object.keys(value); if (keys.length === 1 && typeof (value as any)[REF] === 'string') return JSON.parse(this.object((value as any)[REF], trail)); }
    if (Array.isArray(value)) return value.map(v => this.expand(v, trail));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.expand(v, trail)]));
  }

  /** Decodes one stored body, verifying the record envelope when present. */
  decode(raw: string): any {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object') return value;
    const meta = value[ROOT];
    if (!meta) return this.expand(value);
    if (meta.version !== 2 || !Number.isSafeInteger(meta.logicalBytes) || meta.logicalBytes < 0 || meta.logicalBytes > LIMIT) throw Error('STORAGE_RECORD_VERSION_OR_SIZE');
    delete value[ROOT];
    const expanded = this.expand(value), text = JSON.stringify(expanded);
    if (Buffer.byteLength(text) !== meta.logicalBytes || sha(text) !== meta.sha256) throw Error('STORAGE_RECORD_HASH_MISMATCH');
    return expanded;
  }
}
