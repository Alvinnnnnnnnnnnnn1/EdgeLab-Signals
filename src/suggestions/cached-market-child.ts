import{maintainStorage,optionalResearchAllowed}from'../storage/maintenance';
import{runModelShadow}from'../strategy/shadow';
import{runEvidenceResearch}from'../strategy/evidence-research';
import{ResearchJournal}from'../storage/research-journal';
import{fenceMarketJournal}from'./journal-ownership';
import{opportunityPath}from'../opportunities/journal';
import{nextIncumbentPreparation,prepareIncumbentTemplate}from'./incumbent-preparation';
import {V16Journal,v16Path} from '../v16/journal';
import {v16Schedule} from '../v16/planner';
import {readRecurringPolicy} from './recurring-policy';
import {FencedStore} from '../research/reliability/store';
import {setMarketJournalOwner} from './journal-ownership';
import {refreshOpportunityResearch,closeOpportunityJournal} from '../opportunities/journal';
import {v16Cycle,closeV16} from '../v16/runtime';
import {protectedMarketWork} from './background-budget';
/** Ephemeral cached-only child of the existing supervisor. No provider or
 * Telegram capability. Original journal identities and cursors are preserved. */
const [path,token,policyPath,mode]=process.argv.slice(2);
if(!path||!token)throw Error('CACHED_MARKET_OWNER_REQUIRED');
globalThis.fetch=async()=>{throw Error('CACHED_MARKET_NETWORK_FORBIDDEN');};
const s=new FencedStore(path,[{name:'recurring-market-worker',token}]);
s.reserve=()=>{throw Error('CACHED_MARKET_ACQUISITION_FORBIDDEN');};
try{
 s.setTaskDeadline(new Date(Date.now()+(mode==='incumbent'?30000:8000)).toISOString());setMarketJournalOwner(()=>s.fence.assert());
 if(!protectedMarketWork(s,new Date().toISOString())){maintainStorage(s,new Date().toISOString());
  if(v16Path()&&policyPath){const j=new V16Journal(v16Path()!);try{j.set('planner',v16Schedule(s,readRecurringPolicy(policyPath,new Date().toISOString()),new Date().toISOString()));}finally{j.close();}}
  // A pending legacy template must not starve the registered successor study.
  // This same network-disabled child reserves at most250ms before either path.
  if(v16Path()&&optionalResearchAllowed(s,new Date().toISOString())&&!protectedMarketWork(s,new Date().toISOString())){const j=new V16Journal(v16Path()!);try{runModelShadow(s,j,new Date().toISOString(),250);}finally{j.close();}}
  if(v16Path()&&opportunityPath()&&optionalResearchAllowed(s,new Date().toISOString())&&!protectedMarketWork(s,new Date().toISOString())){const j=new V16Journal(v16Path()!),detail=new ResearchJournal(opportunityPath()!,fenceMarketJournal);try{runEvidenceResearch(s,j,detail,new Date().toISOString(),200);}finally{detail.close();j.close();}}
  const target=mode==='incumbent'?nextIncumbentPreparation(s,new Date().toISOString()):null;
  if(target){s.set('incumbent:preparation-cursor',Number(s.get('incumbent:preparation-cursor')??0)+1);prepareIncumbentTemplate(s,target,new Date().toISOString(),()=>new Date().toISOString());}else{
  refreshOpportunityResearch(s,{name:'recurring-market-worker',token},undefined,1,250);
  if(!protectedMarketWork(s,new Date().toISOString()))v16Cycle(s,{name:'recurring-market-worker',token},undefined,{limit:1,budgetMs:500});
  }
 }
}finally{setMarketJournalOwner(()=>{throw Error('CACHED_MARKET_CHILD_CLOSED');});closeOpportunityJournal();closeV16();s.fence.restore();s.close();}
