// 45-DTE validation harness (v2, rebuilt 2026-11-28 after /tmp was cleared).
// Method (same as the original /tmp/validate45.js, see files/45-DTE-Validation.md):
//   for every weekly expiry in the safe window, enter 45 calendar days before
//   it, hold to expiry, re-enter weekly. Strikes re-anchored to the entry-date
//   spot via BacktestCore.reanchorLegs (builder anchor 25600 -> entry ATM).
//   Entry marks = Black-Scholes model prices at entry spot/IV, T = 45/365
//   (scenario() prices the entry at (end - start)/365). Exit = intrinsic at
//   the expiry spot. Costs = the simulator's own convention: brokerage
//   Rs 20/leg + slippage 0.5 pt x lot 65 x qty per leg (the ORIGINAL harness
//   charged slippage per leg ignoring qty — that error is NOT repeated here).
// Safe window: expiries 2025-02-25 .. 2026-11-24 (92 trades). The 2026-12-01
// expiry is EXCLUDED by design (the window is frozen at the 92-trade
// baseline the buckets were published on; the 1-Dec close has settled
// since, but adding it would move every figure). The 2026-11-24 expiry
// settles at the 23-Nov close (the previous trading day — 24 Nov was a
// market holiday, and NSE settles a holiday expiry at the previous close,
// labelled carried, not interpolated).
// Usage: node validate45-v2.js [csvPath]   (default: chain-data-daily.csv)
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');

const csvPath = process.argv[2] || path.join(__dirname, 'chain-data-daily.csv');
const hist = B.parseCsv(fs.readFileSync(csvPath, 'utf8'));
const obs = hist.observations;

// Templates from the builder HTML (offset arrays [action, type, offset, qty]).
const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8');
const ti = html.indexOf('const templates = [');
if (ti < 0) throw new Error('templates array not found in builder');
let depth = 0, j = ti;
for (; j < html.length; j++) {
  if (html[j] === '[') depth++;
  if (html[j] === ']') { depth--; if (!depth) break; }
}
const templates = eval(html.slice(ti + 'const templates = '.length, j + 1));
if (!Array.isArray(templates) || templates.length !== 17) throw new Error(`expected 17 templates, got ${templates && templates.length}`);

const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24');
console.log(`CSV: ${obs.length} observations, ${hist.expiries.size || [...hist.expiries].length} expiries, last obs ${obs[obs.length - 1].iso}`);
console.log(`Safe expiries ${expiries[0]} .. ${expiries[expiries.length - 1]}: ${expiries.length} trades/template`);

const results = [];
for (const t of templates) {
  const absLegs = t.legs.map((l) => ({ action: l[0], type: l[1], strike: 25600 + l[2], qty: l[3] }));
  const nets = [];
  for (const expiry of expiries) {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY));
    const entryObs = B.spotOnOrBefore(obs, entry);
    if (!entryObs) throw new Error(`no entry observation for ${expiry} (entry ${entry})`);
    const legs = B.reanchorLegs(absLegs, 25600, entryObs.spot);
    const r = B.scenario({
      legs, start: entry, end: expiry,
      startSpot: entryObs.spot, vol: entryObs.iv,
      lotSize: 65, slippage: 0.5, brokerage: 20,
      series: obs, repriceEntry: true,
    });
    const rows = r.rows;
    if (!rows.length) throw new Error(`no rows for ${expiry}`);
    nets.push(rows[rows.length - 1].cumNetPnl);
  }
  const total = nets.reduce((a, b) => a + b, 0);
  const wins = nets.filter((n) => n > 0).length;
  let cum = 0, peak = 0, dd = 0;
  for (const n of nets) { cum += n; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  results.push({
    name: t.name, legs: t.legs.length, risk: t.risk || '',
    trades: nets.length, wins, winPct: +(100 * wins / nets.length).toFixed(1),
    total: Math.round(total), avg: Math.round(total / nets.length),
    best: Math.round(Math.max(...nets)), worst: Math.round(Math.min(...nets)),
    dd: Math.round(dd),
  });
}
results.sort((a, b) => b.total - a.total);
const fmt = (n) => (n >= 0 ? '+' : '−') + '₹' + Math.abs(n).toLocaleString('en-IN');
console.log('\nRank | Template | Trades | Wins | Win% | Total net | Avg | Best | Worst | Max DD');
results.forEach((r, i) => {
  console.log(`${String(i + 1).padStart(2)} | ${r.name} | ${r.trades} | ${r.wins} | ${r.winPct}% | ${fmt(r.total)} | ${fmt(r.avg)} | ${fmt(r.best)} | ${fmt(r.worst)} | ${fmt(r.dd)}`);
});
console.log(`\nProfitable: ${results.filter((r) => r.total > 0).length}/17`);
fs.writeFileSync(path.join(__dirname, 'validate45-v2-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate45-v2-results.json');
