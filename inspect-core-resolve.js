const fs = require('fs');

const core = fs.readFileSync('backtest-core.js', 'utf8');
const rIdx = core.indexOf('function resolveTerms(');
const endIdx = core.indexOf('const price =', rIdx);
console.log('resolveTerms from', rIdx, 'to', endIdx);
console.log(core.substring(rIdx, endIdx));
