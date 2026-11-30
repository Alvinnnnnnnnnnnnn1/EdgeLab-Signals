/** Offline audit only. Reads immutable private exports, never opens production DBs. */
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {hash,props,type Prop} from '../src/core/domain';
import {unknownMetadata} from '../src/research/dataset';
import {exampleFactory} from '../src/model-engineering/experiment';
import {latestRows,type RetainedRow} from '../src/model-engineering/data';
import {fitM1,predictM1,m1Minutes,roleBand,type M1Artifact,type TrainingExample} from '../src/model-engineering/m1';
import {negativeBinomial,summary} from '../src/research/distributions';
import {predict,modelSpec} from '../src/research/models';
import {fitCDF,calibratePMF} from '../src/model-engineering/calibration';
import {scoreOne} from '../src/research/scoring';
import {thresholds} from '../src/research/experiment';
globalThis.fetch=async()=>{throw Error('OFFLINE_NETWORK_FORBIDDEN');};
for(const k of Object.keys(process.env))if(/API_KEY|TELEGRAM|TOKEN|SECRET/.test(k))delete process.env[k];
const dir=resolve(process.argv[2]!),start=performance.now();
assert(dir.endsWith('/.local/critical-audit-20261130'));
const rows:RetainedRow[]=readFileSync(resolve(dir,'source-logs.jsonl'),'utf8').trim().split('\n').map(s=>{const x=JSON.parse(s),log=JSON.parse(x.body);return{log,metadata:log.research??unknownMetadata(),ref:{id:x.id,bodyHash:hash(x.body)}};});
const latest=latestRows(rows,'2026-11-23T00:00:00.000Z','retrospective').filter(r=>r.log.event.league==='NBA');
const make=exampleFactory(rows,'retrospective'),data=Object.fromEntries(props.map(p=>[p,latest.flatMap(r=>{const e=make(r,p);return e?[e]:[];})])) as Record<Prop,TrainingExample[]>;
const dates=[...new Set(data.points.map(e=>e.row.log.event.startsAt.slice(0,10)))].sort();assert(dates.length>=40);
const d=(e:TrainingExample)=>e.row.log.event.startsAt.slice(0,10),avg=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length;
// Exact native M1 rate/count path, changing only exponential history half-life.
function decay(e:TrainingExample,a:M1Artifact,halfLife:number){
 const f=e.f,prior=a.priors[f.prop],h=f.history.slice(-60),w=h.map((_,i)=>2**(-(h.length-1-i)/halfLife)),exposure=h.reduce((s,r,i)=>s+r.log.minutes!*w[i],0),total=h.reduce((s,r,i)=>s+r.log.stats[f.prop]!*w[i],0),alpha=total+prior.priorMinutes*a.roleRates[f.prop][roleBand(f.minutes)],rate=alpha/(exposure+prior.priorMinutes),minutes=m1Minutes(f,a),center=summary(minutes).mean,pmf=Array(501).fill(0)as number[];
 minutes.forEach((weight,m)=>{if(!weight)return;const mu=rate*Math.exp(prior.minuteSlope*(m-center))*m,p=negativeBinomial(mu,mu+mu**2*(prior.excess+1/Math.max(.01,alpha)));p.forEach((mass,k)=>pmf[k]+=weight*mass);});summary(pmf);return pmf;
}
const results:any[]=[];const folds:any[]=[];
for(let fold=0;fold<3;fold++){
 const testIndex=dates.length-18+fold*6,calDates=dates.slice(testIndex-12,testIndex-4),selectDates=dates.slice(testIndex-4,testIndex),testDates=dates.slice(testIndex,testIndex+6),trainBefore=calDates[0];
 const train=Object.fromEntries(props.map(p=>[p,data[p].filter(e=>d(e)<trainBefore)]))as typeof data;
 const at=JSON.parse(readFileSync(resolve(dir,'export-manifest.json'),'utf8')).at,artifact=fitM1(train,trainBefore+'T00:00:00.000Z','retrospective','offline-critical-audit',at,at);
 const rec:any={fold,trainBefore,trainDates:artifact.trainingDates.length,trainingRows:artifact.trainingRows,artifactId:artifact.id,calDates,selectDates,testDates,props:{}};
 for(const p of props){
  const base=(e:TrainingExample)=>predictM1(e.f,artifact)!;
  const cal=data[p].filter(e=>calDates.includes(d(e))).map(e=>({date:d(e),y:e.y,pmf:base(e).pmf}));
  const calibration=fitCDF(cal,'platt',selectDates[0]+'T00:00:00.000Z');
  const candidates=['last5','last10','ewa','season-shrunk','M1','decay5','decay30','pointMinutes',...(p==='threes'?['attempts']:[]),...(calibration?['platt']:[])];
  const compute=(e:TrainingExample)=>{
   const native=base(e),identity=decay(e,artifact,10);assert(Math.max(...native.pmf.map((x,i)=>Math.abs(x-identity[i])))<1e-12,'Research path must equal native at halfLife10');
   const minutes=Array(76).fill(0)as number[],lo=Math.floor(native.minutesMean),hi=Math.ceil(native.minutesMean);minutes[lo]=hi===lo?1:hi-native.minutesMean;if(hi!==lo)minutes[hi]=native.minutesMean-lo;
   const pmfs:Record<string,number[]|null>={M1:native.pmf,decay5:decay(e,artifact,5),decay30:decay(e,artifact,30),pointMinutes:predictM1(e.f,artifact,{minutesPMF:minutes})!.pmf};
   for(const c of ['last5','last10','ewa','season-shrunk']as const)pmfs[c]=predict(e.f,modelSpec(c))!.pmf;
   if(p==='threes')pmfs.attempts=predictM1(e.f,artifact,{attempts:true})?.pmf??null;
   if(calibration)pmfs.platt=calibratePMF(native.pmf,calibration);
   const m=summary(native.minutesPMF),cover=Number(e.minutes>=m.low&&e.minutes<=m.high),mass=native.minutesPMF.slice(m.low,m.high+1).reduce((s,x)=>s+x,0);
   return{pmfs,minutes:{mae:Math.abs(native.minutesMean-e.minutes),bias:native.minutesMean-e.minutes,coverage80:cover,mass80:mass}};
  };
  const selection:Record<string,number[]>={},failures:Record<string,number>={};for(const c of candidates)selection[c]=[];
  for(const e of data[p].filter(e=>selectDates.includes(d(e)))){const v=compute(e);for(const c of candidates){if(!v.pmfs[c]){failures[c]=(failures[c]??0)+1;continue;}selection[c].push(scoreOne(v.pmfs[c]!,e.y,thresholds.NBA[p]).crps);}}
  const winner=candidates.filter(c=>selection[c].length).sort((a,b)=>avg(selection[a])-avg(selection[b])||a.localeCompare(b))[0];let targets=0,complete=0;
  for(const e of data[p].filter(e=>testDates.includes(d(e)))){
   targets++;const v=compute(e);if(candidates.some(c=>!v.pmfs[c])){for(const c of candidates)if(!v.pmfs[c])failures[c]=(failures[c]??0)+1;continue;}complete++;
   for(const c of candidates){const score=scoreOne(v.pmfs[c]!,e.y,thresholds.NBA[p]),pmf=v.pmfs[c]!,s=summary(pmf),ts=score.threshold;results.push({fold,prop:p,model:c,date:d(e),fixture:e.row.log.event.id,player:e.row.log.playerId,target:hash(e.row.ref),selected:c===winner,mae:score.absoluteError,bias:score.bias,crps:score.crps,brier:score.brier,logLoss:score.logLoss,nll:score.nll,coverage80:score.covered80,mass80:pmf.slice(s.low,s.high+1).reduce((s,v)=>s+v,0),thresholds:ts,minutes:p==='points'&&c==='M1'?v.minutes:null});}
  }
  rec.props[p]={calibrationN:cal.length,calibration,selectionN:Object.fromEntries(candidates.map(c=>[c,selection[c].length])),selectionCRPS:Object.fromEntries(candidates.map(c=>[c,avg(selection[c])])),winner,testTargets:targets,matchedTest:complete,failures};
  writeFileSync(resolve(dir,'offline-progress.json'),JSON.stringify({fold,prop:p,testTargets:targets,matchedTest:complete,elapsedSeconds:(performance.now()-start)/1000}));
 }
 folds.push(rec);
}
writeFileSync(resolve(dir,'offline-scores.jsonl'),results.map(r=>JSON.stringify(r)).join('\n')+'\n');
writeFileSync(resolve(dir,'offline-design-results.json'),JSON.stringify({protocol:JSON.parse(readFileSync(resolve(dir,'protocol.json'),'utf8')),folds,networkForbidden:true,retrospectivePreviouslySeen:true,nativeRateIdentityPassed:true,elapsedSeconds:(performance.now()-start)/1000,maxRSSKiB:process.resourceUsage().maxRSS},null,2));
console.log(JSON.stringify({completed:true,rows:results.length,elapsedSeconds:(performance.now()-start)/1000,maxRSSKiB:process.resourceUsage().maxRSS}));
