'use strict'
// enhance2 Phase A S1 fixes on the ratio / ladder / portfolio pages.
// These pages have no DOM harness; tests are targeted source assertions
// plus inline-script syntax checks and the ladder floor arithmetic
// replicated from the page's own default legs (the badge logic itself is
// asserted in source: both tails tested).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8')

function inlineScriptsOk(html) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi
  let m,
    n = 0
  while ((m = re.exec(html))) {
    n++
    new Function(m[1])
  } // throws on syntax error
  return n
}

test('enhance2: all pages inline scripts parse; r = 6.5% everywhere', () => {
  for (const f of [
    'Nifty_Strategy_Builder.html',
    'Nifty_Strategy_Builder_V2.html',
    'Nifty_50_1-4_Ratio_Strategy_Builder.html',
    'Nifty_Ladder_Simulator.html',
    'Nifty_Portfolio.html',
  ]) {
    assert.ok(inlineScriptsOk(read(f)) >= 1, f)
  }
  assert.match(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /riskFree: 0\.065/)
  assert.match(read('Nifty_Ladder_Simulator.html'), /RISK_FREE_RATE = 0\.065/)
  assert.doesNotMatch(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /riskFree: 0\.07/)
  assert.doesNotMatch(read('Nifty_Ladder_Simulator.html'), /RISK_FREE_RATE = 0\.07/)
})

test('enhance2 R-1/R-2/R-3: ratio page honesty labels', () => {
  const s = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  assert.doesNotMatch(s, /VERIFIED 2025/)
  // Spots are checked against observed closes in ratio-page.test.js.
  assert.match(s, /volatility column is not verified/)
  assert.match(s, /losses can exceed the stop/)
  assert.match(s, /not<\/strong> the validated 1:4/)
  assert.match(
    s,
    /\+₹20,286 at 84\.8% win \(real NSE prices, 45-DTE after full costs \(no income tax\), 33 trades\)/
  )
  assert.match(s, /not comparable/)
  // OI: default off, model-labelled datasets.
  assert.match(s, /id="toggleOiBars" class=/)
  assert.doesNotMatch(s, /id="toggleOiBars" checked/)
  assert.match(s, /Illustrative Call OI — model, not market data/)
  assert.match(s, /Illustrative Put OI — model, not market data/)
  assert.doesNotMatch(s, /2026 Full Year/)
  assert.doesNotMatch(s, /Worst Drawdown/)
})

test('enhance2 R-6: ladder badge tests both tails; defaults are not zero-loss', () => {
  const s = read('Nifty_Ladder_Simulator.html')
  assert.match(s, /downsideFloor >= 0 && tailPnl >= 0/)
  assert.match(s, /Not Zero-Loss/)
  assert.doesNotMatch(s, /Zero-Loss Threshold Met/)
  // Default legs from the page: baseline +26200@369.05, −4×26700@185,
  // smoothing +26500@245, +26900@135, +27100@90, lot 65.
  const legs = [
    { dir: 1, lots: 1, strike: 26200, price: 369.05 },
    { dir: 1, lots: 1, strike: 26500, price: 245 },
    { dir: -1, lots: 4, strike: 26700, price: 185 },
    { dir: 1, lots: 1, strike: 26900, price: 135 },
    { dir: 1, lots: 1, strike: 27100, price: 90 },
  ]
  const expiry = (spot) =>
    legs.reduce((a, l) => a + l.dir * l.lots * 65 * (Math.max(0, spot - l.strike) - l.price), 0)
  assert.equal(Math.round(expiry(0)), -6438, 'downside floor at defaults')
  assert.ok(expiry(28100) >= 0, 'capped tail non-negative at defaults')
})

test('enhance2 R-11/R-12: portfolio strip, clear and export are tab-scoped', () => {
  const s = read('Nifty_Portfolio.html')
  assert.match(
    s,
    /const open = visibleList\(\);[\s\S]*?const openPnl = open\.length \? livePnlFor\(open\) : 0;/
  ) // enhance3: empty open = ₹0
  assert.doesNotMatch(s, /const open = visiblePositions\(\);\s*\n\s*const openPnl/)
  assert.match(s, /tabClosed = closedTrades\.filter/)
  assert.match(s, /unpriced excl\./)
  assert.match(s, /const scoped = visibleList\(\);/)
  assert.match(s, /position\.expiry \|\| state\.expiry/)
  assert.match(s, /Other tabs are untouched/)
  assert.doesNotMatch(s, /state\.positions = \[\];\s*\n\s*renderAll\(\);\s*\n\s*\}\);/)
})

test('enhance2 R-13: V2 margin guard removed (no double-count)', () => {
  const s = read('Nifty_Strategy_Builder_V2.html')
  const fn = s.slice(
    s.indexOf('function displayMargin'),
    s.indexOf('function suggestionMatchesView')
  )
  assert.match(fn, /addedExposure: 0/)
  assert.doesNotMatch(fn, /exposure === 0/)
})

test('enhance3: portfolio Total = Realized when no open trades; paper labelled', () => {
  const s = read('Nifty_Portfolio.html')
  // Empty open list is exactly ₹0 open P&L, not unknown — Total shows Realized.
  assert.match(s, /const openPnl = open\.length \? livePnlFor\(open\) : 0;/)
  assert.match(s, /const total = openPnl === null \? null : openPnl \+ realized;/)
  // Unpriced-closed caveat carried onto Total; open-unpriced stays unknown.
  assert.match(
    s,
    /metric\('Total P&L', total === null \? '-- \(open unpriced\)' : signed\(total\) \+ \(unpriced \?/
  )
  // No seeded/demo trades ship in the page; simulator saves are labelled
  // paper, not the user's real trades.
  assert.match(s, /Simulator \(paper — not a real trade\)/)
  assert.match(s, /ships with no seeded\/demo trades/)
  assert.doesNotMatch(s, /seedTrades|demoTrades|sampleTrades/)
})

test('enhance3: ratio honesty at top + sign-before-rupee formatting', () => {
  const s = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  assert.doesNotMatch(s, /2026 & 2025 Historical Backtest/)
  assert.match(s, /Sample-data backtest — estimated option prices/)
  // Short honesty line sits under the header, before the backtester section.
  const topNote = s.indexOf('Backtest figures on this page use a')
  assert.ok(topNote > 0 && topNote < s.indexOf('Strategy Backtester:'), 'honesty line near top')
  assert.match(s, /small sample<\/strong> \(52 dates, observed NSE closes, unverified volatility\)/)
  // No +₹${...} / sign-after-₹ patterns remain for signed money.
  assert.doesNotMatch(s, /\+₹\$\{/)
  assert.doesNotMatch(s, />= 0 \? '\+' : ''\}₹/)
  // Pure formatter extracted from the page: sign before ₹, no double sign.
  const m = s.match(/const fmtINR = [\s\S]*?const fmtINRSigned = [\s\S]*?\n    \};/)
  assert.ok(m, 'fmtINR/fmtINRSigned present')
  const { fmtINR, fmtINRSigned } = new Function(m[0] + '; return { fmtINR, fmtINRSigned };')()
  assert.equal(fmtINRSigned(-1366), '-₹1,366')
  assert.equal(fmtINRSigned(1366), '+₹1,366')
  assert.equal(fmtINRSigned(0), '+₹0')
  assert.equal(fmtINR(-1366), '-₹1,366')
  assert.equal(fmtINR(963327), '₹9,63,327')
})

test('enhance3: classic EM one path (expectedMoveSigma) in source', () => {
  const s = read('Nifty_Strategy_Builder.html')
  assert.match(s, /function expectedMoveSigma\(spot, years\)/)
  // Dashboard, analysis, exec, both chart bands, scenario: >= 6 call sites
  // plus the definition.
  assert.ok(
    (s.match(/expectedMoveSigma\(/g) || []).length >= 7,
    'all EM surfaces route through helper'
  )
  // Scenario sigma no longer uses the CE+PE-average pricing vol.
  assert.doesNotMatch(s, /const sigma = spot \* vol \* Math\.sqrt/)
  assert.match(s, /const sigma = expectedMoveSigma\(spot\)/) // adjust20: EM horizon defaults to front leg expiry (emYears), one path
  // Sizing 0-set explanation wired to capitalForOneSet.
  assert.match(s, /sizing\.capitalForOneSet/)
  assert.match(s, /Capital needed for 1 set/)
})

test('layout9: light classic theme on every page; Classic link prominent', () => {
  const v2 = read('Nifty_Strategy_Builder_V2.html')
  assert.match(v2, /<body class="light">/, 'V2 defaults light')
  assert.match(v2, /nifty-theme-light-default/, 'V2 one-time dark reset')
  assert.ok(
    v2.indexOf('href="/classic"') < v2.indexOf('id="refreshNseBtn"'),
    'Classic UI first in V2 header'
  )
  assert.match(v2, /href="\/classic" class="theme-btn primary"/)
  const pf = read('Nifty_Portfolio.html')
  assert.match(pf, /color-scheme: light;/)
  assert.match(pf, /--bg: #eef2f6;/)
  assert.match(pf, /--panel-alt: #f8fafc;/, 'previously undefined var defined')
  assert.match(pf, /--amber-soft: #fdf3e0;/)
  assert.doesNotMatch(pf, /--bg: #0a0e14/)
  assert.ok(
    pf.indexOf('href="/classic"') < pf.indexOf('href="/"'),
    'Classic first in portfolio nav'
  )
  const ratio = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  assert.match(ratio, /body \{ background-color: #eef2f6; color: #1e293b; \}/)
  assert.match(ratio, /\[class\*="bg-gray-9"\]/, 'dark utility overrides present')
  assert.match(ratio, /href="\/classic"/)
  const ladder = read('Nifty_Ladder_Simulator.html')
  assert.match(ladder, /--bg: #f8fafc;/, 'ladder already light')
  assert.match(ladder, /href="\/classic"/)
  const classic = read('Nifty_Strategy_Builder.html')
  assert.match(classic, /<body class="light">/)
})

test('layout10: no page silently blanks its payoff graph', () => {
  const pf = read('Nifty_Portfolio.html')
  assert.doesNotMatch(pf, /if \(!rect\.width\) return;/, 'portfolio silent blank removed')
  assert.match(pf, /never silently blank at zero size/)
  const ladder = read('Nifty_Ladder_Simulator.html')
  assert.doesNotMatch(
    ladder,
    /rect\.width === 0 \|\| rect\.height === 0\) return;/,
    'ladder silent blank removed'
  )
  assert.match(ladder, /never silently blank at zero size/)
  for (const f of ['Nifty_Strategy_Builder_V2.html', 'Nifty_50_1-4_Ratio_Strategy_Builder.html']) {
    assert.match(read(f), /typeof Chart === 'undefined'/, f + ' Chart.js guard')
    assert.match(read(f), /Chart library failed to load/, f + ' visible failure message')
  }
  const ratio = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  assert.doesNotMatch(ratio, /color: '#d1d5db'/, 'ratio legend visible on light theme')
  const classic = read('Nifty_Strategy_Builder.html')
  assert.match(
    classic,
    /#payoffChart \{ width: 100%; min-width: 0; height: 320px; min-height: 200px; \}/,
    'classic canvas size contract'
  )
  assert.doesNotMatch(
    classic,
    /Loading market option chain data…/,
    'classic graph no longer waits forever for spot'
  )
})

test('layout11: ratio chart containers have explicit height contract (no stretch loop)', () => {
  const ratio = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  // Payoff: fixed-height relative box, canvas capped; NOT flex-1/min-h only
  // (container height = canvas + crosshair host fed Chart.js responsive
  // sizing back into itself, stretching the canvas over ~9 screens).
  assert.match(
    ratio,
    /class="chart-box" style="position:relative;height:420px;flex:none;margin-bottom:76px">\s*<canvas id="payoffChart" style="max-height:420px">/,
    'payoff chart explicit height contract'
  )
  assert.doesNotMatch(
    ratio,
    /relative flex-1 min-h-\[340px\]/,
    'old auto-height payoff wrapper gone'
  )
  // Backtest chart: same contract.
  assert.match(
    ratio,
    /style="position:relative;height:284px;flex:none">\s*<canvas id="backtestChart">/,
    'backtest chart explicit height contract'
  )
  assert.doesNotMatch(
    ratio,
    /min-h-\[240px\]">\s*<canvas id="backtestChart">/,
    'old min-h-only backtest wrapper gone'
  )
  // Chart.js config stays responsive with maintainAspectRatio:false — safe
  // only because the containers above now have explicit heights.
  assert.equal(
    (ratio.match(/maintainAspectRatio: false/g) || []).length,
    2,
    'both charts maintainAspectRatio:false'
  )
  assert.equal((ratio.match(/responsive: true/g) || []).length, 2, 'both charts responsive')
})

test('layout11: portfolio x-axis labels inside canvas (right tick not clipped)', () => {
  const pf = read('Nifty_Portfolio.html')
  assert.match(
    pf,
    /const pad = \{ left: 58, right: 30, top: 12, bottom: 26 \};/,
    'right pad widened'
  )
  assert.match(
    pf,
    /ctx\.textAlign = 'right';\s*\n\s*ctx\.fillText\(fmt\(maxX, 0\), width - 4, height - 7\);/,
    'max tick right-aligned inside canvas'
  )
  assert.match(
    pf,
    /ctx\.fillText\('NIFTY at expiry', pad\.left \+ plotW \/ 2, height - 7\);/,
    'axis title centred, clear of both ticks'
  )
  assert.doesNotMatch(
    pf,
    /fillText\(fmt\(maxX, 0\), width - pad\.right/,
    'old centred-at-edge max tick gone'
  )
})

test('onepage: root V2 redirects to /classic, portfolio page to /classic#portfolio', () => {
  const v2 = read('Nifty_Strategy_Builder_V2.html')
  assert.match(v2, /onepage-redirect/, 'V2 redirect script')
  assert.match(v2, /location\.replace\("\/classic"\)/, 'V2 JS redirect')
  assert.match(v2, /http-equiv="refresh" content="0; url=\/classic"/, 'V2 meta refresh')
  assert.match(v2, /href="\/classic">Click here/, 'V2 visible fallback link')
  const pf = read('Nifty_Portfolio.html')
  assert.match(pf, /location\.replace\("\/classic#portfolio"\)/, 'portfolio JS redirect')
  assert.match(
    pf,
    /http-equiv="refresh" content="0; url=\/classic#portfolio"/,
    'portfolio meta refresh'
  )
  assert.match(pf, /href="\/classic#portfolio">Click here/, 'portfolio visible fallback link')
})

test('adjust96: server CSP/frame, ratio/ladder/v2 sync+escape', () => {
  const server = read('Nifty_Option_Chain_Server.js')
  assert.match(server, /Content-Security-Policy/)
  assert.match(server, /frame-ancestors 'self'/)
  assert.match(server, /'X-Frame-Options': 'SAMEORIGIN'/)
  assert.match(server, /object-src 'none'/)
  const ratio = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  assert.match(ratio, /adjust96 atomic \+ ISO year \+ badge/)
  assert.match(ratio, /data-year=/)
  assert.match(ratio, /esc96\(e\.id\)/)
  const ladder = read('Nifty_Ladder_Simulator.html')
  assert.match(ladder, /buffer = capped tail/)
  assert.match(ladder, /true max, not fixed 26700/)
  assert.match(ladder, /__ladderResetSync96/)
  assert.match(ladder, /adjust96 atomic apply/)
  const v2 = read('Nifty_Strategy_Builder_V2.html')
  assert.match(v2, /esc96\(e\)/)
  // ladder buffer arithmetic: baseline credit + intrinsic above cap - debit = tail
  const legs = [
    { dir: 1, lots: 1, strike: 26200, price: 369.05 },
    { dir: 1, lots: 1, strike: 26500, price: 245 },
    { dir: -1, lots: 4, strike: 26700, price: 185 },
    { dir: 1, lots: 1, strike: 26900, price: 135 },
    { dir: 1, lots: 1, strike: 27100, price: 90 },
  ]
  const tail = legs.reduce(
    (a, l) => a + l.dir * l.lots * 65 * (Math.max(0, 28100 - l.strike) - l.price),
    0
  )
  const intrinsic = legs.reduce(
    (a, l) => a + l.dir * l.lots * 65 * Math.max(0, 27600 - l.strike),
    0
  )
  assert.equal(
    Math.round(24111.75 + intrinsic - (245 + 135 + 90) * 65),
    Math.round(tail),
    'buffer equals capped tail'
  )
})

test('adjust98: ladder drawChart defines highestStrike (CI cf2089f pageerror)', () => {
  const s = read('Nifty_Ladder_Simulator.html')
  const start = s.indexOf('function drawChart(inp, legs)')
  assert.ok(start > 0, 'drawChart present')
  const body = s.slice(start, s.indexOf('// Tab Switching', start))
  // Execute drawChart with stubbed canvas/DOM/deps: must not throw
  // ReferenceError for highestStrike (it was updateUI-local).
  const ctxStub = new Proxy(
    {},
    { get: (t, p) => (p in t ? t[p] : () => {}), set: (t, p, v) => ((t[p] = v), true) }
  )
  const canvas = {
    getBoundingClientRect: () => ({ width: 800, height: 320 }),
    clientWidth: 800,
    clientHeight: 320,
    parentElement: { clientWidth: 800 },
    getContext: () => ctxStub,
    width: 0,
    height: 0,
  }
  const documentStub = { getElementById: () => canvas }
  const windowStub = { devicePixelRatio: 1 }
  const fn = new Function(
    'document',
    'window',
    'calcBaselineExpiry',
    'calcLadderExpiry',
    'calcPortfolioSnapshot',
    'formatINR',
    body + '; return drawChart;'
  )(
    documentStub,
    windowStub,
    () => 0,
    () => 0,
    () => ({ theoPnl: 0, deltaLots: 0, thetaINR: 0 }),
    (v) => String(v)
  )
  assert.doesNotThrow(() =>
    fn({ spot: 25280, dte: 37, iv: 0.144, s1: 26500, s2: 26900, s3: 27100 }, [])
  )
})

test('adjust104 ratio ladder sync labels', () => {
  assert.match(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /Synced from builder/)
  assert.match(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /legs NOT transferred/)
  assert.match(read('Nifty_Ladder_Simulator.html'), /adjust104-ladder/)
  assert.match(read('Nifty_Ladder_Simulator.html'), /ATM IV from builder/)
})

test('adjust127: playback speed, ladder sliders and ratio controls have accessible labels', () => {
  assert.match(read('backtest_simulator.html'), /id="opstraPlaySpeed" aria-label="Playback speed"/)
  const ladder = read('Nifty_Ladder_Simulator.html')
  for (const id of ['spotSlider', 'dteSlider', 'ivSlider']) {
    assert.match(ladder, new RegExp(`id="${id}" aria-label="[^"]+"`), 'ladder slider label ' + id)
  }
  const ratio = read('Nifty_50_1-4_Ratio_Strategy_Builder.html')
  for (const f of [
    'spotInput',
    'expirySelect',
    'dteInput',
    'vixInput',
    'lotSizeInput',
    'btYearSelect',
    'btWindowSelect',
    'btTpSelect',
    'btSlSelect',
  ]) {
    assert.ok(ratio.includes(`for="${f}"`), 'label for ' + f)
  }
  assert.match(ratio, /id="ratioModeSelect" aria-label="Ratio strategy direction"/)
  assert.match(ratio, /id="beWidenerSelect" aria-label="Breakeven mode"/)
  for (const id of ['simMoveSlider', 'simDaysSlider', 'simIvSlider']) {
    assert.match(ratio, new RegExp(`id="${id}" aria-label="[^"]+"`), 'ratio slider label ' + id)
  }
  assert.match(ratio, /aria-label="Leg strike price"/)
  assert.match(ratio, /aria-label="Remove leg"/)
})
