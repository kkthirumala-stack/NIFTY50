const fs = require('fs');

let testFile = fs.readFileSync('backtest-core.test.js', 'utf8');

const newTests = `
test('repriceEntry calculates entryPrice at startSpot so Day 0 gross P&L is exactly zero', () => {
  const result = scenario({
    ...config,
    legs: [{ action: 'BUY', type: 'CE', strike: 100, qty: 1, entryPrice: 999 }], // outdated live price
    startSpot: 100,
    repriceEntry: true
  });
  const day0 = result.rows[0];
  within(day0.cumGrossPnl, 0);
  assert.equal(day0.legsData[0].currentPrice, day0.legsData[0].entryPrice);
});

test('scenario pulls daily spots and IV from historical series when provided', () => {
  const series = [
    { iso: '2027-01-08', spot: 105, iv: 0.18, hasIv: true },
    { iso: '2027-01-11', spot: 115, iv: 0.22, hasIv: true }
  ];
  const result = scenario({
    ...config,
    start: '2027-01-08',
    end: '2027-01-11',
    series
  });
  assert.equal(result.rows[0].spot, 105);
  assert.equal(result.rows[0].vol, 0.18);
  assert.equal(result.rows[0].isHistorical, true);
  assert.equal(result.rows[1].spot, 115);
  assert.equal(result.rows[1].vol, 0.22);
  assert.equal(result.rows[1].isHistorical, true);
  within(result.rows[0].cumGrossPnl, 0); // entry repriced at historical spot
});
`;

testFile += newTests;
fs.writeFileSync('backtest-core.test.js', testFile, 'utf8');
console.log('✓ Added unit tests to backtest-core.test.js');
