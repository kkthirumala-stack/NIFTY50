const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Find all occurrences of historicalCsv
let pos = 0;
while (true) {
  const match = html.indexOf('historicalCsv', pos);
  if (match === -1) break;
  console.log(`historicalCsv at ${match}:`);
  console.log(html.substring(Math.max(0, match - 100), Math.min(html.length, match + 300)));
  console.log('---');
  pos = match + 'historicalCsv'.length;
}
