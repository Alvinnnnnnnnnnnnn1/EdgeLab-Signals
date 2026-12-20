import{SHRINKAGE_POLICY_HASH,SHRUNK_STRATEGY_VERSION,ALT_SUSPENSION_POLICY_HASH,ALT_SUSPENDED_STRATEGY_VERSION,STAKED_STRATEGY_VERSION}from'../alternate-policy/shrinkage-policy';import{STAKE_POLICY_HASH}from'../alternate-policy/stake-policy';
/** Owner-versioned selection policy. Statistical engine and acquisition schedule
 * are independent; historical records retain their own original versions. */
export const MIN_CORE_ODDS=1.75;
export const M2_STRATEGY=Object.freeze({name:'M2',version:'M2/2.0.1',acquisitionPolicy:'120-60-30-15',minimumCoreDecimalOdds:MIN_CORE_ODDS,predictionEngineVersion:'projection-first-rate-minutes/1.0.1',qualificationPolicyVersion:'M2/core-1.75/unchanged-alt6',paperOnly:true}as const);
export function assertCoreEnvironment(){const value=process.env.MIN_CORE_DECIMAL_ODDS;if(value!==undefined&&Number(value)!==MIN_CORE_ODDS)throw Error('M2_MINIMUM_ENVIRONMENT_CONFLICT');}

export const UNIFIED_STRATEGY=Object.freeze({...M2_STRATEGY,version:'M2/2.1.0',qualificationPolicyVersion:'M2/unified-core-1.75/1'}as const);
/** M2 v2.2.0 (owner decision 20 Dec 2026): v2.1.0 plus fixed-weight E6 shrinkage of each estimated edge towards the de-vigged same-book price before the EV gates. */
export const SHRUNK_STRATEGY=Object.freeze({...UNIFIED_STRATEGY,version:SHRUNK_STRATEGY_VERSION,qualificationPolicyVersion:'M2/unified-core-1.75-e6/1',shrinkagePolicyHash:SHRINKAGE_POLICY_HASH}as const);
export const ALT_SUSPENDED_STRATEGY=Object.freeze({...SHRUNK_STRATEGY,version:ALT_SUSPENDED_STRATEGY_VERSION,qualificationPolicyVersion:'M2/unified-core-1.75-e6-standard-only/1',altSuspensionPolicyHash:ALT_SUSPENSION_POLICY_HASH}as const);
/** M2 v2.2.2 (owner decision 20 Dec 2026): v2.2.1 selection plus the fixed suggested-stake rule and per-fixture cap (analytical record only). */
export const STAKED_STRATEGY=Object.freeze({...ALT_SUSPENDED_STRATEGY,version:STAKED_STRATEGY_VERSION,qualificationPolicyVersion:'M2/unified-core-1.75-e6-standard-only-staked/1',stakePolicyHash:STAKE_POLICY_HASH}as const);
export const UNIFIED_STRATEGY_VERSIONS=['M2/2.1.0',SHRUNK_STRATEGY_VERSION,ALT_SUSPENDED_STRATEGY_VERSION,STAKED_STRATEGY_VERSION] as const;
export const knownM2Strategy=(value:any)=>[M2_STRATEGY,UNIFIED_STRATEGY,SHRUNK_STRATEGY,ALT_SUSPENDED_STRATEGY,STAKED_STRATEGY].find(s=>s.version===value?.version||s.version===value?.strategyVersion);
