const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Check 1: does the tab handler now have initBtDates?
const tabHandlerIdx = html.indexOf("if (target === 'greeks') renderGreeks();");
console.log('Tab handler chunk:');
console.log(html.substring(tabHandlerIdx, tabHandlerIdx + 150));

// Check 2: where does the DOMContentLoaded wire-up end in our backtest IIFE?
const wireIdx = html.indexOf('/* \u2500\u2500 Wire up');
console.log('\nWire-up chunk:');
console.log(html.substring(wireIdx, wireIdx + 400));

// Check 3: Does runMonteCarlo exist?
console.log('\nrunMonteCarlo exists:', html.includes('function runMonteCarlo'));

// Check 4: Does runMcBtn exist?
console.log('runMcBtn exists:', html.includes('id="runMcBtn"'));
