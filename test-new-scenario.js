const { parseCsv, spotOnOrBefore } = require('./backtest-core.js');
const fs = require('fs');

// Test with chain-data.csv
const csvText = fs.readFileSync('2025-2026/chain-data.csv', 'utf8');
const parsed = parseCsv(csvText);

console.log('Observations count:', parsed.observations.length);
const startObs = spotOnOrBefore(parsed.observations, '2025-01-07');
console.log('Start obs 2025-01-07:', startObs);

const nextObs = spotOnOrBefore(parsed.observations, '2025-01-14');
console.log('Next obs 2025-01-14:', nextObs);
