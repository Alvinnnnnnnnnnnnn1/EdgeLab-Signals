import type{DatabaseSync}from'node:sqlite';import type{Store}from'../core/store';import{installFence}from'../research/reliability/store';
let check:(()=>void)|null=null;
/** Set only in the owned market execution thread, never in web/read-only use. */
export function setMarketJournalOwner(assert:()=>void){check=assert;}
export function fenceMarketJournal(db:DatabaseSync){if(!check)return db;const holder={db}as Store;installFence(holder,[],undefined,check);return holder.db;}

export function assertMarketJournalOwner(){if(!check)throw Error('OWNED_MARKET_JOURNAL_CONTEXT_REQUIRED');check();}
