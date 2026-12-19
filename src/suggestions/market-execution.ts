import type{Store}from'../core/store';import{installFence,type Fence}from'../research/reliability/store';import{setMarketJournalOwner}from'./journal-ownership';
/** Only genuinely acquired leases can be announced. The coordinator retains
 * their original TTL; every execution write remains fenced by active owners. */
export function fenceMarketExecution(store:Store,token:string,send:(value:unknown)=>void){
 const owners:Fence[]=[{name:'recurring-market-worker',token}],fence=installFence(store,owners),acquire=store.acquire.bind(store);
 store.acquire=(name,at,ttl)=>{const value=acquire(name,at,ttl);if(value&&['experimental-cycle','experimental-delivery'].includes(name)){owners.push({name,token:value});send({type:'lease-owner',name,token:value,ttl,pid:process.pid});}return value;};
 store.release=(name,value)=>{const index=owners.findIndex(o=>o.name===name&&o.token===value);if(index>=0){owners.splice(index,1);send({type:name==='recurring-market-worker'?'released':'lease-released',name,token:value});}fence.release({name,token:value});};
 setMarketJournalOwner(fence.assert);send({type:'owner',token,pid:process.pid});return fence;
}
