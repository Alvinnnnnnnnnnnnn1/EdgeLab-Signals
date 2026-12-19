import{MIN_CORE_ODDS}from'../strategy/policy';
/** Net analytical-unit returns. Probabilities describe the same single scenario. */
export function unitReturn(odds:number,p:{win:number;push:number;loss:number}){
 if(!Number.isFinite(odds)||odds<=1||[p.win,p.push,p.loss].some(x=>!Number.isFinite(x)||x< -1e-8||x>1+1e-8)||Math.abs(p.win+p.push+p.loss-1)>1e-8)throw Error('INVALID_UNIT_RETURN_INPUT');
 const values=[p.win,p.push,p.loss].map(x=>Math.max(0,Math.min(1,x))),total=values.reduce((a,b)=>a+b,0);p={win:values[0]/total,push:values[1]/total,loss:values[2]/total};
 const expected=p.win*(odds-1)-p.loss,secondMoment=p.win*(odds-1)**2+p.loss;
 // Pairwise form of E[R²]-E[R]² avoids cancellation near deterministic wins.
 const variance=p.win*p.loss*odds**2+p.win*p.push*(odds-1)**2+p.loss*p.push,SD=Math.sqrt(variance),score=expected>0&&SD>0?expected/SD:0;
 return{expected,secondMoment,variance,SD,score,degenerateVariance:variance===0,conditionalWin:p.push<1?p.win/(1-p.push):null,breakEvenConditionalWin:1/odds,breakEvenDecimalOdds:p.win>0?(1-p.push)/p.win:null};
}
export function coreMinimum(value:unknown=MIN_CORE_ODDS){const n=Number(value);if(!Number.isFinite(n)||n<=1)throw Error('INVALID_MIN_CORE_DECIMAL_ODDS');return n;}
export const MIN_CORE_DECIMAL_ODDS=MIN_CORE_ODDS;
