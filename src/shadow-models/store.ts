import{EfficientStore,installFence,type Fence}from'../research/reliability/store';import{Store}from'../core/store';
/** Explicitly scoped research capability. Source workers remain unable to
 * spend market credits; only this finite, reviewed experiment task can do so. */
export class ShadowStore extends EfficientStore{
 readonly fence:ReturnType<typeof installFence>;private owners:Fence[];private until:number;
 constructor(path:string,owner:string,clock=()=>new Date().toISOString(),budgetMs=35000){super(path,false,clock);this.until=Date.parse(clock())+budgetMs;this.owners=[{name:'recurring-market-worker',token:owner}];this.fence=installFence(this,this.owners,clock,()=>{if(Date.parse(clock())>=this.until)throw Error('SHADOW_TASK_DEADLINE');});}
 override reserve(...args:Parameters<Store['reserve']>){if(args[0]!=='odds'||!args[4]||args[2]>0&&!args[4].scope)throw Error('SHADOW_REVIEWED_ODDS_SCOPE_REQUIRED');return Store.prototype.reserve.apply(this,args);}
 override acquire(name:string,at:string,ttl:number){if(name!=='experimental-cycle'||ttl>90)throw Error('SHADOW_EXACT_CYCLE_REQUIRED');const token=super.acquire(name,at,ttl);if(token)this.owners.push({name,token});return token;}
 override release(name:string,token:string){if(name!=='experimental-cycle'||!this.owners.some(f=>f.name===name&&f.token===token))throw Error('SHADOW_RELEASE_OWNER_MISMATCH');this.fence.release({name,token});const i=this.owners.findIndex(f=>f.name===name&&f.token===token);this.owners.splice(i,1);}
}
