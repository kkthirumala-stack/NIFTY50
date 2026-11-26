const fs = require('fs');

const core = fs.readFileSync('backtest-core.js', 'utf8');
const sIdx = core.indexOf('const rows = dates.map');
console.log(core.substring(sIdx - 100, sIdx + 1200));
