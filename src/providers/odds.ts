import{MARKET_PROP,providerMarkets,isAlternate}from'../v16/markets';
import { z } from 'zod';
import { termsSupportLine, id, stamp, quoteSchema, hash, ms, type Prop, type Receipt, type Quote, type Terms, type League } from '../core/domain';
import { exactEvent, exactPlayer, type Registry } from './identity';
import { JsonHTTP } from './http';
const outcomeSchema = z.object({ name: z.string(), description: z.string().optional(), price: z.number(), point: z.number().optional() });
const oddsSchema = z.object({ id, sport_key: id, commence_time: stamp, home_team: id, away_team: id, bookmakers: z.array(z.object({ key: id, title: id, last_update: stamp.optional(), markets: z.array(z.object({ key: id, last_update: stamp.optional(), outcomes: z.array(outcomeSchema) })) })) });
export const marketKeys: Record<Prop, string> = { points: 'player_points', rebounds: 'player_rebounds', assists: 'player_assists', threes: 'player_threes' };
const byKey=MARKET_PROP;
export interface NormalizedOdds { marketEvidence:ReturnType<typeof providerMarkets>[number][]; quotes: Quote[]; exclusions: { identity: string; reason: string }[]; marketHash: string; }
export function normalizeOdds(raw: unknown, receipt: Receipt, registry: Registry, terms: Terms[], bookmaker = 'sportsbet',allowClockBridge=false,marketTerms?:Record<string,string>): NormalizedOdds {
  const input = oddsSchema.parse(raw), quotes: Quote[] = [], exclusions: NormalizedOdds['exclusions'] = [];
  const event = exactEvent(registry, input,allowClockBridge);
  const books = input.bookmakers.filter(b => b.key === bookmaker);
  if (books.length > 1) throw new Error('Duplicate bookmaker identity');
  if (!books.length) exclusions.push({ identity: input.id, reason: 'Requested bookmaker absent; no substitution' });
  const seen = new Map<string,string>(), ambiguous = new Set<string>(),provenance=new Map<Quote,string>();
  for (const b of books) for (const m of b.markets) {
    const prop = byKey[m.key];
    if (!prop) { exclusions.push({ identity: m.key, reason: 'Unsupported market family or milestone terms' }); continue; }
    for (const o of m.outcomes) {
      const identity = [input.id, m.key, o.description, o.name, o.point].join(':');
      try {
        if (!o.description || !['Over', 'Under'].includes(o.name) || o.point === undefined || !m.last_update) throw new Error('Missing exact player, line, side or ORIGINAL market timestamp');
        const fingerprint=hash([o.price,m.last_update]);if(seen.has(identity)){if(seen.get(identity)===fingerprint){exclusions.push({identity,reason:'Identical captured outcome deduplicated'});continue;}ambiguous.add(identity);throw new Error('Duplicate/conflicting exact outcome');}seen.set(identity,fingerprint);
        const p = exactPlayer(registry, event.id, o.description);
        const matching=terms.filter(t=>t.bookmaker===b.key&&t.prop===prop&&t.league===event.league),scoped=marketTerms?.[b.key+':'+m.key],explicit=matching.filter(t=>t.id===scoped),alternateIDs=new Set(Object.entries(marketTerms??{}).filter(([key])=>key.endsWith('_alternate')).map(([,id])=>id));
        const exactTerms=isAlternate(m.key)?explicit:explicit.length?explicit:matching.filter(t=>!alternateIDs.has(t.id));
        if(exactTerms.length===1&&!termsSupportLine(exactTerms[0],o.point))throw Error('SETTLEMENT_LINE_SCOPE_UNVERIFIED');
        const q = quoteSchema.parse({...(isAlternate(m.key)?{marketKey:m.key}:{}), event, playerId: p.playerId, player: p.player, teamId: p.teamId, prop, side: o.name.toLowerCase(), line: o.point, decimalOdds: o.price, bookmaker: b.key,
          quotedAt: m.last_update, retrievedAt: receipt.retrievedAt, expiresAt: new Date(Math.min(ms(event.startsAt) - 120000, ms(m.last_update) + 180000)).toISOString(), source: receipt, termsId: exactTerms.length === 1 ? exactTerms[0].id : null, mappingProof:{event:registry.events.find(e=>e.event.id===event.id),player:registry.players.find(x=>x.eventId===event.id&&x.description===o.description)}, mappingHash: p.mappingHash });
        quotes.push(q);provenance.set(q,identity);
      } catch (e) { exclusions.push({ identity, reason: e instanceof Error ? e.message : 'Invalid outcome' }); }
    }
  }
  const safeQuotes=quotes.filter(q=>!ambiguous.has(provenance.get(q)!));
  return { quotes:safeQuotes, exclusions, marketEvidence:safeQuotes.flatMap(q=>providerMarkets(input,q).map(m=>({...m,quoteHash:hash(q)}))), marketHash: hash(safeQuotes.map(q => [q.playerId, q.prop, q.line, q.side, q.decimalOdds, q.bookmaker,...(q.marketKey?[q.marketKey]:[])]).sort()) };
}
export class OddsProvider {
  constructor(private http: JsonHTTP) {}
  async events(league: League) { return this.http.get('odds', `/v4/sports/${league === 'NBA' ? 'basketball_nba' : 'basketball_nbl'}/events`, {}, 900, 0); }
  async event(league: League, oddsId: string, fresh = false) {
    return this.http.get('odds', `/v4/sports/${league === 'NBA' ? 'basketball_nba' : 'basketball_nbl'}/events/${encodeURIComponent(oddsId)}/odds`, { bookmakers: 'sportsbet', markets: Object.values(marketKeys).join(','), oddsFormat: 'decimal', dateFormat: 'iso' }, 120, 4, fresh);
  }
  async markets(league: League, oddsId: string) { return this.http.get('odds', `/v4/sports/${league === 'NBA' ? 'basketball_nba' : 'basketball_nbl'}/events/${encodeURIComponent(oddsId)}/markets`, { bookmakers: 'sportsbet' }, 3600, 1); }
}
