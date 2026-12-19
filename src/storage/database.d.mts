import { DatabaseSync as NativeDatabase } from 'node:sqlite';
export * from 'node:sqlite';
export type DatabaseSync = NativeDatabase;
export const DatabaseSync: typeof NativeDatabase;
export function activateCompactStorage(db: NativeDatabase, authorize: () => void): void;
export function suspendCompactWrites(db: NativeDatabase, authorize: () => void): void;
export function storageMetrics(db: NativeDatabase): { version: number; compactWrites: boolean; days: Record<string, unknown>[] };
export function compactLegacyBatch(db: NativeDatabase, table:string, afterRowid:number, authorize:()=>void, limit?:number): {cursor:number;examined:number;rewritten:number;already:number;noncanonical:number;logicalBytes:number;inlineBytes:number;originalSHA256:string;reopenedSHA256:string};
