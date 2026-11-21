const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
// Check key injections
const checks = [
  ['Chart.js CDN', 'chart.js@4.4.0'],
  ['Backtest tab btn', 'tabBacktest'],
  ['Backtest panel', 'viewBacktest'],
  ['Backtest JS engine', 'BACKTEST ENGINE'],
  ['Chart canvas', 'id="btChart"'],
  ['Run button', 'runBacktestBtn'],
  ['Stats grid', 'btStatGrid'],
  ['Day table', 'btDayTable'],
  ['Summary div', 'btSummary'],
  ['Tab switcher', "id !== 'viewBacktest'"],
  ['</body> present', '</body>'],
];
let allOk = true;
checks.forEach(function([label, pattern]) {
  const ok = html.includes(pattern);
  if (!ok) allOk = false;
  console.log((ok ? 'OK' : 'MISSING') + ': ' + label);
});
console.log('\nTotal size:', html.length);
console.log(allOk ? '\n✅ All checks passed' : '\n❌ Some checks failed');
