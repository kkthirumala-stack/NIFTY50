const fs = require('fs');

const core = fs.readFileSync('backtest-core.js', 'utf8');
const sIdx = core.indexOf('function resolveTerms(');
console.log(core.substring(sIdx, sIdx + 2800));
