const fs = require('fs');
const html = fs.readFileSync('backtest_simulator.html', 'utf8');
const lines = html.split('\n');
lines.forEach((l, i) => {
  if (/â|Ã|Â|—|”|«|»/.test(l)) {
    console.log((i+1) + ': ' + l.trim().substring(0, 150));
  }
});