/** Display identities derive only from immutable issued lineage. Engine IDs stay intact. */
export const PUBLIC_MODELS=[{id:'M2/2.1.0',label:'M2 v2.1.0 Unified'},{id:'M2/2.0.1',label:'M2 v2.0.1'},{id:'M2/2.0.0',label:'M2 v2.0.0'}]as const;
export function publicModel(o:{version:string|null;strategy?:{name:string;strategyVersion:string}|null}){return o.strategy?.name==='M2'?o.strategy.strategyVersion:o.version;}
export function modelName(id:string|null){if(!id)return 'Legacy Models';if(id.startsWith('M2/'))return id.replace('M2/','M2 v');if(id==='M1')return 'M1';if(id.startsWith('pooled-minutes-rate/'))return 'Minutes & Role Model';if(id.startsWith('projection-first-rate-minutes/'))return 'Minutes & Role Model';if(/three|3pm/i.test(id))return 'Three-Point Model';return 'Research Model';}
