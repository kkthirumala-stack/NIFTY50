const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const sIdx = html.indexOf('window.runDayWiseSimulation =');
console.log('runDayWiseSimulation at:', sIdx);
if (sIdx !== -1) {
  console.log(html.substring(sIdx, sIdx + 1500));
}

const bhtml = fs.readFileSync('backtest_simulator.html', 'utf8');
const bsIdx = bhtml.indexOf('function runDayWiseSimulation(');
console.log('runDayWiseSimulation in backtest_simulator at:', bsIdx);
if (bsIdx !== -1) {
  console.log(bhtml.substring(bsIdx, bsIdx + 1500));
}
