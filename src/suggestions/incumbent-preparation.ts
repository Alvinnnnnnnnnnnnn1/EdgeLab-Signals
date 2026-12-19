import type{Store}from'../core/store';import{hash}from'../core/domain';import{generateExperimentalForecasts}from'./forecasts';
/** Populate absent 3PM templates with the EXISTING frozen legacy generator.
 * The normal incumbent refresh and injury/role checks still run afterwards.
 * This never routes M1 threes or regenerates a present immutable template. */
function templateFingerprint(s:Store,event:unknown,expected:string){return hash([event,expected,s.db.prepare('SELECT max(rowid)n FROM logs').get()!.n,s.get<any>('live:roster-complete')?.at]);}
export function prepareIncumbentTemplate(s:Store,eventId:string,at:string,clock=()=>at){
 const marker=s.get<any>('production:m1-trial');if(!marker?.enabled)return null;const expected=marker.protocol?.originalArtifacts?.threes;if(!expected)throw Error('FROZEN_INCUMBENT_ARTIFACT_REQUIRED');const fixture=s.get<any>('live:fixture:'+eventId.split(':').at(-1));if(!fixture)return null;
 const fingerprint=templateFingerprint(s,fixture.event,expected),key='incumbent:preparation:'+hash(fixture.event),prior=s.get<any>(key);if(prior?.fingerprint===fingerprint&&prior.complete)return prior;
 const result=generateExperimentalForecasts(s,eventId,at,clock,{props:['threes'],maxNewRecords:4,budgetMs:2000,expectedArtifacts:{threes:expected}});const value={at:clock(),fingerprint,...result};s.set(key,value);return value;
}

/** Cheap admission decision; expensive legacy computation belongs only in the
 * existing cached child, never the acquisition/lease-owning execution thread. */
export function nextIncumbentPreparation(s:Store,at:string){
 const marker=s.get<any>('production:m1-trial');if(!marker?.enabled||!marker.protocol?.originalArtifacts?.threes)return null;
 const rows=s.db.prepare("SELECT value FROM meta WHERE key LIKE 'live:fixture:%'").all().map(r=>JSON.parse(String(r.value))).filter(f=>f.status==='scheduled'&&Date.parse(f.event.startsAt)>Date.parse(at)+120000&&Date.parse(f.event.startsAt)<=Date.parse(at)+48*3600000).sort((a,b)=>Date.parse(a.event.startsAt)-Date.parse(b.event.startsAt));
 const pending=rows.filter(f=>{const prior=s.get<any>('incumbent:preparation:'+hash(f.event));return!prior?.complete||prior.fingerprint!==templateFingerprint(s,f.event,marker.protocol.originalArtifacts.threes);});if(!pending.length)return null;
 const cursor=Number(s.get('incumbent:preparation-cursor')??0);return pending[cursor%pending.length].event.id as string;
}
