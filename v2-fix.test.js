// Regression tests for V2 terminal defects 11-17 (live-verified 12 Dec).
// Pure helpers are extracted from the marked block in the V2 page and run
// against the real payoff-math; wiring that only exists in the DOM is
// covered by source assertions (same spirit as builder-dom.test.js).
// Run: node --test v2-fix.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const PM = require('./payoff-math.js')

// V2_HTML override lets a new regression test be run against the previous
// round's page to prove it fails there before the fix (fix6).
const html = fs.readFileSync(
  process.env.V2_HTML || path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'),
  'utf8'
)
const start = html.indexOf('// v2-fix-helpers:start')
const end = html.indexOf('// v2-fix-helpers:end')
assert.ok(start > 0 && end > start, 'helpers block present')
const ctx = { PayoffMath: PM, console }
vm.createContext(ctx)
vm.runInContext(
  html.slice(start, end) +
    `
;globalThis.__h = { clampDaysPassed, priceMark, anyModelPrice, formatRupee,
  formatPopPercent, nakedTailInfo, evaluateLegsCore, displayMargin,
  suggestionMatchesView, formatPrice, markedPrice, decideQuoteSource,
  modelPriceLegs, downgradeLiveToStale, indexLiveChainRows, playbookPriceNote, inputPriceValue,
  parsePremiumInput, legPremiumCellHtml, serializeActiveLegs, restoreActiveLegs, chainTooltip };`,
  ctx
)
const H = ctx.__h

const SPOT = 25698.9,
  IV = 0.151,
  DTE = 10,
  LOT = 65,
  ATM = 25700
const priced = (legs) =>
  legs.map((l) => ({
    ...l,
    price: Number(PM.optionModelPrice(l.type, SPOT, l.strike, DTE / 365, IV).toFixed(2)),
    priceSource: 'model',
  }))
const mathLegs = (legs) =>
  legs.map((l) => ({
    action: l.side,
    strike: l.strike,
    type: l.type,
    qty: l.qty,
    entryPrice: l.price,
  }))
const condor = priced([
  { side: 'BUY', strike: ATM - 800, type: 'PE', qty: 1 },
  { side: 'SELL', strike: ATM - 400, type: 'PE', qty: 1 },
  { side: 'SELL', strike: ATM + 400, type: 'CE', qty: 1 },
  { side: 'BUY', strike: ATM + 800, type: 'CE', qty: 1 },
])

test('11: Days Passed capped at DTE; headline stats use live spot/IV/DTE', () => {
  assert.equal(H.clampDaysPassed(30, 10), 10)
  assert.equal(H.clampDaysPassed(3, 10), 3)
  assert.equal(H.clampDaysPassed(-2, 10), 0)
  // Headline path in updateAnalytics must not read the what-if sliders.
  assert.match(
    html,
    /computePayoffStats\(\{ legs: mathLegs, lotSize: LOT, spot: SPOT, years: BASE_DTE \/ 365, vol: BASE_IV \}\)/
  )
  assert.match(html, /portfolioGreeks\(mathLegs, SPOT,/)
  assert.match(html, /getOneSigmaRange\(SPOT, BASE_IV, BASE_DTE\)/)
  assert.doesNotMatch(html, /spot: simSpot/)
  assert.doesNotMatch(html, /getOneSigmaRange\(simSpot/)
  assert.match(html, /id="whatIfReadout"/)
  assert.match(html, /What-if only \(model ~\)/)
})

test('12: risk banner derives naked qty from actual legs', () => {
  const ratio14 = H.nakedTailInfo([
    { side: 'BUY', strike: ATM + 300, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 800, type: 'CE', qty: 4 },
  ])
  assert.equal(ratio14.show, true)
  assert.match(ratio14.text, /1:4 CE ratio — 3x naked/)

  const ratio12 = H.nakedTailInfo([
    { side: 'BUY', strike: ATM + 100, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 2 },
  ])
  assert.match(ratio12.text, /1:2 CE ratio — 1x naked/)
  assert.doesNotMatch(ratio12.text, /1:4|3x/)

  const straddle = H.nakedTailInfo([
    { side: 'SELL', strike: ATM, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM, type: 'PE', qty: 1 },
  ])
  assert.match(straddle.text, /1x naked short CE/)
  assert.match(straddle.text, /1x naked short PE/)
  assert.doesNotMatch(straddle.text, /1:4|3x/)

  assert.equal(H.nakedTailInfo(condor).show, false)
  assert.doesNotMatch(html, /Unhedged 1:4 Ratio Tail Risk/)
})

test('13: canvases contained in fixed-height chart boxes; resize on view switch', () => {
  assert.match(html, /\.chart-box \{ position: relative; width: 100%; overflow: hidden; \}/)
  assert.match(html, /<div class="chart-box" style="height:290px;"><canvas id="payoffCanvas">/)
  assert.match(html, /<div class="chart-box" style="height:180px;"><canvas id="payoff-\$\{idx\}">/)
  assert.doesNotMatch(html, /<canvas id="payoff-\$\{idx\}" height=/)
  assert.match(html, /portfolioCharts\.forEach\(c => \{ try \{ c\.resize\(\)/)
  assert.match(html, /requestAnimationFrame\(\(\) => \{ updateAnalytics\(\); if \(chart\)/)
})

test('14: model prices marked ~, provenance never dropped', () => {
  assert.equal(H.priceMark('model'), '~')
  assert.equal(H.priceMark('intrinsic'), '~')
  assert.equal(H.priceMark(undefined), '~') // unknown fails safe
  assert.equal(H.priceMark('live'), '')
  assert.equal(H.priceMark('manual'), '')
  assert.equal(H.anyModelPrice(condor), true)
  // Chain, OI panel, legs table and playbook all render through
  // markedPrice/priceMark (provenance + 2dp in one place).
  assert.match(html, /markedPrice\(ceQ\.price, ceQ\.source\)/)
  assert.match(html, /markedPrice\(peQ\.price, peQ\.source\)/)
  assert.match(html, /oiOverrideTableBody/)
  assert.match(html, /priceMark\(l\.priceSource\)/)
  assert.match(html, /markedPrice\(wingLeg\.price, wingLeg\.priceSource\)/)
  assert.match(html, /markedPrice\(l\.currentLTP, l\.currentSource\)/)
  // No provenance-dropping bare-price helper remains.
  assert.doesNotMatch(html, /function getQuote\(/)
})

test('15: ranked-card POP/max P&L agree with analysis for identical legs', () => {
  const cases = [
    condor,
    priced([
      // 1:2 call ratio
      { side: 'BUY', strike: ATM + 100, type: 'CE', qty: 1 },
      { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 2 },
    ]),
    priced([
      // short straddle
      { side: 'SELL', strike: ATM, type: 'CE', qty: 1 },
      { side: 'SELL', strike: ATM, type: 'PE', qty: 1 },
    ]),
    priced([
      // long straddle (single-path POP, was hardcoded 50% on cards)
      { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
      { side: 'BUY', strike: ATM, type: 'PE', qty: 1 },
    ]),
  ]
  for (const legs of cases) {
    const card = H.evaluateLegsCore(legs, { spot: SPOT, iv: IV, dte: DTE, lotSize: LOT }, PM)
    const analysis = PM.computePayoffStats({
      legs: mathLegs(legs),
      lotSize: LOT,
      spot: SPOT,
      years: DTE / 365,
      vol: IV,
    })
    assert.ok(
      Math.abs(card.pop * 100 - analysis.pop) < 1e-9,
      `card POP ${card.pop * 100} != analysis POP ${analysis.pop}`
    )
    assert.equal(
      card.maxProfit,
      analysis.maxProfit === null ? 'Unlimited' : Math.round(analysis.maxProfit)
    )
    assert.equal(
      card.maxLoss,
      analysis.maxLoss === null ? 'Unlimited' : Math.round(analysis.maxLoss)
    )
  }
  // Loading a card uses the exact ranked legs, not a reprice.
  assert.match(
    html,
    /activeLegs = repriceIfModelOnly\(cand\.legs\.map\(l => \(\{ \.\.\.l \}\)\)\);/
  )
})

test('16: suggest numbers formatted; suggestion must match selected view', () => {
  assert.equal(H.formatRupee(10658.145500000001), '₹10,658')
  assert.equal(H.formatRupee(null), '—')
  assert.equal(H.formatPopPercent(null), '—') // never "—%"
  assert.equal(H.formatPopPercent(58.94), '58.9%')

  const bullLegs = [
    { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 1 },
  ]
  assert.equal(H.suggestionMatchesView('neutral', 'Bull Call Spread', bullLegs, 0.3), false)
  assert.equal(H.suggestionMatchesView('neutral', 'Iron Condor', condor, 0.01), true)
  assert.equal(H.suggestionMatchesView('bullish', 'Bull Call Spread', bullLegs, 0.3), true)
  assert.equal(H.suggestionMatchesView('bearish', 'Bull Call Spread', bullLegs, 0.3), false)
  assert.equal(
    H.suggestionMatchesView(
      'volatile',
      'Long ATM Straddle',
      [
        { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
        { side: 'BUY', strike: ATM, type: 'PE', qty: 1 },
      ],
      0
    ),
    true
  )
  // Page computes POP/max-risk locally and substitutes on mismatch.
  assert.match(html, /suggestionMatchesView\(view, name, legs, netDelta\)/)
  assert.match(html, /formatPopPercent\(stats\.pop\)/)
  assert.doesNotMatch(html, /rec\.pop \|\| '—'/)
  assert.doesNotMatch(html, /rec\.maxRisk/)
})

test('17: legend, DTE label, light-theme card, condor margin > max loss', () => {
  assert.match(html, /legend: \{ position: 'bottom'/)
  assert.match(html, /id="dteLabel" style="white-space:nowrap;"/)
  assert.match(html, /body\.light \.leaderboard-card\.selected \{ background: #dbeafe/)

  const stats = PM.computePayoffStats({
    legs: mathLegs(condor),
    lotSize: LOT,
    spot: SPOT,
    years: DTE / 365,
    vol: IV,
  })
  const margin = H.displayMargin(mathLegs(condor), SPOT, LOT, PM)
  assert.ok(margin.exposure > 0, 'exposure component present')
  assert.ok(
    margin.total > Math.abs(stats.maxLoss),
    `margin ${margin.total} must exceed max loss ${Math.abs(stats.maxLoss)}`
  )
  assert.equal(margin.total, margin.span + margin.exposure)
  assert.match(html, /Est\. Margin \(est\.\)/)

  // Naked book already carries exposure in payoff-math: no double count.
  const strangle = mathLegs(
    priced([
      { side: 'SELL', strike: ATM + 500, type: 'CE', qty: 1 },
      { side: 'SELL', strike: ATM - 500, type: 'PE', qty: 1 },
    ])
  )
  assert.equal(
    H.displayMargin(strangle, SPOT, LOT, PM).total,
    PM.estimateMargin(strangle, SPOT, LOT).totalMargin
  )
})

test('h(i): chain LTP marked ~ whenever model-derived; live only for selected expiry', () => {
  const base = {
    modelOnly: false,
    marketSource: 'live',
    chainExpiry: '16-Dec-2026',
    selectedExpiry: '16-Dec-2026',
    livePrice: 602.5,
  }
  assert.equal(H.decideQuoteSource(base), 'live')
  // Model IV row with no live quote, off-chain strike, wrong-expiry chain,
  // stale/manual/default source and custom-expiry mode are ALL model (~).
  assert.equal(H.decideQuoteSource({ ...base, livePrice: 0 }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, livePrice: undefined }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, selectedExpiry: '27-Apr' }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, chainExpiry: '' }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, marketSource: 'stale' }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, marketSource: 'manual' }), 'model')
  assert.equal(H.decideQuoteSource({ ...base, modelOnly: true }), 'model')
  assert.equal(H.markedPrice(602.5, 'model'), '~₹602.50')
  assert.equal(H.markedPrice(602.5, 'live'), '₹602.50')
  assert.equal(H.markedPrice(1051.5, 'stale'), '~₹1,051.50')
  assert.equal(H.markedPrice(1051.5, undefined), '~₹1,051.50') // unknown fails safe
  // Chain IV/OI gated on the chain belonging to the selected expiry, with
  // an explicit provenance note; getQuoteInfo routes through the guard.
  assert.match(
    html,
    /decideQuoteSource\(\{ modelOnly: modelOnlyExpiry, marketSource, chainExpiry: liveChainExpiry, selectedExpiry: selectedExpiryValue\(\), livePrice: liveOpt\?\.lastPrice \}\)/
  )
  assert.match(html, /const chainLive = isChainForSelectedExpiry\(\);/) // chain present (OI shown); freshness gates live wording separately
  assert.match(html, /id="chainProvenanceNote"/)
  assert.match(html, /no live quote for that strike/)
})

test('h(ii): custom expiry reprices everything at model; exit restores live path', () => {
  // Stale live-expiry premiums must not survive into model-only mode.
  const stale = condor.map((l) => ({ ...l, price: 999.99, priceSource: 'live' }))
  const repriced = H.modelPriceLegs(stale, SPOT, 142, IV, PM)
  for (const l of repriced) {
    assert.equal(l.priceSource, 'model')
    assert.equal(
      l.price,
      Number(PM.optionModelPrice(l.type, SPOT, l.strike, 142 / 365, IV).toFixed(2))
    )
    assert.equal(H.priceMark(l.priceSource), '~')
  }
  assert.equal(H.anyModelPrice(repriced), true)
  // POP computes on the repriced premiums (same path as analysis), and
  // differs from POP on the stale premiums it replaced.
  const card = H.evaluateLegsCore(repriced, { spot: SPOT, iv: IV, dte: 142, lotSize: LOT }, PM)
  const analysis = PM.computePayoffStats({
    legs: mathLegs(repriced),
    lotSize: LOT,
    spot: SPOT,
    years: 142 / 365,
    vol: IV,
  })
  assert.ok(Math.abs(card.pop * 100 - analysis.pop) < 1e-9)
  const staleCard = H.evaluateLegsCore(stale, { spot: SPOT, iv: IV, dte: 142, lotSize: LOT }, PM)
  assert.notEqual(card.pop, staleCard.pop)
  // Wiring: entering reprices legs + ranked cards + chain + basket and
  // regenerates playbook/POP via updateAnalytics; live load is blocked in
  // model-only mode; selecting a listed expiry exits and refetches live.
  assert.match(
    html,
    /function enterModelOnlyExpiry\(dte\) \{[\s\S]*?modelOnlyExpiry = true;[\s\S]*?activeLegs = modelPriceLegs\(activeLegs, SPOT, BASE_DTE, BASE_IV, PayoffMath\);[\s\S]*?repriceRankedCandidates\(\);[\s\S]*?renderLegs\(\); updateAnalytics\(\); renderChain\(\); renderBasket\(\);/
  )
  assert.match(html, /opt\.dataset\.custom = '1';/)
  assert.match(html, /if \(opt && opt\.dataset\.custom\) \{ enterModelOnlyExpiry/)
  assert.match(
    html,
    /modelOnlyExpiry = false;[\s\S]*?activeLegs = priceLegs\(activeLegs\);[\s\S]*?loadLiveNse\(e\.target\.value\);/
  )
  assert.match(html, /if \(modelOnlyExpiry\) \{ showToast\('Custom expiry is model/)
  assert.match(html, /liveChainExpiry = payloadExpiry;/)
  assert.match(html, /Custom expiry — Black-Scholes model \(~\) prices\/IV only/)
  assert.match(html, /badge\.textContent = 'Custom expiry — model only'/)
  // Custom options survive a live-expiry reload (exit/re-enter via select).
  assert.match(html, /customOpts\.forEach\(o => sel\.appendChild\(o\)\)/)
})

test('h(iii): off-chain / imported / restored legs never present model as live', () => {
  // 27000PE with no chain quote is model-priced and marked.
  const offChain = H.modelPriceLegs(
    [{ side: 'BUY', strike: 27000, type: 'PE', qty: 1, price: 1051.5, priceSource: 'live' }],
    SPOT,
    DTE,
    IV,
    PM
  )
  assert.equal(offChain[0].priceSource, 'model')
  assert.match(H.markedPrice(offChain[0].price, offChain[0].priceSource), /^~₹[\d,]+\.\d{2}$/)
  // Failed reload downgrades live provenance to stale (~), keeps manual/model.
  const down = H.downgradeLiveToStale([
    { priceSource: 'live' },
    { priceSource: 'manual' },
    { priceSource: 'model' },
  ])
  assert.deepEqual(
    down.map((l) => l.priceSource),
    ['stale', 'manual', 'model']
  )
  assert.equal(H.priceMark('stale'), '~')
  // Every path that brings legs in from elsewhere reprices in model-only
  // mode: ranked card, basket, paper inspect, reset, import, AI suggestion.
  const guards = html.match(/repriceIfModelOnly\(/g) || []
  assert.ok(guards.length >= 8, `repriceIfModelOnly used ${guards.length}x`)
  // Imported 'live' is an unverified snapshot -> manual; unknown paper
  // provenance fails safe to model, never manual/live.
  assert.match(
    html,
    /priceSource: \(l\.priceSource && l\.priceSource !== 'live'\) \? l\.priceSource : 'manual'/
  )
  assert.match(html, /priceSource: l\.priceSource \|\| 'model'/)
  assert.doesNotMatch(html, /priceSource: l\.priceSource \|\| 'manual'/)
})

test('i: per-unit prices render at 2dp everywhere (chain was 1dp)', () => {
  assert.equal(H.formatPrice(2.5), '2.50')
  assert.equal(H.formatPrice(2.55), '2.55')
  assert.equal(H.formatPrice(602.5), '602.50')
  assert.equal(H.formatPrice(1051.5), '1,051.50')
  assert.equal(H.markedPrice(507, 'model'), '~₹507.00')
  assert.equal(H.formatPrice(null), '—')
  assert.equal(H.markedPrice(2.5, 'model'), '~₹2.50')
  // No 1dp price rendering remains; remaining toFixed(1) are %/OI only.
  assert.doesNotMatch(html, /Ltp\.toFixed\(1\)/)
  assert.doesNotMatch(html, /price\.toFixed\(1\)/)
  assert.doesNotMatch(html, /₹\$\{[^}]*toFixed\(1\)/)
  // Legs input, rule panel, playbook, paper and chain share markedPrice/2dp.
  assert.match(html, /legPremiumCellHtml\(l, i\)/) // premium input via cell helper (fix5)
  assert.match(html, /@ \$\{markedPrice\(l\.price, l\.priceSource\)\}/)
  assert.match(html, /markedPrice\(l\.entryPrice, l\.priceSource\)/)
  const marked = html.match(/markedPrice\(/g) || []
  assert.ok(marked.length >= 10, `markedPrice used ${marked.length}x`)
})

test('final defects: off-chain strike edit model-marked; playbook wording conditional', () => {
  const selected = '16-Dec-2026'
  const rows = [
    { expiryDate: selected, strikePrice: 26600, PE: { lastPrice: 900.25 } },
    // 27000 exists only on another expiry: not a live quote for selected.
    { expiryDate: '23-Dec-2026', strikePrice: 27000, PE: { lastPrice: 1051.5 } },
    { expiryDate: selected, strikePrice: '25900', PE: { lastPrice: 120.5 } },
  ]
  const map = H.indexLiveChainRows(rows, selected)
  assert.equal(map.get(26600).PE.lastPrice, 900.25, 'selected-expiry quote indexed')
  assert.equal(map.get(25900).PE.lastPrice, 120.5, 'numeric strike key')
  assert.equal(map.has(27000), false, 'other-expiry 27000PE excluded from live map')
  assert.equal(
    H.decideQuoteSource({
      modelOnly: false,
      marketSource: 'live',
      chainExpiry: selected,
      selectedExpiry: selected,
      livePrice: map.get(27000)?.PE?.lastPrice,
    }),
    'model',
    'off-chain 27000PE decides model'
  )
  assert.equal(H.markedPrice(1051.5, 'model'), '~₹1,051.50', 'off-chain premium marked at 2dp')
  // Wiring: payload expiry governs, row expiry rechecked at quote time,
  // strike edits normalize + reprice, mark is a visible element.
  assert.match(
    html,
    /liveChainMap = indexLiveChainRows\(data\?\.records\?\.data \|\| \[\], payloadExpiry\)/
  )
  assert.match(html, /row\.expiryDate === selectedExpiryValue\(\)/)
  assert.match(
    html,
    /activeLegs\[i\]\[k\] = \(k === 'strike' \|\| k === 'qty'\) \? Number\(v\) : v/
  )
  assert.match(html, /class="model-mark" title="Model\/stale price/)
  assert.match(html, /\.playbook-grid > div \{ min-width: 0; \}/)
  assert.match(html, /\.playbook-grid p \{ overflow-wrap: anywhere; \}/)
  // Header wording follows provenance, including live expiry.
  assert.equal(
    H.playbookPriceNote({ modelOnly: true, liveChain: false, anyModel: true }),
    '(custom expiry — model prices marked ~)'
  )
  assert.equal(
    H.playbookPriceNote({ modelOnly: false, liveChain: true, anyModel: false }),
    '(live chain prices)'
  )
  assert.equal(
    H.playbookPriceNote({ modelOnly: false, liveChain: true, anyModel: true }),
    '(live where quoted; model prices marked ~)'
  )
  assert.equal(
    H.playbookPriceNote({ modelOnly: false, liveChain: false, anyModel: true }),
    '(model prices marked ~)'
  )
  assert.match(html, /id="playbookPriceNote"/)
  assert.match(html, /playbookNote\.textContent = playbookPriceNote\(/)
})

test('fix4: >=1000 model premium renders in premium input; playbook 2dp first render', () => {
  // Display text keeps grouping + provenance mark...
  assert.equal(H.markedPrice(1051.5, 'model'), '~₹1,051.50')
  // ...but the number-input value is raw and parseable (a comma value
  // is rejected by type=number and the cell renders blank).
  assert.equal(H.inputPriceValue(1051.5), '1051.50')
  assert.equal(Number(H.inputPriceValue(1051.5)), 1051.5)
  assert.ok(!H.inputPriceValue(1051.5).includes(','), 'no grouping comma in input value')
  assert.equal(H.inputPriceValue(20.3), '20.30')
  assert.equal(H.inputPriceValue(null), '')
  assert.equal(H.inputPriceValue('x'), '')
  // Wiring: leg premium input + CSV export use the raw helper; no
  // formatted price is written into any number input.
  assert.match(html, /legPremiumCellHtml\(l, i\)/)
  assert.match(html, /\$\{inputPriceValue\(l\.price\)\},\$\{l\.priceSource/)
  assert.doesNotMatch(html, /value="\$\{formatPrice\(/)
  assert.doesNotMatch(html, /value="\$\{markedPrice\(/)
  // Playbook prices are 2dp from the first render (pre-sync included):
  // wing + overlay descriptions go through markedPrice, never raw price.
  assert.equal(H.markedPrice(20.3, 'model'), '~₹20.30')
  assert.match(
    html,
    /desc: `Buy \$\{nakedQty\}x \$\{wingStrike\} CE \(@ \$\{markedPrice\(wingLeg\.price, wingLeg\.priceSource\)\}\)/
  )
  assert.match(
    html,
    /overlayLegs\.map\(l => `\$\{l\.side\} \$\{l\.strike\}\$\{l\.type\} @ \$\{markedPrice\(l\.price, l\.priceSource\)\}`\)/
  )
  assert.doesNotMatch(html, /₹\$\{[^}]*\.price\}/)
})

test('fix5: off-chain edit shows ~ mark and 2dp premium; live/manual unmarked', () => {
  // Strike edit off-chain (27000PE): getQuoteInfo decides model, the
  // premium cell must render the "~" mark beside a 2dp text input —
  // live defect was "1051.5" with no mark (type=number drops the
  // trailing zero; inline mark could clip beside a wide input).
  const offChain = H.legPremiumCellHtml(
    { side: 'BUY', strike: 27000, type: 'PE', qty: 1, price: 1051.5, priceSource: 'model' },
    0
  )
  assert.match(offChain, /class="prem-cell"/, 'flex premium cell')
  assert.match(
    offChain,
    /<span class="model-mark" title="Model\/stale price — not a live quote">~<\/span>/,
    'model mark present after off-chain edit'
  )
  assert.match(offChain, /type="text" inputmode="decimal"/, 'text input preserves 2dp')
  assert.match(offChain, /value="1051\.50"/, '2dp display value, no grouping comma')
  assert.doesNotMatch(offChain, /1,051/, 'no grouped value in input')
  assert.match(offChain, /onchange="updateLegPrice\(0,this\.value\)"/)
  // Stale/intrinsic/unknown also marked; back on-chain live (or typed
  // manual) the mark disappears.
  for (const src of ['stale', 'intrinsic', undefined]) {
    assert.match(
      H.legPremiumCellHtml({ price: 20.3, priceSource: src }, 1),
      /model-mark/,
      `${src} marked`
    )
    assert.match(
      H.legPremiumCellHtml({ price: 20.3, priceSource: src }, 1),
      /value="20\.30"/,
      `${src} 2dp`
    )
  }
  for (const src of ['live', 'manual']) {
    const cell = H.legPremiumCellHtml({ price: 1051.5, priceSource: src }, 2)
    assert.doesNotMatch(cell, /model-mark/, `${src} unmarked`)
    assert.match(cell, /value="1051\.50"/, `${src} still 2dp`)
  }
  // Commit validation: plain non-negative decimal only.
  assert.equal(H.parsePremiumInput('1051.50'), 1051.5)
  assert.equal(H.parsePremiumInput('1051.5'), 1051.5)
  assert.equal(H.parsePremiumInput(' 20.30 '), 20.3)
  assert.equal(H.parsePremiumInput('0'), 0)
  assert.equal(H.parsePremiumInput('1,051.50'), null, 'grouping comma rejected')
  assert.equal(H.parsePremiumInput(''), null)
  assert.equal(H.parsePremiumInput('-5'), null)
  assert.equal(H.parsePremiumInput('1e3'), null)
  assert.equal(H.parsePremiumInput('abc'), null)
  assert.equal(H.parsePremiumInput('10.505'), null, 'sub-paise rejected')
  // Wiring: strike/type edits reprice + update provenance, renderLegs
  // uses the cell helper, invalid premium commit reverts (no manual).
  assert.match(html, /activeLegs\[i\]\.price = q\.price; activeLegs\[i\]\.priceSource = q\.source;/)
  assert.match(html, /<td>\$\{legPremiumCellHtml\(l, i\)\}<\/td>/)
  assert.match(
    html,
    /window\.updateLegPrice = \(i, v\) => \{ const p = parsePremiumInput\(v\); if \(p === null\) \{ renderLegs\(\); return; \}/
  )
  assert.match(html, /\.prem-cell \{ display: flex;/)
  assert.match(html, /\.model-mark \{[^}]*flex: 0 0 9px;/)
})

test('fix6: strike edit to stale payload LTP renders ~ mark (DOM flow)', () => {
  // Live evidence (twice, fresh profile): spot 25,921.80, expiry
  // 15-Dec-2026, displayed chain 25200-26600 (ATM +/-700). Editing a PE
  // leg to 27000 showed premium 1051.50 with NO "~". The NSE payload is
  // wider than the displayed chain: a same-expiry 27000PE row exists, but
  // its lastPrice 1051.50 is BELOW the no-arbitrage lower bound
  // (27000*e^(-r*3/365) - 25921.80 ~= 1063.78) — a stale last trade, not
  // a current live quote (the BS model price is ~1063.95, never 1051.50).
  // Provenance must say stale (~) while keeping the quoted value.
  const slice = (from, to) => {
    const a = html.indexOf(from),
      b = html.indexOf(to, a)
    assert.ok(a > 0 && b > a, `slice ${from} .. ${to}`)
    return html.slice(a, b)
  }
  const helpers = html.slice(start, end)
  const quotePath = slice('function selectedExpiryValue()', '// v2-fix-helpers:start')
  const legsPath = slice('function renderLegs()', 'window.removeLeg')
  const els = {
    expirySelect: { value: '15-Dec-2026' },
    legsBody: { innerHTML: '' },
    netCreditLabel: { textContent: '' },
  }
  const dom = {
    PayoffMath: PM,
    console,
    document: { getElementById: (id) => els[id] || { value: '', innerHTML: '', textContent: '' } },
  }
  dom.window = dom
  vm.createContext(dom)
  vm.runInContext(
    `
    let SPOT = 25921.8, BASE_DTE = 3, BASE_IV = 0.151;
    let marketSource = 'live', modelOnlyExpiry = false;
    let liveChainExpiry = '15-Dec-2026';
    let liveChainMap = new Map([
      [25600, { expiryDate: '15-Dec-2026', strikePrice: 25600, PE: { lastPrice: 32.00 } }],
      // Same-expiry row beyond the displayed chain, stale LTP:
      [27000, { expiryDate: '15-Dec-2026', strikePrice: 27000, PE: { lastPrice: 1051.50 } }],
    ]);
    let activeLegs = [{ side: 'BUY', strike: 25600, type: 'PE', qty: 1, price: 32.00, priceSource: 'live' }];
    const getLotSize = () => 65;
    const updateAnalytics = () => {};
    const syncMarketUI = () => {};
    const repriceRankedCandidates = () => {};
    const renderChain = () => {};
    const renderBasket = () => {};
  ` +
      helpers +
      quotePath +
      legsPath +
      `
    globalThis.__flow = {
      render: () => renderLegs(),
      editStrike: (v) => window.updateLeg(0, 'strike', v),
      refreshTick: () => { activeLegs = priceLegs(activeLegs); renderLegs(); },
      leg: () => ({ ...activeLegs[0] }),
    };`,
    dom
  )
  const F = dom.__flow
  const cell = () => els.legsBody.innerHTML

  F.render()
  assert.doesNotMatch(cell(), /model-mark/, 'on-chain live leg unmarked')
  assert.match(cell(), /value="32\.00"/)

  F.editStrike(27000) // the exact UI handler: onchange updateLeg(i,'strike',+value)
  assert.equal(F.leg().price, 1051.5, 'quoted value kept')
  assert.match(cell(), /value="1051\.50"/, '2dp value shown')
  assert.match(
    cell(),
    /<span class="model-mark"[^>]*>~<\/span>/,
    'stale off-display-chain LTP must carry the ~ mark'
  )
  assert.notEqual(F.leg().priceSource, 'live', 'provenance is not live')

  F.refreshTick() // live-refresh repricing must not drop the mark
  assert.match(cell(), /model-mark/, 'mark persists after refresh tick')
  assert.match(cell(), /value="1051\.50"/)

  F.editStrike(25600) // back on-chain: genuine live quote, mark gone
  assert.equal(F.leg().priceSource, 'live')
  assert.doesNotMatch(cell(), /model-mark/, 'mark gone back on-chain')
  assert.match(cell(), /value="32\.00"/)
})

test('FAIL2: active-leg basket persists across reload; restored prices never live', () => {
  // 5th leg added to the 4-leg default condor, mixed provenance.
  const legs = [
    ...condor,
    { side: 'BUY', strike: ATM, type: 'CE', qty: 2, price: 210.5, priceSource: 'live' },
  ]
  legs[0] = { ...legs[0], price: 12.25, priceSource: 'manual' }
  const raw = H.serializeActiveLegs(legs, {
    expiry: '16-Dec-2026',
    dte: 4,
    custom: false,
    title: 'Wide Iron Condor',
  })
  const back = H.restoreActiveLegs(raw)
  assert.equal(back.legs.length, 5, '5th leg survives reload')
  assert.deepEqual(
    JSON.parse(JSON.stringify(back.legs.map((l) => [l.side, l.strike, l.type, l.qty]))),
    legs.map((l) => [l.side, l.strike, l.type, l.qty]),
    'structure round-trips'
  )
  assert.equal(back.expiry, '16-Dec-2026')
  assert.equal(back.title, 'Wide Iron Condor')
  // Provenance re-derived: stored live -> stale (~), manual stays manual,
  // model stays model (~); nothing restored reads as live.
  assert.equal(back.legs[4].priceSource, 'stale')
  assert.equal(back.legs[4].price, 210.5, 'value kept, mark added')
  assert.equal(H.priceMark(back.legs[4].priceSource), '~')
  assert.equal(back.legs[0].priceSource, 'manual')
  assert.equal(back.legs[1].priceSource, 'model')
  assert.ok(
    back.legs.every((l) => l.priceSource !== 'live'),
    'no restored leg is live'
  )
  // Cleared basket is a valid saved state, not defaults.
  assert.equal(H.restoreActiveLegs(H.serializeActiveLegs([], {})).legs.length, 0)
  // Bad data -> null -> caller falls back to default first-run legs.
  for (const bad of [
    null,
    '',
    'not json',
    '{}',
    '{"legs":"x"}',
    '{"legs":[{"side":"HOLD","strike":1,"type":"CE","qty":1,"price":1}]}',
    '{"legs":[{"side":"BUY","strike":-5,"type":"CE","qty":1,"price":1}]}',
    '{"legs":[{"side":"BUY","strike":25700,"type":"XX","qty":1,"price":1}]}',
    '{"legs":[{"side":"BUY","strike":25700,"type":"CE","qty":0,"price":1}]}',
    '{"legs":[{"side":"BUY","strike":25700,"type":"CE","qty":1,"price":"abc"}]}',
  ]) {
    assert.equal(H.restoreActiveLegs(bad), null, 'bad data rejected: ' + bad)
  }
  // Unknown provenance fails safe to model (~).
  const unk = H.restoreActiveLegs(
    '{"legs":[{"side":"BUY","strike":25700,"type":"CE","qty":1,"price":10,"priceSource":"???"}]}'
  )
  assert.equal(unk.legs[0].priceSource, 'model')
  // Wiring: restore on load, persist on every mutation path.
  assert.match(html, /restoreActiveLegs\(localStorage\.getItem\(ACTIVE_LEGS_KEY\)\)/)
  assert.match(
    html,
    /let activeLegs = restoredActive \? restoredActive\.legs : priceLegs\(activeStrat\.legs\)/
  )
  for (const fn of ['toggleSide', 'updateLeg', 'updateLegPrice', 'removeLeg', 'addChainLeg']) {
    assert.match(
      html,
      new RegExp('window\\.' + fn + ' = [^\\n]*persistActiveLegs\\(\\)'),
      fn + ' persists'
    )
  }
  assert.ok((html.match(/persistActiveLegs\(\)/g) || []).length >= 18, 'all mutation paths persist')
  assert.match(
    html,
    /loadLiveNse\(restoredActive && !restoredActive\.custom \? restoredActive\.expiry : ''\)/,
    'restored expiry re-quoted on load'
  )
})

test('DEFECTS: live wording only for a fresh chain; last-close variants otherwise', () => {
  assert.equal(
    H.playbookPriceNote({ modelOnly: false, liveChain: false, lastClose: true, anyModel: false }),
    '(last close chain prices — not live)'
  )
  assert.equal(
    H.playbookPriceNote({ modelOnly: false, liveChain: false, lastClose: true, anyModel: true }),
    '(last close where quoted; model/stale prices marked ~)'
  )
  assert.equal(
    H.chainTooltip('12-Dec-2026 15:30:00', true),
    'Last close chain 12-Dec-2026 15:30:00 — market closed / not live'
  )
  assert.equal(H.chainTooltip('15-Dec-2026 10:00:00', false), 'Live chain 15-Dec-2026 10:00:00')
  // Freshness gate reuses payoff-math chainAgeLabel (badge helper).
  assert.match(
    html,
    /function isChainStale\(\) \{[^}]*PayoffMath\.chainAgeLabel\(chainTimestamp, new Date\(\)\)\.stale/
  )
  assert.match(
    html,
    /function isLiveChainCurrent\(\) \{ return isChainForSelectedExpiry\(\) && !isChainStale\(\); \}/
  )
  assert.match(html, /lastClose: isChainForSelectedExpiry\(\) && isChainStale\(\)/)
  assert.doesNotMatch(html, /el\.title = 'Live chain '/, 'no unconditional live tooltip')
  assert.equal(
    (
      html.match(
        /chainTooltip\(chainTimestamp, PayoffMath\.chainAgeLabel\(chainTimestamp, new Date\(\)\)\.stale\)/g
      ) || []
    ).length,
    2,
    'PCR + MaxPain tooltips state-aware'
  )
  // Stale chain quotes keep value, provenance stale (~), never live.
  assert.match(html, /if \(isChainStale\(\) \|\| isStaleQuotePrice\(/)
})
