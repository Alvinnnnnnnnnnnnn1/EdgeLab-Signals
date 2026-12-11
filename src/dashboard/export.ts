import type {readBetLog} from '../suggestions/bet-log';
import type {readPerformance} from './performance';
/** Presentation only: export uses the same delivered CORE eligibility as performance.
 * Apply the same immutable-record version attribution used by the dashboard. */
export function versionedExport(log:ReturnType<typeof readBetLog>,data:ReturnType<typeof readPerformance>) {
  const origins=new Map(data.rows.map(r=>[r.id,r.origin]));
  let cumulative=0,settled=0;return{...log,rows:log.rows.filter(r=>origins.has(r.id)).map(r=>{if(r.result!==null){cumulative+=r.profitAUD??0;settled++;}return({...r,cumulativeProfitAUD:cumulative,cumulativeROI:settled?cumulative/(settled*5):null,modelVersion:origins.get(r.id)?.version??'unknown',strategyName:origins.get(r.id)?.strategy?.name,strategyVersion:origins.get(r.id)?.strategy?.strategyVersion,predictionEngineVersion:origins.get(r.id)?.strategy?.predictionEngineVersion,strategyCohortId:origins.get(r.id)?.strategy?.cohortId,acquisitionPolicyVersion:origins.get(r.id)?.strategy?.acquisitionPolicyVersion,qualificationPolicyVersion:origins.get(r.id)?.strategy?.qualificationPolicyVersion});})};
}
