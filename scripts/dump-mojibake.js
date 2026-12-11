const fs = require('fs');
const html = fs.readFileSync('backtest_simulator.html', 'utf8');
const lines = html.split('\n');
lines.forEach((l, i) => {
  if (/â|Ã|Â|ð|Î/.test(l)) {
    console.log('L' + (i+1) + ': ' + l.trim());
  }
});