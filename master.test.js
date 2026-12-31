// Master round pure-logic tests: provenance, dashboard, CSV pack,
// aggregate risk, crosshair data, event seeds.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const P = require('./payoff-math.js')

test('master provenance: stale quote + chain age never call weekend live', () => {
  assert.equal(P.isStaleQuote('PE', 25921.8, 27000, 3 / 365, 1051.5), true)
  assert.equal(P.isStaleQuote('CE', 25600, 25600, 30 / 365, 200), false)
  const sat = P.chainAgeLabel('04-Dec-2026 15:40:14', new Date('2026-12-05T10:00:00+05:30'))
  assert.equal(sat.stale, true)
  assert.match(sat.label, /Friday close/)
  assert.match(sat.label, /not live/)
  // adjust93/96: after the 15:30 close a fresh stamp is NOT live (the
  // adjust36 same-day<=20min rule and the 15:35 grace are gone — chainAge
  // and istMarketOpen share the 15:30 bound).
  const afterClose = P.chainAgeLabel('04-Dec-2026 15:40:14', new Date('2026-12-04T15:45:00+05:30'))
  assert.equal(afterClose.stale, true)
  assert.match(afterClose.label, /not live/)
  const grace = P.chainAgeLabel('04-Dec-2026 15:32:00', new Date('2026-12-04T15:33:00+05:30'))
  assert.equal(grace.stale, true, '15:32 stamp read 15:33 is stale, no 15:35 grace')
  const live = P.chainAgeLabel('04-Dec-2026 15:20:14', new Date('2026-12-04T15:25:00+05:30'))
  assert.equal(live.stale, false)
  assert.match(live.label, /live chain/)
  assert.equal(P.markValue('100', 'model'), '~100')
  assert.equal(P.markValue('100', 'live'), '100')
})

test('master dashboard aggregation: slicers, equity/DD, histogram, heatmap', () => {
  const rows = [
    { strategy: 'A', group: 'G1', expiry: '2026-01-06', pnl: 100, measure: 'm' },
    { strategy: 'A', group: 'G1', expiry: '2026-02-03', pnl: -50, measure: 'm' },
    { strategy: 'B', group: 'G2', expiry: '2027-01-05', pnl: 200, measure: 'm' },
  ]
  const agg = P.dashboardAggregate(rows, {})
  assert.equal(agg.totalPnl, 250)
  assert.equal(agg.trades, 3)
  assert.equal(agg.byStrategy[0].key, 'B')
  assert.equal(agg.byMonth.length, 3)
  assert.equal(agg.byYear.length, 2)
  assert.equal(agg.equity.at(-1).equity, 250)
  assert.equal(agg.maxDrawdown, -50)
  assert.equal(
    agg.histogram.reduce((a, b) => a + b.count, 0),
    3
  )
  assert.equal(agg.heatmap['2026'][1], 100)
  const filtered = P.dashboardAggregate(rows, { group: 'G1', from: '2026-02-01' })
  assert.equal(filtered.trades, 1)
  assert.equal(filtered.totalPnl, -50)
})

test('master Power BI CSV pack: flat tidy trades + summary, provenance column', () => {
  const rows = [
    {
      strategy: 'A, x',
      group: 'G',
      expiry: '2026-01-06',
      entry: '2025-11-22',
      exit: '2026-01-06',
      pnl: 123.6,
      costs: 10,
      measure: '45-DTE after full costs (no income tax) (stored validated)',
      provenance: 'stored validated figure',
    },
  ]
  const csv = P.powerBiCsv(rows, false)
  assert.match(csv, /^strategy,group,expiry,entry,exit,pnl,win,costs,measure,provenance\n/)
  assert.match(csv, /"A, x",G,2026-01-06,2025-11-22,2026-01-06,124,1,10,/)
  const sum = P.powerBiCsv(rows, true)
  assert.match(sum, /^strategy,group,measure,trades,wins,win_rate_pct,total_pnl,provenance\n/)
  assert.match(sum, /100\.00,124,stored validated figure/)
})

test('master aggregate risk: per-leg years/IV, books, margin, tail', () => {
  const agg = P.aggregateRisk(
    [
      {
        action: 'SELL',
        type: 'CE',
        strike: 26000,
        qty: 1,
        entryPrice: 100,
        years: 30 / 365,
        iv: 0.13,
        expiry: '2027-01-26',
        book: 'REAL',
      },
      {
        action: 'BUY',
        type: 'CE',
        strike: 26500,
        qty: 1,
        entryPrice: 40,
        years: 30 / 365,
        iv: null,
        ivSource: 'model',
        expiry: '2027-01-26',
        book: 'PAPER',
      },
    ],
    25600,
    65
  )
  assert.equal(agg.legs, 2)
  assert.equal(agg.modeledIvLegs, 1)
  assert.ok(agg.theta > 0, 'net short spread theta positive')
  assert.ok(agg.margin > 0)
  assert.ok(agg.maxLoss < 0 && Number.isFinite(agg.maxLoss), 'defined-risk spread max loss finite')
  assert.equal(agg.byBook.REAL.legs, 1)
  assert.equal(agg.byExpiry['2027-01-26'].legs, 2)
  const naked = P.aggregateRisk(
    [
      {
        action: 'SELL',
        type: 'CE',
        strike: 26000,
        qty: 1,
        entryPrice: 100,
        years: 30 / 365,
        iv: 0.13,
      },
    ],
    25600,
    65
  )
  assert.equal(naked.maxLoss, null, 'uncapped tail stays null, never a window number')
})

test('master crosshair data: interp, hidden series, pin delta', () => {
  const series = [
    {
      label: 'Expiry',
      points: [
        { x: 25000, y: -100 },
        { x: 26000, y: 100 },
      ],
    },
    { label: 'Hidden', visible: false, valueAt: () => 5 },
    { label: 'Fn', valueAt: (x) => x - 25500 },
  ]
  const out = P.crosshairData(series, 25500, 25000)
  assert.equal(out[0].y, 0)
  assert.equal(out[0].delta, 100)
  assert.equal(out[1].y, null)
  assert.equal(out[2].y, 0)
  assert.equal(out[2].delta, 500)
})

test('master event seeds: only audit-verified dates, budget expected-not-official', () => {
  const dates = P.EVENT_SEEDS.filter((e) => e.date).map((e) => e.date)
  assert.ok(dates.includes('2027-02-05')) // RBI
  assert.ok(dates.includes('2027-01-27') && dates.includes('2027-11-17')) // FOMC revised
  assert.ok(!dates.some((d) => d.startsWith('2026-12'))) // wrong built-ins gone
  const budget = P.EVENT_SEEDS.find((e) => e.type === 'budget')
  assert.match(budget.label, /expected, not official/)
  const rule = P.EVENT_SEEDS.find((e) => e.type === 'expiry-rule')
  assert.match(rule.label, /Tuesday/)
  assert.match(rule.label, /provisional/)
  assert.equal(P.eventsInWindow(P.EVENT_SEEDS, '2027-02-01', '2027-02-28').length, 2)
})

test('master pages: dashboard, crosshair helper, dead items removed, disclosures', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8')
  const classic = read('Nifty_Strategy_Builder.html')
  assert.match(classic, /Backtest Dashboard \(Power BI-style\)/)
  assert.match(classic, /Power BI pack: trades CSV/)
  assert.match(classic, /attachCrosshair/)
  assert.doesNotMatch(classic, /mcDistributionChart/)
  assert.doesNotMatch(classic, /strategySchedulerBody/)
  assert.doesNotMatch(classic, /heatmapGrid/)
  assert.doesNotMatch(classic, /Settings \(decorative/)
  assert.match(classic, /synthetic Tuesdays before Sep-2025/)
  assert.match(classic, /stored figures govern/)
  assert.match(classic, /EntrySource/)
  for (const f of [
    'Nifty_Strategy_Builder_V2.html',
    'Nifty_50_1-4_Ratio_Strategy_Builder.html',
    'Nifty_Ladder_Simulator.html',
    'Nifty_Portfolio.html',
  ]) {
    assert.match(read(f), /attachCrosshair/, f + ' crosshair')
    assert.match(read(f), /payoff-math\.js/, f + ' payoff-math')
  }
  assert.match(read('Nifty_Portfolio.html'), /Aggregate risk \(all books\)/)
  assert.match(read('Nifty_Strategy_Builder_V2.html'), /nifty-v2-basket-v1/)
})

test('master2 dashboard: DD-Mon-YYYY run expiry normalises to ISO (heatmap year, not day)', () => {
  const B = require('./backtest-core.js')
  // Run trades carry formatExpiryDate() strings; dashboardRunRows must
  // isoDay() them before dashboardAggregate buckets by ISO prefix.
  const raw = [
    {
      strategy: 'Long Range 1:4 Call Ratio Spread',
      group: 'Long Range 75%+',
      expiry: '06-Jan-2026',
      pnl: 100,
    },
    {
      strategy: 'Long Range 1:4 Call Ratio Spread',
      group: 'Long Range 75%+',
      expiry: '03-Feb-2026',
      pnl: -40,
    },
    { strategy: 'Other', group: 'Non-Directional', expiry: '05-Jan-2027', pnl: 10 },
  ]
  const rows = raw.map((t) => ({ ...t, expiry: B.isoDay(t.expiry) }))
  const agg = P.dashboardAggregate(rows, { group: 'Long Range 75%+' })
  assert.equal(agg.trades, 2, 'group slicer matches run rows under stored group key')
  assert.equal(agg.totalPnl, 60)
  assert.deepEqual(
    Object.keys(agg.heatmap),
    ['2026'],
    'heatmap rows are years, never day numbers 01-31'
  )
  assert.equal(agg.heatmap['2026'][1], 100)
  assert.equal(agg.heatmap['2026'][2], -40)
  assert.deepEqual(
    agg.byMonth.map((o) => o.key),
    ['2026-01', '2026-02']
  )
  const classic = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.match(classic, /BacktestCore\.isoDay\(v\)/, 'dashboardRunRows normalises dates via isoDay')
  assert.match(classic, /dashboardGroupByName/, 'one group derivation for stored + run rows')
  assert.match(
    classic,
    /groupByName\[t\.strategy\] \|\| t\.group/,
    'run group falls back to stored key'
  )
  assert.match(classic, /Run Expiry Simulation to populate/, 'stored-mode instructive empty state')
  assert.doesNotMatch(classic, /Needs per-trade run data/)
})

test('master2 classic defects: state-aware live, one toggle set, calendar past split', () => {
  const classic = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.match(classic, /function chainIsLive\(\)/)
  assert.match(classic, /PAPER TRADE \(last close\)/)
  assert.match(
    classic,
    /paper P&L \(last close\)/,
    'adjust84/85 heading replaced the old P&L (MTM, last close) label; state-aware live/last-close kept'
  )
  assert.doesNotMatch(classic, /Spot at live price|IV at live level|today's chain/)
  assert.match(
    classic,
    /hideToggles: true/,
    'payoff helper toggles hidden — checkboxes are the one set'
  )
  assert.match(
    classic,
    /modeledPnlAt\(x, number\(\$\('#scenarioDte'\)\.value\)/,
    'pin/readout uses tooltip scenario inputs'
  )
  assert.match(classic, /refreshTable\(\)/, 'open data table refreshes on redraw/toggle')
  assert.match(classic, /Past events/, 'past calendar events split out of Upcoming')
  assert.match(classic, /labelStep/, 'histogram/bar x-labels thinned')
})
