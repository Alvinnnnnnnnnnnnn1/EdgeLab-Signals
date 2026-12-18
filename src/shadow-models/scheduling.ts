import{localDay}from'./ledger';
/** Idle metadata checks must not occupy every ordinary cached-work slot.
 * Active09/10 windows may drain genuine research work; completed windows yield. */
export function shadowTaskSchedule(at:string,last:{at:string;state:string}|null){const parts=(s:string)=>Object.fromEntries(new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(s)).map(p=>[p.type,p.value])),now=parts(at),fixed=['09','10'].includes(now.hour)&&Number(now.minute)<15,done=!!last&&last.state==='slate_complete'&&localDay(last.at)===localDay(at)&&parts(last.at).hour===now.hour;return{due:!last||Date.parse(at)-Date.parse(last.at)>=300000||fixed&&!done,fastTick:fixed&&!done};}
