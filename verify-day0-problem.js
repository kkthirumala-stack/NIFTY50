const { scenario } = require('./backtest-core.js');

const config = {
  legs: [
    // Suppose user has ATM call bought today at 24000 for 150 rs
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 150 }
  ],
  start: '2024-05-20', end: '2024-06-20',
  // But historical spot on 2024-05-20 was 22500
  startSpot: 22500,
  vol: 0.15,
  lotSize: 65, slippage: 0, brokerage: 20, sample: () => 0
};

const result = scenario(config);
const day0 = result.rows[0];
console.log('Day 0 spot:', day0.spot);
console.log('Day 0 leg currentPrice:', day0.legsData[0].currentPrice);
console.log('Day 0 leg entryPrice:', day0.legsData[0].entryPrice);
console.log('Day 0 cumGrossPnl:', day0.cumGrossPnl);
