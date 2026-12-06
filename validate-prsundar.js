// PR Sundar bucket validation (built 2026-11-28, research stage).
// Channel: @PRSundar64 — positional NIFTY/BankNifty option seller.
// Study verdict (report.md, research_notes/prsundar-...): his free
// 45-DTE core is almost entirely ALREADY in the trader's buckets
// (strangle, condor, iron fly, put ratio = Bucket 1). Only TWO
// structures are genuinely new and testable in a single-expiry engine:
//   (1) Double Butterfly — long call butterfly + long put butterfly
//       (buy 1 ITM, sell 2 ATM, buy 1 OTM on each side), debit pin trade.
//       Report expects it may FAIL the 75% bar — validate as a possible
//       negative control. Wings tested at ±500 and ±300 (report: 200–500).
//   (2) 3-leg Call Ratio — buy 1 CE ATM, sell 1 CE +1000, sell 1 PE −1000
//       (Nov 2025 live trade at NIFTY ~26,000). As-taught it carries a
//       NAKED short put (uncapped tail below −1000). Tested as-taught AND
//       with a protective long put at −1500 (defined risk).
// Method mirrors validate-longrange.js exactly: same 92 safe expiries
// (2025-02-25..2026-11-24), enter 45 calendar days before expiry, hold to
// expiry unless a profit target is set, strikes re-anchored to entry spot.
// PT NOTE: scenario()'s profitTargetPct exits when gross P&L reaches
// pct% of |entry premium| (premiumRef, line 271 of backtest-core.js).
// For a CREDIT trade that is 50% of max profit; for the DEBIT double
// butterfly it is 50% of the entry DEBIT — a much smaller target. The
// PT50 butterfly below is labelled "50% of entry debit", NOT "50% of
// max profit". Do not relabel it.
// RISK LABEL WARNING: computePayoffStats() evaluates max loss over a
// FINITE spot window, so it returns a finite maxLoss even for structures
// with a naked short put (unlimited tail). The as-taught 3-leg ratio
// carries an explicit risk: 'Unlimited' override for that reason — its
// printed maxLoss (−₹16,19,818) is only the worst loss inside the stats
// window, NOT a cap. Do not remove the override.
// NOT tested: calendars / ATM+2x monthly (multi-expiry), Ironed Collar
// (BankNifty + futures), intraday/0DTE, stock trades, US trades.
// Usage: node validate-prsundar.js
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');
const PM = require('./payoff-math.js');

const CANDIDATES = [
  { name: 'PRS Double Butterfly ±500', source: 'PR Sundar double butterfly (flat view), wings ±500', legs: [
    ['BUY', 'CE', -500, 1], ['SELL', 'CE', 0, 2], ['BUY', 'CE', 500, 1],
    ['BUY', 'PE', 500, 1], ['SELL', 'PE', 0, 2], ['BUY', 'PE', -500, 1] ] },
  { name: 'PRS Double Butterfly ±500, PT 50% of debit', source: 'PR Sundar double butterfly ±500, exit at 50% of entry debit', legs: [
    ['BUY', 'CE', -500, 1], ['SELL', 'CE', 0, 2], ['BUY', 'CE', 500, 1],
    ['BUY', 'PE', 500, 1], ['SELL', 'PE', 0, 2], ['BUY', 'PE', -500, 1] ], pt: 50 },
  { name: 'PRS Double Butterfly ±300', source: 'PR Sundar double butterfly (flat view), wings ±300', legs: [
    ['BUY', 'CE', -300, 1], ['SELL', 'CE', 0, 2], ['BUY', 'CE', 300, 1],
    ['BUY', 'PE', 300, 1], ['SELL', 'PE', 0, 2], ['BUY', 'PE', -300, 1] ] },
  { name: 'PRS 3-leg Call Ratio (as taught)', source: 'PR Sundar Nov 2025 live trade: buy CE ATM, sell CE +1000, sell PE −1000 — naked short put tail', risk: 'Unlimited', legs: [
    ['BUY', 'CE', 0, 1], ['SELL', 'CE', 1000, 1], ['SELL', 'PE', -1000, 1] ] },
  { name: 'PRS 3-leg Call Ratio + protective put', source: 'PR Sundar 3-leg call ratio + BUY PE −1500 hedge (defined risk)', legs: [
    ['BUY', 'CE', 0, 1], ['SELL', 'CE', 1000, 1], ['SELL', 'PE', -1000, 1], ['BUY', 'PE', -1500, 1] ] },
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
  const netEntry = priced.reduce((s, l) => s + l.entryPrice * l.qty * 65 * (l.action === 'BUY' ? 1 : -1), 0);
  results.push({
    name: c.name, source: c.source,
    risk: c.risk || (stats.maxLoss == null ? 'Unlimited' : 'Defined'),
    legs: c.legs.length, pt: c.pt || 0,
    dte45: base, dte45Full: full,
    netEntry: Math.round(netEntry),
    pop: stats.pop == null ? null : +stats.pop.toFixed(1),
    maxProfit: stats.maxProfit == null ? null : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss == null ? null : Math.round(stats.maxLoss),
    breakevens: (stats.breakevens || []).map((b) => Math.round(b)),
  });
  const r = results[results.length - 1];
  console.log(`\n${r.name} (${r.risk}, ${r.legs} legs${r.pt ? `, PT ${r.pt}%` : ''}) — ${r.source}`);
  console.log(`  45-DTE brokerage-only: ${r.dte45.wins}/${r.dte45.trades} wins ${r.dte45.winPct}% total ${fmt(r.dte45.total)} avg ${fmt(r.dte45.avg)} best ${fmt(r.dte45.best)} worst ${fmt(r.dte45.worst)} DD ${fmt(r.dte45.dd)}`);
  console.log(`  45-DTE FULL costs:     ${r.dte45Full.wins}/${r.dte45Full.trades} wins ${r.dte45Full.winPct}% total ${fmt(r.dte45Full.total)} avg ${fmt(r.dte45Full.avg)} best ${fmt(r.dte45Full.best)} worst ${fmt(r.dte45Full.worst)} DD ${fmt(r.dte45Full.dd)}`);
  console.log(`  Live 45-DTE POP: ${r.pop}% | net entry ${r.netEntry >= 0 ? 'debit ' + fmt(r.netEntry) : 'credit ' + fmt(-r.netEntry)} | max profit ${r.maxProfit == null ? '—' : fmt(r.maxProfit)} | max loss ${r.maxLoss == null ? 'Unlimited' : fmt(r.maxLoss)} | BEs ${r.breakevens.join(', ')}`);
}
const keepers = results.filter((r) => r.dte45Full.winPct >= 75 && r.dte45Full.total > 0);
console.log(`\nGATE (win% >= 75 AND profitable after FULL costs): ${keepers.length}/${results.length} pass — ${keepers.map((r) => r.name).join('; ') || 'none'}`);
fs.writeFileSync(path.join(__dirname, 'validate-prsundar-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate-prsundar-results.json');
