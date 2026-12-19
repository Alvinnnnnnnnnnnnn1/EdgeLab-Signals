/** Owner-versioned selection policy. Statistical engine and acquisition schedule
 * are independent; historical records retain their own original versions. */
export const MIN_CORE_ODDS=1.75;
export const M2_STRATEGY=Object.freeze({name:'M2',version:'M2/2.0.1',acquisitionPolicy:'120-60-30-15',minimumCoreDecimalOdds:MIN_CORE_ODDS,predictionEngineVersion:'projection-first-rate-minutes/1.0.1',qualificationPolicyVersion:'M2/core-1.75/unchanged-alt6',paperOnly:true}as const);
export function assertCoreEnvironment(){const value=process.env.MIN_CORE_DECIMAL_ODDS;if(value!==undefined&&Number(value)!==MIN_CORE_ODDS)throw Error('M2_MINIMUM_ENVIRONMENT_CONFLICT');}

export const UNIFIED_STRATEGY=Object.freeze({...M2_STRATEGY,version:'M2/2.1.0',qualificationPolicyVersion:'M2/unified-core-1.75/1'}as const);
export const knownM2Strategy=(value:any)=>[M2_STRATEGY,UNIFIED_STRATEGY].find(s=>s.version===value?.version||s.version===value?.strategyVersion);
