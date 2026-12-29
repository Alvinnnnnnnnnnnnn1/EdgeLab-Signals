import{createHash}from'node:crypto';
import{hash,type Receipt,type Terms}from'../core/domain';

type Source={receipt:Receipt;body:string};
const endpoints={pointsbetau:'https://support.pointsbet.com.au/api/v2/help_center/en-au/articles/15152059329551.json',betright:'https://support.betright.com.au/api/v2/help_center/en-au/articles/4402157103001.json',dabble_au:'https://helpdesk.dabble.com.au/en/articles/9783616-basketball'};
const compact=(s:string)=>s.replace(/\s+/g,' ');
const requireRule=(yes:boolean)=>{if(!yes)throw Error('EXACT_ADDITIONAL_BOOK_SETTLEMENT_UNVERIFIED');};
/** Verify original retained official bytes, exact brand, individual full-game
 * OU scope, OT and DNP. Unknown integer push treatment stays null and permits
 * only half-integer lines; it is never borrowed from another market or book. */
/** Dabble's basketball rules as text: from the retained official web extract (official-web-extract/1, 210 lines),
 * or from the page's own HTML as fetched by the terms renewal (terms-renewal/2). Null for anything else. */
export function dabbleRulesText(body:string):string|null{
 try{const c=JSON.parse(body);if(c?.version==='official-web-extract/1'&&c.pageURL===endpoints.dabble_au&&typeof c.toolResponse==='string'&&c.toolResponse.includes('Total lines: 210'))return compact(c.toolResponse.replace(/^L\d+:\s?/gm,'').split('# Basketball – Same Game Multi')[0]);return null;}catch{/* page HTML */}
 if(!/^\s*<(?:!doctype|html)/i.test(body))return null;
 const t=compact(body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&#39;|&rsquo;|&#x27;/g,"'").replace(/&quot;/g,'"').replace(/&ndash;/g,'–'));
 // Only the main rules: from 6.1 to the end of 6.16 (the Same Game Multi rules come after).
 const a=t.indexOf('6.2.1 '),b=t.indexOf('6.17 ',a);return a>=0&&b>a?t.slice(a,b):null;
}
export function validateAdditionalBookTerms(t:Terms,x:Source,sources:Map<string,Source>){
 if(t.league!=='NBA')throw Error('UNREVIEWED_BOOK_OR_LEAGUE');
 if(t.bookmaker==='pointsbetau'||t.bookmaker==='betright'){
  const book=t.bookmaker;requireRule(x.receipt.endpoint===endpoints[book]&&x.receipt.provider===book+'-public-rules');
  const a=JSON.parse(x.body).article;requireRule(String(a?.id)===(book==='pointsbetau'?'15152059329551':'4402157103001'));
  const text=compact(String(a.body).replace(/<[^>]+>/g,' ').replace(/&(?:nbsp|#160);/g,' '));
  if(book==='pointsbetau'){
   const start=text.lastIndexOf('2.5 BASKETBALL (NBA)'),end=text.indexOf('2.6 BOXING',start),nba=text.slice(start,end);
   requireRule(start>=0&&end>start&&/All NBA markets, including statistical markets.*NBA\.com/i.test(nba)&&/When overtime is required.*completion of the required overtime/i.test(nba)&&/Player markets.*relevant player must take the court and play.*for bets to stand/i.test(nba)&&/in a two-way market that involves a flat line or total.*lands exactly on the specified number.*push.*bet will be void and the stake will be returned/i.test(text));
  }else{
   const start=text.indexOf('4.5. Basketball'),end=text.indexOf('4.6.',start),nba=text.slice(start,end<0?undefined:end);
   requireRule(start>=0&&/official final results and will include play conducted in the overtime/i.test(nba)&&/Individual Player performance.*total points, rebounds, assists.*only if the selected players play the game.*otherwise bets placed are voided and stakes refunded/i.test(nba)&&/Handicap, Line and Totals markets.*whole number.*lands on that whole number.*bets are voided and stakes refunded/i.test(nba)&&t.prop!=='threes');
  }
  requireRule(t.integerPush===true&&!t.lineScope);return;
 }
 if(t.bookmaker==='unibet'){
  requireRule(x.receipt.provider==='unibet-public-rules-binary-container');
  const c=JSON.parse(x.body),raw=Buffer.from(c.rawBase64??'','base64'),registry=sources.get(c.registryHash),url=new URL(x.receipt.endpoint);
  requireRule(c.encoding==='pdf-base64-with-derived-text/1'&&raw.subarray(0,5).equals(Buffer.from('%PDF-'))&&createHash('sha256').update(raw).digest('hex')===c.rawSHA256&&hash(c.extractedText)===c.textSHA256&&url.origin==='https://a2s.unicdn.net'&&!!registry&&registry.receipt.endpoint==='https://www.unibet.com.au/general-info/terms'&&registry.body.replace(/&amp;/g,'&').includes(decodeURI(x.receipt.endpoint)));
  const text=compact(c.extractedText),start=text.search(/7\. Basketball 1\)/),end=text.indexOf('8. Beach Volleyball',start),nba=text.slice(start,end);
  requireRule(start>=0&&end>start&&/final result, including potential overtime/i.test(nba)&&/individual player performances.*participate in at least one more second in the game, after bet acceptance, for bets to stand/i.test(nba)&&/total amount of the listed occurrences be exactly equal to.{0,20}betting line, then all bets on this offer will be declared void/i.test(text)&&t.integerPush===true&&!t.lineScope);return;
 }
 if(t.bookmaker==='tabtouch'){
  requireRule(x.receipt.provider==='tabtouch-public-rules-binary-container');
  const c=JSON.parse(x.body),raw=Buffer.from(c.rawBase64??'','base64'),registry=sources.get(c.registryHash),bridge=sources.get(c.bridgeHash),url=new URL(x.receipt.endpoint);
  requireRule(c.encoding==='pdf-base64-with-derived-text/1'&&raw.subarray(0,5).equals(Buffer.from('%PDF-'))&&createHash('sha256').update(raw).digest('hex')===c.rawSHA256&&hash(c.extractedText)===c.textSHA256&&url.origin==='https://racingwa.sitefinity.cloud'&&!!registry&&registry.receipt.endpoint==='https://www.rwwa.com.au/governance/legislation/'&&registry.body.replace(/&amp;/g,'&').includes(x.receipt.endpoint)&&!!bridge&&bridge.receipt.endpoint==='https://help.tabtouch.com.au/knowledge-base/fixed-odds-rules/'&&bridge.body.includes('rwwa.com.au/governance/legislation'));
  const text=compact(c.extractedText),start=text.indexOf('58 BASKETBALL All'),end=text.indexOf('71 BEACH VOLLEYBALL',start),nba=text.slice(start,end);
  requireRule(/RWWA FIXED ODDS SPORTS RULES/.test(text)&&start>=0&&end>start&&/final result, including potential overtime/i.test(nba)&&/61 Offers referring to individual player performances.*participate in at least one more play in the match, after bet acceptance, for bets to stand/i.test(nba)&&/total amount of the listed occurrences be exactly equal to the betting line, then all bets on this offer will be declared void/i.test(text)&&t.integerPush===true&&!t.lineScope);return;
 }
 if(t.bookmaker==='betr_au'){
  requireRule(x.receipt.provider==='betr_au-public-rules-binary-container');
  const c=JSON.parse(x.body),raw=Buffer.from(c.rawBase64??'','base64'),registry=sources.get(c.registryHash),url=new URL(x.receipt.endpoint);
  requireRule(c.encoding==='pdf-base64-with-derived-text/1'&&raw.subarray(0,5).equals(Buffer.from('%PDF-'))&&createHash('sha256').update(raw).digest('hex')===c.rawSHA256&&hash(c.extractedText)===c.textSHA256&&url.origin==='https://assets.ctfassets.net'&&url.pathname.startsWith('/bhti2hcbxafi/')&&!!registry&&registry.receipt.provider==='betr_au-public-rules-dom-registry'&&registry.receipt.endpoint==='https://www.betr.com.au/terms-and-conditions'&&registry.body.includes(x.receipt.endpoint));
  const text=compact(c.extractedText),start=text.indexOf('5. Basketball'),end=text.indexOf('6. Boxing',start),nba=text.slice(start,end);
  requireRule(start>=0&&end>start&&/official final score which includes any overtime/i.test(nba)&&/5\.4\. In Handicap, Line and Totals betting.*lands on that flat number all wagers are void and refunded/i.test(nba)&&/5\.6\. For all player matchup and player performance markets.*take the court for bets to stand.*takes no part, bets on that market are void\. Overtime is included/i.test(nba)&&t.integerPush===true&&!t.lineScope);return;
 }
 if(t.bookmaker==='picklebet_au'){
  requireRule(x.receipt.provider==='picklebet_au-public-rules'&&x.receipt.endpoint==='https://help.picklebet.com/api/v2/help_center/en-us/articles/9113201478031.json');
  const a=JSON.parse(x.body).article,registry=[...sources.values()].find(r=>r.receipt.provider==='picklebet_au-public-rules-registry'&&r.receipt.endpoint.startsWith('https://help.picklebet.com/api/v2/help_center/articles/embeddable_search.json?'));
  requireRule(a?.id===9113201478031&&!!registry);const general=JSON.parse(registry!.body).results?.find((r:any)=>r.id===360000522236&&r.label_names?.includes('weblink-general-betting-rules'));
  const text=compact(String(a.body).replace(/<[^>]+>/g,' ')),brand=compact(String(general?.body).replace(/<[^>]+>/g,' '));
  requireRule(/Puntaa Pty Ltd/.test(brand)&&/Northern Territory, Australia/.test(brand)&&/5\.1 All player props are inclusive of any overtime/i.test(text)&&/5\.3 Player prop markets require the player to take the court, otherwise all outcomes are void/i.test(text)&&t.integerPush===null&&t.lineScope==='HALF_ONLY');return;
 }
 if(t.bookmaker==='dabble_au'){
  requireRule(x.receipt.endpoint===endpoints.dabble_au&&x.receipt.provider==='dabble_au-public-rules-web-extract');
  const text=dabbleRulesText(x.body)??"";requireRule(!!text);
  requireRule(/6\.2\.1 Should overtime be required.*completion of overtime/i.test(text)&&/6\.16\.1.*above or below the quoted line.*total points, total rebounds and total assists/i.test(text)&&/6\.16\.2 Bets will be void with stakes refunded if the selected player does not take to the court during the entire match, all other bets stand/i.test(text)&&t.prop!=='threes'&&t.integerPush===null&&t.lineScope==='HALF_ONLY');return;
 }
 throw Error('UNREVIEWED_BOOK_OR_LEAGUE');
}
