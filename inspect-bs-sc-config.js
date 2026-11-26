const fs = require('fs');

const bhtml = fs.readFileSync('backtest_simulator.html', 'utf8');
const idx = bhtml.indexOf('function scenarioConfig() {');
console.log(bhtml.substring(idx, idx + 1000));
