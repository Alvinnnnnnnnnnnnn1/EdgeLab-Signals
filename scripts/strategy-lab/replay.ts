// Strategy Lab retrospective replay (owner request 22 Dec 2026). Read-only; research only; never promotes anything.
//   nice -n 19 node --max-old-space-size=3072 --import tsx scripts/strategy-lab/replay.ts <journal> <signals> <out.json>
//
// Replays the 14 current Lab strategies over every stored M2 paper quote evaluation (paper_quote_evaluations), in
// time order, and grades the picks from official final box scores already in signals.sqlite.
// Each evaluation's stored intermediates are reused: projection distribution and 64 rate draws (the scenario
// PMFs are rebuilt exactly as projection.ts builds them), M1 win probability, failed gates and data readiness.
// Rebuilt from stored data, because older evaluations predate them:
//   - fair price: power de-vig of the opposite side's stored evaluation (same book, line and terms, within 30 s);
//     alternates use the same book's standard exponent within 15 minutes, otherwise the 14-day median exponent;
//   - current alternate-policy gates (minimum odds 1.75, achievable threshold, fair reference, alternates suspended);
//     history and team-continuity failures are taken as stored;
//   - injury-hold-only readiness for No injury holds: every failed data gate is an INJURY_PAPER_HOLD context hold.
// Approximation: the M1 push probability is taken as the projection's push probability (only M1 win is stored).
// Retrospective only: the pre-registered prospective Lab evaluation is unchanged by anything here.
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from '../../src/storage/database.mjs';
import { ms, type Quote } from '../../src/core/domain';
import { countDistribution, probabilities } from '../../src/core/models';
import { powerExponent, powerFair, shrinkProbabilities } from '../../src/alternate-policy/shrinkage';
import { SHRINKAGE_POLICY } from '../../src/alternate-policy/shrinkage-policy';
import { labVerdicts, type P } from '../../src/strategy-lab/verdicts';
import { LAB_STRATEGIES, type LabStrategyId } from '../../src/strategy-lab/policy';
import { melbourneDay, inMorningWindow, familyKey, coinDraw } from '../../src/strategy-lab/writer';
import { labStakeAUD } from '../../src/strategy-lab/stake';
import { outcomeReader } from '../../src/dashboard/same-quote';

const [JOURNAL, SIGNALS, OUT] = process.argv.slice(2);
if (!JOURNAL || !SIGNALS || !OUT) throw Error('usage: replay.ts <journal> <signals> <out.json>');
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const sleep = (t: number) => new Promise(r => setTimeout(r, t));
const BATCH = 2500, MIN_ODDS = 1.75;

interface Cand {
  id: string; atMs: number; startsMs: number; q: Quote; alt: boolean; ready: boolean; holdOnly: boolean; dataGate: string | null;
  fixed: { code: string; pass: boolean }[]; raw: P; scen: Float32Array; legacyWin: number; fair: number | null; fairMethod: string | null; consensus: number | null; consensusBooks: number;
}
const counts: Record<string, number> = {};
const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
const byDay: Record<string, { evaluations: number; standard: number; alternate: number; candidates: number }> = {};

// Standard prices by quote target, for fair prices and exponents.
const prices = new Map<string, { side: string; odds: number; t: number; terms: string }[]>();
const priceKey = (q: Quote) => [q.event.id, q.playerId, q.prop, q.bookmaker, q.line].join('|');

// Scenario PMFs, rebuilt exactly as projectOutput builds conditionalPMFs.
const pmfCache = new Map<string, number[][]>();
function scenarioPMFs(p: any): number[][] {
  const key = p.id; let v = pmfCache.get(key); if (v) return v;
  const phi = p.conditionalExtraDispersion, minutes: number[] = p.minutesPMF;
  v = (p.rateDraws as number[]).map(r => {
    const pmf = Array(501).fill(0) as number[];
    minutes.forEach((w, m) => { if (!w) return; const d = countDistribution(r * m, phi > 0 ? 1 / phi : null); d.forEach((x, k) => pmf[k] += w * x); });
    const total = pmf.reduce((a, b) => a + b, 0); return pmf.map(x => x / total);
  });
  if (pmfCache.size >= 400) pmfCache.delete(pmfCache.keys().next().value!);
  pmfCache.set(key, v); return v;
}
const probs = (d: number[], line: number, side: 'over' | 'under') => { let win = 0, push = 0; d.forEach((p, k) => { if (k === line) push += p; else if (side === 'over' ? k > line : k < line) win += p; }); return { win, push, loss: Math.max(0, 1 - win - push) }; };

function readJournal(): Promise<Cand[]> {
  return (async () => {
    const db = new DatabaseSync(JOURNAL, { readOnly: true }); db.exec('PRAGMA busy_timeout=2000');
    const { a, b } = db.prepare('SELECT min(rowid) a,max(rowid) b FROM paper_quote_evaluations').get() as { a: number; b: number };
    const stmt = db.prepare('SELECT id,at,edgelab_expand(body) body FROM paper_quote_evaluations WHERE rowid>=? AND rowid<?');
    const out: Cand[] = []; const seen = new Set<string>();
    for (let lo = a; lo <= b; lo += BATCH) {
      db.exec('BEGIN'); let rows: any[];
      try { rows = stmt.all(lo, lo + BATCH) as any[]; } finally { db.exec('COMMIT'); }
      for (const r of rows) {
        bump('evaluations');
        const e = JSON.parse(r.body), q: Quote = e.quote, alt = !!q?.marketKey, d = String(r.at).slice(0, 10), s = byDay[d] ??= { evaluations: 0, standard: 0, alternate: 0, candidates: 0 };
        s.evaluations++; alt ? s.alternate++ : s.standard++;
        if (!q || !(q.decimalOdds > 1)) { bump('skip:no-quote'); continue; }
        if (!alt) { const k = priceKey(q), l = prices.get(k) ?? (prices.set(k, []), prices.get(k)!), t = ms(q.quotedAt); if (!l.some(x => x.side === q.side && x.t === t)) l.push({ side: q.side, odds: q.decimalOdds, t, terms: String(q.termsId) }); }
        const p = e.projection;
        if (!p?.distribution || !p.rateDraws || !p.minutesPMF) { bump('skip:no-projection'); continue; }
        if (seen.has(r.id)) { bump('skip:duplicate'); continue; } seen.add(r.id);
        const atMs = ms(e.at), startsMs = ms(q.event.startsAt);
        if (!(atMs < startsMs)) { bump('skip:not-pre-tip'); continue; }
        if (q.decimalOdds < MIN_ODDS) { bump('skip:odds-below-1.75'); continue; }
        if (q.bookmaker === 'tab') { bump('skip:tab'); continue; }
        const failed: any[] = e.rejections ?? [], codes = new Set(failed.map(g => g.code));
        if (codes.has('PROJECTION_CURRENT_HISTORY') || codes.has('PROJECTION_TEAM_CONTINUITY')) { bump('skip:history-or-team'); continue; }
        const achievable = q.side === 'over' ? p.median > q.line : p.median < q.line;
        if (!achievable) { bump('skip:achievable-threshold'); continue; }
        const dataFails = failed.filter(g => g.category === 'DATA_IDENTITY_FRESHNESS');
        const ready = e.sourceReady === true;
        const holdOnly = !ready && dataFails.length > 0 && dataFails.every(g => g.code === 'CURRENT_CONTEXT_AVAILABILITY' && String(g.observed ?? '').startsWith('INJURY_PAPER_HOLD'));
        if (!ready && !holdOnly) { bump('skip:context:' + (dataFails[0]?.code ?? 'ORIGINAL_QUOTE_CLOCK')); continue; }
        const legacyWin = e.rawModelProbability ?? e.sensitivity?.legacyModelProbability;
        if (!Number.isFinite(legacyWin)) { bump('skip:no-m1-probability'); continue; }
        let raw: P, scen: Float32Array;
        try {
          raw = probabilities(p.distribution, q.line, q.side);
          const pm = scenarioPMFs(p); scen = new Float32Array(pm.length * 2);
          pm.forEach((d, i) => { const x = probs(d, q.line, q.side); scen[2 * i] = x.win; scen[2 * i + 1] = x.push; });
        } catch { bump('skip:model-error'); continue; }
        const fixed = [
          { code: 'CORE_MINIMUM_PRICE', pass: true }, { code: 'PROJECTION_CURRENT_HISTORY', pass: true }, { code: 'PROJECTION_TEAM_CONTINUITY', pass: true },
          { code: 'PROJECTION_ACTUAL_PRICE', pass: true }, { code: 'PROJECTION_ACHIEVABLE_THRESHOLD', pass: true },
        ];
        out.push({ id: r.id, atMs, startsMs, q, alt, ready, holdOnly, dataGate: ready ? null : dataFails[0]?.code ?? null, fixed, raw, scen, legacyWin, fair: null, fairMethod: null, consensus: null, consensusBooks: 0 });
        s.candidates++; bump('candidates');
      }
      if (((lo - a) / BATCH) % 40 === 0) log('read', Math.min(lo + BATCH, b), 'of', b, 'candidates', out.length, 'rss', Math.round(process.memoryUsage().rss / 1e6) + 'MB');
      await sleep(15);
    }
    db.close(); return out;
  })();
}

function attachFair(cands: Cand[]) {
  // Two-sided exponents by target (book) and by day/book/prop for the alternates.
  const exps = new Map<string, { t: number; k: number }[]>(), daily = new Map<string, number[]>();
  for (const [key, l] of prices) {
    const [event, player, prop, book] = key.split('|');
    for (const o of l) {
      if (o.side !== 'over') continue;
      const u = l.filter(x => x.side === 'under' && x.terms === o.terms && Math.abs(x.t - o.t) <= 30000).sort((a, b) => Math.abs(a.t - o.t) - Math.abs(b.t - o.t))[0];
      if (!u) continue;
      const k = powerExponent(o.odds, u.odds), t = Math.max(o.t, u.t), tk = [event, player, prop, book].join('|');
      (exps.get(tk) ?? (exps.set(tk, []), exps.get(tk)!)).push({ t, k });
      const dk = new Date(t).toISOString().slice(0, 10) + '|' + book + '|' + prop; (daily.get(dk) ?? (daily.set(dk, []), daily.get(dk)!)).push(k);
    }
  }
  for (const l of exps.values()) l.sort((a, b) => a.t - b.t);
  // Consensus (Lab amendment 2): per line, each book's two-sided power de-vigged P(over) by time.
  const byLine = new Map<string, Map<string, { t: number; fo: number }[]>>();
  for (const [key, l] of prices) {
    const [event, player, prop, book, line] = key.split('|'), lk = [event, player, prop, line].join('|');
    for (const o of l) {
      if (o.side !== 'over') continue;
      const u = l.filter(x => x.side === 'under' && x.terms === o.terms && Math.abs(x.t - o.t) <= 30000).sort((a, b) => Math.abs(a.t - o.t) - Math.abs(b.t - o.t))[0];
      if (!u) continue;
      const m = byLine.get(lk) ?? (byLine.set(lk, new Map()), byLine.get(lk)!), arr = m.get(book) ?? (m.set(book, []), m.get(book)!);
      arr.push({ t: Math.max(o.t, u.t), fo: powerFair(o.odds, powerExponent(o.odds, u.odds)) });
    }
  }
  const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2; };
  for (const c of cands) {
    const q = c.q, t = ms(q.quotedAt);
    if (!c.alt) {
      const books = byLine.get([q.event.id, q.playerId, q.prop, q.line].join('|')), fos: number[] = [];
      if (books) for (const [book, arr] of books) { if (book === q.bookmaker) continue; const e = arr.filter(x => x.t <= t && t - x.t <= 15 * 60000).sort((a, b) => a.t - b.t).at(-1); if (e) fos.push(e.fo); }
      if (fos.length >= 2) { const over = median(fos); c.consensus = q.side === 'over' ? over : 1 - over; c.consensusBooks = fos.length; }
      const l = prices.get(priceKey(q)) ?? [], opp = l.filter(x => x.side !== q.side && x.terms === String(q.termsId) && Math.abs(x.t - t) <= 30000).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
      if (opp) { const over = q.side === 'over' ? q.decimalOdds : opp.odds, under = q.side === 'over' ? opp.odds : q.decimalOdds; c.fair = powerFair(q.decimalOdds, powerExponent(over, under)); c.fairMethod = 'STANDARD_TWO_SIDED_POWER'; }
      continue;
    }
    const same = (exps.get([q.event.id, q.playerId, q.prop, q.bookmaker].join('|')) ?? []).filter(e => e.t <= t && t - e.t <= SHRINKAGE_POLICY.sameBookWindowMinutes * 60000);
    if (same.length) { const latest = same.at(-1)!.t; c.fair = powerFair(q.decimalOdds, median(same.filter(e => e.t === latest).map(e => e.k))); c.fairMethod = 'ALTERNATE_SAME_BOOK_STANDARD_EXPONENT'; continue; }
    const values: number[] = [];
    for (let i = 1; i <= SHRINKAGE_POLICY.medianWindowDays; i++) values.push(...(daily.get(new Date(t - i * 86400000).toISOString().slice(0, 10) + '|' + q.bookmaker + '|' + q.prop) ?? []));
    if (values.length >= SHRINKAGE_POLICY.medianMinimumValues) { c.fair = powerFair(q.decimalOdds, median(values)); c.fairMethod = 'ALTERNATE_14_DAY_MEDIAN_EXPONENT'; }
  }
}

interface Pick { strategy: LabStrategyId; family: string; c: Cand; shrunkEV: number; conservativeEV: number; claimed: number; slate: string }
function decide(cands: Cand[]) {
  cands.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
  const first = new Map<string, Pick>(), gateCounts: Record<string, Record<string, number>> = {};
  const g = (s: string, k: string) => { const m = gateCounts[s] ??= {}; m[k] = (m[k] ?? 0) + 1; };
  for (const c of cands) {
    const q = c.q, fair = c.fair;
    const scen: P[] = []; for (let i = 0; i < c.scen.length; i += 2) { const win = c.scen[i], push = c.scen[i + 1]; scen.push({ win, push, loss: Math.max(0, 1 - win - push) }); }
    const legacy: P = { win: c.legacyWin, push: c.raw.push, loss: Math.max(0, 1 - c.legacyWin - c.raw.push) };
    const gates = [...c.fixed, { code: 'ALT_MODEL_EV', pass: true }, { code: 'PROJECTION_CONSERVATIVE_EV', pass: true }, { code: 'MARKET_FAIR_REFERENCE', pass: fair !== null }, { code: 'ALT_LINES_SUSPENDED', pass: !c.alt }];
    const v = labVerdicts({ odds: q.decimalOdds, side: q.side, alternate: c.alt, gates, raw: c.raw, rawScenarios: scen, legacy, applyWith: (x, w) => fair === null ? x : shrinkProbabilities(x, fair, w), consensus: c.consensus });
    const slate = melbourneDay(c.startsMs), family = familyKey(q);
    for (const s of LAB_STRATEGIES) {
      const x = v[s.id]; if (!x || c.alt && !s.alternates) continue;
      const key = s.id + '|' + family; if (first.has(key)) continue;
      const ready = c.ready || s.ignoreInjuryHolds && c.holdOnly;
      const timing = s.morningWindow && !inMorningWindow(c.atMs) ? 'LAB_MORNING_WINDOW' : s.lateMinutes !== null && c.startsMs - c.atMs > s.lateMinutes * 60000 ? 'LAB_LATE_WINDOW' : null;
      const context = ready ? null : (c.dataGate ?? 'DATA_NOT_READY'), side = s.control && coinDraw(slate, family).side !== q.side ? 'LAB_COIN_SIDE' : null;
      const gate = timing ?? context ?? side ?? x.gate;
      if (gate) { g(s.id, gate); continue; }
      first.set(key, { strategy: s.id, family, c, shrunkEV: x.shrunkEV, conservativeEV: x.conservativeEV, claimed: x.claimed, slate });
    }
  }
  // Selection rules applied over the first-qualifying rows, as src/strategy-lab/read.ts selectPicks does.
  const by = new Map<LabStrategyId, Pick[]>(); for (const p of first.values()) (by.get(p.strategy) ?? (by.set(p.strategy, []), by.get(p.strategy)!)).push(p);
  const earliest = new Map<string, number>(); for (const c of cands) { const sl = melbourneDay(c.startsMs); earliest.set(sl, Math.min(earliest.get(sl) ?? Infinity, c.startsMs)); }
  const out = new Map<LabStrategyId, Pick[]>();
  for (const s of LAB_STRATEGIES) {
    let picks = [...(by.get(s.topNFrom ?? s.id) ?? [])].sort((a, b) => a.c.atMs - b.c.atMs || a.family.localeCompare(b.family));
    if (s.dailyCap !== null) { const n = new Map<string, number>(); picks = picks.filter(r => { const d = melbourneDay(r.c.atMs), k = (n.get(d) ?? 0) + 1; n.set(d, k); return k <= s.dailyCap!; }); }
    if (s.topN !== null) {
      const kept: Pick[] = [];
      for (const slate of new Set(picks.map(r => r.slate))) { const cutoff = earliest.get(slate)! - 15 * 60000; kept.push(...picks.filter(r => r.slate === slate && r.c.atMs <= cutoff).sort((a, b) => b.shrunkEV - a.shrunkEV || a.c.atMs - b.c.atMs || a.family.localeCompare(b.family)).slice(0, s.topN)); }
      picks = kept.sort((a, b) => a.c.atMs - b.c.atMs);
    }
    if (s.perSlate !== null) {
      const kept: Pick[] = [];
      for (const slate of new Set(picks.map(r => r.slate))) kept.push(...picks.filter(r => r.slate === slate).sort((a, b) => coinDraw(slate, a.family).rank - coinDraw(slate, b.family).rank).slice(0, s.perSlate));
      picks = kept.sort((a, b) => a.c.atMs - b.c.atMs);
    }
    out.set(s.id, picks.map(p => ({ ...p, strategy: s.id })));
  }
  return { out, gateCounts };
}

function grade(selected: Map<LabStrategyId, Pick[]>) {
  const now = new Date().toISOString(), reader = outcomeReader(SIGNALS, now), memo = new Map<string, string | null>();
  const result = (p: Pick) => { let r = memo.get(p.c.id); if (r === undefined) { r = reader.result(p.c.id, new Date(p.c.atMs).toISOString(), p.c.q) ?? null; memo.set(p.c.id, r); } return r; };
  const strategies: any[] = [];
  for (const s of LAB_STRATEGIES) {
    const picks = selected.get(s.id) ?? [], rows = picks.map(p => {
      const r = result(p), odds = p.c.q.decimalOdds, u = r === 'won' ? odds - 1 : r === 'lost' ? -1 : r === null ? null : 0, stake = labStakeAUD(p.conservativeEV, odds);
      return { slate: p.slate, r, odds, u, stake, money: u === null || stake === null ? null : stake * u, claimed: p.claimed, ev: p.shrunkEV, side: p.c.q.side, alt: p.c.alt, fairMethod: p.c.fairMethod, holdOnly: !p.c.ready };
    });
    const g = rows.filter(r => r.u !== null), won = g.filter(r => r.r === 'won').length, lost = g.filter(r => r.r === 'lost').length;
    const units = g.reduce((n, r) => n + r.u!, 0), staked = g.reduce((n, r) => n + (r.stake ?? 0), 0), money = g.reduce((n, r) => n + (r.money ?? 0), 0);
    // Slate-clustered bootstrap of units per pick (fixed seed).
    const slates = [...new Set(g.map(r => r.slate))], bySlate = slates.map(sl => g.filter(r => r.slate === sl));
    let seed = 20261222; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32; const boots: number[] = [];
    if (g.length) for (let i = 0; i < 2000; i++) { let n = 0, u = 0; for (let j = 0; j < bySlate.length; j++) { const b = bySlate[Math.floor(rnd() * bySlate.length)]; n += b.length; u += b.reduce((x, r) => x + r.u!, 0); } boots.push(n ? u / n : 0); }
    boots.sort((a, b) => a - b);
    // Drawdown on the flat-unit curve and on the A$5,000 suggested-stake balance.
    let peak = 0, cum = 0, dd = 0, bal = 5000, bpeak = 5000, bdd = 0;
    for (const r of g) { cum += r.u!; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); bal += r.money ?? 0; bpeak = Math.max(bpeak, bal); bdd = Math.max(bdd, bpeak - bal); }
    const weekly: Record<string, { n: number; units: number }> = {};
    for (const r of g) { const d = new Date(r.slate + 'T00:00:00Z'), wk = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10); const w = weekly[wk] ??= { n: 0, units: 0 }; w.n++; w.units += r.u!; }
    const bucket = (lo: number, hi: number) => { const b = g.filter(r => r.odds >= lo && r.odds < hi); return { n: b.length, units: b.reduce((n, r) => n + r.u!, 0) }; };
    strategies.push({
      id: s.id, name: s.name, picks: rows.length, graded: g.length, pending: rows.length - g.length, won, lost, push: g.filter(r => r.r === 'push').length, void: g.filter(r => r.r === 'void').length,
      hitRate: won + lost ? won / (won + lost) : null, claimedMean: g.length ? g.reduce((n, r) => n + r.claimed, 0) / g.length : null,
      units, unitsPerPick: g.length ? units / g.length : null, ci90: g.length ? [boots[Math.floor(boots.length * .05)], boots[Math.floor(boots.length * .95)]] : null,
      avgOdds: g.length ? g.reduce((n, r) => n + r.odds, 0) / g.length : null, staked, moneyPL: money, endBalance: 5000 + money, maxDrawdownUnits: dd, maxDrawdownAUD: bdd,
      slates: slates.length, overs: g.filter(r => r.side === 'over').length, unders: g.filter(r => r.side === 'under').length, holdOnlyPicks: g.filter(r => r.holdOnly).length,
      odds: { '1.75-2.00': bucket(1.75, 2), '2.00-2.50': bucket(2, 2.5), '2.50+': bucket(2.5, 1e9) }, weekly,
      fairMethods: Object.fromEntries([...new Set(g.map(r => r.fairMethod ?? 'none'))].map(m => [m, g.filter(r => (r.fairMethod ?? 'none') === m).length])),
    });
  }
  reader.close(); return strategies;
}

function validate(selected: Map<LabStrategyId, Pick[]>) {
  // Agreement with the prospective Lab's own first-qualifying rows (lab_picks) on the slates it covered fully.
  const db = new DatabaseSync(JOURNAL, { readOnly: true }); db.exec('PRAGMA busy_timeout=2000');
  try {
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='lab_picks'").get()) return null;
    const rows = db.prepare('SELECT strategy,family_key family,slate FROM lab_picks').all() as { strategy: string; family: string; slate: string }[];
    // Families the replay picked from evaluations at or after the Lab's first pick, on the slates the Lab covers.
    const start = Number((db.prepare('SELECT min(at_ms) t FROM lab_picks').get() as { t: number }).t), full = [...new Set(rows.map(r => r.slate))].sort();
    const out: Record<string, { live: number; replay: number; both: number }> = {};
    for (const s of LAB_STRATEGIES) {
      if (s.topNFrom || s.perSlate !== null || s.dailyCap !== null) continue;
      const live = new Set(rows.filter(r => r.strategy === s.id && full.includes(r.slate)).map(r => r.family));
      const rep = new Set((selected.get(s.id) ?? []).filter(p => full.includes(p.slate) && p.c.atMs >= start).map(p => p.family));
      out[s.id] = { live: live.size, replay: rep.size, both: [...live].filter(f => rep.has(f)).length };
    }
    return { slates: full, labStart: new Date(start).toISOString(), perStrategy: out };
  } finally { db.close(); }
}

const t0 = Date.now();
const cands = await readJournal(); log('read done', cands.length, 'candidates', JSON.stringify(counts));
attachFair(cands); log('fair prices attached', cands.filter(c => c.fair !== null).length, 'of', cands.length);
const { out: selected, gateCounts } = decide(cands); log('decided');
const strategies = grade(selected); log('graded');
const validation = validate(selected);
const consensusCoverage = cands.filter(c => !c.alt && c.consensus !== null).length, standardCandidates = cands.filter(c => !c.alt).length;
const report = { consensusCoverage, standardCandidates, at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), retrospectiveOnly: true, journal: JOURNAL, counts, byDay, fairCoverage: cands.filter(c => c.fair !== null).length, strategies, gateCounts, validation };
writeFileSync(OUT, JSON.stringify(report, null, 1)); log('wrote', OUT);
