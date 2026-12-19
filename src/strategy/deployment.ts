import type{EfficientStore}from'../research/reliability/store';
import{alternateDeploymentGate}from'../alternate-policy/deployment';import{ALTERNATE_POLICY_HASH}from'../alternate-policy/policy';import{UNIFIED_POLICY,UNIFIED_POLICY_HASH}from'./unified';
/** Reuse every original ownership, drain, deadline, delivery and financial
 * predicate. The base numerical/injury policy is frozen. Only the explicit
 * owner-authorised exact-price market-family extension has a new contract. */
export function unifiedDeploymentGate(s:EfficientStore,at:string,afterStop:boolean,sourcePID:number,policyHash:string,maintenanceToken?:string){
 if(policyHash!==UNIFIED_POLICY_HASH||!UNIFIED_POLICY.paperOnly||UNIFIED_POLICY.minimumCoreDecimalOdds!==1.75||UNIFIED_POLICY.praCore||UNIFIED_POLICY.dmiAdjustment||UNIFIED_POLICY.minutesCandidateCoreGate)throw Error('UNIFIED_EXACT_RELEASE_CONTRACT_REQUIRED');
 const safety=alternateDeploymentGate(s,at,afterStop,sourcePID,ALTERNATE_POLICY_HASH,maintenanceToken);
 return{...safety,scope:'OWNER_REVIEWED_UNIFIED_STANDARD_ALTERNATE_OVER_UNDER; ORIGINAL_NUMERICS_INJURY_MODELS_AND_ALL_SAFETY_PREDICATES_PRESERVED',baseQualificationHash:ALTERNATE_POLICY_HASH,policyHash};
}
