const { parseCsv, spotOnOrBefore, scenario } = require('./backtest-core.js');
const fs = require('fs');

const csvText = fs.readFileSync('2025-2026/chain-data.csv', 'utf8');
const parsed = parseCsv(csvText);
console.log('Parsed observations count:', parsed.observations.length);
console.log('First observation:', parsed.observations[0]);
console.log('Last observation:', parsed.observations.at(-1));

const obs = spotOnOrBefore(parsed.observations, '2025-01-14');
console.log('Observation for 2025-01-14:', obs);
