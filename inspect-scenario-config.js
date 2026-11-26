const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const idx = html.indexOf('function scenarioConfig(');
console.log('scenarioConfig in HTML at:', idx);
if (idx !== -1) {
  console.log(html.substring(idx, idx + 1500));
}

const bhtml = fs.readFileSync('backtest_simulator.html', 'utf8');
const bidx = bhtml.indexOf('function scenarioConfig(');
console.log('scenarioConfig in backtest_simulator at:', bidx);
if (bidx !== -1) {
  console.log(bhtml.substring(bidx, bidx + 1500));
}
