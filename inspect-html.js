const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const checks = [
  'Chart.js', 'chart.js', 'chartjs',
  'function loadTemplate',
  'loadTemplate(',
  'renderStrategies',
  'stratCard',
  'paperTradeDeck',
  'backtestPanel',
  'payoffChart',
  'mainTabs',
  'nav-tabs',
  'function showPayoff',
  'canvas id=',
  '</body>',
  '</html>',
];

checks.forEach(c => {
  const idx = html.indexOf(c);
  if (idx !== -1) {
    console.log('FOUND:', c, '-> at char', idx);
    console.log('  snippet:', JSON.stringify(html.substring(idx, idx+120)));
  } else {
    console.log('MISSING:', c);
  }
});
