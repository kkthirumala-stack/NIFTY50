// 45-DTE ±1000pt bucket validation (built 2026-11-28).
// Same method as validate45-v2.js: for every weekly expiry in the safe window
// (2025-02-25 .. 2026-11-24, 92 trades), enter 45 calendar days before it,
// hold to expiry, re-enter weekly. Strikes re-anchored to the entry-date spot.
// All candidate legs sit within ±1000 points of the entry ATM.
// Each candidate is run twice: brokerage+slippage only (like the 92-trade
// 45-DTE table) and full costs (brokerage + STT + exchange + SEBI + stamp +
// GST, like validate45-v2-fullcosts.js). The bucket keeps only candidates
// that are profitable AFTER full costs. Also reports the 7-DTE weekly
// rollingTrades (97 trades) for reference and the theoretical POP / max
// profit / max loss at live values (spot 25607.2, ATM IV 12.24%, 45 DTE).
// Usage: node validate45-bucket.js
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');
const PM = require('./payoff-math.js');

const CANDIDATES = [
  { name: '45-DTE Iron Condor ±500/±1000', risk: 'Defined', legs: [['SELL', 'PE', -500, 1], ['BUY', 'PE', -1000, 1], ['SELL', 'CE', 500, 1], ['BUY', 'CE', 1000, 1]] },
  { name: '45-DTE Iron Butterfly ±1000', risk: 'Defined', legs: [['SELL', 'PE', 0, 1], ['SELL', 'CE', 0, 1], ['BUY', 'PE', -1000, 1], ['BUY', 'CE', 1000, 1]] },
  { name: '45-DTE Short Strangle ±500', risk: 'Unlimited', legs: [['SELL', 'PE', -500, 1], ['SELL', 'CE', 500, 1]] },
  { name: '45-DTE Jade Lizard', risk: 'Unlimited', legs: [['SELL', 'PE', -500, 1], ['SELL', 'CE', 500, 1], ['BUY', 'CE', 1000, 1]] },
  { name: '45-DTE Put Broken-Wing Butterfly', risk: 'Defined', legs: [['BUY', 'PE', -1000, 1], ['SELL', 'PE', -500, 2], ['BUY', 'PE', 0, 1]] },
  { name: '45-DTE Centered Call Butterfly', risk: 'Defined', legs: [['BUY', 'CE', -500, 1], ['SELL', 'CE', 0, 2], ['BUY', 'CE', 500, 1]] },
  { name: '45-DTE Put Ratio 1:2', risk: 'Unlimited', legs: [['BUY', 'PE', 0, 1], ['SELL', 'PE', -1000, 2]] },
];

const hist = B.parseCsv(fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8'));
const obs = hist.observations;
const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24');
console.log(`CSV: ${obs.length} observations, ${expiries.length} safe 45-DTE expiries (${expiries[0]}..${expiries[expiries.length - 1]})`);

function run45(legs, fullCosts) {
  const nets = [];
  for (const expiry of expiries) {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY));
    const entryObs = B.spotOnOrBefore(obs, entry);
    if (!entryObs) throw new Error(`no entry observation for ${expiry}`);
    const absLegs = legs.map((l) => ({ action: l[0], type: l[1], strike: 25600 + l[2], qty: l[3] }));
    const rl = B.reanchorLegs(absLegs, 25600, entryObs.spot);
    const r = B.scenario({
      legs: rl, start: entry, end: expiry,
      startSpot: entryObs.spot, vol: entryObs.iv,
      lotSize: 65, slippage: 0.5, brokerage: 20,
      series: obs, repriceEntry: true, fullCosts,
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
  const base = run45(c.legs, false);
  const full = run45(c.legs, true);
  const roll = B.rollingTrades(hist, c.legs);
  // Theoretical POP / max profit / max loss at live values, 45 DTE.
  const spot = 25607.2, years = 45 / 365, vol = 0.1224;
  const priced = c.legs.map((l) => {
    const strike = 25600 + l[2];
    const entry = PM.optionModelPrice(l[1], spot, strike, years, vol, PM.CONFIG.RISK_FREE_RATE);
    return { action: l[0], type: l[1], strike, qty: l[3], entryPrice: entry };
  });
  const stats = PM.computePayoffStats({ legs: priced, lotSize: 65, spot, years, vol });
  results.push({
    name: c.name, risk: c.risk, legs: c.legs.length,
    dte45: base, dte45Full: full,
    rolling: { trades: roll.trades.length, wins: roll.wins, winPct: +(roll.winRate * 100).toFixed(1), total: Math.round(roll.totalNet), dd: Math.round(roll.maxDrawdown) },
    pop: stats.pop == null ? null : +stats.pop.toFixed(1),
    maxProfit: stats.maxProfit == null ? null : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss == null ? null : Math.round(stats.maxLoss),
    breakevens: (stats.breakevens || []).map((b) => Math.round(b)),
  });
  const r = results[results.length - 1];
  console.log(`\n${r.name} (${r.risk}, ${r.legs} legs)`);
  console.log(`  45-DTE brokerage-only: ${r.dte45.wins}/${r.dte45.trades} wins ${r.dte45.winPct}% total ${fmt(r.dte45.total)} avg ${fmt(r.dte45.avg)} best ${fmt(r.dte45.best)} worst ${fmt(r.dte45.worst)} DD ${fmt(r.dte45.dd)}`);
  console.log(`  45-DTE FULL costs:     ${r.dte45Full.wins}/${r.dte45Full.trades} wins ${r.dte45Full.winPct}% total ${fmt(r.dte45Full.total)} avg ${fmt(r.dte45Full.avg)} best ${fmt(r.dte45Full.best)} worst ${fmt(r.dte45Full.worst)} DD ${fmt(r.dte45Full.dd)}`);
  console.log(`  7-DTE rolling:         ${r.rolling.wins}/${r.rolling.trades} wins ${r.rolling.winPct}% total ${fmt(r.rolling.total)} DD ${fmt(r.rolling.dd)}`);
  console.log(`  Live 45-DTE POP: ${r.pop}% | max profit ${r.maxProfit == null ? '—' : fmt(r.maxProfit)} | max loss ${r.maxLoss == null ? 'Unlimited' : fmt(r.maxLoss)} | BEs ${r.breakevens.join(', ')}`);
}
const keepers = results.filter((r) => r.dte45Full.total > 0);
console.log(`\nProfitable after FULL costs: ${keepers.length}/${results.length} — ${keepers.map((r) => r.name).join('; ') || 'none'}`);
fs.writeFileSync(path.join(__dirname, 'validate45-bucket-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate45-bucket-results.json');
