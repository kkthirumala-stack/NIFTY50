const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Find the Trading System Rules Validation section
const idx = html.indexOf('Collapsible 1: Trading System Rules');
console.log('idx:', idx);
// Show 300 chars before it
console.log(JSON.stringify(html.substring(idx-300, idx+100)));
