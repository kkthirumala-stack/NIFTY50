// Long-range bucket validation (built 2026-11-28, research stage).
// User rule: a separate "Long Range" bucket only for strategies with >=75%
// win rate. Candidates are structures taught by the two YouTube channels
// the user asked to study (2026-11-28 21:52-21:57 UTC):
//   - @EquityIncome — weekly/monthly NIFTY income for working people:
//     "Iron-Clad" / "Hit & Forget" (set-and-forget iron condor),
//     "Put Shield" (bull put spread), wide-range premium selling.
//   - @THEOPTIONSCHOOLofficial — hedged monthly NIFTY structures:
//     1:3:2 put structure (monthly), Put Ratio Spread with 1,000 pts of
//     downside room, Double Calendar (NOT testable here: needs two
//     expiries; scenario() prices one expiry), ATM Selling + 2X Next
//     Monthly Buying (NOT testable here: multi-expiry + delta rules).
// Method mirrors validate45-bucket.js exactly: same 92 safe expiries
// (2025-02-25..2026-11-24), enter 45 calendar days before expiry, hold to
// expiry unless a profit target is set, strikes re-anchored to entry spot.
// Gate: win% >= 75 AND total after FULL costs > 0.
// Usage: node validate-longrange.js
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');
const PM = require('./payoff-math.js');

const CANDIDATES = [
  { name: 'Wide Strangle ±1000', source: 'Equity Income (wide-range selling)', risk: 'Unlimited', legs: [['SELL', 'PE', -1000, 1], ['SELL', 'CE', 1000, 1]] },
  { name: 'Wide Iron Condor ±1000/±1500', source: 'Equity Income Iron-Clad / Hit & Forget', risk: 'Defined', legs: [['SELL', 'PE', -1000, 1], ['BUY', 'PE', -1500, 1], ['SELL', 'CE', 1000, 1], ['BUY', 'CE', 1500, 1]] },
  { name: 'Wide Iron Condor ±750/±1250', source: 'Equity Income Iron-Clad / Hit & Forget', risk: 'Defined', legs: [['SELL', 'PE', -750, 1], ['BUY', 'PE', -1250, 1], ['SELL', 'CE', 750, 1], ['BUY', 'CE', 1250, 1]] },
  { name: 'Wide Iron Butterfly ±1500', source: 'Equity Income (wide-range selling)', risk: 'Defined', legs: [['SELL', 'PE', 0, 1], ['SELL', 'CE', 0, 1], ['BUY', 'PE', -1500, 1], ['BUY', 'CE', 1500, 1]] },
  { name: 'Put Shield (Bull Put Spread −500/−1000)', source: 'Equity Income Put Shield', risk: 'Defined', legs: [['SELL', 'PE', -500, 1], ['BUY', 'PE', -1000, 1]] },
  { name: 'TOS 1:3:2 Put (monthly)', source: 'The Option School 1:3:2 put structure', risk: 'Defined', legs: [['BUY', 'PE', 0, 1], ['SELL', 'PE', -500, 3], ['BUY', 'PE', -1000, 2]] },
  { name: 'TOS Put Ratio Spread (SELL 2 PE −500 / BUY 1 PE −1000)', source: 'The Option School Put Ratio Spread, 1000 pts room', risk: 'Defined', legs: [['SELL', 'PE', -500, 2], ['BUY', 'PE', -1000, 1]] },
  { name: 'Wide Iron Condor ±1000/±1500, PT 50%', source: 'Equity Income condor + 50% profit management', risk: 'Defined', legs: [['SELL', 'PE', -1000, 1], ['BUY', 'PE', -1500, 1], ['SELL', 'CE', 1000, 1], ['BUY', 'CE', 1500, 1]], pt: 50 },
  { name: 'Wide Strangle ±1000, PT 50%', source: 'Equity Income strangle + 50% profit management', risk: 'Unlimited', legs: [['SELL', 'PE', -1000, 1], ['SELL', 'CE', 1000, 1]], pt: 50 },
  { name: 'Iron Condor ±500/±1000, PT 50%', source: '45-DTE bucket condor + 50% profit management', risk: 'Defined', legs: [['SELL', 'PE', -500, 1], ['BUY', 'PE', -1000, 1], ['SELL', 'CE', 500, 1], ['BUY', 'CE', 1000, 1]], pt: 50 },
  { name: 'TOS 1:4 Call Ratio Spread', source: 'The Option School 1:4 Call Ratio Spread with weekly hedge (core ratio only; weekly hedge is multi-expiry, not testable here)', risk: 'Unlimited', legs: [['BUY', 'CE', 300, 1], ['SELL', 'CE', 800, 4]] },
];

const hist = B.parseCsv(fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8'));
const obs = hist.observations;
const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24');
console.log(`CSV: ${obs.length} observations, ${expiries.length} safe 45-DTE expiries (${expiries[0]}..${expiries[expiries.length - 1]})`);

function run45(c, fullCosts) {
  const nets = [];
  for (const expiry of expiries) {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY));
    const entryObs = B.spotOnOrBefore(obs, entry);
    if (!entryObs) throw new Error(`no entry observation for ${expiry}`);
    const absLegs = c.legs.map((l) => ({ action: l[0], type: l[1], strike: 25600 + l[2], qty: l[3] }));
    const rl = B.reanchorLegs(absLegs, 25600, entryObs.spot);
    const r = B.scenario({
      legs: rl, start: entry, end: expiry,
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
  };
}

const fmt = (n) => (n >= 0 ? '+' : '−') + '₹' + Math.abs(n).toLocaleString('en-IN');
const results = [];
for (const c of CANDIDATES) {
  const base = run45(c, false);
  const full = run45(c, true);
  const spot = 25607.2, years = 45 / 365, vol = 0.1224;
  const priced = c.legs.map((l) => {
    const strike = 25600 + l[2];
    const entry = PM.optionModelPrice(l[1], spot, strike, years, vol, PM.CONFIG.RISK_FREE_RATE);
    return { action: l[0], type: l[1], strike, qty: l[3], entryPrice: entry };
  });
  const stats = PM.computePayoffStats({ legs: priced, lotSize: 65, spot, years, vol });
  results.push({
    name: c.name, source: c.source, risk: c.risk, legs: c.legs.length, pt: c.pt || 0,
    dte45: base, dte45Full: full,
    pop: stats.pop == null ? null : +stats.pop.toFixed(1),
    maxProfit: stats.maxProfit == null ? null : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss == null ? null : Math.round(stats.maxLoss),
    breakevens: (stats.breakevens || []).map((b) => Math.round(b)),
  });
  const r = results[results.length - 1];
  console.log(`\n${r.name} (${r.risk}, ${r.legs} legs${r.pt ? `, PT ${r.pt}%` : ''}) — ${r.source}`);
  console.log(`  45-DTE brokerage-only: ${r.dte45.wins}/${r.dte45.trades} wins ${r.dte45.winPct}% total ${fmt(r.dte45.total)} avg ${fmt(r.dte45.avg)} best ${fmt(r.dte45.best)} worst ${fmt(r.dte45.worst)} DD ${fmt(r.dte45.dd)}`);
  console.log(`  45-DTE FULL costs:     ${r.dte45Full.wins}/${r.dte45Full.trades} wins ${r.dte45Full.winPct}% total ${fmt(r.dte45Full.total)} avg ${fmt(r.dte45Full.avg)} best ${fmt(r.dte45Full.best)} worst ${fmt(r.dte45Full.worst)} DD ${fmt(r.dte45Full.dd)}`);
  console.log(`  Live 45-DTE POP: ${r.pop}% | max profit ${r.maxProfit == null ? '—' : fmt(r.maxProfit)} | max loss ${r.maxLoss == null ? 'Unlimited' : fmt(r.maxLoss)} | BEs ${r.breakevens.join(', ')}`);
}
const keepers = results.filter((r) => r.dte45Full.winPct >= 75 && r.dte45Full.total > 0);
console.log(`\nGATE (win% >= 75 AND profitable after FULL costs): ${keepers.length}/${results.length} pass — ${keepers.map((r) => r.name).join('; ') || 'none'}`);
fs.writeFileSync(path.join(__dirname, 'validate-longrange-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate-longrange-results.json');
