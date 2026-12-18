import{hash}from'../core/domain';
/** Frozen paper research allocation, not a forecast calibration or cash plan.
 * Identical for A/B; coefficients are engineering risk limits, not outcome-fit. */
export const SHADOW_ALLOCATION=Object.freeze({version:'bounded-paper-allocation/1',fractionalKelly:.05,maximumCapitalFraction:.005,maximumStakeCents:10000,rounding:'DOWN_TO_CENT',minimumStakeCents:0,benchmarkStakeCents:500,uses:'existing positive conservative net EV; current simulated capital and unreserved funds',automaticOptimisation:false});
export const SHADOW_ALLOCATION_HASH=hash(SHADOW_ALLOCATION);
export function paperAllocation(balanceCents:number,availableCents:number,odds:number,conservativeEV:number){if(![balanceCents,availableCents].every(Number.isSafeInteger)||availableCents<0||!Number.isFinite(odds)||odds<1.75||!Number.isFinite(conservativeEV))throw Error('INVALID_PAPER_ALLOCATION_INPUT');const capital=Math.max(0,balanceCents),fraction=Math.max(0,conservativeEV)/(odds-1)*SHADOW_ALLOCATION.fractionalKelly,stakeCents=Math.max(0,Math.floor(Math.min(availableCents,SHADOW_ALLOCATION.maximumStakeCents,capital*SHADOW_ALLOCATION.maximumCapitalFraction,capital*fraction)));return{policyHash:SHADOW_ALLOCATION_HASH,balanceBeforeCents:balanceCents,availableBeforeCents:availableCents,odds,conservativeEV,stakeCents};}
export type PaperAllocation=ReturnType<typeof paperAllocation>;
