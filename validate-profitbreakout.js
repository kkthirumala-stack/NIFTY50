// Profitbreakout bucket validation (built 2026-11-28, research stage).
// Channel: @Profitbreakout — NIFTY positional option selling, delta-based.
// Study verdict (report.md, research_notes/profitbreakout-...): only three
// structures transfer to a 45-DTE single-expiry engine, and NONE of them
// has a published multi-year full-costs backtest — every backtest number
// is spoken-only in-video. So every candidate below is validated HERE,
// on the user's own data, before anything is built.
// Method mirrors validate-longrange.js exactly: same 92 safe expiries
// (2025-02-25..2026-11-24), enter 45 calendar days before expiry, hold to
// expiry unless a profit target is set, strikes re-anchored to entry spot.
// DIFFERENCE: Profitbreakout structures are DELTA-defined, not offset-
// defined, so each leg's strike is computed per expiry from the entry
// spot/IV with the same Black-Scholes delta the engine prices with
// (PM.optionGreeks, r = RISK_FREE_RATE). Strikes snap to the 50-pt grid.
// The channel's delta-triggered RE-ENTRIES (exit a short at 0.08-0.15
// delta, re-enter at 0.20-0.30; book a long at combined delta 0.80)
// CANNOT be tested here — scenario() has no delta-triggered re-entry,
// only SL/PT exits. The numbers below are therefore the UNADJUSTED
// hold-to-expiry structure, and the bucket must say so. Do not present
// these as the channel's managed-trade results.
// A ±1000-pt capped version of the 0.20 trade was REMOVED (2026-11-28):
// capping collapses the 0.10 hedge onto the 0.20 short strike (both cap
// to ±1000), so the "hedge" stops being a hedge — the capped structure
// is not a real trade (it scored 17.4% win, −₹5,62,153, which is the
// collapse, not the strategy). The 0.20/0.10 deltas need ~±1,550 on the
// call side at 45 DTE; the structure does NOT fit a ±1,000 envelope.
// Gate: income trades (0.20 hedge, iron condor) need win% >= 75 AND
// total after FULL costs > 0. Ratio spreads are directional — judge on
// expectancy (profitable after FULL costs), not the 75% bar (per study).
// Iron Fly ±1000 is NOT tested: it is identical to the 45-DTE bucket's
// Iron Butterfly ±1000 (already validated +₹1,59,274, 52.2% — under the
// bar, and already in the builder).
// Usage: node validate-profitbreakout.js
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');
const PM = require('./payoff-math.js');

const RATE = PM.CONFIG.RISK_FREE_RATE;
const STEP = 50;

// Strike whose |delta| equals target (call delta +t, put delta -t).
function strikeForDelta(type, spot, years, vol, target) {
  let lo = spot - 5000, hi = spot + 5000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const d = Math.abs(PM.optionGreeks(type, spot, mid, years, vol, RATE).delta);
    if (type === 'CE') { if (d > target) lo = mid; else hi = mid; }
    else { if (d > target) hi = mid; else lo = mid; }
  }
  const k = Math.round(((lo + hi) / 2) / STEP) * STEP;
  return k;
}

const CANDIDATES = [
  { name: 'PB 0.20 Sell + 2x 0.10 Hedge', source: 'Profitbreakout Monthly 0.20 Delta + 2X Hedge (true delta)', legs: [
    { action: 'SELL', type: 'CE', delta: 0.20, qty: 1 },
    { action: 'SELL', type: 'PE', delta: 0.20, qty: 1 },
    { action: 'BUY', type: 'CE', delta: 0.10, qty: 2 },
    { action: 'BUY', type: 'PE', delta: 0.10, qty: 2 } ] },
  { name: 'PB Ratio Spread 1:2 — Put side', source: 'Profitbreakout New Ratio Spread 1:2 (put side)', legs: [
    { action: 'BUY', type: 'PE', delta: 0.50, qty: 1 },
    { action: 'SELL', type: 'PE', delta: 0.40, qty: 2 },
    { action: 'BUY', type: 'PE', delta: 0.10, qty: 1 } ] },
  { name: 'PB Ratio Spread 1:2 — Call side', source: 'Profitbreakout New Ratio Spread 1:2 (call side)', legs: [
    { action: 'BUY', type: 'CE', delta: 0.50, qty: 1 },
    { action: 'SELL', type: 'CE', delta: 0.40, qty: 2 },
    { action: 'BUY', type: 'CE', delta: 0.10, qty: 1 } ] },
  { name: 'PB Iron Condor 0.20D / ±1000 wings', source: 'Profitbreakout monthly Iron Condor, 0.20-delta shorts, wings at ±1000', legs: [
    { action: 'SELL', type: 'PE', delta: 0.20, qty: 1 },
    { action: 'BUY', type: 'PE', offset: -1000, qty: 1 },
    { action: 'SELL', type: 'CE', delta: 0.20, qty: 1 },
    { action: 'BUY', type: 'CE', offset: 1000, qty: 1 } ] },
];

const hist = B.parseCsv(fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8'));
const obs = hist.observations;
const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24');
console.log(`CSV: ${obs.length} observations, ${expiries.length} safe 45-DTE expiries (${expiries[0]}..${expiries[expiries.length - 1]})`);

// Absolute legs for one expiry, from the entry spot/IV.
function legsForExpiry(c, entryObs) {
  const years = 45 / 365;
  return c.legs.map((l) => {
    let strike = l.offset != null
      ? Math.round((entryObs.spot + l.offset) / STEP) * STEP
      : strikeForDelta(l.type, entryObs.spot, years, entryObs.iv, l.delta);
    if (c.cap1000) strike = Math.max(entryObs.spot - 1000, Math.min(entryObs.spot + 1000, strike));
    return { action: l.action, type: l.type, strike, qty: l.qty };
  });
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function run45(c, fullCosts) {
  const nets = [];
  const dists = c.legs.map(() => []);
  for (const expiry of expiries) {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY));
    const entryObs = B.spotOnOrBefore(obs, entry);
    if (!entryObs) throw new Error(`no entry observation for ${expiry}`);
    const legs = legsForExpiry(c, entryObs);
    legs.forEach((l, i) => dists[i].push(Math.round((l.strike - entryObs.spot) / STEP) * STEP));
    const r = B.scenario({
      legs, start: entry, end: expiry,
      startSpot: entryObs.spot, vol: entryObs.iv,
      lotSize: 65, slippage: 0.5, brokerage: 20,
      series: obs, repriceEntry: true, fullCosts,
      profitTargetPct: c.pt || 0,
    });
    const rows = r.rows;
    if (!rows.length) throw new Error(`no rows for ${expiry}`);
    nets.push(rows[rows.length - 1].cumNetPnl);
  }
  const total = nets.reduce((a, b) => a + b, 0);
  let cum = 0, peak = 0, dd = 0;
  for (const n of nets) { cum += n; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  return {
    trades: nets.length, wins: nets.filter((n) => n > 0).length,
    winPct: +(100 * nets.filter((n) => n > 0).length / nets.length).toFixed(1),
    total: Math.round(total), avg: Math.round(total / nets.length),
    best: Math.round(Math.max(...nets)), worst: Math.round(Math.min(...nets)), dd: Math.round(dd),
    medianOffsets: dists.map((d) => median(d)),
  };
}

const fmt = (n) => (n >= 0 ? '+' : '−') + '₹' + Math.abs(n).toLocaleString('en-IN');
const results = [];
for (const c of CANDIDATES) {
  const base = run45(c, false);
  const full = run45(c, true);
  // Live stats: legs at live spot/IV (25,607.2, 12.24%, 45 DTE).
  const liveObs = { spot: 25607.2, iv: 0.1224 };
  const liveLegs = legsForExpiry(c, liveObs).map((l) => ({
    ...l, entryPrice: PM.optionModelPrice(l.type, liveObs.spot, l.strike, 45 / 365, liveObs.iv, RATE),
  }));
  const stats = PM.computePayoffStats({ legs: liveLegs, lotSize: 65, spot: liveObs.spot, years: 45 / 365, vol: liveObs.iv });
  results.push({
    name: c.name, source: c.source,
    risk: stats.maxLoss == null ? 'Unlimited' : 'Defined',
    legs: c.legs.length, pt: c.pt || 0, cap1000: !!c.cap1000,
    dte45: base, dte45Full: full,
    medianOffsets: full.medianOffsets,
    liveLegs: liveLegs.map((l) => ({ action: l.action, type: l.type, strike: l.strike, qty: l.qty })),
    pop: stats.pop == null ? null : +stats.pop.toFixed(1),
    maxProfit: stats.maxProfit == null ? null : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss == null ? null : Math.round(stats.maxLoss),
    breakevens: (stats.breakevens || []).map((b) => Math.round(b)),
  });
  const r = results[results.length - 1];
  console.log(`\n${r.name} (${r.risk}, ${r.legs} legs${r.pt ? `, PT ${r.pt}%` : ''}${r.cap1000 ? ', capped ±1000' : ''}) — ${r.source}`);
  console.log(`  median offsets from entry ATM: [${r.medianOffsets.join(', ')}]`);
  console.log(`  45-DTE brokerage-only: ${r.dte45.wins}/${r.dte45.trades} wins ${r.dte45.winPct}% total ${fmt(r.dte45.total)} avg ${fmt(r.dte45.avg)} best ${fmt(r.dte45.best)} worst ${fmt(r.dte45.worst)} DD ${fmt(r.dte45.dd)}`);
  console.log(`  45-DTE FULL costs:     ${r.dte45Full.wins}/${r.dte45Full.trades} wins ${r.dte45Full.winPct}% total ${fmt(r.dte45Full.total)} avg ${fmt(r.dte45Full.avg)} best ${fmt(r.dte45Full.best)} worst ${fmt(r.dte45Full.worst)} DD ${fmt(r.dte45Full.dd)}`);
  console.log(`  Live 45-DTE POP: ${r.pop}% | max profit ${r.maxProfit == null ? '—' : fmt(r.maxProfit)} | max loss ${r.maxLoss == null ? 'Unlimited' : fmt(r.maxLoss)} | BEs ${r.breakevens.join(', ')}`);
  console.log(`  Live legs: ${r.liveLegs.map((l) => `${l.action} ${l.type} ${l.strike} x${l.qty}`).join(' | ')}`);
}
const incomeKeepers = results.filter((r) => !r.name.includes('Ratio') && r.dte45Full.winPct >= 75 && r.dte45Full.total > 0);
const ratioKeepers = results.filter((r) => r.name.includes('Ratio') && r.dte45Full.total > 0);
console.log(`\nGATE income (win% >= 75 AND profitable after FULL costs): ${incomeKeepers.length} pass — ${incomeKeepers.map((r) => r.name).join('; ') || 'none'}`);
console.log(`GATE ratio (profitable after FULL costs, expectancy): ${ratioKeepers.length} pass — ${ratioKeepers.map((r) => r.name).join('; ') || 'none'}`);
fs.writeFileSync(path.join(__dirname, 'validate-profitbreakout-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate-profitbreakout-results.json');
