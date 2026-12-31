const fs = require('fs')

function report(file, terms) {
  const html = fs.readFileSync(file, 'utf8')
  console.log(`\n=== ${file} ===`)
  for (const t of terms) {
    const idx = html.indexOf(t)
    console.log(
      `"${t}": ${idx >= 0 ? 'line ' + html.substring(0, idx).split('\n').length : 'NOT FOUND'}`
    )
  }
}

report('Nifty_Strategy_Builder.html', [
  'Executive Summary Dashboard',
  'filterSetsDetails',
  'execSummaryGrid',
  'Feature Cards',
  'feature-card',
  'strategy-card',
  'Strategy Cards',
])

report('Nifty_Portfolio.html', [
  'You have no trades',
  'Closed Trades',
  'Saved Portfolios',
  'savedPortfoliosDetails',
  'no-trades',
  'empty-state',
  'emptyState',
  'toolbar',
])

report('backtest_simulator.html', [
  'Trade Execution Log',
  'Time-Step Controls',
  'payoff-table',
  'zebra',
  'nth-child',
  'Playback',
  'opstra-table',
  'time-step',
])
