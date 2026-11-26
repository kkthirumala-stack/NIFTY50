const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const idx = html.indexOf('function scenarioConfig() {');
console.log(html.substring(idx, idx + 1000));
