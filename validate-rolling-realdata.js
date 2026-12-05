// Rolling weekly re-validation on REAL NSE data (2026-11-28).
// Method: B.rollingTrades — enter 7 days before every weekly expiry in the
// parsed CSV, hold to expiry, re-enter weekly. Same cost model as
// historicalTrades (brokerage Rs 20/leg + slippage 0.5 pt x lot 65).
// A holiday expiry settles at the previous close (NSE's rule), so the base
// is every weekly expiry in the CSV — the 6 holiday Tuesdays are settled,
// not skipped. Usage: node validate-rolling-realdata.js
const fs = require('fs');
const path = require('path');
const B = require('./backtest-core.js');

const csvPath = path.join(__dirname, 'chain-data-daily.csv');
const hist = B.parseCsv(fs.readFileSync(csvPath, 'utf8'));
const obs = hist.observations;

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

console.log(`CSV: ${obs.length} observations, ${hist.expiries.size || [...hist.expiries].length} expiries, last obs ${obs[obs.length - 1].iso}`);

const results = [];
for (const t of templates) {
  const legs = t.legs.map((l) => [l[0], l[1], l[2], l[3]]);
  const r = B.rollingTrades(hist, legs);
  results.push({
    name: t.name, legs: t.legs.length, risk: t.risk || '',
    trades: r.trades.length, wins: r.wins,
    winPct: r.trades.length ? +(100 * r.wins / r.trades.length).toFixed(1) : 0,
    total: Math.round(r.totalNet), avg: Math.round(r.avgNet),
    best: Math.round(r.best), worst: Math.round(r.worst),
    dd: Math.round(r.maxDrawdown),
  });
}
results.sort((a, b) => b.total - a.total);
const fmt = (n) => (n >= 0 ? '+' : '−') + '₹' + Math.abs(n).toLocaleString('en-IN');
console.log('\nRank | Template | Trades | Wins | Win% | Total net | Avg | Best | Worst | Max DD');
results.forEach((r, i) => {
  console.log(`${String(i + 1).padStart(2)} | ${r.name} | ${r.trades} | ${r.wins} | ${r.winPct}% | ${fmt(r.total)} | ${fmt(r.avg)} | ${fmt(r.best)} | ${fmt(r.worst)} | ${fmt(r.dd)}`);
});
console.log(`\nProfitable: ${results.filter((r) => r.total > 0).length}/17`);
fs.writeFileSync(path.join(__dirname, 'validate-rolling-realdata-results.json'), JSON.stringify(results, null, 2));
console.log('Wrote validate-rolling-realdata-results.json');
