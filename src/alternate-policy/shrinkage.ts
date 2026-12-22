import { readFileSync } from 'node:fs';
import { hash, ms, type Quote } from '../core/domain';
import type { Store } from '../core/store';
import { fixtureStrategy } from '../strategy/m2';
import { SHRINKAGE_POLICY, SHRINKAGE_POLICY_HASH, SHRUNK_STRATEGY_VERSION, SHRUNK_STRATEGY_VERSIONS, ALT_SUSPENDED_STRATEGY_VERSIONS } from './shrinkage-policy';

const EPS = 1e-6;
export const logit = (p: number) => { const x = Math.min(1 - EPS, Math.max(EPS, p)); return Math.log(x / (1 - x)); };
export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Power de-vig exponent k with (1/o)^k + (1/u)^k = 1; 1 when the pair has no margin. */
export function powerExponent(overOdds: number, underOdds: number) {
  if (!(overOdds > 1 && underOdds > 1)) throw Error('POWER_DEVIG_PRICE_INVALID');
  const a = 1 / overOdds, b = 1 / underOdds;
  if (a + b <= 1) return 1;
  let lo = 1, hi = 50;
  for (let i = 0; i < 100; i++) { const k = (lo + hi) / 2; if (a ** k + b ** k > 1) lo = k; else hi = k; }
  return (lo + hi) / 2;
}
export const powerFair = (odds: number, k: number) => (1 / odds) ** k;

/** Shrinks a conditional (no-push) win probability towards the market reference on the logit scale. */
export function shrinkConditional(m: number, fair: number, w: number = SHRINKAGE_POLICY.weight) {
  const k = logit(fair); return sigmoid(k + w * (logit(m) - k));
}
/** Applies the shrinkage to P(win | no push) and keeps P(push) unchanged. */
export function shrinkProbabilities<T extends { win: number; push: number; loss: number }>(v: T, fair: number, w: number = SHRINKAGE_POLICY.weight): T {
  if (v.push >= 1) return v;
  const win = shrinkConditional(v.win / (1 - v.push), fair, w) * (1 - v.push);
  return { ...v, win, loss: Math.max(0, 1 - v.push - win) };
}

export type FairMethod = 'STANDARD_TWO_SIDED_POWER' | 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT' | 'ALTERNATE_14_DAY_MEDIAN_EXPONENT';
export interface FairReference { fair: number; exponent: number; method: FairMethod; values?: number; quotedAt?: string }

const isStandard = (q: Pick<Quote, 'marketKey'>) => !q.marketKey;
const day = (at: string) => new Date(ms(at)).toISOString().slice(0, 10);
const eventKey = (eventId: string) => 'm2:std-exp:' + eventId;
const dayKey = (d: string) => 'm2:std-exp-day:' + d;
const round = (x: number) => Math.round(x * 1e5) / 1e5;
/** `fo`: power de-vigged P(over) of the pair (added 22 Dec 2026 for the Lab's consensus price; absent on older entries). */
interface EventEntry { quotedAt: string; line: number; k: number; fo?: number }
type EventRecord = Record<string, EventEntry[]>;
type DayRecord = Record<string, { ids: string[]; k: number[] }>;
const PER_TARGET = 24, PER_DAY = 200;

/** Standard two-sided pairs in a snapshot: same event, player, prop, line, book and terms, quoted within 30 s, pregame. */
export function standardPairs(quotes: readonly Quote[]) {
  const groups = new Map<string, Quote[]>();
  for (const q of quotes) if (isStandard(q) && ms(q.retrievedAt) < ms(q.event.startsAt)) { const k = hash([q.event.id, q.playerId, q.prop, q.line, q.bookmaker, q.termsId]); (groups.get(k) ?? groups.set(k, []).get(k)!).push(q); }
  const out: { over: Quote; under: Quote; k: number }[] = [];
  for (const g of groups.values()) {
    const over = g.filter(q => q.side === 'over'), under = g.filter(q => q.side === 'under');
    if (over.length !== 1 || under.length !== 1 || Math.abs(ms(over[0].quotedAt) - ms(under[0].quotedAt)) > 30000) continue;
    out.push({ over: over[0], under: under[0], k: powerExponent(over[0].decimalOdds, under[0].decimalOdds) });
  }
  return out;
}

/** Appends standard-line exponents for later alternate references. Additive meta records only; called by the owning market writer. */
export function recordStandardExponents(s: Store, quotes: readonly Quote[]) {
  const pairs = standardPairs(quotes); if (!pairs.length) return 0;
  const byEvent = new Map<string, typeof pairs>(), byDay = new Map<string, typeof pairs>();
  for (const p of pairs) { (byEvent.get(p.over.event.id) ?? byEvent.set(p.over.event.id, []).get(p.over.event.id)!).push(p); const d = day(p.over.quotedAt); (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(p); }
  let added = 0;
  for (const [eventId, ps] of byEvent) {
    const record = s.get<EventRecord>(eventKey(eventId)) ?? {}; let changed = false; consensusMemo.delete(eventId);
    for (const p of ps) {
      const target = `${p.over.playerId}|${p.over.prop}|${p.over.bookmaker}`, list = record[target] ?? [], quotedAt = p.over.quotedAt;
      if (list.some(e => e.quotedAt === quotedAt && e.line === p.over.line)) continue;
      list.push({ quotedAt, line: p.over.line, k: round(p.k), fo: round(powerFair(p.over.decimalOdds, p.k)) }); list.sort((a, b) => ms(a.quotedAt) - ms(b.quotedAt) || a.line - b.line);
      record[target] = list.slice(-PER_TARGET); changed = true; added++;
    }
    if (changed) s.set(eventKey(eventId), record);
  }
  for (const [d, ps] of byDay) {
    const record = s.get<DayRecord>(dayKey(d)) ?? {}; let changed = false;
    for (const p of ps) {
      const bucket = `${p.over.bookmaker}|${p.over.prop}`, b = record[bucket] ?? { ids: [], k: [] }, id = hash([p.over.event.id, p.over.playerId, p.over.line]).slice(0, 10);
      if (b.ids.includes(id) || b.ids.length >= PER_DAY) continue;
      b.ids.push(id); b.k.push(round(p.k)); record[bucket] = b; changed = true;
    }
    if (changed) s.set(dayKey(d), record);
  }
  return added;
}

/** Strategy Lab consensus price (Lab amendment 2, 22 Dec 2026): the median over the OTHER bookmakers of each one's latest
 * power de-vigged probability for the quote's side, at the same line, quoted at or up to 15 minutes before the quote.
 * Needs at least two other books; null otherwise and for alternates. Reads the same additive records as the exponents. */
export const CONSENSUS_POLICY = Object.freeze({ version: 'lab-consensus/1', windowMinutes: 15, minimumOtherBooks: 2, method: 'median of other books\' latest two-sided power de-vig at the same line' });
const consensusMemo = new Map<string, EventRecord | null>();
export function consensusFair(s: Store, q: Quote): { fair: number; books: number } | null {
  if (!isStandard(q)) return null;
  let record = consensusMemo.get(q.event.id);
  if (record === undefined) { record = s.get<EventRecord>(eventKey(q.event.id)) ?? null; if (consensusMemo.size >= 64) consensusMemo.delete(consensusMemo.keys().next().value!); consensusMemo.set(q.event.id, record); }
  return consensusFromRecord(record, q);
}
export function consensusFromRecord(record: EventRecord | null, q: Quote) {
  if (!record) return null;
  const t = ms(q.quotedAt), window = CONSENSUS_POLICY.windowMinutes * 60000, prefix = `${q.playerId}|${q.prop}|`, fairs: number[] = [];
  for (const [target, list] of Object.entries(record)) {
    if (!target.startsWith(prefix) || target === prefix + q.bookmaker) continue;
    const eligible = list.filter(e => e.line === q.line && typeof e.fo === 'number' && ms(e.quotedAt) <= t && t - ms(e.quotedAt) <= window);
    if (eligible.length) fairs.push(eligible.at(-1)!.fo!);
  }
  if (fairs.length < CONSENSUS_POLICY.minimumOtherBooks) return null;
  const over = median(fairs); return { fair: q.side === 'over' ? over : 1 - over, books: fairs.length };
}

/** Read-only seed of standard-line exponents for days before the release, from stored quotes. */
let seedCache: { path: string; days: Record<string, Record<string, number[]>> } | null = null;
function seedDays() {
  const path = process.env.EDGELAB_M2_EXPONENT_SEED; if (!path) return {};
  if (seedCache?.path !== path) { const seed = JSON.parse(readFileSync(path, 'utf8')); if (seed.version !== 'm2-standard-exponent-seed/1' || typeof seed.days !== 'object') throw Error('M2_EXPONENT_SEED_INVALID'); seedCache = { path, days: seed.days }; }
  return seedCache.days;
}

const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2; };

/** Median exponent for a book and prop over the 14 days before the quote's date (deterministic for a quote). */
export function medianExponent(s: Store, bookmaker: string, prop: string, quotedAt: string) {
  const seed = seedDays(), values: number[] = [], bucket = `${bookmaker}|${prop}`;
  for (let i = 1; i <= SHRINKAGE_POLICY.medianWindowDays; i++) {
    const d = day(new Date(ms(quotedAt) - i * 86400000).toISOString()), live = s.get<DayRecord>(dayKey(d))?.[bucket]?.k;
    values.push(...(live && live.length ? live : seed[d]?.[bucket] ?? []));
  }
  return values.length >= SHRINKAGE_POLICY.medianMinimumValues ? { k: median(values), values: values.length } : null;
}

/** Latest same-book standard exponent for the player and prop quoted at or before the alternate, within 15 minutes. */
export function sameBookExponent(s: Store, q: Quote) {
  const list = s.get<EventRecord>(eventKey(q.event.id))?.[`${q.playerId}|${q.prop}|${q.bookmaker}`] ?? [];
  const window = SHRINKAGE_POLICY.sameBookWindowMinutes * 60000, eligible = list.filter(e => ms(e.quotedAt) <= ms(q.quotedAt) && ms(q.quotedAt) - ms(e.quotedAt) <= window);
  if (!eligible.length) return null;
  const latest = eligible.at(-1)!.quotedAt, atLatest = eligible.filter(e => e.quotedAt === latest);
  return { k: median(atLatest.map(e => e.k)), quotedAt: latest };
}

/** De-vigged market reference for the quoted side, or null (ineligible). */
export function marketReference(s: Store, q: Quote, paired: Quote | null): FairReference | null {
  if (isStandard(q)) {
    if (!paired || paired.side === q.side) return null;
    const over = q.side === 'over' ? q : paired, under = q.side === 'over' ? paired : q;
    if (over.line !== under.line || over.bookmaker !== under.bookmaker || over.termsId !== under.termsId || Math.abs(ms(over.quotedAt) - ms(under.quotedAt)) > 30000) return null;
    const k = powerExponent(over.decimalOdds, under.decimalOdds);
    return { fair: powerFair(q.decimalOdds, k), exponent: k, method: 'STANDARD_TWO_SIDED_POWER' };
  }
  const same = sameBookExponent(s, q);
  if (same) return { fair: powerFair(q.decimalOdds, same.k), exponent: same.k, method: 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT', quotedAt: same.quotedAt };
  const m = medianExponent(s, q.bookmaker, q.prop, q.quotedAt);
  return m ? { fair: powerFair(q.decimalOdds, m.k), exponent: m.k, method: 'ALTERNATE_14_DAY_MEDIAN_EXPONENT', values: m.values } : null;
}

/** Shrinkage applies only to fixtures assigned to M2 v2.2.0; every other fixture keeps its original policy. */
/** `weight` is the fixed policy weight (0.2) except for the owner-registered Shadow B variant (0.3, src/alternate-policy/variants.ts). */
export function e6Context(s: Store, q: Quote, paired: Quote | null, weight: number = SHRINKAGE_POLICY.weight) {
  const assignment = fixtureStrategy(s, q.event.id), active = assignment?.strategy === 'M2' && SHRUNK_STRATEGY_VERSIONS.includes(assignment.strategyVersion);
  if (!active) return { active: false as const, altSuspended: false, reference: null, apply: <T extends { win: number; push: number; loss: number }>(v: T) => v, applyWith: <T extends { win: number; push: number; loss: number }>(v: T, _w: number) => v, summary: null };
  const reference = marketReference(s, q, paired);
  return {
    active: true as const, altSuspended: ALT_SUSPENDED_STRATEGY_VERSIONS.includes(assignment!.strategyVersion), reference,
    apply: <T extends { win: number; push: number; loss: number }>(v: T) => reference ? shrinkProbabilities(v, reference.fair, weight) : v,
    applyWith: <T extends { win: number; push: number; loss: number }>(v: T, w: number) => reference ? shrinkProbabilities(v, reference.fair, w) : v,
    summary: { policyHash: SHRINKAGE_POLICY_HASH, version: SHRINKAGE_POLICY.version, weight, reference },
  };
}
