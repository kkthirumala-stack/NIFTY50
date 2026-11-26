const fs = require('fs');
const core = fs.readFileSync('backtest-core.js', 'utf8');
const lines = core.split('\n');
console.log(lines.slice(95, 175).join('\n'));
