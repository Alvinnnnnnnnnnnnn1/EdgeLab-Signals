import{BOOKMAKERS}from'../multi-bookmaker/contracts';
import{hash,type Quote,type Terms}from'../core/domain';import type{Store}from'../core/store';import{scopedTerms}from'./terms';
/** Supported identities are not permission: new books also require the pinned,
 * retained book/prop/market settlement review and the stage's finite grant. */
export const V16_BOOKMAKERS=[...BOOKMAKERS,'pointsbetau','unibet','betright','dabble_au','picklebet_au','betr_au','tabtouch']as const;
export function comparisonBooks(extra:readonly string[]=BOOKMAKERS){const books=[...new Set([...BOOKMAKERS,...extra])];if(books.some(b=>!V16_BOOKMAKERS.includes(b as any)))throw Error('UNREVIEWED_BOOKMAKER_IDENTITY');return books;}
export function reviewedAdditionalBook(s:Store,q:Quote,t:Terms,at:string){return!BOOKMAKERS.includes(q.bookmaker as any)&&V16_BOOKMAKERS.includes(q.bookmaker as any)&&scopedTerms(s,at).terms.some(x=>x.bookmaker===q.bookmaker&&x.id===q.termsId&&hash(x)===hash(t));}
