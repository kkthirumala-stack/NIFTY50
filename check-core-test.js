const fs = require('fs');

const testFile = fs.readFileSync('backtest-core.test.js', 'utf8');
console.log('backtest-core.test.js:');
console.log(testFile);
