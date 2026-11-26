const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const idx = html.indexOf('function simulateStrategy(');
console.log('simulateStrategy at:', idx);
if (idx !== -1) {
  console.log(html.substring(idx, idx + 2000));
}
