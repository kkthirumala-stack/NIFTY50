const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const idx = html.indexOf('function simulateStrategy(');
console.log(html.substring(idx + 1800, idx + 4500));
