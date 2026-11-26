const { parseCsv, scenario } = require('./backtest-core.js');
const fs = require('fs');

const csvText = fs.readFileSync('chain-data.csv', 'utf8');
const parsed = parseCsv(csvText);

// Test historical scenario with Long Range 10-Leg from 2025-01-07 to 2025-01-28
const legs = [
  { action: 'BUY', type: 'CE', strike: 23700, qty: 1, entryPrice: 999 }, // outdated entry price
  { action: 'BUY', type: 'PE', strike: 23700, qty: 1, entryPrice: 999 },
  { action: 'SELL', type: 'CE', strike: 24300, qty: 2, entryPrice: 999 },
  { action: 'SELL', type: 'PE', strike: 23100, qty: 2, entryPrice: 999 }
];

const result = scenario({
  legs,
  start: '2025-01-07',
  end: '2025-01-28',
  startSpot: 24000, // will be overridden by historical observation on 2025-01-07 (23707.9)
  vol: 0.15,
  lotSize: 65,
  slippage: 0.5,
  brokerage: 20,
  series: parsed.observations,
  repriceEntry: true
});

console.log('Total days in scenario:', result.rows.length);
console.log('Day 0 date:', result.rows[0].date);
console.log('Day 0 spot (historical):', result.rows[0].spot);
console.log('Day 0 IV (historical):', (result.rows[0].vol * 100).toFixed(2) + '%');
console.log('Day 0 isHistorical:', result.rows[0].isHistorical);
console.log('Day 0 leg 1 entryPrice:', result.rows[0].legsData[0].entryPrice.toFixed(2));
console.log('Day 0 leg 1 currentPrice:', result.rows[0].legsData[0].currentPrice.toFixed(2));
console.log('Day 0 cumGrossPnl:', result.rows[0].cumGrossPnl.toFixed(2));
console.log('Day 0 cumNetPnl (after brokerage & slippage):', result.rows[0].cumNetPnl.toFixed(2));

console.log('\nDay 1 date:', result.rows[1].date);
console.log('Day 1 spot (historical):', result.rows[1].spot);
console.log('Day 1 cumNetPnl:', result.rows[1].cumNetPnl.toFixed(2));

const finalRow = result.rows.at(-1);
console.log('\nFinal Day date:', finalRow.date);
console.log('Final Day spot (historical):', finalRow.spot);
console.log('Final Day cumNetPnl:', finalRow.cumNetPnl.toFixed(2));
