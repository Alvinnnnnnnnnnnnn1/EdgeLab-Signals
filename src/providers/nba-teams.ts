/** Explicit present-day provider aliases, never fuzzy matching or city-only
 * inference. NBA IDs are the retained BDL team IDs. Original receipt bytes and
 * fixture display names are never rewritten. NBL identity remains exact. */
const aliases:Record<string,readonly string[]>={
 '13':['LA Clippers','Los Angeles Clippers'],
 '14':['Los Angeles Lakers','LA Lakers'],
 '21':['Oklahoma City Thunder','OKC Thunder'],
};
export function sameTeamName(a:string,b:string,teamId:string,league:string){
 if(a===b)return true;if(league!=='NBA')return false;
 const names=aliases[teamId.replace(/^bdl:nba:team:/,'')];
 return teamId.startsWith('bdl:nba:team:')&&!!names&&names.includes(a)&&names.includes(b);
}
export function sameFixtureTeams(raw:{home_team:string;away_team:string},event:{league:string;home:string;away:string;homeId:string;awayId:string}){
 return sameTeamName(raw.home_team,event.home,event.homeId,event.league)&&sameTeamName(raw.away_team,event.away,event.awayId,event.league);
}
