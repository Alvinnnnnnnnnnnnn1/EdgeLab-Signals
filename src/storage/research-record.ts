import{hash}from'../core/domain';
/** Deliberately lossy representation of retired non-issuing diagnostics.
 * Never a replacement for an issued CORE decision or original source receipt. */
export function compactResearch(table:string,row:Record<string,any>){
 if(!['opportunities','observations','evaluations','normalization_exclusions'].includes(table))throw Error('UNREVIEWED_RESEARCH_TABLE');
 const b=JSON.parse(row.body),q=b.quote??(['observations','opportunities'].includes(table)?b:null),metrics=b.metrics??{},qualification=b.alternateQualification;
 const scalar=(v:any)=>v===undefined?null:typeof v==='number'&&!Number.isFinite(v)?null:v;
 const small=(v:any)=>v===undefined?null:JSON.stringify(v).length<=2048?v:{omittedVerboseDiagnostic:true,sha256:hash(v)};
 return{format:'retired-research/1',table,rowid:Number(row.rowid),id:row.id,originalBodyHash:hash(b),at:b.at??row.at??row.first_at??null,opportunityId:b.opportunityId??row.opportunity_id??null,issuedId:b.issuedId??null,
  quote:q?{eventId:q.event?.id??null,startsAt:q.event?.startsAt??null,playerId:q.playerId??null,teamId:q.teamId??null,player:q.player??null,prop:q.prop??null,marketKey:q.marketKey??null,line:scalar(q.line),side:q.side??null,odds:scalar(q.decimalOdds),bookmaker:q.bookmaker??null,termsId:q.termsId??null,quotedAt:q.quotedAt??null,retrievedAt:q.retrievedAt??null,expiresAt:q.expiresAt??null,receiptHash:q.source?.hash??null}:null,
  forecastId:b.forecastId??null,forecastHash:b.forecastHash??null,quoteHash:b.quoteHash??null,cohortId:b.cohortId??null,modelVersion:qualification?.projection?.version??b.modelVersion??null,modelId:qualification?.projection?.id??b.modelId??null,policyHash:qualification?.policyHash??b.policyHash??null,
  probability:small(metrics.probability),estimatedEV:scalar(metrics.estimatedEV),conservativeEV:scalar(metrics.conservativeEV),classification:b.classification??null,sourceKind:b.sourceKind??null,authorityError:b.authorityError??null,
  failures:(b.gates??[]).filter((g:any)=>g.pass!==true).map((g:any)=>({code:g.code,category:g.category,pass:g.pass,observed:small(g.observed)})),categories:qualification?.categories??null,actual:scalar(b.actual),outcome:small(b.outcome),identity:b.identity??null,reason:b.reason??null,sourceHash:b.sourceHash??row.source_hash??null};
}
