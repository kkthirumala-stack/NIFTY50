const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Find all occurrences of btSpot and scenarioStartDate
const matches = [];
let pos = 0;
while (true) {
  const match = html.indexOf('btSpot', pos);
  if (match === -1) break;
  matches.push(match);
  pos = match + 'btSpot'.length;
}
console.log('btSpot matches count:', matches.length);
matches.forEach(m => {
  console.log(html.substring(Math.max(0, m - 60), Math.min(html.length, m + 120)));
  console.log('---');
});
