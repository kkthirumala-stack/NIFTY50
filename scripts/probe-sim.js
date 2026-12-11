const fs = require('fs');
const html = fs.readFileSync('backtest_simulator.html', 'utf8');
const lines = html.split('\n');
for (let i = 68; i < 110; i++) console.log((i+1) + ': ' + lines[i]);
console.log('---');
for (let i = 270; i < 300; i++) console.log((i+1) + ': ' + lines[i]);
console.log('---');
for (let i = 128; i < 165; i++) console.log((i+1) + ': ' + lines[i]);