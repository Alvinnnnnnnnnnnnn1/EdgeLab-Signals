import type{OpportunityEvaluation}from'../opportunities/engine';
/** Diagnostics over already evaluated rows. No model calls or qualification. */
export function stageCoverage(capturedQuoteSides:number,rows:readonly OpportunityEvaluation[]){
 let modelEvaluatedOpportunities=0,fullyEvaluatedOpportunities=0,missingForecastOpportunities=0;const rejectionReasons:Record<string,number>={};
 for(const r of rows){const scored=!!r.forecastId&&!!r.metrics&&Number.isFinite(r.metrics.probability?.win)&&Number.isFinite(r.metrics.estimatedEV);if(scored)modelEvaluatedOpportunities++;if(scored&&r.gates.every(g=>g.category!=='DATA_IDENTITY_FRESHNESS'||g.pass===true))fullyEvaluatedOpportunities++;if(!r.forecastId)missingForecastOpportunities++;for(const reason of new Set([...(r.authorityError?[r.authorityError]:[]),...r.gates.filter(g=>g.pass===false).map(g=>g.code)]))rejectionReasons[reason]=(rejectionReasons[reason]??0)+1;}
 return{version:'acquisition-evaluation-coverage/1' as const,capturedQuoteSides,evaluationAttempts:rows.length,modelEvaluatedOpportunities,fullyEvaluatedOpportunities,missingForecastOpportunities,rejectionReasons};
}
