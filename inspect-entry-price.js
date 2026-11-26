const fs = require('fs');

const core = fs.readFileSync('backtest-core.js', 'utf8');
console.log('=== backtest-core.js length:', core.length);

// Search for entryPrice in backtest-core.js
const lines = core.split('\n');
lines.forEach((l, i) => {
  if (l.includes('entryPrice') || l.includes('startSpot') || l.includes('historicalTrade') || l.includes('optionModelPrice') || l.includes('pricing') || l.includes('premium')) {
    if (l.trim().length < 150) {
      console.log(`core L${i+1}: ${l.trim()}`);
    }
  }
});
