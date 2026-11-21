const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Find the main tab-switching event handler
// Look for where tabs are switched (hidden/show of tab-panes)
const patterns = [
  "tab-pane",
  "aria-selected",
  "data-tab",
  "tabPayoff",
  "viewPayoff",
  "querySelectorAll('.tab')",
  "querySelectorAll(\".tab\")",
];

patterns.forEach(p => {
  const idx = html.indexOf(p);
  if (idx !== -1) {
    console.log('\n==FOUND: ' + p + ' at ' + idx);
    console.log(html.substring(Math.max(0,idx-50), idx+400));
  }
});

// Find Multi-Bot section
const botIdx = html.indexOf('Multi-Bot') || html.indexOf('botPanel') || html.indexOf('7 Bots');
console.log('\n\n==BOT SEARCH:');
['Multi-Bot', '7 Bot', 'botPanel', 'Command Center', 'BotCmd', 'bot-panel'].forEach(p => {
  const i = html.indexOf(p);
  if (i !== -1) {
    console.log('FOUND:', p, 'at', i);
    console.log(html.substring(i, i+200));
  }
});
