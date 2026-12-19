import {hash,ms,type Quote} from '../core/domain';
/** Acquisition trigger only. It never changes a recommendation threshold. */
export function materialPriceChange(before:Quote,after:Quote){const key=(q:Quote)=>hash([q.event,q.playerId,q.teamId,q.prop,q.marketKey??null,q.line,q.side,q.bookmaker,q.termsId]);return !before.source.simulated&&!after.source.simulated&&key(before)===key(after)&&ms(after.quotedAt)>ms(before.quotedAt)&&Math.abs(after.decimalOdds/before.decimalOdds-1)>=.05;}
