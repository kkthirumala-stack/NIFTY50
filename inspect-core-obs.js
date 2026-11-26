const fs = require('fs');

const core = fs.readFileSync('backtest-core.js', 'utf8');

const sIdx = core.indexOf('const observations = new Map(), expiries = new Set();');
console.log(core.substring(sIdx, sIdx + 1500));
