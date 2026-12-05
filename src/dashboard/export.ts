import type {readBetLog} from '../suggestions/bet-log';
import type {readPerformance} from './performance';
/** Presentation only: export uses the same delivered CORE eligibility as performance.
 * Apply the same immutable-record version attribution used by the dashboard. */
export function versionedExport(log:ReturnType<typeof readBetLog>,data:ReturnType<typeof readPerformance>) {
  const origins=new Map(data.rows.map(r=>[r.id,r.origin.version]));
  return{...log,rows:log.rows.map(r=>({...r,modelVersion:origins.get(r.id)??'unknown'}))};
}
