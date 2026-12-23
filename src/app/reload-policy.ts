/** Root error page auto-reload: a few seconds later, at most 3 times in 10 minutes, so it never loops. */
export const AUTO_RELOAD={delayMs:8000,max:3,windowMs:600000};
export function allowReload(history:number[],now:number){const recent=history.filter(t=>Number.isFinite(t)&&now-t<AUTO_RELOAD.windowMs);return{allowed:recent.length<AUTO_RELOAD.max,history:recent};}
