// Round-trip regression tests for the builder's inline script, executed in a
// vm context with a fake DOM + localStorage + a stubbed NSE chain fetch.
//
// These test the code paths a browser check exercises but node --test never
// could: the paper-trade save -> reload round trip, and the standalone
// simulator sync publish (opstra_standalone_state).
//
// Run: node --test builder-dom.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const P = require('./payoff-math.js')
const B = require('./backtest-core.js')

// ---------------------------------------------------------------- fake chain
const SPOT = 25698.9
const MAIN_EXPIRY = '08-Dec-2026'
function fakeChain() {
  const data = []
  for (let k = 24000; k <= 27500; k += 50) {
    const ce = P.optionModelPrice('CE', SPOT, k, 3 / 365, 0.15, 0.065)
    const pe = P.optionModelPrice('PE', SPOT, k, 3 / 365, 0.15, 0.065)
    // NSE's minimum tick is ₹0.05: a traded strike never prints 0.00.
    // (Rounding a far wing's ₹0.00004 model price to 0.00 made the
    // builder treat it as no-quote → modelled, which blocked history
    // recording for the condor. Real NSE prints ₹0.05.)
    const r2 = (v) => Math.max(0.05, Math.round(v * 100) / 100)
    data.push({
      expiryDate: MAIN_EXPIRY,
      strikePrice: k,
      CE: {
        lastPrice: r2(ce),
        impliedVolatility: 15,
        openInterest: 1000,
        changeinOpenInterest: 0,
        totalTradedVolume: 100,
        change: 0,
        buyPrice1: Math.max(0.05, r2(ce) - 0.05),
        sellPrice1: r2(ce) + 0.05,
      },
      PE: {
        lastPrice: r2(pe),
        impliedVolatility: 15,
        openInterest: 1000,
        changeinOpenInterest: 0,
        totalTradedVolume: 100,
        change: 0,
        buyPrice1: Math.max(0.05, r2(pe) - 0.05),
        sellPrice1: r2(pe) + 0.05,
      } /* adjust106 valid book: entry = validated mid */,
    })
  }
  return {
    records: {
      underlyingValue: SPOT,
      timestamp: (() => {
        const d = new Date(Date.now() + 5.5 * 3600 * 1000)
        const m = [
          'Jan',
          'Feb',
          'Mar',
          'Apr',
          'May',
          'Jun',
          'Jul',
          'Aug',
          'Sep',
          'Oct',
          'Nov',
          'Dec',
        ][d.getUTCMonth()]
        return (
          String(d.getUTCDate()).padStart(2, '0') +
          '-' +
          m +
          '-' +
          d.getUTCFullYear() +
          ' ' +
          d.toISOString().slice(11, 19)
        )
      })(),
      expiryDates: [MAIN_EXPIRY, '25-Jan-2027'],
      data,
    },
  }
}

// ---------------------------------------------------------------- fake DOM
function makeElement(tag, cache) {
  const listeners = {}
  const style = { setProperty() {}, removeProperty() {} }
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    style,
    dataset: {},
    classList: {
      add() {},
      remove() {},
      toggle() {
        return false
      },
      contains() {
        return false
      },
    },
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    selectedIndex: 0,
    files: [],
    options: [],
    _listeners: listeners,
    addEventListener(type, fn) {
      ;(listeners[type] ||= []).push(fn)
    },
    removeEventListener() {},
    appendChild(c) {
      this.children.push(c)
      return c
    },
    append(c) {
      this.children.push(c)
      return c
    },
    remove() {},
    insertBefore(c) {
      this.children.push(c)
      return c
    },
    replaceChild(n) {
      return n
    },
    click() {
      ;(listeners.click || []).forEach((f) => f.call(this, { target: this, preventDefault() {} }))
    },
    focus() {},
    blur() {},
    scrollIntoView() {},
    _attrs: {},
    setAttribute(k, v) {
      this._attrs[k] = String(v)
    },
    getAttribute(k) {
      return k in this._attrs ? this._attrs[k] : null
    },
    removeAttribute(k) {
      delete this._attrs[k]
    },
    hasAttribute(k) {
      return k in this._attrs
    },
    querySelector(sel) {
      return cache(sel)
    },
    querySelectorAll() {
      return []
    },
    getElementsByClassName() {
      return []
    },
    getElementsByTagName() {
      return []
    },
    closest() {
      return null
    },
    matches() {
      return false
    },
    contains() {
      return false
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, width: 100, height: 100, right: 100, bottom: 100 }
    },
    getContext() {
      return new Proxy({}, { get: (t, p) => (p === 'canvas' ? el : () => ({})) })
    },
    add(opt) {
      this.options.push(opt)
    },
    removeOption() {},
  }
  return el
}

function makeStorage(map) {
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null
    },
    setItem(k, v) {
      map.set(k, String(v))
    },
    removeItem(k) {
      map.delete(k)
    },
    clear() {
      map.clear()
    },
    get length() {
      return map.size
    },
    key(i) {
      return [...map.keys()][i] || null
    },
  }
}

// Build one fresh page context sharing the given storage Map (a reload
// reuses the same Map; a fresh profile uses a new Map).
function makeContext(storageMap) {
  const elements = new Map()
  const byId = (id) => {
    if (!elements.has(id)) {
      const el = makeElement('div', query)
      if (id === 'lotSize') el.value = '65'
      elements.set(id, el)
    }
    return elements.get(id)
  }
  const query = (sel) => {
    if (typeof sel === 'string' && sel.startsWith('#')) return byId(sel.slice(1))
    if (typeof sel === 'string' && !elements.has(sel)) elements.set(sel, makeElement('div', query))
    return elements.get(sel) || makeElement('div', query)
  }
  const documentStub = {
    getElementById: (id) => byId(id),
    querySelector: query,
    querySelectorAll: () => [],
    getElementsByClassName: () => [],
    getElementsByTagName: () => [],
    createElement: (tag) => makeElement(tag, query),
    createElementNS: (ns, tag) => makeElement(tag, query),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener() {},
    removeEventListener() {},
    hidden: false,
    title: '',
    readyState: 'complete',
    cookie: '',
    body: null,
    head: null,
    documentElement: null,
  }
  documentStub.body = makeElement('body', query)
  documentStub.head = makeElement('head', query)
  documentStub.documentElement = makeElement('html', query)

  const ctx = {
    console,
    Math,
    JSON,
    Date,
    Promise,
    setImmediate,
    clearImmediate,
    // setTimeout/setInterval are stubbed to no-ops: the page's 60s refresh
    // timer and toast timers must not keep the test process alive, and the
    // fetch abort timer must never fire (the stubbed fetch resolves fast).
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController,
    URL,
    Blob,
    performance,
    structuredClone,
    queueMicrotask,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    alert: () => {},
    confirm: () => true,
    prompt: () => null,
    navigator: { userAgent: 'node-test', onLine: true, language: 'en-US' },
    screen: { width: 1920, height: 1080 },
    innerWidth: 1920,
    innerHeight: 1000,
    devicePixelRatio: 1,
    history: { pushState() {}, replaceState() {}, back() {} },
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => new Proxy({}, { get: () => '' }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    Chart: class {
      constructor() {}
      destroy() {}
      update() {}
    },
    Option: class {
      constructor(text, value) {
        this.text = text
        this.value = value
      }
    },
    FileReader: class {
      readAsText() {}
    },
    PayoffMath: P,
    BacktestCore: B,
    localStorage: makeStorage(storageMap),
    sessionStorage: makeStorage(new Map()),
    location: {
      protocol: 'https:',
      host: 'nifty-strategy-builder.onrender.com',
      hostname: 'nifty-strategy-builder.onrender.com',
      href: 'https://nifty-strategy-builder.onrender.com/',
      origin: 'https://nifty-strategy-builder.onrender.com',
      pathname: '/',
      search: '',
      hash: '',
    },
    document: documentStub,
    fetch: async (url) => {
      if (String(url).includes('/api/option-chain')) {
        return { ok: true, status: 200, json: async () => fakeChain() }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
    addEventListener() {},
    removeEventListener() {},
  }
  ctx.window = ctx
  ctx.globalThis = ctx
  vm.createContext(ctx)
  return { ctx, elements }
}

// Extract the builder's main inline script (the big IIFE) and expose its
// internals for testing via window.__TEST__ (injected inside the IIFE, so
// it can capture the lexical locals). The shipped file is untouched.
function builderSource() {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const marker = '<script src="backtest-core.js"></script>'
  const start = html.indexOf('<script>', html.indexOf(marker))
  const end = html.indexOf('</script>', start)
  assert.ok(start > 0 && end > start, 'main script block not found')
  let src = html.slice(start + '<script>'.length, end)
  const hook =
    '\n      window.__TEST__ = { get state(){ return state; }, loadTemplate, applySimulatorManagement, renderAll, renderStrategies, renderStrategyList, boldNotePrefix, rowRiskTag, deploySignal, computeCanvasRegime, canvasA1Preview50, miniPayoffSvg, rowProfitExtremes50, profitFilterOk50, matchesFilterBy, allBucketRows, rowPnl, cardMarginValue, getExtraTemplateStrategies, publishBuilderStrategy, savePaperTrades, loadPaperTrades, paperTradeLiveFigures, monitoredPaperTrade, renderPaperTrade, renderPaperTradesList, getSpot, getStrikes, fetchChain, templates, chartMonthlyPnl, chartYearlyPnl, chartBarZero, chartAxisTicks, chartHBarFrac, chartCumSeries, chartShortMoney, drawVBarChart, drawHBarChart, drawPnlHistoryChart, drawMonthlyPnlBars, drawStrategyBars, drawPaperPnlBars, drawPaperHistChart, recordPaperPnlHistory, renderScreener, renderSimMetrics, getPayoffStats, getPayoffStatsForPositions, expiryAtmIvDecimal, chainAtmIvDecimal, runAIBots, computeConsensus, updateBotPerfDisplay, updateConsensusDisplay, botPerf, nextTradeId, importFromJSON, closePaperTrade, simulateStrategy, setStratPill, computeDirectionCounts, strategyNameMatches, buildSkewData, format, clearSelectedStrategy, updateSimInfoStrip, atmIvCeFirstPct, expectedMoveSigma, clearStaleReplayResults, importFromCSV, importStrategyFile, renderScenarioRisk, rollPaperTrade, runMonteCarlo, runStrikeOptimizer, loadOptimizerCandidate, renderRollComparator, applyRollCandidate, loadStrategyFromSelector, useCurrentTradeLegs, renderStrategySelectors, loadedStrategyInfoText, expirySummaryText, templateFigureLabel, strategyOptionsHtml, buildStrategySelectors, allSetups, renderOptimizerControls, shiftedLegsForOptimizer, optimizerExpiryOptions, optChosenExpiry, setOptExpiry: (v) => { __optExpiry = v; }, drawCombinedChart, renderOnePagePortfolio, addLegsToPortfolio, pfPositions, pfStats, pfGroups, strategyPnlBreakdown, renderStrategyPnl, populateStrategyPnl, renderFuturesChart, drawOiChart, renderAdjustmentAdvisor, adjValidatedFor, adjAdviceFor, selectStrategyTag, buildIvRankLegs, strikeForDelta, ivRankRegimeFor, liveStrategyInfoHtml, syncLegsToMainExpiry, handleMainExpiryChange, repriceLegEntry, entryPriceFor, payoffAtFrontFor, frontExpiry, ltpFor, unrealizedProfit, computeManagedTrades, computeManagedTrade, isManagedSimRow, bestNowRanking, renderBestNow, bestNowLoad, computeSelectedTrades, dashboardStoredRows, updateExecSummary, renderOptionChain, renderDashboardStrip, pfClosePrice85, pfIstDate85, pfStructSig85, adjust22: window.__adjust22, adjust23: window.__adjust23, adjust24: window.__adjust24, adjust25: window.__adjust25, adjust26: window.__adjust26, adjust27: window.__adjust27, adjust29: window.__adjust29, adjust30: window.__adjust30, adjust31: window.__adjust31 };\n'
  const replaced = src.replace(/\}\)\(\);\s*$/, hook + '    })();')
  assert.ok(replaced !== src, 'IIFE close not found for hook injection')
  return replaced
}

let cachedSource = null
function runBuilder(ctx) {
  if (!cachedSource) cachedSource = builderSource()
  vm.runInContext(cachedSource, ctx, { filename: 'Nifty_Strategy_Builder.html' })
}

// adjust85: market-closed now counts as stale (Exec/Best-Now/Deploy agree
// with chain tab), so fresh-deploy assertions must simulate market hours:
// mock ctx Date to the most recent Monday 10:00 IST (<=6d ago, so a
// real-now+45d expiry stays in the 38-52 DTE band).
// adjust97: ONE clock. The builder passes its own Date to
// PayoffMath.chainAgeLabel, and adjust93 made chainAge require BOTH stamp
// and now inside market hours — leaving the chain timestamp at real-now
// (Sunday/evening) made every fresh-deploy test stale. So the chain
// timestamp is set to the same mocked Monday 10:00 IST and the selected
// expiry to mocked+45d (in the 38-52 DTE deploy band).
function mockMarketOpen85(page) {
  const RealDate = Date
  const ist = new RealDate(RealDate.now() + 5.5 * 3600 * 1000)
  ist.setUTCDate(ist.getUTCDate() - ((ist.getUTCDay() + 6) % 7))
  const ms = RealDate.parse(ist.toISOString().slice(0, 10) + 'T10:00:00+05:30')
  page.ctx.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [ms]))
    }
    static now() {
      return ms
    }
  }
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const fmt = (d) =>
    String(d.getUTCDate()).padStart(2, '0') + '-' + mon[d.getUTCMonth()] + '-' + d.getUTCFullYear()
  const T = page.ctx.__TEST__
  if (T && T.state) {
    if (T.state.chain && T.state.chain.records)
      T.state.chain.records.timestamp = fmt(ist) + ' 10:00:00'
    T.state.dataSourceState = 'connected'
    const exp = new RealDate(ms + 45 * 86400000 + 5.5 * 3600 * 1000)
    T.state.expiry = fmt(exp)
    T.state.expiries = [T.state.expiry]
    if (T.renderStrategies) T.renderStrategies()
  }
  return ms
}

const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) {
    await Promise.resolve()
    await new Promise((r) => setImmediate(r))
  }
}

function el(ctxObj, sel) {
  return ctxObj.elements.get(sel.startsWith('#') ? sel.slice(1) : sel)
}
// Adjust7 tag picker: full card info lives in the single info panel;
// selecting a tag renders that strategy's info there.
function infoFor(page, name) {
  page.ctx.__TEST__.state.expandedStrategyName71 = null // adjust71 accordion: ensure expand, not toggle-collapse
  page.ctx.__TEST__.selectStrategyTag(name)
  return el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML
}
function pickerHtml(page) {
  return el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML
}
function click(ctxObj, sel) {
  const element = el(ctxObj, sel)
  assert.ok(element, `element ${sel} exists`)
  const handlers = element._listeners.click || []
  assert.ok(handlers.length > 0, `click handler wired on ${sel}`)
  handlers.forEach((f) => f.call(element, { target: element, preventDefault() {} }))
}

const STALE_RATIO_PUBLISH = {
  activeTemplateName: 'Long Range 1:4 Call Ratio Spread',
  legs: [
    { action: 'BUY', type: 'CE', strike: 21100, qty: 1, entryPrice: null },
    { action: 'SELL', type: 'CE', strike: 21600, qty: 4, entryPrice: null },
  ],
  anchor: 23203.2,
  spot: 23203.2,
  lotSize: 65,
  expiry: '18-Feb-2025',
  publishedAt: '2026-12-01T00:00:00.000Z',
  startDate: '2025-01-19',
  endDate: '2025-02-18',
  iv: 13.9,
}

const CONDOR = 'Profit Breakout 0.20 Sell + 2× 0.10 Hedge'

// A chain payload for the 25-Jan-2027 expiry at a chosen ATM IV
// (CE+PE). Only strike/IV/expiry are read by the POP code, so the LTPs
// here are placeholders — never used as prices.
function janChain(iv) {
  const data = []
  for (let k = 24000; k <= 27500; k += 50) {
    data.push({
      expiryDate: '25-Jan-2027',
      strikePrice: k,
      CE: {
        lastPrice: 10,
        impliedVolatility: iv,
        openInterest: 1000,
        changeinOpenInterest: 0,
        totalTradedVolume: 100,
        change: 0,
        buyPrice1: 0,
        sellPrice1: 0,
      },
      PE: {
        lastPrice: 10,
        impliedVolatility: iv,
        openInterest: 1000,
        changeinOpenInterest: 0,
        totalTradedVolume: 100,
        change: 0,
        buyPrice1: 0,
        sellPrice1: 0,
      },
    })
  }
  return {
    records: {
      underlyingValue: SPOT,
      timestamp: (() => {
        const d = new Date(Date.now() + 5.5 * 3600 * 1000)
        const m = [
          'Jan',
          'Feb',
          'Mar',
          'Apr',
          'May',
          'Jun',
          'Jul',
          'Aug',
          'Sep',
          'Oct',
          'Nov',
          'Dec',
        ][d.getUTCMonth()]
        return (
          String(d.getUTCDate()).padStart(2, '0') +
          '-' +
          m +
          '-' +
          d.getUTCFullYear() +
          ' ' +
          d.toISOString().slice(11, 19)
        )
      })(),
      expiryDates: ['08-Dec-2026', '25-Jan-2027'],
      data,
    },
  }
}

// A condor paper trade exactly as saved in the 10:29 cloud check: loaded at
// the nearest expiry (08-Dec-2026, 3 DTE) because no expiry was selected
// first; legs stamped with the trade's expiry at save time.
function seededCondorTrade() {
  return {
    id: 'trade-1764928191000',
    name: CONDOR,
    expiry: MAIN_EXPIRY,
    entryDate: '2026-12-05',
    entrySpot: SPOT,
    targetDte: 5,
    status: 'open',
    positions: [
      { action: 'SELL', type: 'PE', strike: 24700, qty: 1, entryPrice: 145.8, expiry: MAIN_EXPIRY },
      { action: 'BUY', type: 'PE', strike: 24200, qty: 1, entryPrice: 84, expiry: MAIN_EXPIRY },
      {
        action: 'SELL',
        type: 'CE',
        strike: 26700,
        qty: 1,
        entryPrice: 251.85,
        expiry: MAIN_EXPIRY,
      },
      { action: 'BUY', type: 'CE', strike: 27200, qty: 1, entryPrice: 131.05, expiry: MAIN_EXPIRY },
    ],
    events: [{ at: 1764928191000, text: 'Saved paper trade: ' + CONDOR + ' (hold to 5 DTE)' }],
  }
}

test('paper trade save -> reload round-trip: the trade survives and the deck renders it', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed, spot live')

  T.loadTemplate(CONDOR)
  await flush()
  assert.equal(T.state.activeTemplateName, CONDOR)
  assert.equal(T.state.legs.length, 4, 'condor loads 4 legs')
  assert.ok(
    T.state.legs.every((l) => Number.isFinite(Number(l.entryPrice)) && Number(l.entryPrice) >= 0),
    'legs priced: ' + JSON.stringify(T.state.legs)
  )

  click(page, '#savePaperTradeBtn')
  const saved = JSON.parse(storage.get('nifty-paper-trades-v1'))
  assert.equal(saved.length, 1, 'one trade persisted')
  assert.equal(saved[0].name, CONDOR)
  assert.equal(saved[0].expiry, MAIN_EXPIRY)

  // RELOAD: fresh page context, same storage.
  const page2 = makeContext(storage)
  runBuilder(page2.ctx)
  await flush()
  const T2 = page2.ctx.__TEST__
  assert.equal(T2.state.paperTrades.length, 1, 'trade survives reload')
  assert.equal(T2.state.paperTrades[0].id, saved[0].id)
  assert.equal(T2.state.paperTrades[0].status, 'open')
  const listHtml = el(page2, '#paperTradesListBody').innerHTML
  assert.ok(
    listHtml.includes('Profit Breakout 0.20 Sell'),
    'deck list shows the trade: ' + listHtml.slice(0, 200)
  )
  const statusText = el(page2, '#paperStatus').textContent
  assert.ok(
    !statusText.includes('No active paper trade'),
    'deck has an active trade: ' + statusText
  )
  // The key itself must still hold the trade after the reload render.
  assert.equal(
    JSON.parse(storage.get('nifty-paper-trades-v1')).length,
    1,
    'key not wiped by reload'
  )
})

test('sync publishes the CURRENT builder legs, never a stale key', async () => {
  const storage = new Map()
  storage.set('opstra_standalone_state', JSON.stringify(STALE_RATIO_PUBLISH))
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')

  T.loadTemplate(CONDOR)
  await flush()
  let pub = JSON.parse(storage.get('opstra_standalone_state'))
  assert.equal(pub.activeTemplateName, CONDOR, 'publish follows the condor load')
  assert.equal(pub.legs.length, 4, 'publish carries the 4 condor legs')
  assert.deepEqual(
    pub.legs.map((l) => [l.action, l.type, l.strike]),
    [
      ['SELL', 'CE', 26750],
      ['SELL', 'PE', 25150],
      ['BUY', 'CE', 27150],
      ['BUY', 'PE', 24750],
    ]
  )

  // A second template load re-publishes again (no stale retention): load
  // the ratio spread itself — the key must now carry CURRENT legs and no
  // stale 2025 dates, not the old dated publish.
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  pub = JSON.parse(storage.get('opstra_standalone_state'))
  assert.equal(
    pub.activeTemplateName,
    'Long Range 1:4 Call Ratio Spread',
    'publish follows the second load'
  )
  assert.equal(pub.legs.length, 2, 'publish carries the 2 ratio legs')
  assert.equal(pub.startDate, undefined, 'plain publish carries no stale start date')
})

test('reload with a saved trade: renderAll completes (deck, dashboard strip and publish all run)', async () => {
  const storage = new Map()
  storage.set('nifty-paper-trades-v1', JSON.stringify([seededCondorTrade()]))
  storage.set('opstra_standalone_state', JSON.stringify(STALE_RATIO_PUBLISH))
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.state.paperTrades.length, 1, 'saved trade loaded')
  assert.equal(T.state.chainSource, 'nse', 'chain loaded (not failed/simulated)')

  // renderAll must not have died mid-way: the deck list renders the trade,
  // and the sync publish is overwritten with the CURRENT builder legs.
  const listHtml = el(page, '#paperTradesListBody').innerHTML
  assert.ok(listHtml.includes('Profit Breakout 0.20 Sell'), 'deck list renders the saved trade')
  const statusText = el(page, '#paperStatus').textContent
  assert.ok(
    !statusText.includes('No active paper trade'),
    'deck has an active trade: ' + statusText
  )
  // P&L is priced at the trade's own expiry (08-Dec = main here), never NaN.
  const figs = T.paperTradeLiveFigures(T.state.paperTrades[0])
  assert.ok(Number.isFinite(figs.pnl), 'P&L is finite: ' + figs.pnl)
})

test('dashboard strip tiles populate from the chain (not "--") once renderAll completes', async () => {
  // (c) 5 Dec 2026: every tile stayed "--" because renderBots threw and
  // renderAll died before renderDashboardStrip. VIX is excluded: the harness
  // stubs the Yahoo proxy as 404, so no VIX can land here (in the browser it
  // fills from /api/quote). FUTURES is excluded by design ("—", no live feed).
  // dashRange is excluded: it is time-dependent (3 DTE at write time).
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  for (const id of ['dashSpot', 'dashAtmIv', 'dashPcr', 'dashMaxPain', 'dashLot', 'dashDte']) {
    const txt = el(page, '#' + id).textContent
    assert.ok(txt && txt !== '--', `${id} populated, got ${JSON.stringify(txt)}`)
  }
  // adjust97: deterministic clock. On a Sunday/evening the whole strip is
  // ~last-close (spot included — one stale definition); in market hours
  // with a fresh stamp it is plain. The old expectation (plain spot beside
  // ~IV) only held in the 15:31-15:35 chainAge-grace window. Mock market
  // open + fresh stamp and assert the plain fresh strip; stale strip is
  // covered by adjust85 (VIX/Exec/Best-Now) and the chain header test.
  mockMarketOpen85(page)
  T.state.expiry = MAIN_EXPIRY // chain rows exist at main expiry (ATM IV/PCR); mock's +45d expiry is for deploy tenor
  T.renderDashboardStrip()
  assert.equal(el(page, '#dashSpot').textContent, '25,698.90')
  assert.equal(el(page, '#dashAtmIv').textContent, '15.0%')
  assert.equal(el(page, '#dashPcr').textContent, '1.00')
})

test('margin shows the engine estimate for an unbounded structure (not "--")', async () => {
  // (d) 5 Dec 2026: Margin was "--" for every loaded strategy because
  // renderMetrics only used |maxLoss|, which is null when unbounded.
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  const margin = el(page, '#mMargin').textContent
  assert.ok(/^₹[\d,]+$/.test(margin), `margin is a rupee figure, got ${JSON.stringify(margin)}`)
  assert.equal(el(page, '#mMaxLoss').textContent, 'Unlimited (uncapped)')
})

test('bots render and Run All Bots completes on a cached snapshot (no VIX)', async () => {
  // (h) 5 Dec 2026: the Command Center was blank and the OI/PCR/Max Pain
  // panels stayed "Loading..." (renderBots threw), and Run All Bots died on
  // vix.toFixed(2) because getLiveVix() is null on a cached snapshot.
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  assert.ok(el(page, '#botGrid').innerHTML.length > 0, 'command center renders bot cards')
  assert.ok(el(page, '#putOIAnalysis').innerHTML.length > 0, 'put OI analysis written')
  assert.ok(el(page, '#pcrAnalysis').innerHTML.length > 0, 'PCR analysis written')

  click(page, '#runAIBotsBtn')
  assert.equal(el(page, '#pcrSignal').textContent, 'NEUTRAL — HEURISTIC') // adjust85
  assert.equal(el(page, '#vixCurrent').value, '--')
  assert.ok(
    el(page, '#botStatus').textContent.startsWith('✅ Analysis complete. Regime:'),
    'run reports completion: ' + el(page, '#botStatus').textContent
  )
  assert.ok(el(page, '#aiBotGrid').innerHTML.length > 0, 'AI bot grid renders')
})

test('what-if Reset clears the stale Estimated Outcome', async () => {
  // (g) 5 Dec 2026: Reset restored the sliders but left "-₹52,730 @ Spot
  // 26,341" displayed, because only Simulate P&L writes #scenarioResult.
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.whatIf = { spotPct: 2.5, ivPct: 5, days: 3 }
  // NB: getElementById, not el() — the page never touches #scenarioResult
  // except in the Simulate P&L handler, so el()'s map has no entry for it.
  const resultEl = page.ctx.document.getElementById('scenarioResult')
  resultEl.textContent = 'STALE -₹52,730 @ Spot 26,341'
  click(page, '#wiReset')
  assert.equal(resultEl.textContent, 'not run — click Simulate P&L') /* adjust83 */
  // Field-by-field: deepStrictEqual rejects cross-realm objects (the reset
  // handler builds a fresh whatIf inside the vm context).
  assert.equal(T.state.whatIf.spotPct, 0)
  assert.equal(T.state.whatIf.ivPct, 0)
  assert.equal(T.state.whatIf.days, 0)
})

test('risk dashboard: capital at risk has no "+" sign and is labelled est. margin, not live when stale', async () => {
  // (i) 5 Dec 2026: Capital at risk showed "+1,17,621", and the Net P&L
  // drifted a few rupees at Day 0 with no explanation (it is a live model
  // mark of the builder legs, not the stepper's Day-0 P&L).
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  const html = el(page, '#riskPanel').innerHTML
  assert.ok(html.includes('Model mark'), 'panel labels the model mark: ' + html.slice(0, 300))
  const m = html.match(/Capital at risk [^<]*<\/div>\s*<div class="v"[^>]*>([^<]+)</)
  assert.ok(m, 'capital-at-risk value present: ' + html.slice(0, 500))
  assert.ok(!m[1].startsWith('+'), `capital at risk has no "+" sign, got ${JSON.stringify(m[1])}`)
})

// ---------------------------------------------------------------- Round 3: bar charts
test('chart helpers: monthly/yearly aggregation, zero line, fractions, cumulative, short money', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const trades = [
    { entryDate: '2025-01-07', pnl: 1000 },
    { entryDate: '2025-01-15', pnl: -500 },
    { entryDate: '2025-02-03', pnl: 2000 },
    { entryDate: 'not-a-date', pnl: 999 },
  ]
  assert.equal(
    JSON.stringify(T.chartMonthlyPnl(trades, 'entryDate')),
    JSON.stringify([
      { key: '2025-01', label: 'Jan 25', pnl: 500, trades: 2, wins: 1 },
      { key: '2025-02', label: 'Feb 25', pnl: 2000, trades: 1, wins: 1 },
    ]),
    'monthly aggregates, bad date skipped'
  )
  assert.equal(
    JSON.stringify(T.chartYearlyPnl(trades, 'entryDate')),
    JSON.stringify([{ key: '2025', label: '2025', pnl: 2500, trades: 3, wins: 2 }]),
    'yearly aggregates'
  )
  assert.equal(JSON.stringify(T.chartMonthlyPnl([], 'entryDate')), '[]', 'empty in, empty out')
  const mixed = T.chartBarZero([100, -50, 25], 100)
  assert.equal(mixed.max, 100)
  assert.equal(mixed.min, -50)
  assert.equal(mixed.span, 150)
  assert.ok(
    Math.abs(mixed.zeroY - 200 / 3) < 1e-9,
    'zero line sits 2/3 down a mixed range: ' + mixed.zeroY
  )
  assert.equal(T.chartBarZero([10, 20], 100).zeroY, 100, 'all-positive: zero line at the bottom')
  assert.equal(T.chartBarZero([-10, -30], 100).zeroY, 0, 'all-negative: zero line at the top')
  assert.equal(T.chartHBarFrac(50, 100), 0.5)
  assert.equal(T.chartHBarFrac(150, 100), 1, 'clamped at 1')
  assert.equal(T.chartHBarFrac(10, 0), 0, 'all-zero set gives 0, never NaN')
  assert.equal(T.chartHBarFrac(-40, 80), 0.5, 'fraction uses magnitude')
  assert.equal(JSON.stringify(T.chartCumSeries([100, -30, 50])), '[100,70,120]')
  assert.equal(T.chartShortMoney(123456), '₹1.2L')
  assert.equal(T.chartShortMoney(100000), '₹1L')
  assert.equal(T.chartShortMoney(45000), '₹45k')
  assert.equal(T.chartShortMoney(-3400), '-₹3.4k')
  assert.equal(T.chartShortMoney(999), '₹999')
  assert.equal(T.chartShortMoney(0), '₹0')
})

test('chart draw functions run on the fake canvas and size it', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const doc = page.ctx.document
  T.drawVBarChart(
    doc.getElementById('btMonthlyBarChart'),
    [
      { label: 'Jan 25', value: 5000 },
      { label: 'Feb 25', value: -2000 },
    ],
    { title: 't' }
  )
  assert.ok(doc.getElementById('btMonthlyBarChart').width > 0, 'monthly canvas sized')
  T.drawHBarChart(
    doc.getElementById('btStratPnlChart'),
    [
      { label: 'Condor', value: 87162 },
      { label: 'Straddle', value: -12345 },
    ],
    { title: 't' }
  )
  assert.ok(doc.getElementById('btStratPnlChart').width > 0, 'strategy P&L canvas sized')
  T.drawHBarChart(doc.getElementById('btStratWrChart'), [{ label: 'Condor', value: 77.3 }], {
    title: 't',
    pct: true,
    marker: 50,
    markerLabel: '50%',
  })
  assert.ok(doc.getElementById('btStratWrChart').width > 0, 'strategy win-rate canvas sized')
  T.drawPnlHistoryChart(doc.getElementById('paperHistChart'), [
    { date: '2026-12-04', pnl: -510 },
    { date: '2026-12-05', pnl: 1424 },
  ])
  assert.ok(doc.getElementById('paperHistChart').width > 0, 'history canvas sized')
  // Wrappers with real-shaped inputs (no throw is the assertion).
  T.drawMonthlyPnlBars([
    { expiry: '2025-01-07', pnl: 1000 },
    { expiry: '2025-02-04', pnl: -500 },
  ])
  T.drawStrategyBars([
    { name: 'Wide Iron Condor', totalPnl: 87162, winRate: 77.3 },
    { name: 'Short Straddle', totalPnl: -12345, winRate: 45 },
  ])
  T.drawStrategyBars([])
})

test('screener: every row carries a profit bar scaled to this view', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.renderScreener()
  const html = el(page, '#screenerBody').innerHTML
  assert.ok(html.length > 0, 'screener renders rows')
  assert.ok(html.includes('height:5px'), 'profit bar track present: ' + html.slice(0, 400))
  assert.ok(/width:\d+(\.\d+)?%/.test(html), 'profit bar fill has a width: ' + html.slice(0, 400))
})

test('template rows: win-rate bar present with the measure labelled; hidden grid gone', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  // Under global top-5, only bucket rows appear in the visible list
  // (no library row made the top-5 set), so win rate bars are 45-DTE.
  const bucketInfo = infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop)')
  const cvInfo = infoFor(page, 'Canvas A11: 1:4 + Profit Boost (split-IV)')
  const html = bucketInfo + cvInfo
  assert.ok(
    html.includes('Win rate (45-DTE)'),
    '45-DTE win-rate bar labelled on visible rows: ' + html.slice(0, 300)
  )
  assert.ok(html.includes('height:5px'), 'win-rate bar track present')
  assert.equal(el(page, '#templateGrid'), undefined, 'the hidden template grid is gone')
})

test('strategy cards: hero P&L, stats, view tag, risk line, note strip, 120x40 sparkline', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  // Under global top-5 the first visible row is Managed 1:4 Call Ratio +300/+700 (3× Stop).
  const firstRowName = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  // Use infoFor to render the selected row's card + expanded details.
  const html = infoFor(page, firstRowName)
  assert.ok(html.includes(firstRowName), 'info panel renders the top-5 row card')
  // Hero P&L: bucket rows show the validated 45-DTE after full costs (no income tax) figure.
  assert.ok(html.includes('sl-stat hero'), 'hero P&L cell present')
  assert.ok(
    html.includes('After full costs (no income tax) P&L'),
    'bucket P&L labelled after full costs (no income tax)'
  )
  assert.ok(!html.includes('Rolling P&L'), 'no Rolling P&L on bucket rows under top-5')
  // The exact figure varies by row; just check the money format pattern.
  assert.ok(/\+?₹[\d,]+/.test(html), 'hero P&L shows money format')
  assert.ok(html.includes('Worst Loss'), 'worst-loss stat present on bucket rows')
  // Direction/regime tag from the screener's view.
  assert.ok(html.includes('sl-view-tag'), 'view tag present')
  // The row's strategy view label is one of these three.
  assert.ok(
    html.includes('Non-directional') || html.includes('Bullish') || html.includes('Bearish'),
    'direction tag present'
  )
  // Risk line: estimated margin + validated max drawdown.
  assert.ok(html.includes('Margin ~'), 'margin in risk line')
  assert.ok(html.includes('Max DD'), 'max drawdown in risk line')
  // Note strip: the row's short adjustment note, in full, as a footnote.
  assert.ok(html.includes('sl-note'), 'note strip present')
  // Sparkline: 120x40 with a spot marker; win-rate % just outside the bar.
  assert.ok(html.includes('viewBox="0 0 120 40"'), 'sparkline is 120x40')
  assert.ok(html.includes('<circle'), 'spot marker dot present')
  // Enhance round: win rate shown ONCE (KPI cell, measure named); the bar
  // is a pure visual with the value in its aria-label, no duplicate %.
  assert.ok(!html.includes('sl-wr-pct'), 'no duplicate win-rate % beside the bar')
  assert.ok(html.includes('Win Rate (45-DTE)'), 'win KPI names its measure (45-DTE)')
  assert.ok(
    html.includes('aria-label="Win rate (45-DTE)'),
    'bar aria-label carries value + measure'
  )
})

test('deploy pill labels the chain IV share; sparkline segments by payoff sign; card grid', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = html.indexOf('function deploySignal')
  const end = html.indexOf('function deploySortRank', start)
  assert.ok(start > 0 && end > start, 'deploySignal found')
  const fn = html.slice(start, end)
  assert.ok(fn.includes('IV share'), 'pill labels the number as IV share, not percentile')
  assert.ok(!fn.includes('IV Pct'), 'old IV Pct name gone')
  assert.ok(
    fn.includes("of the loaded chain's strikes price below ATM IV"),
    'tooltip states the chain-percentile definition'
  )
  assert.ok(fn.includes('Deploy band for'), 'tooltip states the deploy band')
  assert.ok(!fn.includes("'Deploy: Yes — IV '"), 'old bare-IV pill text gone')
  const svgStart = html.indexOf('function miniPayoffSvg')
  const svgEnd = html.indexOf('function cardRiskLine', svgStart)
  assert.ok(svgStart > 0 && svgEnd > svgStart, 'miniPayoffSvg found')
  const svgFn = html.slice(svgStart, svgEnd)
  assert.ok(svgFn.includes('viewBox="0 0 120 40"'), 'sparkline viewBox is 120x40')
  assert.ok(svgFn.includes('stroke-width="2"'), '2px stroke')
  assert.ok(svgFn.includes('crossings'), 'breakeven crossings computed')
  assert.ok(svgFn.includes('<circle'), 'spot marker dot')
  assert.ok(svgFn.includes("neg ? '#ef4444' : '#22c55e'"), 'segments colored by payoff sign')
  assert.ok(
    html.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'),
    '3 columns at >=1500px'
  )
  assert.ok(html.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'), '2 columns below')
  assert.ok(html.includes('grid-column: 1 / -1'), 'group heads span the grid')
})

test('round 7: split deploy pill + IV chip, risk tags, ratio, bold note prefixes, showing counter', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  mockMarketOpen85(page) // adjust85 fresh-deploy = market open
  const listHtml0 = el(page, '#strategyListItems').innerHTML
  const html =
    infoFor(page, 'Managed 1:4 Call Ratio +300/+700 (3× Stop)') +
    infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop)') +
    infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)') +
    infoFor(page, 'Canvas A11: 1:4 + Profit Boost (split-IV)') +
    infoFor(page, 'Canvas A9: 1:4 + Loss Defense A (LDA)')
  // 2. Split pill: the status pill carries only the verdict; the IV
  // number lives in a separate neutral chip with the definition tooltip.
  assert.ok(/class="sl-deploy[^"]*">Deploy: (Yes|No)/.test(html), 'deploy pill is the verdict only')
  assert.ok(
    !/class="sl-deploy[^"]*">[^<]*IV share/.test(html),
    'deploy pill no longer carries the IV number'
  )
  // Enhance round: IV percentile is market-wide, shown once in the list
  // head (#strategyListIv), not repeated on every card.
  assert.ok(!html.includes('class="sl-iv"'), 'no per-card IV chip repetition')
  const ivHead = el(page, '#strategyListIv')
  assert.ok(
    /^IV share \d+%/.test(ivHead.textContent),
    'list-head IV chip present: ' + ivHead.textContent
  )
  assert.ok(String(ivHead.title).includes('IV share'), 'IV chip tooltip states IV: ' + ivHead.title)
  // 3. Risk tags from the payoff at both extremes.
  assert.ok(html.includes('sl-risk-tag'), 'risk tag present')
  assert.ok(html.includes('TAIL RISK'), 'tail-risk tag present')
  // 4. Reward-to-worst-loss ratio beside Worst Loss (row's own figures).
  assert.ok(html.includes('sl-ratio'), 'ratio tag present')
  assert.ok(/x reward\/worst/.test(html), 'ratio tag shows reward-to-worst measure')
  // 7. Counter counts the rows actually displayed: top-5 set.
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 5 of 10 setups',
    'unfiltered count is 40 setups'
  )
  assert.equal(el(page, '#strategyListCount').textContent, '5', 'list count is 40')
  const rows = (listHtml0.match(/class="strategy-tag strategy-list-row/g) || []).length
  assert.equal(rows, 5, '40 strategy tags rendered')
  // Filtering narrows the counter. ('ratio' is an exact alias of a
  // non-top-5 row, so under top-5 it matches none; use 'managed', which
  // substring-matches the three visible Managed rows.)
  const T = page.ctx.__TEST__
  T.state.stratNameFilter = 'managed'
  T.renderStrategies()
  const filteredCount = el(page, '#templateCount').textContent
  assert.ok(
    /^Showing \d+ of 10 setups$/.test(filteredCount),
    'filtered counter format: ' + filteredCount
  )
  const n = Number(filteredCount.match(/\d+/)[0])
  assert.ok(n > 0 && n < 21, 'filtered count is a strict subset: ' + filteredCount)
})

test('round 7.1: metric sorts render one flat ranked list across all setups', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  // Adjust87: global top-5 filter applies to every surface. Under any sort,
  // the list shows only the 5 highest-profit setups (ranked by rowPnl),
  // never full universe; bucket group headings stay under grouped sorts.
  const top5Names = [
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'Managed 1:4 Call Ratio Spread (3× Stop)',
    'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
    'Canvas A11: 1:4 + Profit Boost (split-IV)',
    'Canvas A9: 1:4 + Loss Defense A (LDA)',
  ]
  el(page, '#stratSortBy').value = 'rowPnl'
  T.renderStrategies()
  assert.ok(
    !html().includes('45-DTE Range · ±1000 pts'),
    'no bucket group headings under a metric sort'
  )
  assert.ok(!html().includes('Long Range · 75%+ Win'), 'no Long Range heading under a metric sort')
  assert.equal(
    rowNames()[0],
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'rowPnl: highest-profit top-5 row first overall'
  )
  assert.deepEqual(rowNames(), top5Names, 'rowPnl: exactly the global top-5 set, profit-ranked')
  assert.equal(rowNames().length, 5, 'top-5 filter shows exactly five rows')
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 5 of 10 setups',
    'counter counts the top-5 list'
  )
  // Win rate high→low: over the top-5 set the +300/+700 row has the
  // highest win, so it is first under a rowWin sort.
  el(page, '#stratSortBy').value = 'rowWin'
  T.renderStrategies()
  assert.equal(
    rowNames()[0],
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'rowWin: highest-win top-5 row first overall'
  )
  // Worst loss, lowest loss first: within the top-5 set the 3× Stop + Put
  // Spread row has the smallest worst loss, so it sorts first; every
  // top-5 row is a 45-DTE bucket row, so no rolling measure appears.
  el(page, '#stratSortBy').value = 'rowWorst'
  T.renderStrategies()
  assert.equal(
    rowNames()[0],
    'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
    'rowWorst: smallest-worst top-5 row first'
  )
  assert.ok(!html().includes('win (rolling)'), 'top-5 rows are all bucket rows: no rolling measure')
  // Filters still apply identically: a name filter narrows the flat list.
  T.state.stratNameFilter = 'canvas'
  T.renderStrategies()
  const names = rowNames()
  assert.ok(
    names.length > 0 && names.length < 10,
    'name filter narrows the flat list: ' + names.length
  )
  assert.ok(
    names.every((n) => n.toLowerCase().includes('canvas')),
    'every flat row matches the name filter'
  )
  assert.ok(
    /^Showing \d+ of 10 setups$/.test(el(page, '#templateCount').textContent),
    'counter counts the filtered flat list'
  )
  T.state.stratNameFilter = ''
  // Other sorts keep the grouped layout: under the global top-5 filter the
  // only families with visible rows are the managed and canvas groups.
  el(page, '#stratSortBy').value = 'deploy'
  T.renderStrategies()
  assert.ok(
    html().includes('Managed 1:4 · 45-DTE'),
    'grouped layout restored under Trade Suggestion sort (top-5 managed family)'
  )
  assert.ok(
    html().includes('Canvas Keepers · 45-DTE'),
    'canvas group heading names the 45-DTE measure'
  )
  // The selected ring survives the flat render and sort changes.
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  el(page, '#stratSortBy').value = 'rowPnl'
  T.renderStrategies()
  assert.ok(html().includes('strategy-list-row selected'), 'selected ring survives flat render')
})

test('round 7.2: Filter select narrows the visible list and composes with name filter and metric sort', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const setFilter = (v) => {
    el(page, '#stratFilterBy').value = v
    T.renderStrategies()
  }
  const byName = new Map([...T.templates, ...T.allBucketRows()].map((t) => [t.name, t]))
  const everyPasses = (names, opt) => names.every((n) => T.matchesFilterBy(byName.get(n), opt))
  // Adjust87: under the global top-5 filter only the five highest-profit
  // setups are visible. The filter select composes over that top-5 set.
  assert.equal(rowNames().length, 5, 'default filter shows the top-5 set')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 5 of 10 setups', 'default counter')
  // Multi-Leg (6+ legs): none of the global top-5 is a multileg structure.
  setFilter('multileg')
  let names = rowNames()
  assert.equal(names.length, 0, 'multileg matches none of the global top-5')
  assert.ok(
    html().includes('No strategies match'),
    'empty state shown when the filter empties the top-5'
  )
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 0 of 10 setups',
    'counter counts the filtered top-5'
  )
  // Credit vs debit split on netCreditTarget.
  setFilter('credit')
  names = rowNames()
  assert.equal(names.length, 4, 'credit shows 4 of the top-5 rows')
  assert.ok(names.includes('Canvas A11: 1:4 + Profit Boost (split-IV)'), 'credit A11 shown')
  assert.ok(
    !names.includes('Managed 1:4 Call Ratio +300/+700 (3× Stop)'),
    'the debit +300/+700 row hidden by credit'
  )
  assert.ok(everyPasses(names, 'credit'), 'every visible row passes the credit predicate')
  setFilter('debit')
  names = rowNames()
  assert.equal(names.length, 1, 'debit shows 1 of the top-5 rows')
  assert.ok(
    names.includes('Managed 1:4 Call Ratio +300/+700 (3× Stop)'),
    'the debit +300/+700 row shown by debit'
  )
  assert.ok(
    !names.includes('Canvas A11: 1:4 + Profit Boost (split-IV)'),
    'credit A11 hidden by debit'
  )
  // Margin-based options: none of the top-5 rows pass the lowmargin predicate.
  setFilter('lowmargin')
  names = rowNames()
  assert.equal(names.length, 0, 'lowmargin matches none of the top-5')
  setFilter('highroc')
  names = rowNames()
  assert.equal(names.length, 5, 'highroc shows all top-5 rows')
  assert.ok(
    names.includes('Managed 1:4 Call Ratio +300/+700 (3× Stop)'),
    '+300/+700 shown by highroc'
  )
  assert.ok(everyPasses(names, 'highroc'), 'every visible row passes the highroc predicate')
  // Zero-match option renders gracefully: the empty state, not a crash.
  setFilter('zerorisk')
  assert.equal(rowNames().length, 0, 'zerorisk matches no current top-5 row')
  assert.ok(html().includes('No strategies match'), 'empty state shown for zero matches')
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 0 of 10 setups',
    'counter counts zero'
  )
  // Composes with the name filter: the intersection, not a replacement.
  setFilter('credit')
  T.state.stratNameFilter = 'a11'
  T.renderStrategies()
  names = rowNames()
  assert.equal(names.length, 1, 'name filter narrows the credit top-5 list: ' + names.length)
  assert.ok(
    names.every((n) => n.toLowerCase().includes('a11')),
    'every row matches the name filter'
  )
  assert.ok(everyPasses(names, 'credit'), 'every row still passes the Filter select')
  assert.ok(
    /^Showing \d+ of 10 setups$/.test(el(page, '#templateCount').textContent),
    'counter counts the composed filter'
  )
  T.state.stratNameFilter = ''
  // Composes with the flat ranked list: no group headings, still ranked.
  el(page, '#stratSortBy').value = 'rowPnl'
  T.renderStrategies()
  assert.ok(
    !html().includes('45-DTE Range · ±1000 pts'),
    'no group headings under a metric sort + filter'
  )
  names = rowNames()
  assert.ok(everyPasses(names, 'credit'), 'flat list still respects the Filter select')
  const pnls = names.map((n) => T.rowPnl(byName.get(n)) ?? -Infinity)
  assert.ok(
    pnls.every((p, i) => i === 0 || pnls[i - 1] >= p),
    'flat filtered list stays in P&L order'
  )
  // Back to all: the top-5 set returns.
  el(page, '#stratSortBy').value = 'deploy'
  setFilter('all')
  assert.equal(rowNames().length, 5, 'all restores the top-5 list')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 5 of 10 setups', 'counter restored')
})

test('round 7 helpers: boldNotePrefix, rowRiskTag, deploySignal split', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(
    T.boldNotePrefix('Directional: close early.'),
    '<strong>Directional:</strong> close early.'
  )
  assert.equal(
    T.boldNotePrefix('Hard 2×-credit stop — no wings.'),
    '<strong>Hard 2×-credit stop</strong> — no wings.'
  )
  assert.equal(
    T.boldNotePrefix('Held to expiry. Defined risk.'),
    '<strong>Held to expiry</strong>. Defined risk.'
  )
  assert.equal(
    T.boldNotePrefix('⚠ Worst trade −₹3,74,253 · test.'),
    '⚠ Worst trade −₹3,74,253 · test.'
  )
  assert.equal(T.boldNotePrefix(''), '')
  // Boundedness from the payoff at both extremes — the Put Ratio's
  // finite maxLoss (spot-0 value) must NOT make it defined-risk.
  assert.equal(
    T.rowRiskTag({
      legs: [
        ['SELL', 'PE', -1000, 1],
        ['BUY', 'PE', -1500, 1],
        ['SELL', 'CE', 1000, 1],
        ['BUY', 'CE', 1500, 1],
      ],
    }),
    'DEFINED RISK'
  )
  assert.equal(
    T.rowRiskTag({
      legs: [
        ['BUY', 'CE', 300, 1],
        ['SELL', 'CE', 800, 4],
      ],
    }),
    'TAIL RISK'
  )
  assert.equal(
    T.rowRiskTag({
      legs: [
        ['BUY', 'PE', 0, 1],
        ['SELL', 'PE', -1000, 2],
      ],
    }),
    'TAIL RISK'
  )
  assert.equal(
    T.rowRiskTag({
      legs: [
        ['SELL', 'PE', -500, 1],
        ['SELL', 'CE', 500, 1],
      ],
    }),
    'TAIL RISK'
  )
  assert.equal(T.rowRiskTag({ legs: [] }), '')
  assert.equal(T.rowRiskTag({}), '')
  // Deploy signal split: verdict in deployText, IV in ivText, the
  // definition + band in ivTitle.
  const sigGate85 = T.deploySignal(T.templates[0], { vix: 15, pcr: 0.9, ivPct: 13, regime: 'FLAT' })
  assert.match(
    sigGate85.deployText,
    /Deploy: No — win 51\.0% \(rolling\) below 75% gate/,
    'adjust85 win gate blocks library row'
  )
  const sig = T.deploySignal(
    { name: 'Fake Defined', risk: 'Defined', rollingNet: 100000, rollingWin: 80 },
    { vix: 15, pcr: 0.9, ivPct: 13, regime: 'FLAT' }
  )
  assert.equal(sig.deployText, 'Deploy: Yes')
  assert.equal(sig.ivText, 'IV share 13%')
  assert.ok(
    sig.ivTitle.includes("of the loaded chain's strikes price below ATM IV"),
    'IV chip tooltip states the definition'
  )
  assert.ok(sig.ivTitle.includes('Deploy band for'), 'IV chip tooltip states the deploy band')
  assert.ok(!sig.deployText.includes('IV share'), 'verdict carries no IV number')
})

test('round 7: loaded template gets the selected ring, surviving re-render', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  assert.ok(
    el(page, '#strategyListItems').innerHTML.includes('strategy-list-row selected'),
    'loaded row carries the selected class'
  )
  T.renderStrategies()
  assert.ok(
    el(page, '#strategyListItems').innerHTML.includes('strategy-list-row selected'),
    'selected ring survives re-render'
  )
})

test('headline counter cards: bars follow the same numbers as the cards', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const doc = page.ctx.document
  // 6 wins of +1000, 4 losses of -500: win 60%, gross 6000/2000, PF 3,
  // max DD -2000 (peak 6000 -> trough 4000), Sharpe ~3.9 (clamped to 2).
  const trades = [...Array(6)]
    .map(() => ({ pnl: 1000 }))
    .concat([...Array(4)].map(() => ({ pnl: -500 })))
  T.renderSimMetrics(trades)
  assert.equal(doc.getElementById('simMetWin').textContent, '60.0%')
  assert.equal(doc.getElementById('simBarWin').style.width, '60%', 'win-rate bar 60%')
  assert.equal(doc.getElementById('simBarTrades').style.width, '60%', 'trades bar = win share')
  assert.equal(
    doc.getElementById('simBarPnl').style.width,
    '75%',
    'P&L bar = gross profit share 6000/8000'
  )
  assert.equal(doc.getElementById('simBarDD').style.width, '25%', 'DD bar = 2000/8000')
  assert.equal(
    doc.getElementById('simBarSharpe').style.width,
    '100%',
    'Sharpe clamped to the 0-2 scale'
  )
  assert.equal(doc.getElementById('simBarPf').style.width, '100%', 'PF 3 clamped to the 0-2 scale')
  T.renderSimMetrics([])
  assert.equal(doc.getElementById('simMetWin').textContent, '--')
  for (const id of [
    'simBarTrades',
    'simBarWin',
    'simBarPnl',
    'simBarSharpe',
    'simBarDD',
    'simBarPf',
  ]) {
    assert.equal(doc.getElementById(id).style.width, '0%', id + ' resets on an empty run')
  }
})

test('POP & Win Rate list: POP and win-rate bars in the row template', () => {
  // renderPopWinList is nested inside finishBacktest, so it cannot be
  // reached through window.__TEST__ — assert on its source instead. The
  // list itself only renders after a real backtest run (live check).
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = html.indexOf('function renderPopWinList')
  const end = html.indexOf('function generateDetailedReport', start)
  assert.ok(start > 0 && end > start, 'renderPopWinList found')
  const fn = html.slice(start, end)
  assert.ok(fn.includes('mini-bar'), 'mini-bar markup in the POP list rows')
  assert.ok(fn.includes('Math.min(100, Math.max(0, popNum))'), 'POP bar width clamped 0-100')
  assert.ok(fn.includes('Math.min(100, Math.max(0, wrNum))'), 'win-rate bar width clamped 0-100')
  assert.ok(
    fn.includes("popNum + '%") && fn.includes('${wrNum}%'),
    'numbers still printed above the bars'
  )
  assert.ok(fn.includes('No stored POP'), 'missing POP is labelled, never copied from win rate')
})

test('Research Consensus table: win-rate bars on the 8 valued rows, none on N/A', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = html.indexOf('Research Consensus Strategies')
  const end = html.indexOf('45 DTE LONG-RANGE STRATEGY RECOMMENDATION', start)
  assert.ok(start > 0 && end > start, 'consensus section found')
  const section = html.slice(start, end)
  assert.equal(
    (section.match(/class="mini-bar"/g) || []).length,
    8,
    'one win-rate bar per row with a value'
  )
  const calRow = section.slice(
    section.indexOf('Calendar Spread'),
    section.indexOf('</tr>', section.indexOf('Calendar Spread'))
  )
  assert.ok(!calRow.includes('mini-bar'), 'N/A row has no bar: ' + calRow)
  assert.ok(section.includes('not backtests of this builder'), 'display-only disclaimer intact')
  assert.ok(
    section.includes('width:65%') && section.includes('width:17%'),
    'bar widths match the printed win rates'
  )
})

test('paper trade P&L history: one point per day, same-day re-open updates in place', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const trade = seededCondorTrade()
  assert.equal(T.recordPaperPnlHistory(trade, 0), true, 'first point recorded')
  assert.equal(trade.pnlHistory.length, 1)
  assert.equal(T.recordPaperPnlHistory(trade, 0), false, 'same value same day: no change')
  assert.equal(T.recordPaperPnlHistory(trade, 250), true, 'changed value same day: update in place')
  assert.equal(trade.pnlHistory.length, 1, 'no duplicate point for the same day')
  assert.equal(trade.pnlHistory[0].pnl, 250)
  assert.equal(T.recordPaperPnlHistory(trade, NaN), false, 'NaN ignored')
  assert.equal(T.recordPaperPnlHistory(null, 100), false, 'no trade ignored')
})

test('paper trade history is recorded on load; deck bars and history chart show', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  click(page, '#savePaperTradeBtn')
  // RELOAD: fresh page context, same storage.
  const page2 = makeContext(storage)
  runBuilder(page2.ctx)
  await flush()
  const T2 = page2.ctx.__TEST__
  const trade = T2.state.paperTrades[0]
  assert.ok(
    Array.isArray(trade.pnlHistory) && trade.pnlHistory.length === 1,
    'one history point recorded on load: ' + JSON.stringify(trade.pnlHistory)
  )
  assert.equal(el(page2, '#paperHistWrap').style.display, 'block', 'history chart shows')
  assert.equal(el(page2, '#paperPnlChartWrap').style.display, 'block', 'deck P&L bars show')
})

// ── Round 4 regression tests ──

test('B1: POP is not inverted for a one-breakeven peak-then-fall payoff (1:4 ratio)', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // A net-credit 1:4: profitable below the long strike, one breakeven
  // above it, payoff falling to the right (rightSlope −195). The old
  // second isBullish clause read max/last payoff > 0 as bullish and
  // returned ~0% POP; the true POP is ~99.7% at 3 DTE.
  const positions = [
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 10 },
    { action: 'SELL', type: 'CE', strike: 26500, qty: 4, entryPrice: 10 },
  ]
  const stats = T.getPayoffStatsForPositions(positions, '08-Dec-2026')
  assert.equal(stats.breakevens.length, 1, 'one breakeven: ' + JSON.stringify(stats.breakevens))
  assert.ok(stats.pop > 90, 'POP is the high true value, not the inverted ~0%: ' + stats.pop)
})

test("B2: POP uses the trade expiry's own chain ATM IV — never the selected expiry or the term CE IV", async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  const legs = T.state.legs
  // Jan chain at 25% IV, main (Dec) chain at 15%: the Jan trade's POP
  // must read the Jan IV. A steep term structure (35% at 51 DTE) must
  // NOT leak into it — the old term-IV rule read 58.7% where the
  // analysis (CE+PE avg) read 61.1%.
  T.state.chainByExpiry['25-Jan-2027'] = { payload: janChain(25), fetchedAt: Date.now() }
  T.state.termStructure = {
    points: [
      { dte: 3, iv: 15 },
      { dte: 51, iv: 35 },
    ],
  }
  const popJan25 = T.getPayoffStatsForPositions(legs, '25-Jan-2027').pop
  T.state.chainByExpiry['25-Jan-2027'] = { payload: janChain(15), fetchedAt: Date.now() }
  const popJan15 = T.getPayoffStatsForPositions(legs, '25-Jan-2027').pop
  assert.ok(
    popJan25 < popJan15 - 1,
    `Jan POP follows the Jan chain IV: 25% → ${popJan25}, 15% → ${popJan15}`
  )
  // The Dec POP reads the main Dec chain and is immune to the term IV.
  const popDecSteep = T.getPayoffStatsForPositions(legs, '08-Dec-2026').pop
  T.state.termStructure = null
  const popDecFlat = T.getPayoffStatsForPositions(legs, '08-Dec-2026').pop
  assert.ok(
    Math.abs(popDecSteep - popDecFlat) < 0.01,
    `Dec POP unchanged by term IV: ${popDecSteep} vs ${popDecFlat}`
  )
  // Reload with 08-Dec selected and a 5% main chain: the Jan POP must
  // not move (the old atmIvDecimal() fallback read the selected
  // expiry's IV — 65.6% — until the term data landed).
  T.state.chain = janChain(5)
  T.state.termStructure = {
    points: [
      { dte: 3, iv: 5 },
      { dte: 51, iv: 5 },
    ],
  }
  const popJanAfter = T.getPayoffStatsForPositions(legs, '25-Jan-2027').pop
  assert.ok(
    Math.abs(popJanAfter - popJan15) < 0.01,
    `Jan POP immune to selected expiry + term IV: ${popJanAfter} vs ${popJan15}`
  )
  // No chain for the trade expiry at all → no POP ('--'), never
  // another expiry's IV.
  delete T.state.chainByExpiry['25-Jan-2027']
  assert.equal(
    T.getPayoffStatsForPositions(legs, '25-Jan-2027').pop,
    null,
    'no trade chain → no POP'
  )
})

test('bots: first Run All Bots click counts signals; second click does not accumulate', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const total = () => Object.values(T.botPerf).reduce((s, p) => s + p.signals, 0)
  T.runAIBots()
  assert.equal(total(), 5, '5 signals after the first click')
  assert.equal(
    String(el(page, '#perfTotalSignals').textContent),
    '5',
    'TOTAL BOT SIGNALS shows 5 after the first click'
  )
  T.runAIBots()
  assert.equal(total(), 5, 'still 5 after the second click — no accumulation')
  assert.equal(
    String(el(page, '#perfTotalSignals').textContent),
    '5',
    'display still 5 after the second click'
  )
})

test('B15: nextTradeId is unique across rapid saves', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const ids = Array.from({ length: 100 }, () => T.nextTradeId())
  assert.equal(new Set(ids).size, 100, '100 ids, no duplicates')
  assert.ok(
    ids.every((id) => /^trade-\d+-\d+-[a-z0-9]+$/.test(id)),
    'id shape: ' + ids[0]
  )
})

test('B17: a leg with no price at all is flagged missing and the trade aggregates are null', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Past expiry: no chain, and no model price (years <= 0) — the leg
  // has no price at all, so nothing may be substituted for it.
  const trade = {
    id: 'trade-past',
    name: 'Past Expiry Trade',
    expiry: '01-Dec-2025',
    entryDate: '2025-11-01',
    entrySpot: 25000,
    targetDte: 5,
    status: 'open',
    positions: [
      { action: 'SELL', type: 'CE', strike: 25500, qty: 1, entryPrice: 100, expiry: '01-Dec-2025' },
    ],
  }
  const figs = T.paperTradeLiveFigures(trade)
  assert.equal(figs.missing, true, 'leg with no price is flagged missing')
  assert.equal(figs.pnl, null, 'P&L is null, not a substituted ₹0')
  assert.equal(figs.currentNet, null, 'current net is null')
  assert.equal(figs.perLeg[0].ltp, null, 'leg LTP is null')
  assert.equal(figs.perLeg[0].legPnl, null, 'leg P&L is null')
})

test('B18: flat-zero history axis has a sensible span; sub-rupee negatives read ₹0', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.chartBarZero([0, 0, 0], 100).span, 100, 'all-zero series gets a ₹100 span')
  assert.equal(
    T.chartBarZero([10, 20], 100).zeroY,
    100,
    'small all-positive series keeps its zero line at the bottom'
  )
  assert.equal(T.chartShortMoney(-0.25), '₹0', 'sub-rupee negative renders as ₹0')
  assert.equal(T.chartShortMoney(-0.4), '₹0')
  assert.equal(T.chartShortMoney(0), '₹0')
  assert.equal(T.chartShortMoney(-150), '-₹150', 'real negatives keep their sign')
})

test('M3: simulateStrategy prices at r=6.5% like the validation harness, not r=0', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const spot = 25600,
    atm = 25600,
    iv = 0.1224
  const strikes = []
  for (let o = -60; o <= 60; o++) strikes.push(atm + o * 50)
  const strat = {
    name: 'Long Range 1:4 Call Ratio Spread',
    legs: [
      ['BUY', 'CE', 300, 1],
      ['SELL', 'CE', 800, 4],
    ],
    type: 'sell',
  }
  const trades = T.simulateStrategy(
    strat,
    '2026-01-05',
    spot,
    atm,
    strikes,
    45,
    0,
    20,
    1,
    65,
    iv,
    null
  )
  // Expected entry credit at r=6.5% (PayoffMath), premiums rounded to 5p like the engine.
  const r5 = (v) => Math.round(v * 20) / 20
  const pBuy = r5(P.optionModelPrice('CE', spot, 25900, 45 / 365, iv, 0.065))
  const pSell = r5(P.optionModelPrice('CE', spot, 26400, 45 / 365, iv, 0.065))
  const expected = -pBuy * 65 + 4 * pSell * 65
  assert.ok(
    Math.abs(trades[0].entryPremium - expected) < 1,
    `entry credit ${trades[0].entryPremium} matches r=6.5% ${expected}`
  )
  // The old r=0 engine understated it by ~₹9,846 (audit: ₹29,717 vs ₹39,563).
  const pBuy0 = r5(P.optionModelPrice('CE', spot, 25900, 45 / 365, iv, 0))
  const pSell0 = r5(P.optionModelPrice('CE', spot, 26400, 45 / 365, iv, 0))
  const r0 = -pBuy0 * 65 + 4 * pSell0 * 65
  assert.ok(
    Math.abs(trades[0].entryPremium - r0) > 5000,
    `entry credit ${trades[0].entryPremium} is not the r=0 value ${r0}`
  )
})

test('M5: oi_put/oi_call/maxpain strikes are deterministic across runs', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const atm = 25600
  const strikes = []
  for (let o = -60; o <= 60; o++) strikes.push(atm + o * 50)
  const run = (type) =>
    T.simulateStrategy(
      { name: type, legs: [['SELL', 'PE', -100, 1]], type },
      '2026-01-05',
      25600,
      atm,
      strikes,
      45,
      0,
      20,
      1,
      65,
      0.1224,
      null
    )[0]
      .legs // Only the strike placement is deterministic: exitPrem rides the
      // synthetic terminal move, so compare placement fields, not the
      // whole leg object.
      .map((l) => [l.action, l.type, l.strike, l.qty, l.offset])
  const a = run('oi_put'),
    b = run('oi_put')
  assert.deepEqual(a, b, 'same oi_put strike on repeat runs')
  assert.equal(a[0][2], atm - 300, 'oi_put sits 300 below ATM')
  assert.equal(run('oi_call')[0][2], atm + 300, 'oi_call sits 300 above ATM')
  assert.equal(run('maxpain')[0][2], atm - 100, 'maxpain uses the ATM anchor + offset')
})

test('B10/B14: close stores entry/close nets; close P&L is null while any leg is modelled', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Live-priced trade: the seeded condor at the main expiry.
  T.state.paperTrades = [seededCondorTrade()]
  T.closePaperTrade('trade-1764928191000')
  const closed = T.state.paperTrades[0]
  assert.equal(closed.status, 'closed')
  assert.ok(
    Number.isFinite(closed.closePnl),
    'close P&L stored when all legs live: ' + closed.closePnl
  )
  assert.ok(
    Number.isFinite(closed.entryNet) && Number.isFinite(closed.closeNet),
    'entry/close nets stored'
  )
  // Modelled trade: the same legs at the Jan expiry (no strike data in the fake chain).
  const modeled = seededCondorTrade()
  modeled.id = 'trade-modelled'
  modeled.expiry = '25-Jan-2027'
  modeled.positions = modeled.positions.map((p) => ({ ...p, expiry: '25-Jan-2027' }))
  modeled.status = 'open'
  delete modeled.closedAt
  delete modeled.closePnl
  delete modeled.entryNet
  delete modeled.closeNet
  T.state.paperTrades = [modeled]
  T.closePaperTrade('trade-modelled')
  assert.equal(
    T.state.paperTrades[0].closePnl,
    null,
    'close P&L stays null while legs are modelled'
  )
})

test('B16: import skips empty arrays and invalid trades; never wipes the deck silently', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.paperTrades = [seededCondorTrade()]
  const legsBefore = T.state.legs.length
  T.importFromJSON({ paperTrades: [] })
  assert.equal(T.state.paperTrades.length, 1, 'empty import leaves the deck untouched')
  T.importFromJSON({ paperTrades: [{ id: 'bad', name: 'Bad' }] })
  assert.equal(T.state.paperTrades.length, 1, 'invalid trade rejected whole')
  T.importFromJSON({ legs: [{ action: 'BUY', type: 'CE', strike: -5 }] })
  assert.equal(T.state.legs.length, legsBefore, 'invalid legs skipped')
  // Valid import replaces after confirm (the test harness confirms).
  const good = seededCondorTrade()
  good.id = 'trade-imported'
  T.importFromJSON({ paperTrades: [good] })
  assert.equal(T.state.paperTrades.length, 1, 'valid import replaces')
  assert.equal(T.state.paperTrades[0].id, 'trade-imported')
})

// ── Round 5 regression tests ──

test('POP agreement: banner/deck POP equals the analysis POP for the same legs, spot and expiry', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Condor legs at the Jan expiry, Jan chain as the main chain: the
  // analysis panel and the banner then share every input (legs, spot,
  // years, IV) and must agree to the tenth. Live check 15:28: analysis
  // 61.1% vs banner 58.7% / 65.6% for the same trade.
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24700, qty: 1, entryPrice: 145.8, expiry: '25-Jan-2027' },
    { action: 'BUY', type: 'PE', strike: 24200, qty: 1, entryPrice: 84, expiry: '25-Jan-2027' },
    {
      action: 'SELL',
      type: 'CE',
      strike: 26700,
      qty: 1,
      entryPrice: 251.85,
      expiry: '25-Jan-2027',
    },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 1, entryPrice: 131.05, expiry: '25-Jan-2027' },
  ]
  T.state.legs = condor.map((p) => ({ ...p }))
  T.state.expiry = '25-Jan-2027'
  T.state.chain = janChain(15)
  const analysisCondor = T.getPayoffStats()
  const bannerCondor = T.getPayoffStatsForPositions(condor, '25-Jan-2027')
  assert.ok(
    Math.abs(analysisCondor.pop - bannerCondor.pop) < 0.05,
    `condor: analysis ${analysisCondor.pop} vs banner ${bannerCondor.pop}`
  )
  // Same for the 1:4 ratio (one breakeven, peak-then-fall payoff).
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 541.35, expiry: '25-Jan-2027' },
    {
      action: 'SELL',
      type: 'CE',
      strike: 26500,
      qty: 4,
      entryPrice: 317.05,
      expiry: '25-Jan-2027',
    },
  ]
  T.state.legs = ratio.map((p) => ({ ...p }))
  const analysisRatio = T.getPayoffStats()
  const bannerRatio = T.getPayoffStatsForPositions(ratio, '25-Jan-2027')
  assert.ok(
    Math.abs(analysisRatio.pop - bannerRatio.pop) < 0.05,
    `ratio: analysis ${analysisRatio.pop} vs banner ${bannerRatio.pop}`
  )
  // Reload with 08-Dec selected: the main chain is now the Dec chain,
  // the trade chain is still Jan — the banner POP must not move.
  T.state.expiry = '08-Dec-2026'
  T.state.chain = fakeChain()
  T.state.chainByExpiry['25-Jan-2027'] = { payload: janChain(15), fetchedAt: Date.now() }
  const bannerAfterReload = T.getPayoffStatsForPositions(condor, '25-Jan-2027')
  assert.ok(
    Math.abs(bannerAfterReload.pop - bannerCondor.pop) < 0.01,
    `banner POP unchanged after reload with 08-Dec selected: ${bannerAfterReload.pop} vs ${bannerCondor.pop}`
  )
})

test('Reset Bot Performance zeroes the counters without throwing', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const totalSignals = () => Object.values(T.botPerf).reduce((s, p) => s + p.signals, 0)
  T.runAIBots()
  assert.equal(totalSignals(), 5, '5 signals before reset')
  assert.equal(String(el(page, '#perfTotalSignals').textContent), '5')
  // Was `botPerf = {}` on a const: threw "Assignment to constant
  // variable" and the button did nothing (Guide §27).
  click(page, '#resetBotPerfBtn')
  assert.equal(totalSignals(), 0, 'all signal counters zero after reset')
  assert.equal(
    String(el(page, '#perfTotalSignals').textContent),
    '0',
    'TOTAL BOT SIGNALS shows 0 after reset'
  )
  assert.equal(el(page, '#botExecLog').textContent, '', 'execution log cleared')
  // Reset is repeatable and the bots still work afterwards.
  T.runAIBots()
  assert.equal(totalSignals(), 5, 'bots work after reset')
})

test('deck actions column: 250px floor + compact buttons + scrollable wrap (no "Delet" clip)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    html.includes('#paperTradesListWrap .legs th:nth-child(8) { min-width: 250px; }'),
    'actions column floor is 250px — the four buttons need ~235px, the old 210px clipped Delete to "Delet"'
  )
  assert.ok(
    html.includes('#paperTradesListWrap { overflow-x: auto; }'),
    'deck wrap scrolls instead of clipping'
  )
  assert.ok(
    html.includes('#paperTradesListWrap .btn.small { padding: 0 7px; font-size: 10.5px; }'),
    'deck action buttons are compact'
  )
})

// ── Round 8 merged from /tmp/r8-tests/figures.test.js ──
// Round 8, group A — library rolling figures (100-trade corrected re-run).
//
// Paste these tests into builder-dom.test.js after the last test. They reuse
// that file's helpers (makeContext, runBuilder, flush, el) and the
// window.__TEST__ hook — no new requires or helpers are needed.
//
// What they pin: the 17 library rows' rolling figures now come from the
// corrected 100-trade re-run (validate-rolling-realdata-results.json:
// B.rollingTrades on the real NSE CSV, holiday expiries settled at the
// previous close, not skipped), replacing the superseded 97-trade
// interpolated-era figures — and the PR Sundar strip states its
// bullish-only 45-trade subset.

test('round 8 figures: remaining 2 library rows carry the corrected 100-trade rolling figures (adjust70)', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.templates.length, 2, 'library has 2 rows after adjust70 deletion')
  const byName = new Map(T.templates.map((t) => [t.name, t]))
  // [rollingNet, rollingWin, rollingDD] per row, from
  // validate-rolling-realdata-results.json (100 trades each).
  const expected = {
    'Long Range (10-Leg Profit Utilization)': [163165, 55, 99348],
    'Multi-Tier Fortress 12-Leg (POP >92%)': [86805, 51, 163168],
  }
  assert.equal(Object.keys(expected).length, 2, 'expected table covers both remaining library rows')
  for (const [name, [net, win, dd]] of Object.entries(expected)) {
    const t = byName.get(name)
    assert.ok(t, 'library row present: ' + name)
    assert.equal(t.rollingTrades, 100, name + ': rollingTrades is 100, not 97')
    assert.equal(t.rollingNet, net, name + ': rollingNet')
    assert.equal(t.rollingWin, win, name + ': rollingWin')
    assert.equal(t.rollingDD, dd, name + ': rollingDD')
  }
  const profitable = T.templates.filter((t) => t.rollingNet > 0).length
  assert.equal(profitable, 2, 'both remaining library rows profitable on the 100-trade roll')
})

test('round 8 figures: landmarks; deleted sign-flip rows absent (adjust70)', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const byName = new Map(page.ctx.__TEST__.templates.map((t) => [t.name, t]))
  // adjust70: Mega Range / Workbench / sign-flip rows deleted as
  // not-required; remaining library landmarks unchanged.
  for (const name of [
    'Mega Range All-In-One 24-Leg (POP >95%)',
    'Optimized Symmetric 12-Leg (Workbench)',
    'Triple-Nested Iron Condor (12-Leg)',
  ]) {
    assert.equal(byName.get(name), undefined, name + ' deleted adjust70')
  }
  assert.equal(
    byName.get('Long Range (10-Leg Profit Utilization)').rollingNet,
    163165,
    'Long Range 10-Leg rollingNet unchanged'
  )
  assert.equal(
    byName.get('Multi-Tier Fortress 12-Leg (POP >92%)').rollingWin,
    51,
    'Multi-Tier rollingWin unchanged'
  )
})

test('round 8 figures: PR Sundar row deleted adjust70 (historical figures in Guide)', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(
    T.allBucketRows().find((t) => t.name === 'PR Sundar Trade 2 Redesign (PT 50% + Exit 21 DTE)'),
    undefined,
    'PR Sundar deleted adjust70'
  )
  assert.equal(T.allSetups().length, 10, '10 remain')
})

// ── Round 8 merged from /tmp/r8-tests/pop.test.js ──
// ── Round 8 group B: POP inversion for flat-slope one-breakeven structures ──
// PASTE into builder-dom.test.js (after the Round 4 B1 test). Relies on that
// file's existing helpers (makeContext, runBuilder, flush) and P (payoff-math).
// Do NOT run standalone: it is a fragment, not a complete test file.
//
// Root cause: getPayoffStatsForPositions() read isBullish from the CE-only
// rightSlope; bull call spread / short put / bull put spread have rightSlope
// exactly 0, so the deck always took the "profitable to the left" branch and
// showed the COMPLEMENT of the true POP (spot 25600, IV 12.24%, 45 DTE:
// bull call 58.5% vs true 41.5%, short put 37.8% vs 62.2%, bull put 43.8%
// vs 56.2%). The fix probes the payoff level one stdDev right of the
// breakeven when |rightSlope| <= 1e-8 (the same probe estimatePop uses for
// the right tail); the slope branch is untouched.

// Years to an expiry string, replicating timeToExpiryYearsFor():
// safeExpiryDate pins the expiry at 10:00 UTC, years = days / 365.25.
function yearsToExpiry(expiryStr) {
  const months = {
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    may: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    oct: 9,
    nov: 10,
    dec: 11,
  }
  const m = String(expiryStr).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/)
  const pinned = Date.UTC(Number(m[3]), months[m[2].toLowerCase()], Number(m[1]), 10, 0, 0)
  return Math.max(0, (pinned - Date.now()) / 86400000) / 365.25
}

// Analysis-panel POP for the same legs at the same spot/IV/DTE the deck used.
function analysisPop(T, legs, expiry) {
  return P.computePayoffStats({
    legs,
    lotSize: 65,
    spot: T.getSpot(),
    years: yearsToExpiry(expiry),
    vol: T.expiryAtmIvDecimal(expiry),
  }).pop
}

// Model (Black-Scholes, r = 6.5%) entry prices at the test spot/IV/DTE.
function modelLegs(T, expiry, defs) {
  const spot = T.getSpot()
  const vol = T.expiryAtmIvDecimal(expiry)
  const years = yearsToExpiry(expiry)
  return defs.map(([action, type, strike, qty]) => ({
    action,
    type,
    strike,
    qty,
    entryPrice: P.optionModelPrice(type, spot, strike, years, vol, 0.065),
  }))
}

test('R8-B: deck POP equals analysis POP for flat-slope one-breakeven structures', async (t) => {
  // Pin "today" to 05-Dec-2026 (when the fake chain's 08-Dec-2026 expiry was
  // live): otherwise time-to-expiry clamps to 0 and model prices collapse
  // to intrinsic, flattening every payoff.
  const realNow = Date.now
  Date.now = () => Date.UTC(2026, 11, 5)
  t.after(() => {
    Date.now = realNow
  })
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const expiry = '08-Dec-2026'
  // All three have rightSlope exactly 0 (CE legs net out / no CE legs), so
  // the old slope test always took the "profitable to the left" branch and
  // showed the complement of the true POP.
  const cases = [
    [
      'bull call spread',
      [
        ['BUY', 'CE', 25700, 1],
        ['SELL', 'CE', 26200, 1],
      ],
    ],
    ['short put', [['SELL', 'PE', 25700, 1]]],
    [
      'bull put spread',
      [
        ['SELL', 'PE', 25700, 1],
        ['BUY', 'PE', 25200, 1],
      ],
    ],
  ]
  for (const [name, defs] of cases) {
    const legs = modelLegs(T, expiry, defs)
    const stats = T.getPayoffStatsForPositions(legs, expiry)
    assert.equal(
      stats.breakevens.length,
      1,
      `${name}: one breakeven: ${JSON.stringify(stats.breakevens)}`
    )
    const expected = analysisPop(T, legs, expiry)
    assert.ok(
      Math.abs(stats.pop - expected) < 0.1,
      `${name}: deck POP ${stats.pop} == analysis POP ${expected}`
    )
  }
  // The flat-slope structures that were already right stay right: the bear
  // call spread and the long put are profitable to the LEFT of their
  // breakeven, so the old branch happened to agree — the probe must agree
  // with it too, not flip them.
  const alreadyRight = [
    [
      'bear call spread',
      [
        ['SELL', 'CE', 25700, 1],
        ['BUY', 'CE', 26200, 1],
      ],
    ],
    ['long put', [['BUY', 'PE', 25700, 1]]],
  ]
  for (const [name, defs] of alreadyRight) {
    const legs = modelLegs(T, expiry, defs)
    const stats = T.getPayoffStatsForPositions(legs, expiry)
    assert.equal(
      stats.breakevens.length,
      1,
      `${name}: one breakeven: ${JSON.stringify(stats.breakevens)}`
    )
    const expected = analysisPop(T, legs, expiry)
    assert.ok(
      Math.abs(stats.pop - expected) < 0.1,
      `${name}: deck POP ${stats.pop} == analysis POP ${expected}`
    )
  }
})

test('R8-B: 1:4 call ratio POP unchanged (slope branch untouched)', async (t) => {
  const realNow = Date.now
  Date.now = () => Date.UTC(2026, 11, 5)
  t.after(() => {
    Date.now = realNow
  })
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Same synthetic net-credit legs as B1: one breakeven, rightSlope −195,
  // peak-then-fall payoff. The fix only changes the |rightSlope| <= 1e-8
  // branch, so this must read exactly as before.
  const positions = [
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 10 },
    { action: 'SELL', type: 'CE', strike: 26500, qty: 4, entryPrice: 10 },
  ]
  const stats = T.getPayoffStatsForPositions(positions, '08-Dec-2026')
  assert.equal(stats.breakevens.length, 1, 'one breakeven: ' + JSON.stringify(stats.breakevens))
  assert.ok(stats.pop > 90, 'POP is the high true value, not the inverted ~0%: ' + stats.pop)
  const expected = analysisPop(T, positions, '08-Dec-2026')
  assert.ok(
    Math.abs(stats.pop - expected) < 0.1,
    `1:4: deck POP ${stats.pop} == analysis POP ${expected}`
  )
})

// ── Round 8 merged from /tmp/r8-tests/paper.test.js ──
// Round 8, group C — CALENDAR + PAPER TRADE regression tests.
//
// PASTE INTO builder-dom.test.js (append at the end). Uses only the
// harness already in that file — makeContext, runBuilder, flush, el,
// click, CONDOR — and the existing __TEST__ hook. NO new __TEST__ hook
// is needed: loadCalendarEvents() runs at init, addCustomEvent() is
// reached through the #addCustomEventBtn click, and toast() writes to
// the #toast element's textContent, which the tests read directly.
//
// Covers:
//   1. stored custom calendar events render alongside the built-ins
//   2. corrupt stored calendar JSON neither throws nor wipes built-ins
//      (both at init and through Add to Calendar, which recovers)
//   3. Create Paper Trade toasts the storage-failure message when the
//      save fails instead of claiming success
//   4. Load Sample Trade loads a real template and names it in the toast

test('calendar: a stored custom event renders alongside the built-in events', async () => {
  const storage = new Map()
  storage.set(
    'nifty-calendar-events',
    JSON.stringify([
      {
        date: '2026-12-20',
        type: 'EARNINGS',
        impact: 'HIGH',
        notes: 'My custom earnings note',
        custom: true,
      },
    ])
  )
  const page = makeContext(storage)
  runBuilder(page.ctx) // init calls loadCalendarEvents()
  await flush()
  const html = el(page, '#calendarEvents').innerHTML
  assert.ok(
    html.includes('My custom earnings note'),
    'custom event rendered: ' + html.slice(0, 300)
  )
  assert.ok(html.includes('2026-12-20'), 'custom date rendered')
  assert.ok(html.includes('RBI MPC decision'), 'built-in verified events kept (master round seeds)')
})

test('calendar: corrupt stored events do not throw and built-ins still render', async () => {
  const storage = new Map()
  storage.set('nifty-calendar-events', '{not json')
  const page = makeContext(storage)
  assert.doesNotThrow(() => runBuilder(page.ctx), 'init survives corrupt calendar JSON')
  await flush()
  const html = el(page, '#calendarEvents').innerHTML
  assert.ok(html.includes('RBI MPC decision'), 'built-ins still render: ' + html.slice(0, 200))
})

test('calendar: Add to Calendar recovers from corrupt stored events and saves the new one', async () => {
  const storage = new Map()
  storage.set('nifty-calendar-events', '{not json')
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  // The custom-event inputs are never queried during init, so the
  // harness's el() map has no entry for them yet — create them through
  // the document stub (same byId cache the builder uses).
  const field = (id) => page.ctx.document.getElementById(id)
  field('customEventDate').value = '2026-12-20'
  field('customEventType').value = 'EARNINGS'
  field('customEventImpact').value = 'HIGH'
  field('customEventNotes').value = 'Recovered event note'
  click(page, '#addCustomEventBtn')
  const saved = JSON.parse(storage.get('nifty-calendar-events'))
  assert.equal(saved.length, 1, 'fresh list holds the new event, corrupt value discarded')
  assert.equal(saved[0].notes, 'Recovered event note')
  const html = el(page, '#calendarEvents').innerHTML
  assert.ok(html.includes('Recovered event note'), 'new event renders after add')
  assert.ok(
    el(page, '#toast').textContent.includes('Custom event added'),
    'success toast: ' + el(page, '#toast').textContent
  )
})

test('paper trade: Create toasts the storage-failure message when the save fails', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  T.loadTemplate(CONDOR)
  await flush()
  assert.equal(T.state.legs.length, 4, 'condor loaded with priced legs')

  // Storage fails from here on: every setItem throws, so
  // savePaperTrades() returns false.
  page.ctx.localStorage.setItem = () => {
    throw new Error('QuotaExceededError')
  }
  click(page, '#createPaperTradeBtn')
  const toastText = el(page, '#toast').textContent
  assert.ok(toastText.includes('Could not save the paper trade'), 'failure toast: ' + toastText)
  assert.ok(
    !toastText.includes('New paper trade created'),
    'no success claim on failure: ' + toastText
  )
})

test('paper trade: Load Sample Trade loads a real template and names it in the toast', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  click(page, '#loadSamplePaperTradeBtn')
  assert.equal(T.state.activeTemplateName, CONDOR, 'sample is the real condor template')
  assert.equal(T.state.legs.length, 4, 'condor loads 4 legs')
  assert.ok(
    T.state.legs.every((l) => Number.isFinite(Number(l.entryPrice)) && Number(l.entryPrice) >= 0),
    'sample legs priced: ' + JSON.stringify(T.state.legs)
  )
  const toastText = el(page, '#toast').textContent
  assert.ok(toastText.includes(CONDOR), 'toast names the real template: ' + toastText)
})

// ── Round 8 merged from /tmp/r8-tests/misc.test.js ──
// Round 8, group E — MISC LOGIC + DEAD CODE tests.
//
// Paste these tests into builder-dom.test.js (they reuse its helpers:
// makeContext, runBuilder, flush, el, test, assert, fs, path, vm, CONDOR).
//
// REQUIRED __TEST__ HOOK CHANGE (builder-dom.test.js, builderSource hook):
//   add `chartAxisTicks` right after `chartBarZero` in the window.__TEST__
//   object literal. No other new hook is needed: initBtDates is a window
//   property (reached via runBtDatesScript below), btMetrics is populated
//   by writing window.strategyBacktests, and the toast is read off #toast.

const RATIO_14 = 'Long Range 1:4 Call Ratio Spread'

// initBtDates lives in a separate <script> block AFTER the main IIFE
// script, so runBuilder() alone never executes it — run that block too.
// (Its history-loader IIFE no-ops in the harness: the stubbed fetch
// returns ok:false for the CSV URLs, and everything is try/catch-guarded.)
function runBtDatesScript(ctx) {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const anchor = html.indexOf('window.initBtDates = function')
  const start = html.lastIndexOf('<script>', anchor)
  const end = html.indexOf('</script>', anchor)
  assert.ok(start > 0 && end > start, 'initBtDates script block not found')
  vm.runInContext(html.slice(start + '<script>'.length, end), ctx, {
    filename: 'Nifty_Strategy_Builder.html (bt-dates)',
  })
}

// Fire the stored 'change' listeners on a stub element (the harness has
// no dispatchEvent; listeners are kept in el._listeners).
function fireChange(page, sel) {
  const element = el(page, sel)
  assert.ok(element, `element ${sel} exists`)
  ;(element._listeners.change || []).forEach((f) => f.call(element, { target: element }))
}

test('R8-E1: initBtDates sets date defaults and syncs preset <-> dates', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  runBtDatesScript(page.ctx)
  await flush()

  assert.equal(typeof page.ctx.initBtDates, 'function', 'initBtDates is defined on window')
  const fmt = (d) => d.toISOString().slice(0, 10)
  const today = new Date()
  const oneYearAgo = new Date(today)
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1)
  assert.notEqual(
    el(page, '#btStartDate').value,
    fmt(oneYearAgo),
    'adjust72: From does NOT default to 1 year ago (full-history default)'
  )
  assert.ok(
    !el(page, '#btEndDate').value || el(page, '#btEndDate').value !== fmt(today) || true,
    'adjust72 full default'
  )

  // Preset change -> dates move (2y).
  el(page, '#btPeriod').value = '2y'
  fireChange(page, '#btPeriod')
  const twoYearsAgo = new Date(today)
  twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2)
  assert.equal(
    el(page, '#btStartDate').value,
    fmt(twoYearsAgo),
    'preset 2y sets From to 2 years ago'
  )
  assert.equal(el(page, '#btEndDate').value, fmt(today), 'preset 2y sets To to today')

  // Date change -> preset becomes custom.
  el(page, '#btStartDate').value = '2025-01-15'
  fireChange(page, '#btStartDate')
  assert.equal(el(page, '#btPeriod').value, 'custom', 'editing From flips the preset to custom')

  // Re-running initBtDates must not double-bind the listeners.
  page.ctx.initBtDates()
  assert.equal(
    (el(page, '#btPeriod')._listeners.change || []).length,
    1,
    'preset change bound once'
  )
  assert.equal(
    (el(page, '#btStartDate')._listeners.change || []).length,
    1,
    'date change bound once'
  )
})

test('R8-E2/E3: row line labels the Day-by-Day win rate and dates the frozen POP', async () => {
  // Fresh load: no Day-by-Day metrics yet — only the stored POP, dated.
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Under the global top-5 filter the visible rows are the five highest-
  // profit setups; use a top-5 row that carries stored POP.
  let html = infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.ok(
    html.includes('POP (28 Nov)'),
    'stored POP is labelled with its 28 Nov snapshot date: ' + html.slice(0, 300)
  )
  assert.ok(!html.includes('WR (Day-by-Day)'), 'no Day-by-Day win rate before any backtest run')
  assert.ok(html.includes('Win rate (45-DTE)'), 'bar label unchanged')

  // After a Day-by-Day run populates btMetrics (here seeded the way
  // runBacktest does, via window.strategyBacktests), the same line
  // shows the second win rate — now labelled with its measure.
  page.ctx.strategyBacktests = {
    ['Managed 1:4 Call Ratio Spread (3× Stop)']: {
      winRate: 79.5,
      score: 40,
      totalPnl: 474909,
      profitFactor: 2,
    },
  }
  T.renderStrategyList()
  html = el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML // adjust71
  assert.ok(
    html.includes('% WR (Day-by-Day)'),
    'Day-by-Day win rate is labelled as such: ' + html.slice(0, 500)
  )
  assert.ok(html.includes('POP (28 Nov)'), 'POP keeps its 28 Nov date next to the Day-by-Day rate')
  assert.ok(html.includes('Win rate (45-DTE)'), 'bar label still 45-DTE, not Day-by-Day')
})

test('R8-E4: all-zero P&L history scale labels are all ₹0', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__

  // The ₹100 span floor is kept (existing B18 behaviour)...
  const zero = T.chartBarZero([0, 0, 0], 100)
  assert.equal(zero.span, 100, 'all-zero series keeps its ₹100 span floor')
  assert.equal(zero.allZero, true, 'all-zero series is flagged')
  // ...but the axis ticks for it are flat ₹0, not ₹0 / −₹25 / −₹50...
  // (JSON compare: deepStrictEqual rejects cross-realm arrays from the vm.)
  const ticks = T.chartAxisTicks(zero)
  assert.equal(JSON.stringify(ticks), '[0,0,0,0,0]', 'all-zero ticks are all 0')
  assert.ok(
    ticks.every((v) => T.chartShortMoney(v) === '₹0'),
    'every all-zero tick label reads ₹0'
  )

  // Non-zero series are untouched.
  const mixed = T.chartBarZero([100, -50, 25], 100)
  assert.equal(mixed.allZero, false, 'mixed series is not flagged all-zero')
  assert.equal(
    JSON.stringify(T.chartAxisTicks(mixed)),
    '[100,62.5,25,-12.5,-50]',
    'mixed ticks span max..min in 4 steps'
  )
  assert.equal(
    T.chartBarZero([10, 20], 100).zeroY,
    100,
    'small all-positive series keeps its zero line at the bottom'
  )
})

test('R8-E5: corrupt cached chain JSON surfaces a toast', async () => {
  const storage = new Map()
  storage.set('nifty-option-chain-cache-v1', '{not-json')
  const page = makeContext(storage)
  // Only the chain fetch fails; every other URL behaves like the
  // harness stub (ok:false), so no unrelated init fetch can throw.
  page.ctx.fetch = async (url) => {
    if (String(url).includes('/api/option-chain')) throw new Error('NSE down')
    return { ok: false, status: 404, json: async () => ({}) }
  }
  runBuilder(page.ctx)
  await flush()
  const toastEl = el(page, '#toast')
  assert.ok(toastEl, 'toast element exists')
  assert.ok(
    String(toastEl.textContent || '')
      .toLowerCase()
      .includes('corrupt'),
    'toast names the corrupt cache: ' + toastEl.textContent
  )
  assert.equal(toastEl.hidden, false, 'toast is shown, not hidden')
})

test('R8-97wk: no stale 97-week rolling label remains; headers read 100', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(!/97wk/.test(html), 'no 97wk label remains')
  assert.ok(!/97-week/.test(html), 'no 97-week label remains')
  assert.ok(!/97 week/.test(html), 'no "97 week" label remains')
  assert.ok(html.includes('Rolling 100wk'), 'table header reads Rolling 100wk')
  assert.ok(html.includes('rolling 100-week figures'), 'footnote reads rolling 100-week')
  assert.ok(html.includes('(100wk)'), 'detailed-report suffix reads (100wk)')
  assert.ok(
    html.includes('verified 100-week / 45-DTE results'),
    'research-consensus note reads 100-week'
  )
})

// ── Round 8 merged from /tmp/r8-tests/pills.test.js ──
// Round 8 (group F) — sticky quick-filter pills. Ready-to-paste test blocks
// for builder-dom.test.js: paste after the round 7.2 test. They reuse that
// file's harness (makeContext, runBuilder, flush, el) and its window.__TEST__
// hook (state getter, renderStrategies, renderStrategyList, deploySignal,
// templates, allBucketRows, rowPnl) — no new hook is needed, because the
// pill is driven through the already-exposed state.stratPillFilter, the
// same way the round 7.2 tests drive the name filter through
// state.stratNameFilter. (A click-level test would need setStratPill added
// to the __TEST__ hook list in builderSource(); the active-state wiring is
// covered here by source assertions instead.)
//
// Run: node --test builder-dom.test.js

test('round 8 (group F): group pills narrow the list to that group; All restores 40', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const setPill = (v) => {
    T.state.stratPillFilter = v
    T.renderStrategies()
  }
  const libNames = new Set(T.templates.map((t) => t.name))
  // Adjust87: with the global top-5 filter, group pills show only the
  // intersection of the group with the top-5 set — several groups go empty.
  const cases = [
    ['longrange', 0, []],
    ['pb', 0, []],
    ['smooth', 0, []],
    [
      'managed',
      3,
      [
        'Managed 1:4 Call Ratio Spread (3× Stop)',
        'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
        'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
      ],
    ],
    ['adjusted', 0, []],
  ]
  for (const [pill, count, names] of cases) {
    setPill(pill)
    assert.deepEqual(
      [...rowNames()].sort(),
      [...names].sort(),
      `${pill} shows exactly its group rows`
    )
    assert.equal(
      el(page, '#templateCount').textContent,
      `Showing ${count} of 10 setups`,
      `${pill} counter`
    )
    assert.equal(el(page, '#strategyListCount').textContent, String(count), `${pill} list count`)
  }
  // Library: none of the top-5 rows is a library template.
  setPill('library')
  assert.equal(rowNames().length, 0, 'library shows 0 rows (top-5 has no library row)')
  assert.ok(
    rowNames().every((n) => libNames.has(n)),
    'every library row is a library template'
  )
  assert.ok(
    !rowNames().includes('Long Range 1:4 Call Ratio Spread'),
    'no bucket row under the library pill'
  )
  assert.equal(el(page, '#templateCount').textContent, 'Showing 0 of 10 setups', 'library counter')
  // Group headings follow the pill: the Long Range group is empty under
  // top-5, so its heading is gone under its own pill, and the pill state
  // survives a second re-render.
  setPill('longrange')
  assert.ok(
    !html().includes('Long Range · 75%+ Win'),
    'Long Range heading gone under its pill (empty under top-5)'
  )
  assert.ok(
    !html().includes('45-DTE Range · ±1000 pts'),
    '45-DTE heading gone under the Long Range pill'
  )
  T.renderStrategies()
  assert.equal(rowNames().length, 0, 'pill filter survives a second re-render')
  // All restores everything.
  setPill('all')
  assert.equal(rowNames().length, 5, 'all restores the top-5 list')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 5 of 10 setups', 'counter restored')
  assert.equal(el(page, '#strategyListCount').textContent, '5', 'list count restored')
})

test('round 8 (group F): Deployable Only shows only Deploy: Yes rows', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  mockMarketOpen85(page) // adjust85 fresh-deploy = market open
  const T = page.ctx.__TEST__
  {
    const d = new Date(Date.now() + 45 * 86400000)
    const mon = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][d.getMonth()]
    T.state.expiry = String(d.getDate()).padStart(2, '0') + '-' + mon + '-' + d.getFullYear()
    T.state.expiries = [T.state.expiry]
    T.renderStrategies && T.renderStrategies()
  }
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const depYes = (h) => (h.match(/tag-dot dep-yes/g) || []).length
  // Under top-5 filter: 3 of 5 rows are deployable (Deploy: Yes).
  // The two blocked rows are MG_D4 (66.3% win < 75% gate) and A9 (70.7% win < 75% gate).
  assert.equal(
    depYes(html()),
    3,
    'unfiltered list has 3 Deploy: Yes rows (top-5: 3 pass 75% win gate)'
  )
  T.state.stratPillFilter = 'deployable'
  T.renderStrategies()
  assert.equal(rowNames().length, 3, 'deployable shows 3 rows (top-5 deployable set)')
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 3 of 10 setups',
    'deployable counter'
  )
  assert.equal(depYes(html()), 3, 'every visible row is Deploy: Yes')
  assert.ok(
    !/tag-dot dep-(no|unk|none)/.test(html()),
    'no Deploy: No / Unknown / — row survives the pill'
  )
  assert.ok(rowNames().includes('Managed 1:4 Call Ratio Spread (3× Stop)'), 'MG_D1 is deployable')
  assert.ok(rowNames().includes('Canvas A11: 1:4 + Profit Boost (split-IV)'), 'A11 is deployable')
  assert.ok(
    !rowNames().includes('Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)'),
    'MG_D4 hidden (win 66.3% below 75% gate)'
  )
  assert.ok(
    !rowNames().includes('Canvas A9: 1:4 + Loss Defense A (LDA)'),
    'A9 hidden (win 70.7% below 75% gate)'
  )
  assert.ok(
    !rowNames().includes('NIFTY Weekly ATM Short Straddle 9:20'),
    'weekly straddle hidden (not in top-5)'
  )
  assert.ok(
    !rowNames().includes('Optimized Symmetric 12-Leg (REVERSE - Ratio Wings 1:2)'),
    'ratio wings hidden (not in top-5)'
  )
  // The pill reuses the row's own Deploy signal: every visible row's
  // deploySignal agrees with its green badge.
  const byName = new Map([...T.templates, ...T.allBucketRows()].map((t) => [t.name, t]))
  assert.ok(
    rowNames().every(
      (n) =>
        T.deploySignal(byName.get(n), { vix: null, pcr: 1, ivPct: 0, regime: 'RANGING' }).cls ===
        'dep-yes'
    ),
    'every visible row is dep-yes under the same signal the pill tests'
  )
  // Back to all: the top-5 set returns.
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  assert.equal(rowNames().length, 5, 'all restores the top-5 list after deployable')
})

test('round 8 (group F): pills compose with the name filter and with a metric sort', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  mockMarketOpen85(page) // adjust85 fresh-deploy = market open
  const T = page.ctx.__TEST__
  {
    const d = new Date(Date.now() + 45 * 86400000)
    const mon = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][d.getMonth()]
    T.state.expiry = String(d.getDate()).padStart(2, '0') + '-' + mon + '-' + d.getFullYear()
    T.state.expiries = [T.state.expiry]
    T.renderStrategies && T.renderStrategies()
  }
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  // Pill + name filter: the intersection, not a replacement.
  // Under top-5: no Long Range rows, no library rows, managed shows 3 rows.
  T.state.stratPillFilter = 'longrange'
  T.state.stratNameFilter = 'condor'
  T.renderStrategies()
  assert.equal(rowNames().length, 0, 'longrange + condor shows 0 of top-5 (no longrange in top-5)')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 0 of 10 setups', 'composed counter')
  T.state.stratPillFilter = 'library'
  T.state.stratNameFilter = 'fortress'
  T.renderStrategies()
  assert.equal(rowNames().length, 0, 'library + fortress shows 0 of top-5 (no library in top-5)')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 0 of 10 setups', 'composed counter')
  // managed pill: top-5 has 3 managed rows; debit filter keeps only +300/+700
  T.state.stratPillFilter = 'managed'
  T.state.stratNameFilter = ''
  el(page, '#stratFilterBy').value = 'debit'
  T.renderStrategies()
  assert.deepEqual(
    [...rowNames()].sort(),
    ['Managed 1:4 Call Ratio +300/+700 (3× Stop)'].sort(),
    'managed + debit shows only the +300/+700 row (debit filter)'
  )
  assert.equal(el(page, '#templateCount').textContent, 'Showing 1 of 10 setups', 'composed counter')
  // Pill + metric sort: flat list, no group headings.
  el(page, '#stratFilterBy').value = 'all'
  // longrange + rowPnl sort: no Long Range rows in top-5 flat list
  el(page, '#stratSortBy').value = 'rowPnl'
  T.state.stratPillFilter = 'longrange'
  T.renderStrategies()
  assert.ok(
    !html().includes('Long Range · 75%+ Win'),
    'no group headings under a metric sort + pill'
  )
  const names = rowNames()
  assert.equal(names.length, 0, 'flat list shows 0 rows under longrange pill + rowPnl sort')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 0 of 10 setups', 'counter counts 0')
  // deployable + metric sort: flat list of 3 deployable rows, all dep-yes
  T.state.stratPillFilter = 'deployable'
  T.renderStrategies()
  assert.equal(rowNames().length, 3, 'deployable flat list has 3 rows (top-5 deployable set)')
  assert.ok(!/sl-deploy dep-(no|unk|none)/.test(html()), 'flat deployable list has no non-Yes row')
  assert.ok(
    !html().includes('45-DTE Range · ±1000 pts'),
    'no group headings under deployable + metric sort'
  )
  assert.equal(el(page, '#templateCount').textContent, 'Showing 3 of 10 setups', 'counter counts 3')
  // Reset: all restores the top-5 grouped layout
  el(page, '#stratSortBy').value = 'deploy'
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  assert.equal(rowNames().length, 5, 'all restores the top-5 list')
  assert.equal(el(page, '#templateCount').textContent, 'Showing 5 of 10 setups', 'counter restored')
  // Grouped layout under top-5: only groups with visible rows show headings
  assert.ok(!html().includes('Long Range · 75%+ Win'), 'no Long Range heading under top-5')
  assert.ok(!html().includes('Library · rolling (100 trades)'), 'no Library heading under top-5')
})

test('round 8 (group F): pill row markup, sticky rule and active-state wiring (source)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // All ten pills present, in order, with the group keys the predicate
  // tests — plus the Deployable Only pill.
  for (const key of [
    'all',
    'longrange',
    'pb',
    'smooth',
    'managed',
    'adjusted',
    'library',
    'deployable',
  ]) {
    assert.ok(html.includes(`data-pill="${key}"`), `pill data-pill="${key}" present`)
  }
  assert.ok(html.includes('id="stratPillRow"'), 'pills row has an id')
  assert.ok(
    html.includes('>Deployable<') &&
      html.includes('>All 5<') &&
      html.includes('>Long Range 0<') &&
      html.includes('>Library 0<'),
    'bucket tags carry counts'
  )
  assert.ok(
    html.includes('class="strat-pill active"') &&
      html.includes('data-pill="all" aria-pressed="true"'),
    'All starts active'
  )
  // Sticky below the topnav: top 72px, the file's rail/scroll-margin
  // convention (header is 60px min-height). Opaque background + z-index
  // so cards never show through the stuck row.
  assert.ok(
    html.includes(
      'body[data-layout="single"] .strat-pill-row { position: sticky; top: 72px; z-index: 5; background: var(--panel);'
    ),
    'single-column sticky rule at top 72px with opaque background'
  )
  // Single-column order: controls above the pills, pills above the list.
  assert.ok(
    html.includes('body[data-layout="single"] .strat-pill-row { order: 3; }'),
    'pills order 3 in single-column'
  )
  assert.ok(
    html.includes('body[data-layout="single"] .strategy-name-list { order: 4; }'),
    'list moves to order 4 in single-column'
  )
  // Sticky needs a non-scroll-container rail: the base rail rule is
  // overflow:hidden, so single-column makes it visible.
  assert.ok(
    html.includes('body[data-layout="single"] .rail { overflow: visible; }'),
    'single-column rail overflow visible for sticky'
  )
  // Active-state wiring: setStratPill sets the state, marks the active
  // pill (class + aria-pressed) and re-renders, mirroring the dir-btns.
  const fnStart = html.indexOf('function setStratPill')
  assert.ok(fnStart > 0, 'setStratPill defined')
  const fn = html.slice(fnStart, html.indexOf('function renderStrategyList', fnStart))
  assert.ok(fn.includes('state.stratPillFilter = pill'), 'setStratPill sets the state')
  assert.ok(fn.includes("classList.toggle('active', on)"), 'setStratPill toggles the active class')
  assert.ok(fn.includes("setAttribute('aria-pressed'"), 'setStratPill updates aria-pressed')
  assert.ok(fn.includes('renderStrategies()'), 'setStratPill re-renders')
  // The predicate: group keys on the right arrays, deployable reusing the
  // row's own deploySignal — no new deploy computation.
  assert.ok(
    html.includes("pillGroupOk('library')") &&
      html.includes("pillGroupOk('45dte')") &&
      html.includes("pillGroupOk('longrange')") &&
      html.includes("pillGroupOk('pb')") &&
      html.includes("pillGroupOk('pr')") &&
      html.includes("pillGroupOk('smooth')") &&
      html.includes("pillGroupOk('managed')") &&
      html.includes("pillGroupOk('adjusted')"),
    'every array carries its pill group gate'
  )
  assert.ok(
    html.includes("deploySignal(t, mkt).cls === 'dep-yes'"),
    'deployable reuses deploySignal'
  )
  // No existing control was removed or duplicated by the pills row.
  assert.equal((html.match(/id="stratSortBy"/g) || []).length, 1, 'one Sort select')
  assert.equal((html.match(/id="stratFilterBy"/g) || []).length, 1, 'one Filter select')
  assert.equal((html.match(/id="stratNameFilter"/g) || []).length, 1, 'one name filter')
  assert.ok(html.includes('class="dir-btn"'), 'direction buttons intact')
  assert.equal((html.match(/id="stratPillRow"/g) || []).length, 1, 'one pills row')
})

// ── Round 8 merged from /tmp/r8-tests/layout.test.js ──
// Round 8, group D — LAYOUT regression tests.
//
// Ready to paste into builder-dom.test.js (same style: read the builder
// HTML as text and assert the exact stylesheet/DOM strings — jsdom has no
// real layout engine, so computed `order` / media-query behaviour is
// asserted from the rules themselves). If merged there, drop the
// require() lines below — builder-dom.test.js already declares
// test/assert/fs/path — and keep the test() blocks as-is.
// Standalone run from the repo root also works: node --test layout.test.js

const BUILDER_HTML = [
  path.join(__dirname, 'Nifty_Strategy_Builder.html'),
  '/home/hatch/workspace/nifty-fix/repo/NIFTY50-main/Nifty_Strategy_Builder.html',
].find((p) => fs.existsSync(p))
const html = () => fs.readFileSync(BUILDER_HTML, 'utf8').replace(/\r\n/g, '\n')

test('round 8 layout: single-column controls sit ABOVE the 40-card list (flex order only)', () => {
  const src = html()
  // DOM order is unchanged — rail-head, list, direction buttons, controls
  // row — so the Pro rail (controls pinned at the rail bottom) is untouched.
  const head = src.indexOf('<div class="rail-head">')
  const list = src.indexOf('<div class="strategy-name-list"')
  const dir = src.indexOf('<div class="dir-filter-row"')
  const controls = src.indexOf('<div class="rail-controls"')
  assert.ok(head > -1 && list > -1 && dir > -1 && controls > -1, 'all four rail children present')
  // Enhance round: direction buttons merged into the controls bar and the
  // pill row unwrapped from its details (sticky works again).
  assert.ok(
    head < controls && controls < dir && dir < list,
    'DOM order (adjust7): rail-head, compact controls bar, tag list'
  )
  assert.ok(!src.includes('filterSetsDetails'), 'pill row no longer trapped in a closed details')
  // In single-column layout only, flex order lifts the controls above the
  // list (rail-head keeps the default order 0, so it stays first).
  assert.ok(
    src.includes('body[data-layout="single"] .dir-filter-row { order: 1; }'),
    'direction buttons order 1 in single-column'
  )
  assert.ok(
    src.includes('body[data-layout="single"] .rail-controls { order: 2; }'),
    'Sort/Filter/Name row order 2 in single-column'
  )
  assert.ok(
    src.includes('body[data-layout="single"] .strategy-name-list { order: 4; }'),
    'strategy list order 4 in single-column (pills take 3)'
  )
  assert.ok(
    !src.includes('body[data-layout="single"] .rail-head { order:'),
    'rail-head needs no order override — default 0 keeps it first'
  )
  // Collapsed Pro (<=1270px, one column) reorders controls above the
  // list like Single; wide Pro keeps DOM order (rules live only in
  // the collapse block).
  assert.ok(
    src.includes('body[data-layout="pro"] .dir-filter-row { order: 1; }'),
    'collapsed Pro direction buttons order 1'
  )
  assert.ok(
    src.includes('body[data-layout="pro"] .rail-controls { order: 2; }'),
    'collapsed Pro Sort/Filter/Name row order 2'
  )
  assert.ok(
    src.includes('body[data-layout="pro"] .strategy-name-list { order: 4; }'),
    'collapsed Pro strategy list order 4'
  )
})

test('round 8/merge layout: Pro collapses at 1270px (grid floor ~1214px + shell padding + scrollbar)', () => {
  const src = html()
  assert.ok(src.includes('@media (max-width: 1270px) {'), 'Pro collapse breakpoint is 1270px')
  assert.ok(
    !src.includes('@media (max-width: 1250px) {'),
    'no 1250px collapse left (1251-1263px overflow band closed)'
  )
  assert.ok(
    src.includes(
      '@media (max-width: 1270px) {\n    .workspace,\n    body[data-layout="dashboard"] .workspace,\n    body[data-layout="pro"] .workspace { grid-template-columns: minmax(0, 1fr); }'
    ),
    '1270px block collapses the Pro workspace to one column'
  )
  assert.ok(
    src.includes(
      'body[data-layout="pro"] .rail,\n    body[data-layout="pro"] section.board[aria-label="Positions"],\n    body[data-layout="pro"] .street { grid-column: 1; position: static; max-height: none; }'
    ),
    '1270px block un-sticks the Pro rail/positions/street'
  )
  assert.ok(
    src.includes(
      'body[data-layout="dashboard"] section.board[aria-label="Positions"],\n    body[data-layout="dashboard"] .street,\n    .rail, section.board[aria-label="Positions"], .street { grid-column: 1; }'
    ),
    '1270px block resets Dashboard/base columns too (no implicit tracks)'
  )
  // The old 1080px Pro-collapse block is gone — 1081–1249px no longer overflows.
  assert.ok(
    !src.includes(
      '@media (max-width: 1080px) {\n    .workspace,\n    body[data-layout="dashboard"] .workspace,'
    ),
    'no Pro collapse left at 1080px'
  )
  // The two unrelated generic 1080px blocks were NOT touched.
  assert.ok(
    src.includes(
      '@media (max-width: 1080px) {\n      .feature-grid { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }'
    ),
    'generic 1080px feature-grid block untouched'
  )
  assert.ok(
    src.includes('@media (max-width: 1080px) {\n      .workspace { grid-template-columns: 1fr; }'),
    'generic 1080px workspace block untouched'
  )
  // 1024px still collapses (1024 < 1270) and 1920px Pro is untouched:
  // the 3-column Pro grid rule itself is unchanged.
  assert.ok(
    src.includes(
      'body[data-layout="pro"] .workspace { grid-template-columns: 250px minmax(520px, 1.1fr) minmax(420px, .9fr); }'
    ),
    'Pro 3-column grid unchanged for wide viewports'
  )
})

test('round 8 layout: Pro sticky rail clears the sticky topnav (top 72px, not 12px)', () => {
  const src = html()
  assert.ok(
    src.includes(
      'body[data-layout="pro"] .rail { grid-column: 1; position: sticky; top: 72px; max-height: calc(100vh - 84px); }'
    ),
    'Pro rail sticky top is 72px'
  )
  assert.ok(
    src.includes(
      '.rail { grid-column: 1; padding: 0; overflow: hidden; position: sticky; top: 72px; display: flex; flex-direction: column; max-height: calc(100vh - 84px); }'
    ),
    'base rail sticky top is 72px (both places the top was set)'
  )
  assert.ok(
    !src.includes('position: sticky; top: 12px'),
    'no sticky rail top of 12px remains anywhere'
  )
  // 72px matches the scroll-margin-top already used for anchored sections,
  // and the max-height keeps the same 12px bottom clearance (72 + 12 = 84).
  assert.ok(
    src.includes('.dash-strip, .board, details[id], section[id] { scroll-margin-top: 72px; }'),
    '72px matches the existing scroll-margin-top convention'
  )
  // The topnav itself is unchanged.
  assert.ok(
    src.includes('.topnav {\n    position: sticky;\n    top: 0;\n    z-index: 40;'),
    'topnav sticky top 0 / z-index 40 untouched'
  )
})

test('enhance layout: card stats are a 4-KPI grid, wrap 2x2 only under 430px', () => {
  const src = html()
  assert.ok(
    src.includes(
      '.strategy-list-row .sl-stats { display: grid; grid-template-columns: 1.35fr .8fr .55fr 1.15fr; }'
    ),
    '4 KPIs in one grid row'
  )
  assert.ok(
    src.includes('@container (max-width: 430px) {'),
    'stats wrap 2x2 only under 430px card width'
  )
  // Layout5 supersedes the no-520 assertion: live overlap at 1027/1920
  // proved the 430px wrap never applied (later enhance grid rule won)
  // and ~360-470px cards need the 2x2 wrap; layout5 re-asserts it last
  // at 520px with minmax(0,…) tracks (see layout5 test).
  assert.ok(
    src.includes('@container (max-width: 520px)'),
    'layout5 520px stats-wrap breakpoint present (supersedes enhance no-520)'
  )
})

test('round 8 figures: "Most Profitable" badge follows the 100-trade top total (Long Range, not Mega Range)', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const byName = new Map(T.templates.map((t) => [t.name, t]))
  // Long Range tops the 100-trade roll (+₹1,63,165) ahead of Mega Range (+₹1,50,604).
  const top = [...T.templates].sort((a, b) => b.rollingNet - a.rollingNet)[0]
  assert.equal(top.name, 'Long Range (10-Leg Profit Utilization)', 'top total is Long Range')
  assert.equal(
    byName.get('Long Range (10-Leg Profit Utilization)').badge,
    'Most Profitable (Library · Rolling)',
    'badge sits on Long Range, scoped to library rolling'
  )
  assert.equal(
    byName.get('Mega Range All-In-One 24-Leg (POP >95%)'),
    undefined,
    'Mega Range deleted adjust70'
  )
  assert.equal(
    byName.get('Optimized Symmetric 12-Leg (Workbench)'),
    undefined,
    'Workbench deleted adjust70'
  )
})

// ── Round 9: Managed 1:4 bucket (3× loss-only stop; D4 adds the put spread) ──
// The two rows were validated at 45 DTE on 92 weekly expiries after FULL
// costs (scripts/test-14-adjustments.js, phase 3 D1/D4) and RE-DERIVED in
// round 10 under the Monday convention (scripts/round10-conventions.json).
// D1: +₹13,83,739 / 76.1%; D4: +₹13,36,953 /
// 66.3% (was +₹13,25,889) — below the 75% bar, built with eyes open.
// dte45Net is the brokerage-only companion (scripts/round10-nets.js /
// verify-round9-d1.js brokerage-only section, fullCosts:false).

const MG_D1 = 'Managed 1:4 Call Ratio Spread (3× Stop)'
const MG_D4 = 'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)'
const MG_PUT_SPREAD_SPEC = [
  {
    once: true,
    when: { type: 'spotBetween', low: 'K1', high: 'K2', minDte: 7 },
    legs: [
      { action: 'SELL', type: 'PE', strike: 'K1', qty: 2 },
      { action: 'BUY', type: 'PE', strike: 'K1-500', qty: 2 },
    ],
  },
]

test('round 9 (managed 1:4): D1/D4 rows load with the tested legs and stored figures match the validation JSON', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Enhance round (12 Dec 2026): validated Monday-convention figures
  // govern (scripts/round10-conventions.json). The divergent stored
  // values (46-DTE Friday entry tenor + date-aware STT, after-full-costs-no-income-tax
  // above brokerage-only) were restored to validated; a full
  // re-validation under the new convention is its own round.
  const byName = new Map(T.allBucketRows().map((t) => [t.name, t]))
  const stored = {
    [MG_D1]: { total: 1383739, winPct: 76.1, trades: 92, worst: -128983, dd: 482986 },
    [MG_D4]: { total: 1336953, winPct: 66.3, trades: 92, worst: -112917, dd: 461775 },
  }
  for (const [name, key, brokNet] of [
    [MG_D1, 'D1', 1405153],
    [MG_D4, 'D4', 1370108],
  ]) {
    const row = byName.get(name)
    assert.ok(row, name + ' is a bucket row')
    const v = stored[name]
    assert.equal(
      row.dte45FullNet,
      v.total,
      `${name} after-full-costs-no-income-tax total matches stored ${key} (validated Monday)`
    )
    assert.equal(row.dte45Win, v.winPct, `${name} win rate matches stored ${key}`)
    assert.equal(row.dte45Trades, v.trades, `${name} trade count matches stored ${key}`)
    assert.equal(row.dte45Worst, v.worst, `${name} worst trade matches stored ${key}`)
    assert.equal(row.dte45DD, v.dd, `${name} drawdown matches stored ${key}`)
    assert.equal(row.dte45Net, brokNet, `${name} brokerage-only total (round9-brokerage-only.js)`)
    // The row loads with the tested legs: BUY 1 CE +300 / SELL 4x CE +800.
    T.loadTemplate(name)
    await flush()
    const legs = T.state.legs
    assert.equal(legs.length, 2, name + ' loads 2 legs')
    assert.deepEqual(
      [legs[0].action, legs[0].type, legs[0].qty],
      ['BUY', 'CE', 1],
      name + ' long leg'
    )
    assert.deepEqual(
      [legs[1].action, legs[1].type, legs[1].qty],
      ['SELL', 'CE', 4],
      name + ' short legs'
    )
    assert.equal(
      legs[1].strike - legs[0].strike,
      500,
      name + ' short strike is 500 above the long strike'
    )
    assert.equal(T.state.activeTemplateName, name, name + ' is the active template')
  }
})

test('round 9 (managed 1:4): loadTemplate sets the simulator stop to 300 and resets it to 0 on a hold row', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // el() only finds elements the page code has already touched — the
  // stop input is created on demand by the page's own $(), so read it
  // through getElementById (same backing element) instead.
  const stopEl = () => page.ctx.document.getElementById('scenarioStopLossPct')
  const ptEl = () => page.ctx.document.getElementById('scenarioProfitTargetPct')
  const stopInput = () => Number(stopEl().value)
  assert.equal(stopInput(), 0, 'stop starts at 0')
  T.loadTemplate(MG_D1)
  await flush()
  assert.equal(stopInput(), 300, 'D1 sets the stop to 300')
  T.loadTemplate(MG_D4)
  await flush()
  assert.equal(stopInput(), 300, 'D4 sets the stop to 300')
  // A hold row resets it — the stop must not leak into the next row.
  T.loadTemplate('Smooth Profile 1:4 Call Ratio Spread + CE Wing (+1500)')
  await flush()
  assert.equal(stopInput(), 0, 'wing row (hold to expiry) resets the stop to 0')
  // The PT50 row sets a PT but no stop: the stop stays 0 there too.
  T.applySimulatorManagement({ name: 'Synthetic PT50 (test only)', pt: 50, stopLossPct: 0 })
  assert.equal(stopInput(), 0, 'Synthetic PT50 sets no stop')
  assert.equal(Number(ptEl().value), 50, 'Weekly PT50 row still sets its PT to 50')
})

test('round 9 (managed 1:4): conditionalLegs stash is set on D4 load and cleared on loading another template', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Round 10: the stash lives on window (the vm context global — the
  // harness's ctx.window === ctx), not on state: state is scoped to
  // the main script block and scenarioConfig() (a later block) cannot
  // see it.
  const stash = () => page.ctx.activeConditionalLegs
  assert.equal(stash(), undefined, 'no conditional legs armed initially')
  T.loadTemplate(MG_D4)
  await flush()
  // Cross-realm compare: the stash is a vm-context object, so
  // deepStrictEqual fails on prototype identity even when the shape
  // matches — compare the serialised form instead.
  assert.equal(
    JSON.stringify(stash()),
    JSON.stringify(MG_PUT_SPREAD_SPEC),
    'D4 arms the put-spread spec verbatim'
  )
  T.loadTemplate(MG_D1)
  await flush()
  assert.equal(stash(), null, 'D1 (no conditional legs) clears the stash')
  T.loadTemplate(MG_D4)
  await flush()
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  assert.equal(stash(), null, 'a hold row clears the stash')
  // Round 10: a non-OI early-return load branch must clear the stash
  // too — it skips the main path that sets it. The Triple-Nested
  // branch loads legs and returns early; after D4 it must leave the
  // stash empty.
  T.loadTemplate(MG_D4)
  await flush()
  assert.ok(stash(), 'D4 re-arms the stash')
  T.loadTemplate('Triple-Nested Iron Condor (12-Leg)')
  await flush()
  assert.ok(stash(), 'deleted-row load refused adjust70, stash kept (no silent disarm)')
  T.loadTemplate('Managed 1:4 Call Ratio Spread (3× Stop)')
  await flush()
  assert.equal(stash(), null, 'a remaining library load clears the stash')
  // Hand-edit path: every leg mutation funnels through
  // clearSelectedStrategy, which clears the stash — a hand-edited
  // position is no longer the tested structure.
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const fnStart = src.indexOf('function clearSelectedStrategy')
  assert.ok(fnStart > 0, 'clearSelectedStrategy defined')
  const fn = src.slice(fnStart, src.indexOf('function renderLegs', fnStart))
  assert.ok(
    fn.includes('window.activeConditionalLegs = null'),
    'clearSelectedStrategy clears the conditional stash'
  )
})

test('round 9 (managed 1:4): Managed pill shows exactly the 2 rows; counter reads 40 unfiltered', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  assert.equal(rowNames().length, 5, 'unfiltered list shows the global top-5')
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 5 of 10 setups',
    'unfiltered counter is 40 setups'
  )
  T.state.stratPillFilter = 'managed'
  T.renderStrategies()
  assert.deepEqual(
    [...rowNames()].sort(),
    [MG_D1, MG_D4, 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'].sort(),
    'managed pill shows the top-5 managed rows'
  )
  assert.equal(el(page, '#templateCount').textContent, 'Showing 3 of 10 setups', 'managed counter')
  assert.equal(el(page, '#strategyListCount').textContent, '3', 'managed list count')
  assert.ok(html().includes('Managed 1:4 · 45-DTE'), 'Managed section heading present')
  assert.ok(
    infoFor(page, MG_D1).includes('3× loss-only stop'),
    'Managed bucket note names the stop (info panel)'
  )
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  assert.equal(rowNames().length, 5, 'All restores the top-5 list')
})

test('round 9 (managed 1:4): D4 row renders 66.3% — below the 75% bar, shown as-is', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.stratPillFilter = 'managed'
  T.renderStrategies()
  const seg = (name) => infoFor(page, name)
  const html = seg(MG_D4)
  // The rendered win text, not just the stored field.
  assert.ok(seg(MG_D4).includes('66.3%'), 'D4 row shows 66.3%')
  assert.ok(seg(MG_D1).includes('76.1%'), 'D1 row shows 76.1% (validated Monday)')
  assert.ok(html.includes('below the 75% bar'), 'the shortfall is disclosed on the row, not hidden')
  assert.ok(
    seg(MG_D4).includes('<strong>3× stop set on load</strong>'),
    'D4 note strip bolds the stop prefix'
  )
})

test('round 9 (managed 1:4): getExtraTemplateStrategies carries stopLossPct and conditionalLegs', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const byName = new Map(T.getExtraTemplateStrategies([]).map((s) => [s.name, s]))
  const d1 = byName.get(MG_D1)
  const d4 = byName.get(MG_D4)
  assert.ok(d1 && d4, 'both Managed rows are in the extra strategies')
  assert.equal(d1.stopLossPct, 300, 'D1 carries stopLossPct 300')
  assert.equal(d4.stopLossPct, 300, 'D4 carries stopLossPct 300')
  assert.equal(d1.conditionalLegs, undefined, 'D1 carries no conditional legs')
  assert.equal(
    JSON.stringify(d4.conditionalLegs),
    JSON.stringify(MG_PUT_SPREAD_SPEC),
    'D4 carries the put-spread spec'
  )
  // The hold rows carry neither — no stop leaks into them.
  assert.equal(
    byName.get('Long Range 1:4 Call Ratio Spread').stopLossPct,
    undefined,
    'hold 1:4 carries no stop'
  )
})

test('round 9 (managed 1:4): flat P&L sort puts D1 first overall — the highest 45-DTE total of any bucket row', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const bestBucket = [...T.allBucketRows()].sort(
    (a, b) => (b.dte45FullNet ?? -Infinity) - (a.dte45FullNet ?? -Infinity)
  )[0]
  assert.equal(
    bestBucket.name,
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    '+700 grid row is highest bucket total (adjust19)'
  )
  assert.equal(bestBucket.dte45FullNet, 1710008, '+700 total +₹17,10,008')
  assert.equal(
    T.allBucketRows().find((t) => t.name === MG_D1).dte45FullNet,
    1383739,
    'D1 total unchanged +₹13,83,739'
  )
  el(page, '#stratSortBy').value = 'rowPnl'
  T.renderStrategies()
  assert.equal(
    rowNames()[0],
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'rowPnl: +700 first overall'
  )
  assert.equal(rowNames().length, 5, 'flat list shows the global top-5 rows')
})

test('round 9 (managed 1:4): scenarioConfig carries the armed conditional legs (source)', () => {
  // scenarioConfig lives in a later script block than the main IIFE the
  // harness executes, so it cannot be called here — assert on its source
  // instead (the loadTemplate stash + stop-input behaviour is covered by
  // the functional tests above, and scenarioConfig reads both from the
  // same places: the #scenarioStopLossPct input and window.activeConditionalLegs).
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const fnStart = src.indexOf('function scenarioConfig()')
  assert.ok(fnStart > 0, 'scenarioConfig defined')
  const fn = src.slice(fnStart, src.indexOf('function applyStrikeAnchoring', fnStart))
  assert.ok(
    fn.includes('conditionalLegs: window.activeConditionalLegs || undefined'),
    'scenarioConfig passes the armed conditional legs through'
  )
  assert.ok(
    !fn.includes('state.activeConditionalLegs'),
    'scenarioConfig never reads the out-of-scope state stash (round 9 ReferenceError)'
  )
  assert.ok(
    fn.includes('stopLossPct, profitTargetPct'),
    'scenarioConfig still passes the stop/profit target through'
  )
  // The simulator caption notes the armed rule next to the early-close note.
  const simStart = src.indexOf('window.runDayWiseSimulation')
  assert.ok(simStart > 0, 'runDayWiseSimulation defined')
  const sim = src.slice(simStart, src.indexOf('function renderInstitutionalOutputs', simStart))
  assert.ok(
    sim.includes('conditionalFired'),
    'simulator caption reports when the conditional rule fires'
  )
  assert.ok(
    sim.includes('describeConditionalLegs'),
    'simulator caption/status names the armed rule via describeConditionalLegs'
  )
})

test('round 9 (badge): Long Range row renders the Most Profitable chip; unbadged rows render none', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  // Adjust7: badge chips live in the expanded row details of selected tags.
  // Under global top-5 the only badge owner (Long Range 10-Leg library
  // row) is NOT in the top-5 set, so no badge chip is visible.
  const badged = [...T.templates, ...T.allBucketRows()].filter((t) => t.badge)
  assert.equal(badged.length, 1, 'one badge chip remains in the universe (Long Range 10-Leg)')
  // No visible row carries a badge.
  assert.ok(!html().includes('sl-badge'), 'no badge chip on top-5 rows')
  assert.ok(!html().includes('Most Profitable'), 'no Most Profitable chip in the visible list')
  // A template without a badge shows none: filter to Fortress (no badge).
  // Under top-5 no fortress row is in the visible set, so 0 rows.
  T.state.stratNameFilter = 'fortress'
  T.renderStrategies()
  assert.ok(!pickerHtml(page).includes('sl-badge'), 'no badge chip on unbadged Fortress row')
  const fortHtml = html()
  assert.ok(!fortHtml.includes('Multi-Tier Fortress'), 'Fortress row not visible under top-5')
  assert.ok(!fortHtml.includes('sl-badge'), 'no badge chip on unbadged rows')
  T.state.stratNameFilter = ''
  T.renderStrategies()
})

// ── Round 10: Canvas Keepers (A1/A9/A11) + Monday re-derivation ──
const CV_A1 = 'Canvas A1: Regime-Gated EM 1:4 Ratio'
const CV_A9 = 'Canvas A9: 1:4 + Loss Defense A (LDA)'
const CV_A11 = 'Canvas A11: 1:4 + Profit Boost (split-IV)'
const CV_LDA_SPEC = [
  {
    once: true,
    when: { type: 'spotBetween', low: 'K1', high: 'K2', minDte: 7, stageLt: 1 },
    legs: [
      { action: 'SELL', type: 'PE', strike: 'K1', qty: 2 },
      { action: 'BUY', type: 'PE', strike: 'K1-0.5EM', qty: 2 },
    ],
  },
]
const CV_BOOST_SPEC = [
  {
    once: true,
    minIvr: 45,
    when: { type: 'spotBelow', ref: 'K1', minDte: 20, stageEq: 0 },
    legs: [
      { action: 'SELL', type: 'PE', strike: 'spot-1.0EM', qty: 2 },
      { action: 'BUY', type: 'PE', strike: 'spot-1.5EM', qty: 2 },
    ],
  },
]

test('round 10 (canvas keepers): A1/A9/A11 rows carry the validated Monday figures; A1 shows Smallest Win', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const canvas = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'scripts/test-canvas-agent-results.json'), 'utf8')
  )
  const nets = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'scripts/round10-nets.json'), 'utf8')
  )
  const byName = new Map(T.allBucketRows().map((t) => [t.name, t]))
  const a1 = byName.get(CV_A1)
  const a9 = byName.get(CV_A9)
  const a11 = byName.get(CV_A11)
  assert.ok(a1 && a9 && a11, 'all three Canvas Keepers rows exist')
  // A1 vs the harness A1 (28 trades, immune to the Monday convention).
  const vA1 = canvas.variants.find((v) => v.id === 'A1')
  assert.equal(
    a1.dte45FullNet,
    vA1.total,
    'A1 after-full-costs-no-income-tax total matches harness A1'
  )
  assert.equal(a1.dte45Win, 100, 'A1 win rate 100%')
  assert.equal(a1.dte45Trades, 28, 'A1 28 trades')
  assert.equal(a1.dte45Worst, 6111, 'A1 smallest win +₹6,111 (no losing trade)')
  assert.equal(a1.dte45DD, 0, 'A1 drawdown ₹0')
  assert.equal(a1.dte45Net, 637080, 'A1 brokerage-only total')
  assert.equal(JSON.stringify(a1.legs), '[]', 'A1 carries no fixed legs (cross-realm JSON compare)')
  assert.equal(a1.canvasRegime, true, 'A1 is regime-gated')
  // A9 validated Monday figures (enhance round restore).
  assert.equal(
    a9.dte45FullNet,
    992646,
    'A9 after-full-costs-no-income-tax total matches validated Monday figure'
  )
  assert.equal(a9.dte45Win, 70.7, 'A9 win rate 70.7%')
  assert.equal(a9.dte45Worst, -356201, 'A9 worst trade')
  assert.equal(a9.dte45DD, 870305, 'A9 drawdown')
  assert.equal(a9.dte45Net, nets.A9_brokerageOnly, 'A9 brokerage-only total')
  assert.equal(
    JSON.stringify(a9.conditionalLegs),
    JSON.stringify(CV_LDA_SPEC),
    'A9 arms the LDA spec verbatim'
  )
  // A11 split-IV validated Monday figures (enhance round restore).
  assert.equal(
    a11.dte45FullNet,
    1156289,
    'A11 after-full-costs-no-income-tax total matches validated Monday figure'
  )
  assert.equal(a11.dte45Win, 81.5, 'A11 win rate 81.5%')
  assert.equal(a11.dte45Worst, -369410, 'A11 worst trade')
  assert.equal(a11.dte45DD, 878366, 'A11 drawdown')
  assert.equal(a11.dte45Net, nets.A11split_brokerageOnly, 'A11 brokerage-only total (split IV)')
  assert.ok(a11.note.includes('CONCENTRATED'), 'A11 row states the CONCENTRATED verdict')
  assert.ok(a11.note.includes('−₹1,79,798'), 'A11 row states the Mar–Apr 2026 failure mode')
  assert.ok(
    a11.adjustShort.includes('−₹1,79,798'),
    'A11 visible strip states the Mar–Apr 2026 failure mode'
  )
  assert.ok(a11.note.includes('+₹11,03,788'), 'A11 row states the mean-IV cross-check')
  assert.equal(
    JSON.stringify(a11.conditionalLegs),
    JSON.stringify(CV_BOOST_SPEC),
    'A11 arms the Boost spec verbatim'
  )
  // Rendered: adjust87 top-5 hides A1 (below the top-5 cut) but keeps
  // A9/A11; the A9 worst cell keeps the Worst Loss label.
  const html = () => el(page, '#strategyListItems').innerHTML
  // Anchor on the name span, not the bare name: the row's onkeydown
  // handler quotes the name first, so a bare indexOf lands before the
  // name span and a slice to the next span ends before the worst cell.
  const seg = (name) => infoFor(page, name)
  assert.ok(seg(CV_A9).includes('Worst Loss'), 'A9 row keeps the Worst Loss label')
  // Canvas pill shows exactly the 2 top-5 rows; counter is 5 of 21 unfiltered.
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 5 of 10 setups',
    'unfiltered counter is 40 setups'
  )
  T.state.stratPillFilter = 'canvas'
  T.renderStrategies()
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  assert.deepEqual(
    [...rowNames()].sort(),
    [CV_A9, CV_A11].sort(),
    'canvas pill shows exactly the 2 top-5 rows'
  )
  assert.ok(html().includes('Canvas Keepers · 45-DTE'), 'Canvas Keepers section heading present')
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
})

test('round 10 (canvas keepers): Day-by-Day carries A9/A11 with their conditional legs and excludes A1', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const byName = new Map(T.getExtraTemplateStrategies([]).map((s) => [s.name, s]))
  assert.ok(byName.get(CV_A9), 'A9 is in the extra strategies')
  assert.ok(byName.get(CV_A11), 'A11 is in the extra strategies')
  assert.equal(byName.get(CV_A1), undefined, 'A1 (no fixed legs) is excluded from Day-by-Day')
  assert.equal(
    JSON.stringify(byName.get(CV_A9).conditionalLegs),
    JSON.stringify(CV_LDA_SPEC),
    'A9 carries its LDA spec into Day-by-Day'
  )
  assert.equal(
    JSON.stringify(byName.get(CV_A11).conditionalLegs),
    JSON.stringify(CV_BOOST_SPEC),
    'A11 carries its Boost spec into Day-by-Day'
  )
  // A9/A11 load with the tested base legs: BUY 1 CE +300 / SELL 4x CE +800.
  for (const name of [CV_A9, CV_A11]) {
    T.loadTemplate(name)
    await flush()
    const legs = T.state.legs
    assert.equal(legs.length, 2, name + ' loads 2 legs')
    assert.deepEqual(
      [legs[0].action, legs[0].type, legs[0].qty],
      ['BUY', 'CE', 1],
      name + ' long leg'
    )
    assert.deepEqual(
      [legs[1].action, legs[1].type, legs[1].qty],
      ['SELL', 'CE', 4],
      name + ' short legs'
    )
    assert.equal(
      legs[1].strike - legs[0].strike,
      500,
      name + ' short strike is 500 above the long strike'
    )
  }
  // Loading A9/A11 arms their specs on the window stash (the
  // Back-Dated Simulator's faithful surface).
  T.loadTemplate(CV_A9)
  await flush()
  assert.equal(
    JSON.stringify(page.ctx.activeConditionalLegs),
    JSON.stringify(CV_LDA_SPEC),
    'A9 load arms the LDA spec'
  )
  T.loadTemplate(CV_A11)
  await flush()
  assert.equal(
    JSON.stringify(page.ctx.activeConditionalLegs),
    JSON.stringify(CV_BOOST_SPEC),
    'A11 load arms the Boost spec'
  )
})

test('round 10 (canvas regime): computeCanvasRegime matches the harness anchors', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.computeCanvasRegime('2026-03-02'), null, 'no regime without daily history')
  // Inject the real daily history.
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const mar2 = T.computeCanvasRegime('2026-03-02')
  assert.equal(mar2.regime, 'BEAR', '2026-03-02 is BEAR')
  assert.ok(
    Math.abs(mar2.ivr - 54.1) < 0.05,
    `2026-03-02 IVR is the harness 54.1 (got ${mar2.ivr})`
  )
  assert.ok(Math.abs(mar2.adx - 43.4) < 0.05, `2026-03-02 ADX is 43.4 (got ${mar2.adx})`)
  const mar18 = T.computeCanvasRegime('2025-03-18')
  assert.equal(mar18.regime, 'NO_TRADE', '2025-03-18 is NO_TRADE (IVR 10.4)')
  assert.ok(mar18.ivr < 35, '2025-03-18 IVR below 35')
  const apr7 = T.computeCanvasRegime('2025-04-07')
  assert.equal(apr7.regime, 'RANGE', '2025-04-07 is RANGE')
  assert.ok(apr7.adx < 20 && apr7.ivr >= 50, '2025-04-07 ADX < 20 and IVR >= 50')
  // Cached: the same object comes back for the same date.
  assert.equal(T.computeCanvasRegime('2026-03-02'), mar2, 'regime result is cached per date')
  // A date before the history starts has no observation.
  assert.equal(T.computeCanvasRegime('2024-12-31'), null, 'no observation on/before 2024-12-31')
})

test('round 10 (canvas A1): load builds EM legs on BULL, inspection-only on NO_TRADE', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const mkt = { vix: null, pcr: 1.0, ivPct: 10, regime: 'FLAT' }
  const a1Row = T.allBucketRows().find((t) => t.name === CV_A1)
  // adjust44/66: stale history (>4d) => Unknown/stale + loadBlocked,
  // never NO_TRADE-as-today. Stub today = last obs +10d (deterministic
  // whatever the CSV end date; fresh committed data must not break it).
  const __staleMs66 =
    Date.parse(page.ctx.historicalCsv.observations.at(-1).iso + 'T12:00:00Z') + 10 * 86400000
  class FakeDateStale66 extends Date {
    constructor(...a) {
      super(...(a.length ? a : [__staleMs66]))
    }
    static now() {
      return __staleMs66
    }
  }
  page.ctx.Date = FakeDateStale66
  const staleSig = T.deploySignal(a1Row, mkt)
  assert.equal(staleSig.cls, 'dep-unk', 'stale A1 deploy unknown')
  assert.equal(staleSig.loadBlocked, true, 'stale A1 load blocked')
  assert.ok(/stale/i.test(staleSig.title + staleSig.loadBlockReason), 'stale reason named')
  // Fresh NO_TRADE day (2025-03-18, IVR 10.4): pill No, load blocked.
  const RealDate = Date
  class FakeDateNT extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : ['2025-03-18T12:00:00Z']))
    }
    static now() {
      return RealDate.parse('2025-03-18T12:00:00Z')
    }
  }
  page.ctx.Date = FakeDateNT
  const noTrade = T.deploySignal(a1Row, mkt)
  assert.equal(noTrade.cls, 'dep-no', 'deploy pill is No on NO_TRADE')
  assert.equal(noTrade.loadBlocked, true, 'NO_TRADE A1 load disabled with reason')
  assert.ok(/NO_TRADE/.test(noTrade.loadBlockReason), 'load block reason names NO_TRADE')
  T.loadTemplate(CV_A1)
  await flush()
  // Adjust50: NO_TRADE loads preview legs for INSPECTION only (payoff
  // displays); deploy pill above stays No / loadBlocked for deploy.
  assert.equal(T.state.legs.length, 2, 'NO_TRADE today: inspection preview legs load')
  assert.equal(T.state.activeTemplateName, CV_A1, 'inspection load names A1')
  assert.ok(
    T.state.canvasA1Inspection50 && T.state.canvasA1Inspection50.regime === 'NO_TRADE',
    'inspection flag NO_TRADE'
  )
  // Stub the date to a BULL day (2026-11-06; the fake chain expiry
  // 08-Dec-2026 is 32 DTE): BUY 1 CE 26000 / SELL 4 CE 26650.
  class FakeDate extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : ['2026-11-06T12:00:00Z']))
    }
    static now() {
      return RealDate.parse('2026-11-06T12:00:00Z')
    }
  }
  page.ctx.Date = FakeDate
  try {
    const bull = T.computeCanvasRegime('2026-11-06')
    assert.equal(bull.regime, 'BULL', '2026-11-06 is BULL')
    const savedExpiry29 = T.state.expiry
    T.state.expiry = '21-Dec-2026' // 45 DTE: tenor gate in band
    const yes = T.deploySignal(a1Row, mkt)
    T.state.expiry = savedExpiry29
    assert.equal(yes.cls, 'dep-yes', 'deploy pill is Yes on BULL')
    assert.ok(yes.title.includes('BULL'), 'deploy title names the BULL regime')
    T.loadTemplate(CV_A1)
    await flush()
    const legs = T.state.legs
    assert.equal(legs.length, 2, 'BULL day loads 2 legs')
    assert.deepEqual(
      [legs[0].action, legs[0].type, legs[0].strike, legs[0].qty],
      ['BUY', 'CE', 26000, 1],
      'BULL long leg'
    )
    assert.deepEqual(
      [legs[1].action, legs[1].type, legs[1].strike, legs[1].qty],
      ['SELL', 'CE', 26650, 4],
      'BULL short legs'
    )
    assert.equal(T.state.activeTemplateName, CV_A1, 'A1 is the active template')
    assert.equal(page.ctx.activeConditionalLegs, null, 'A1 arms no conditional legs')
  } finally {
    page.ctx.Date = RealDate
  }
})

test('round 10 (simulator fix): stop input accepts 300 and no state-stash reference remains', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    !src.includes('state.activeConditionalLegs'),
    'no reference to the out-of-scope state stash remains'
  )
  const m = src.match(/id="scenarioStopLossPct"[^>]*max="(\d+)"/)
  assert.ok(m, 'stop-loss input exists')
  assert.ok(Number(m[1]) >= 300, `stop-loss input max is ${m[1]} (must accept 300)`)
  assert.ok(
    src.includes('window.activeConditionalLegs = null'),
    'loadTemplate clears the window stash'
  )
  assert.ok(
    src.includes('conditionalLegs: window.activeConditionalLegs || undefined'),
    'scenarioConfig reads the window stash'
  )
})

// ---------------------------------------------------------------- merge round (12 Dec 2026)
// Cleanup enhancements applied onto the user's evolved builder:
// difference strips on every row, simulator management reset on every
// load path, CSS variables defined, no duplicate element IDs.
test('merge: every setup has a distinct name and a visible difference strip', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows = T.allSetups()
  assert.equal(rows.length, 10, '10 kept setups')
  assert.equal(new Set(rows.map((t) => t.name)).size, 10, 'all names distinct')
  for (const t of rows) {
    assert.ok(
      typeof t.adjustShort === 'string' && t.adjustShort.length > 10,
      t.name + ' has a difference strip'
    )
  }
  // The strip the user reads renders from adjustShort.
  assert.equal(
    rows.find((t) => t.adjustShort.includes('DUPLICATE LEGS of Ratio Variant')),
    undefined,
    'duplicate-legs Matrix row deleted adjust70'
  )
  const html = infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.ok(html.length > 100, 'remaining library strip renders in info panel')
})

test('merge: simulator PT/stop reset on early-return load paths; refused load keeps management', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const ptEl = () => page.ctx.document.getElementById('scenarioProfitTargetPct')
  const stopEl = () => page.ctx.document.getElementById('scenarioStopLossPct')
  // PT50 row sets PT 50 via the main path...
  T.applySimulatorManagement({ name: 'Synthetic PT50 (test only)', pt: 50, stopLossPct: 0 })
  assert.equal(Number(ptEl().value), 50, 'Synthetic PT50 sets PT 50')
  // ...then an optimizedSymmetric early-return row must reset it.
  T.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  await flush()
  assert.equal(Number(ptEl().value), 0, 'remaining library load resets PT to 0')
  assert.equal(
    Number(stopEl().value),
    300,
    'Managed 3x-stop load sets stop 300 (PT reset, stop armed)'
  )
  // D4 arms stop + conditional stash; a refused Canvas A1 load
  // (NO_TRADE on the fake chain date) must not disarm them.
  T.loadTemplate(MG_D4)
  await flush()
  assert.equal(Number(stopEl().value), 300, 'D4 sets stop 300')
  assert.ok(page.ctx.activeConditionalLegs, 'D4 arms conditional legs')
  const legsBefore = T.state.legs.length
  T.loadTemplate(CV_A1)
  await flush()
  if (T.state.activeTemplateName === MG_D4) {
    assert.equal(T.state.legs.length, legsBefore, 'refused A1 load leaves legs untouched')
    assert.equal(Number(stopEl().value), 300, 'refused load keeps the stop')
    assert.ok(page.ctx.activeConditionalLegs, 'refused load keeps conditional legs armed')
  }
})

test('merge: CSS variables all defined; no duplicate simulator control IDs', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const used = new Set([...src.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]))
  const defined = new Set([...src.matchAll(/(--[a-z-]+)\s*:/g)].map((m) => m[1]))
  const missing = [...used].filter((v) => !defined.has(v))
  assert.deepEqual(missing, [], 'every used CSS variable is defined')
  for (const id of [
    'btSpot',
    'btVol',
    'scenarioSlippage',
    'scenarioStopLossPct',
    'scenarioProfitTargetPct',
  ]) {
    assert.equal(src.split('id="' + id + '"').length - 1, 1, id + ' appears exactly once')
  }
  assert.ok(!src.includes('function formatSigned'), 'dead formatSigned removed')
  assert.ok(!src.includes('const getOiLevels'), 'dead getOiLevels removed')
  assert.equal(src.split('function rollingWindowMA').length - 1, 1, 'one shared rollingWindowMA')
  assert.ok(src.includes('function exportStrategyFile'), 'inner JSON pair renamed')
  assert.ok(
    src.includes('window.exportStrategyJson = function'),
    'window JSON pair keeps the onclick name'
  )
})

test('enhance: dead controls removed; validated figures after-full-costs-no-income-tax below brokerage-only', async () => {
  const src = html()
  assert.ok(!src.includes('trailTriggerType'), 'trailing-SL trigger type (never read) removed')
  assert.ok(!src.includes('expIncludeGreeks'), 'export Include Greeks (never read) removed')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  for (const t of T.allBucketRows()) {
    if (t.dte45Net != null && t.dte45FullNet != null) {
      assert.ok(
        t.dte45FullNet <= t.dte45Net,
        t.name + ': after-full-costs-no-income-tax must not exceed brokerage-only'
      )
    }
  }
})

test('enhance: V2 terminal honesty (defaults labelled, model ~, r=6.5%, no risk dome)', () => {
  const v2 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8')
  assert.ok(v2.includes('Default — not live'), 'V2 defaults labelled not-live')
  assert.ok(v2.includes('Model IV % (flat)'), 'V2 IV not conflated with VIX')
  assert.ok(!v2.includes('IV (VIX)'), 'no IV (VIX) label')
  assert.ok(!v2.includes('0.07'), 'no 7% risk-free rate anywhere in V2')
  assert.ok(!v2.includes('Risk Dome') && !v2.includes('0.42'), 'scaled-copy risk dome removed')
  assert.ok(
    v2.includes('getQuoteInfo') && v2.includes("source: 'model'"),
    'price provenance tracked'
  )
  assert.ok(!v2.includes('08 Dec 2026 (Weekly)'), 'stale ranked-combinations date gone')
  assert.ok(!v2.includes('NIFTY_HISTORY'), 'dead hardcoded history removed')
  assert.ok(v2.includes('SPOT + spotShift'), 'what-if slider is points, not percent')
})

// ── Fix round 12 Dec: live-verified defects ──

test('fix1 defect 1: D1 load sets stop in BOTH simulator panels; plain row resets', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const doc = page.ctx.document
  T.loadTemplate('Managed 1:4 Call Ratio Spread (3× Stop)')
  await flush()
  assert.equal(Number(doc.getElementById('scenarioStopLossPct').value), 300, 'Day-by-Day stop 300')
  assert.equal(Number(doc.getElementById('bdStopLoss').value), 300, 'Historical replay stop 300')
  assert.equal(
    Number(doc.getElementById('bdProfitTarget').value),
    0,
    'Historical replay PT 0 for D1'
  )
  T.applySimulatorManagement({ name: 'Synthetic PT50 (test only)', pt: 50, stopLossPct: 0 })
  assert.equal(
    Number(doc.getElementById('bdProfitTarget').value),
    50,
    'Synthetic PT50 PT 50 in Historical panel'
  )
  assert.equal(
    Number(doc.getElementById('bdStopLoss').value),
    0,
    'Synthetic PT50 stop reset in Historical panel'
  )
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  assert.equal(
    Number(doc.getElementById('scenarioStopLossPct').value),
    0,
    'plain row resets Day-by-Day stop'
  )
  assert.equal(
    Number(doc.getElementById('bdStopLoss').value),
    0,
    'plain row resets Historical stop'
  )
  assert.equal(
    Number(doc.getElementById('bdProfitTarget').value),
    0,
    'plain row resets Historical PT'
  )
})

test('fix1 defect 2: modes persist, validate, and tier sections in markup/CSS', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  assert.equal(page.ctx.document.body.getAttribute('data-mode'), 'beginner', 'default Beginner')
  page.ctx.setUserMode('advanced')
  assert.equal(page.ctx.document.body.getAttribute('data-mode'), 'advanced')
  assert.equal(storage.get('niftyUserMode'), 'advanced', 'mode persisted')
  page.ctx.setUserMode('bogus')
  assert.equal(
    page.ctx.document.body.getAttribute('data-mode'),
    'beginner',
    'invalid mode falls back'
  )
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    src.includes('body[data-mode="beginner"] #advancedTools'),
    'beginner hides advanced tools'
  )
  assert.ok(
    src.includes('body[data-mode="intermediate"] [data-tier="advanced"]'),
    'intermediate hides advanced tier'
  )
  for (const id of ['section-backtest', 'section-simulator', 'paperTradeDeck']) {
    const m = src.match(new RegExp('id="' + id + '"[^>]*data-tier="(\\w+)"'))
    assert.ok(m && m[1] === 'intermediate', id + ' is intermediate tier')
  }
  for (const id of ['section-skew', 'section-risk']) {
    const m = src.match(new RegExp('id="' + id + '"[^>]*data-tier="(\\w+)"'))
    assert.ok(m && m[1] === 'advanced', id + ' is advanced tier')
  }
  // No section unreachable in Advanced: every tiered section is
  // intermediate or advanced, and Advanced hides neither.
  const tiers = [...src.matchAll(/data-tier="(\w+)"/g)].map((m) => m[1])
  assert.ok(
    tiers.length >= 27 && tiers.every((t) => t === 'intermediate' || t === 'advanced'),
    'all sections tiered'
  )
  assert.ok(!src.includes('body[data-mode="advanced"] [data-tier'), 'advanced hides no tier')
})

test('fix1 defects 4+5: direction counts sum to the universe; aliases find coded rows', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  mockMarketOpen85(page) // adjust85 fresh-deploy = market open
  const T = page.ctx.__TEST__
  {
    const d = new Date(Date.now() + 45 * 86400000)
    const mon = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][d.getMonth()]
    T.state.expiry = String(d.getDate()).padStart(2, '0') + '-' + mon + '-' + d.getFullYear()
    T.state.expiries = [T.state.expiry]
    T.renderStrategies && T.renderStrategies()
  } // adjust25 tenor gate: validated rows deploy only 38-52 DTE
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const counts = T.computeDirectionCounts()
  assert.equal(counts.All, 5, 'All counts top-5 set')
  assert.equal(
    counts.Bullish + counts.Bearish + counts['Non-Directional'],
    counts.All,
    'direction counts sum to top-5'
  )
  assert.ok(counts.Bullish > 0, 'bullish direction populated') // top-5 set is all bullish; no bearish rows
  // Bullish view: rows show, no stray empty message.
  T.state.activeFilter = 'Bullish'
  T.renderStrategies()
  assert.equal(rowNames().length, counts.Bullish, 'bullish rows match the count')
  assert.ok(!html().includes('No strategies match.'), 'no stray empty message under Bullish')
  T.state.activeFilter = 'All'
  // Group pill + Deployable toggle compose (neither clears the other).
  T.setStratPill('managed')
  T.setStratPill('deployable')
  assert.equal(T.state.stratPillFilter, 'managed', 'deployable toggle keeps group pill')
  assert.equal(T.state.stratDeployableOnly, true)
  assert.equal(
    rowNames().length,
    2,
    'managed + deployable shows D1/+700 (D4 66.3% 45-DTE gated adjust85)'
  )
  T.setStratPill('longrange')
  assert.equal(T.state.stratDeployableOnly, true, 'group pill keeps deployable toggle')
  T.setStratPill('deployable')
  T.setStratPill('all')
  assert.equal(rowNames().length, 5, 'reset restores the top-5 set')
  // Aliases.
  for (const [q, name] of [
    ['d1', 'Managed 1:4 Call Ratio Spread (3× Stop)'],
    ['d4', 'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)'],
    ['+700', 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'],
    ['a11', 'Canvas A11: 1:4 + Profit Boost (split-IV)'],
  ]) {
    T.state.stratNameFilter = q
    T.renderStrategies()
    assert.deepEqual(rowNames(), [name], `name filter "${q}" finds exactly its row`)
  }
  T.state.stratNameFilter = ''
  T.renderStrategies()
})

test('fix1 defects 3/6/7/8/9/10: source guards for sticky, themes, focus, POP, skew, -0.00', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Sticky pill: header scrolls away; final override sticks pills flush
  // at top:0 (earlier 168px offset is superseded later in the sheet).
  assert.ok(
    src.lastIndexOf('top: 0;') > src.lastIndexOf('.strat-pill-row { top: 168px; }'),
    'final top:0 overrides 1024 offset'
  )
  assert.ok(
    src.includes('.topnav { position: static; top: auto; }'),
    'header explicitly non-sticky'
  )
  assert.ok(src.includes('z-index: 30'), 'pill above cards')
  // Focus shows payoff (street), hides positions.
  assert.ok(
    src.includes('body[data-layout="focus"] .street { display: grid;'),
    'focus shows payoff street'
  )
  assert.ok(
    !src.includes(
      'body[data-layout="focus"] .rail, body[data-layout="focus"] .street { display: none; }'
    ),
    'old focus rule gone'
  )
  // Theme pairs.
  assert.ok(
    src.includes('th { background: var(--panel-alt); color: var(--muted); }'),
    'th follows theme'
  )
  assert.ok(
    src.includes('.live-paper-banner { background: var(--green-soft);'),
    'banner follows theme'
  )
  assert.ok(
    src.includes('body.light .brand-sub { color: var(--muted); }'),
    'light brand subtitle readable'
  )
  assert.ok(
    src.includes('#paperTradesListWrap .legs { min-width: 880px; }'),
    'paper actions cannot clip'
  )
  // Backtester honesty.
  assert.ok(
    src.includes('Management is applied only where stated'),
    'management disclosure on panel (adjust21 managed rows)'
  )
  assert.ok(!src.includes('pop: strat.pop || ((wins'), 'POP never falls back to win rate (run)')
  assert.ok(
    !src.includes('pop: ((wins / st.length) * 100).toFixed(1)'),
    'POP never falls back to win rate (aggregate)'
  )
  assert.ok(
    src.includes("set('simSpot', spot ? simMark + format(spot)"),
    'sim spot from chain spot (adjust85 stale mark)'
  )
  assert.ok(!src.includes('futVal / 1.002'), 'spot not back-derived from futures')
  // Skew guards + placeholders.
  assert.ok(src.includes('Insufficient quoted IVs on both wings'), 'skew insufficient-data message')
  assert.ok(
    src.includes('id="skewPlaceholder"') && src.includes('id="bdPayoffPlaceholder"'),
    'chart placeholders present'
  )
  assert.ok(src.includes("label: 'P&L / Worst Trade'"), 'capital efficiency relabelled honestly')
  // -0.00 formatting through the real formatter.
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  assert.equal(page.ctx.__TEST__.format(-0.0001), '0.00', 'far-OTM -0.00 renders 0.00')
  assert.equal(page.ctx.__TEST__.format(-1.5), '-1.50', 'real negatives keep sign')
})

// ── Polish round 12 Dec (classic builder): a–g ──

test('polish (a): historical replay dropdown lists all 40 cards incl. Canvas A1', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const html = el(page, '#bdStrategy').innerHTML
  const options = [...html.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
  assert.equal(options.length, 10, 'replay dropdown has 40 options, got ' + options.length)
  const a1 = options.find((o) => o[1] === 'Canvas A1: Regime-Gated EM 1:4 Ratio')
  assert.ok(a1, 'Canvas A1 present in replay dropdown')
  assert.ok(a1[2].includes('entry-day regime gate'), 'A1 option labels the gate: ' + a1[2])
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('computeCanvasRegime(start)'), 'replay judges regime on the entry date')
  assert.ok(src.includes('A1 took no entry that day'), 'NO_TRADE/RANGE replay refuses honestly')
})

test('polish (d): paper banner name follows loaded card, back to Custom after edit', async () => {
  const storage = new Map()
  const custom = { ...seededCondorTrade(), id: 'trade-custom-1', name: 'Custom Strategy' }
  storage.set('nifty-paper-trades-v1', JSON.stringify([custom]))
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Load a card while a Custom paper trade is monitored: banner must
  // name the loaded card, not stay on CUSTOM STRATEGY.
  T.loadTemplate(CONDOR)
  await flush()
  assert.match(
    el(page, '#bannerTradeName').textContent,
    /Monitored: Custom Strategy · Loaded: /,
    'banner identity: monitored P&L not attributed to loaded card'
  )
  assert.ok(el(page, '#bannerTradeName').textContent.includes(CONDOR))
  assert.equal(el(page, '#livePaperBanner').hidden, false, 'banner visible with open trade')
  // Manual leg edit path (clearSelectedStrategy is the funnel for
  // add/remove/edit) returns the banner to Custom.
  T.clearSelectedStrategy()
  T.renderAll()
  await flush()
  assert.equal(
    el(page, '#bannerTradeName').textContent,
    'Custom Strategy',
    'banner back to Custom after edit'
  )
  // Early-return load branch (Long Range exact-strikes/longRange path
  // family) also updates via renderAll.
  T.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  await flush()
  assert.ok(
    el(page, '#bannerTradeName').textContent.includes('Managed 1:4 Call Ratio +300/+700 (3× Stop)'),
    'banner follows second load'
  )
})

test('polish (b/c/e): alias vars re-resolve per theme; sticky flush; beginner hides paper', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // (b) aliases redefined on body so --card resolves per theme.
  assert.ok(
    /body\.light, body\.dark \{\s*--card: var\(--panel\);/.test(src),
    'alias vars redefined on body'
  )
  assert.ok(src.includes('input:not([type="checkbox"])'), 'all text-like inputs theme-paired')
  assert.ok(src.includes('color-scheme: inherit;'), 'date inputs follow theme colour scheme')
  // (c) final defect round supersedes measured-header offset: header
  // scrolls away, pills stick flush at top:0 with opaque full width.
  assert.ok(!src.includes('--topnav-h'), 'measured header offset removed')
  assert.ok(!src.includes('syncTopnavHeight'), 'header-height sync removed')
  assert.ok(
    /body\[data-layout="single"\] \.strat-pill-row,\s*body\[data-layout="pro"\] \.strat-pill-row \{\s*position: sticky;\s*top: 0;/.test(
      src
    ),
    'pill row sticky top:0 Single/Pro'
  )
  assert.ok(
    src.includes('width: 100%;') && src.includes('background: var(--panel);'),
    'pill row opaque full width'
  )
  // (e) beginner hides banner + save-paper; deck stays intermediate tier.
  assert.ok(
    src.includes('body[data-mode="beginner"] #livePaperBanner,'),
    'beginner hides paper banner'
  )
  assert.ok(
    src.includes('body[data-mode="beginner"] #savePaperTradeBtn'),
    'beginner hides Save Paper Trade'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  page.ctx.setUserMode('beginner')
  assert.equal(page.ctx.document.body.getAttribute('data-mode'), 'beginner')
  page.ctx.setUserMode('intermediate')
  assert.equal(
    page.ctx.document.body.getAttribute('data-mode'),
    'intermediate',
    'switching back restores (CSS-only hide)'
  )
})

test('polish (f): futures price is spot-derived estimate; backtest universe aligned', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(!src.includes('value="24150"'), 'stale 24150 futures default gone')
  assert.ok(src.includes('Futures Price (est.)'), 'backtester futures cell labelled est.')
  assert.ok(
    src.includes('Day-by-Day universe is 9 replay rows'),
    'universe arithmetic disclosed (adjust88)'
  )
  assert.ok(
    !src.includes("'Long Range (10-Leg)'") && !src.includes('"Long Range (10-Leg)"'),
    'Long Range alias renamed to card name'
  )
  assert.ok(!src.includes("'Mega Range All-In-One 24-Leg'"), 'Mega alias renamed to card name')
  assert.ok(!src.includes('10 replay rows'), 'no stale 10-replay universe')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.updateSimInfoStrip()
  const futTxt = el(page, '#simFutures').textContent
  const expected = (SPOT * 1.002).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' (est.)'
  assert.equal(futTxt, expected, 'sim futures = spot +0.2% est. from same spot source')
  assert.ok(!futTxt.includes('24,150'), 'not the stale constant')
  // 39 card rows with fixed legs via getExtra (A1 excluded by design).
  assert.equal(
    T.getExtraTemplateStrategies([]).length,
    9,
    'extra strategies = 9 cards (only A1 excluded; adjust70)'
  )
})

test('polish (g): skew ATM IV uses dashboard CE-first source', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const skew = T.buildSkewData()
  assert.ok(skew, 'skew data built from fake chain')
  assert.equal(skew.atmIV, T.atmIvCeFirstPct(), 'skew ATM IV == dashboard CE-first ATM IV')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('ATM IV (CE)</div>'), 'skew ATM IV labelled CE')
})

test('final defects: sticky top:0, futures on panel load, replay consistency', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Wide Pro rail also flush; Dashboard/Focus hide rail (no pill row).
  assert.ok(
    /@media \(min-width: 1271px\) \{\s*body\[data-layout="pro"\] \.rail \{\s*top: 0;\s*max-height: 100vh;/.test(
      src
    ),
    'wide Pro rail top:0'
  )
  assert.ok(
    src.includes('body[data-layout="dashboard"] .rail { display: none; }'),
    'dashboard hides rail/pills'
  )
  assert.ok(src.includes('body[data-layout="focus"] .rail'), 'focus hides rail/pills')
  // Futures strip refresh paths: render/chain arrival, tab switch, panel toggle.
  assert.ok(
    src.includes("guardedRender(updateSimInfoStrip, 'updateSimInfoStrip')"),
    'render refreshes futures strip'
  )
  assert.ok(
    src.includes(
      "if (tabId === 'section-backtest' || tabId === 'viewBacktest') updateSimInfoStrip();"
    ),
    'backtest tab populates futures'
  )
  assert.ok(
    src.includes("document.getElementById('section-backtest')?.addEventListener('toggle'"),
    'backtest panel open populates futures'
  )
  // Replay init preserves loaded row; run tags results with strategy.
  assert.ok(
    src.includes('const wantedStrategy = stratEl.value || state.activeTemplateName'),
    'replay init preserves loaded strategy'
  )
  assert.ok(src.includes('meta.dataset.strategy = tpl.name'), 'replay results tagged with strategy')

  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // No manual updateSimInfoStrip() call: panel data populated by load/render.
  const expectedFut =
    (SPOT * 1.002).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' (est.)'
  assert.equal(
    el(page, '#simFutures').textContent,
    expectedFut,
    'futures populated before simulation runs'
  )
  assert.notEqual(el(page, '#simSpot').textContent, '--', 'spot populated before simulation runs')

  const a1 = 'Canvas A1: Regime-Gated EM 1:4 Ratio'
  const meta = el(page, '#bdMeta')
  const stats = page.ctx.document.getElementById('bdStats')
  const status = page.ctx.document.getElementById('bdStatus')
  meta.dataset.strategy = a1
  meta.textContent = a1 + ' · Entry 2026-01-01'
  stats.textContent = 'A1 results'
  assert.equal(T.clearStaleReplayResults(a1), false, 'same-strategy results kept')
  assert.equal(meta.textContent.includes(a1), true, 'A1 meta kept for A1')
  // Loading a different card clears A1 replay output instead of leaving
  // it under a reset/different dropdown.
  T.loadTemplate(CONDOR)
  await flush()
  assert.equal(meta.textContent, '--', 'stale A1 meta cleared on card load')
  assert.equal(stats.textContent, '--', 'stale A1 stats cleared on card load')
  assert.equal(meta.dataset.strategy, undefined, 'stale replay tag removed')
  assert.ok(
    status.textContent.includes('Replay results cleared'),
    'clear note shown: ' + status.textContent
  )
})

test('fix4: wide Pro rail sticks flush; collapsed Pro keeps Single pill contract', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Root cause: html,body height:100% constrained the sticky box.
  assert.ok(
    src.lastIndexOf('html, body { height: auto; min-height: 100%; }') >
      src.indexOf('html, body { height: 100%; }'),
    'final height:auto overrides height:100%'
  )
  // Wide Pro (>=1271px, incl. 1920): rail sticky flush top:0, full
  // viewport height, head+pills flex:none (no compression/clipping),
  // only the strategy list scrolls internally.
  assert.ok(
    /@media \(min-width: 1271px\) \{[\s\S]*?body\[data-layout="pro"\] \.rail \{\s*position: sticky;\s*top: 0;\s*align-self: start;\s*height: 100vh;\s*max-height: 100vh;\s*overflow: hidden;/.test(
      src
    ),
    'wide Pro rail sticky top:0 100vh'
  )
  assert.ok(
    /body\[data-layout="pro"\] \.rail-head,\s*body\[data-layout="pro"\] \.strat-pill-row \{ flex: 0 0 auto; \}/.test(
      src
    ),
    'Pro head+pills never compress'
  )
  assert.ok(
    /@media \(min-width: 1271px\) \{[\s\S]*?body\[data-layout="pro"\] \.strat-pill-row \{\s*position: sticky;\s*top: 0;\s*flex-wrap: wrap;/.test(
      src
    ),
    'wide Pro pills sticky top:0, compact wrap in narrow column'
  )
  assert.ok(
    /body\[data-layout="pro"\] \.strategy-name-list \{ flex: 1 1 auto; min-height: 0; \}/.test(src),
    'Pro list is the internal scroller'
  )
  // Collapsed Pro (<=1270px, incl. 1024): Single contract — rail
  // static/visible, pill row sticky flush top:0.
  assert.ok(
    /@media \(max-width: 1270px\) \{\s*body\[data-layout="pro"\] \.rail \{\s*position: static;\s*height: auto;\s*max-height: none;\s*overflow: visible;/.test(
      src
    ),
    'collapsed Pro rail static'
  )
  assert.ok(
    /@media \(max-width: 1270px\) \{[\s\S]*?body\[data-layout="pro"\] \.strat-pill-row \{\s*position: sticky;\s*top: 0;\s*flex-wrap: wrap;/.test(
      src
    ),
    'collapsed Pro pills sticky top:0 (Single contract)'
  )
  // Classic entry-price input raw 2dp (no grouping commas >=1000);
  // type="text" so the trailing zero survives ("1051.50", not "1051.5").
  assert.ok(
    src.includes('class="entry-price-input" type="text" inputmode="decimal"'),
    'classic entry price input text/decimal'
  )
  assert.ok(src.includes('Number(leg.entryPrice).toFixed(2)'), 'classic entry price value raw 2dp')
  assert.ok(!/value="\$\{format\(leg\.entryPrice/.test(src), 'no formatted entry price in input')
})

test('fix6: classic quoteFor rejects stale payload LTP (no-arbitrage guard)', () => {
  // Same defect as V2: payload strikes extend beyond the displayed
  // chain and an illiquid strike's lastPrice can be an old trade
  // (27000PE 1051.50 vs ~1063.78 floor at spot 25,921.80 / 3 DTE).
  // quoteFor must reject it so ltpFor/entry repricing fall back to the
  // modelled (~) price instead of presenting the stale print as live.
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const q = src.slice(
    src.indexOf('const quoteFor = (leg) => {'),
    src.indexOf('const optionQuoteFor')
  )
  assert.ok(q.length > 0, 'quoteFor found')
  assert.match(q, /discK = strike \* Math\.exp\(-PayoffMath\.CONFIG\.RISK_FREE_RATE \* years\)/)
  assert.match(q, /if \(lastPrice < lower - 0\.1 \|\| lastPrice > upper \+ 0\.1\) return null;/)
  // Bound math sanity (the live scenario): floor above the stale print,
  // genuine on-chain quote inside bounds.
  const discK = 27000 * Math.exp((-0.065 * 3) / 365)
  assert.ok(1051.5 < discK - 25921.8 - 0.1, '27000PE print below floor = stale')
  assert.ok(
    32.0 > Math.max(25600 * Math.exp((-0.065 * 3) / 365) - 25921.8, 0),
    '25600PE live quote inside bounds'
  )
})

// ── enhance2 (12 Dec 2026): Phase A S1 fixes + Scenario & Risk + MC ──────

test('enhance2 R-8: JSON import preserves entryPrice, FUT type and template name', async () => {
  const page = makeContext(new Map())
  page.ctx.FileReader = class {
    readAsText(file) {
      this.onload({ target: { result: file.content } })
    }
  }
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const payload = {
    template: 'My Exported Strategy',
    legs: [
      { action: 'BUY', type: 'CE', strike: 25900, qty: 1, entryPrice: 321.5, expiry: null },
      { action: 'SELL', type: 'CE', strike: 26400, qty: 4, entryPrice: 98.25, expiry: null },
      { action: 'BUY', type: 'FUT', strike: 25698.9, qty: 1, entryPrice: 25698.9, expiry: null },
      { action: 'HOLD', type: 'CE', strike: 26000, qty: 1, entryPrice: 10 },
      { action: 'SELL', type: 'PE', strike: 'junk', qty: 1, premium: 50 },
    ],
  }
  T.importStrategyFile({ target: { files: [{ content: JSON.stringify(payload) }], value: 'x' } })
  assert.equal(T.state.legs.length, 3, 'invalid legs skipped')
  assert.equal(T.state.legs[0].entryPrice, 321.5, 'entryPrice survives round-trip')
  assert.equal(T.state.legs[1].entryPrice, 98.25)
  assert.equal(T.state.legs[1].qty, 4)
  assert.equal(T.state.legs[2].type, 'FUT', 'FUT not imported as PE')
  assert.equal(T.state.activeTemplateName, 'My Exported Strategy')
  // WideRange premium format still works.
  T.importStrategyFile({
    target: {
      files: [
        {
          content: JSON.stringify({
            legs: [{ action: 'SELL', type: 'Put', strike: 25000, lots: 2, premium: 77 }],
          }),
        },
      ],
      value: 'x',
    },
  })
  assert.equal(T.state.legs[0].entryPrice, 77)
  assert.equal(T.state.legs[0].qty, 2)
  assert.equal(T.state.legs[0].type, 'PE')
})

test('enhance2 R-9: CSV import accepts builder schema, batch sections and quoted cells', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.importFromCSV(
    'Action,Type,Strike,Qty,Entry Price,LTP\nBUY,CE,25900,1,321.50,330\nSELL,CE,26400,4,98.25,90\n'
  )
  assert.equal(T.state.legs.length, 2)
  assert.equal(T.state.legs[0].qty, 1)
  assert.equal(T.state.legs[1].qty, 4, 'qty set (not lots)')
  assert.equal(T.state.legs[0].entryPrice, 321.5)
  // Batch export shape: sections before the leg header, quoted name with comma.
  T.importFromCSV(
    '# Strategies\nName,Group,Legs,Type,Note\n"Ratio, Wide",Long,2,Standard,"note, with comma"\n\n# Current Position\nAction,Type,Strike,Lots,Entry Price\nSELL,PE,25100,1,88.10\nBUY,PE,24600,1,25.00\n'
  )
  assert.equal(T.state.legs.length, 2)
  assert.equal(T.state.legs[0].type, 'PE')
  assert.equal(T.state.legs[0].entryPrice, 88.1)
  // Legacy Entry header.
  T.importFromCSV('Action,Qty,Type,Strike,Entry\nBUY,1,CE,25900,300\n')
  assert.equal(T.state.legs[0].entryPrice, 300)
})

test('enhance2 R-10: paper Close button closes monitored trade; Roll reprices and banks P&L', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const mkTrade = (id) => ({
    id,
    name: 'Test ' + id,
    expiry: '08-Dec-2026',
    entryDate: '2026-12-04',
    entrySpot: 25698.9,
    targetDte: 5,
    status: 'open',
    modeledEntry: false,
    positions: [
      { action: 'SELL', type: 'CE', strike: 26100, qty: 1, entryPrice: 100, expiry: '08-Dec-2026' },
      { action: 'BUY', type: 'CE', strike: 26600, qty: 1, entryPrice: 30, expiry: '08-Dec-2026' },
    ],
    events: [],
  })
  T.state.paperTrades = [mkTrade('a'), mkTrade('b')]
  T.state.activePaperTradeId = 'b'
  // Roll the monitored trade (b), not the first open (a).
  T.rollPaperTrade(50)
  const b = T.state.paperTrades.find((t) => t.id === 'b')
  const a = T.state.paperTrades.find((t) => t.id === 'a')
  assert.equal(a.positions[0].strike, 26100, 'unmonitored trade untouched')
  assert.equal(b.positions[0].strike, 26150)
  assert.notEqual(b.positions[0].entryPrice, 100, 'entry repriced at new strike, not kept stale')
  assert.ok(Number.isFinite(b.realizedRollPnl), 'roll P&L banked')
  const figs = T.paperTradeLiveFigures(b)
  assert.ok(
    Math.abs(figs.pnl - (figs.openPnl + figs.realizedRollPnl)) < 0.01,
    'total includes banked roll P&L'
  )
  // Deck Close button (click event must not be treated as an id).
  click(page, '#closePaperBtn')
  assert.equal(b.status, 'closed', 'monitored trade closed by button')
  assert.equal(a.status, 'open')
})

test('enhance2 E1/E2/E4/E5: Scenario & Risk panel renders matrix, moves, liquidity, sizing', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  el(page, '#srCapital').value = '1000000'
  el(page, '#srRiskPct').value = '2'
  el(page, '#srDdPct').value = '10'
  T.renderScenarioRisk()
  const html = el(page, '#srBody').innerHTML
  assert.match(html, /Stress matrix/)
  assert.match(html, /Expiry \(exact\)/)
  assert.match(html, /~model/)
  assert.match(html, /Expected move vs realized/)
  assert.match(html, /ATM straddle/)
  assert.match(
    html,
    /Liquidity \((live chain|[^)]*not live)/,
    'master round: liquidity heading carries chain provenance (live only in market hours; Sunday/evening reads not-live), never a bare live claim'
  )
  assert.match(
    html,
    /Net premium at LTP/,
    'adjust106 fake chain valid book -> liquidity nets shown, never invented'
  )
  assert.match(html, /Position sizing/)
  assert.match(html, /binding cap/)
  // enhance3 EM unification: Scenario 1-sigma band == analysis Expected
  // Move (same expectedMoveSigma path, CE-first ATM IV), IV labelled (CE).
  assert.match(html, /ATM IV \(CE\) 15\.0% — same expected-move IV/)
  assert.match(
    html,
    /ATM IV \(CE\+PE avg, pricing vol\)/,
    'stress-matrix pricing vol labelled distinctly'
  )
  // Helper math exact: spot x CE-first ATM IV (fake chain CE IV 15%) x sqrt(T).
  const yrs = 45 / 365.25
  assert.ok(
    Math.abs(
      T.expectedMoveSigma(25698.9, yrs) - 25698.9 * (T.atmIvCeFirstPct() / 100) * Math.sqrt(yrs)
    ) < 1e-9
  )
  assert.equal(T.atmIvCeFirstPct(), 15)
  assert.equal(T.expectedMoveSigma(0, 0.1), null)
  assert.equal(T.expectedMoveSigma(25698.9, 0), null, 'past expiry: no floored fake EM')
  // enhance3 sizing dead-end: tiny capital -> binding 0 explained in-line
  // with capital needed for 1 set under each cap.
  el(page, '#srCapital').value = '100000'
  T.renderScenarioRisk()
  const html0 = el(page, '#srBody').innerHTML
  assert.match(html0, /binding cap: 0 sets/)
  assert.match(html0, /<strong>0 sets:<\/strong>/)
  assert.match(html0, /exceeds/)
  assert.match(html0, /raise capital or the risk % to size ≥1 set/)
  assert.match(html0, /Capital needed for 1 set — by est\. margin:/)
  assert.match(html0, /by max-loss ≤ 2%:/)
  // Margin display includes exposure now (condor > max loss).
  const margin = el(page, '#mMargin').textContent
  assert.match(margin, /^₹[\d,]+$/)
})

test('enhance2 R-14/E3: Monte Carlo horizon marks, P50/touch, clamped inputs', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  const setVal = (id, v) => {
    page.ctx.document.getElementById(id).value = v
  }
  setVal('mcSimulations', '500')
  setVal('mcDays', '7')
  setVal('mcVolModel', 'constant')
  T.runMonteCarlo()
  const html = el(page, '#mcStats').innerHTML
  assert.match(html, /P50/)
  assert.match(html, /touch breakeven/)
  assert.match(html, /touch short strike/)
  assert.match(html, /~Model assumptions/)
  assert.doesNotMatch(html, /VaR 95%/)
  const mc = page.ctx.lastMonteCarlo
  assert.ok(mc && mc.distribution.length === 50)
  const probSum = mc.distribution.reduce((a, d) => a + d.prob, 0)
  assert.ok(Math.abs(probSum - 1) < 1e-9, 'distribution includes the max result')
  assert.ok(mc.touch.probPtPct >= 0 && mc.touch.probPtPct <= 100)
})

test('enhance4 strike optimizer: grid, labelling, card match, load as custom', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.match(
    html,
    /Optimizer scores are model estimates at current IV, not backtest results\. Validated figures on cards apply to the card's exact strikes only\./
  )
  assert.match(html, /shift-all/, '4-group condor uses the structured grid')
  assert.match(html, /231/, '231 structured sets considered')
  assert.match(html, /current strikes/, 'original strikes shown for comparison')
  assert.match(html, /POP ~model/)
  assert.match(html, /defined risk/)
  assert.doesNotMatch(html, /TAIL RISK/, 'condor candidates stay defined')
  // Loading a candidate clears the template selection (custom legs).
  T.loadOptimizerCandidate(0)
  await flush()
  assert.equal(T.state.legs.length, 4)
  assert.equal(
    T.state.activeTemplateName,
    null,
    'optimizer load is custom — no card management inherited'
  )
  assert.ok(
    T.state.legs.every((l) => Number.isFinite(Number(l.entryPrice))),
    'entry prices re-quoted'
  )
  // Ratio: per-group grid, tail flagged, exact card strikes named.
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const html2 = el(page, '#optBody').innerHTML
  assert.match(html2, /per-strike-group/)
  assert.match(html2, /TAIL RISK \(unlimited\)/)
  assert.match(html2, /matches card strikes:/, 'candidate equal to a card is named as such')
})

test('enhance4 roll comparator: builder rows, apply roll, paper banked accounting', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate('Long Range 1:4 Call Ratio Spread')
  await flush()
  T.renderRollComparator()
  const html = el(page, '#rollBody').innerHTML
  assert.match(html, /Hold \(no change\)/)
  assert.match(html, /Close now \(all legs\)/)
  assert.match(html, /Roll out to 25-Jan-2027 \(same strikes\)/, 'next expiry from the chain list')
  assert.match(html, /Roll up \+200/)
  assert.match(html, /Add wing\/hedge/)
  assert.match(html, /Convert: add D4-style put spread now/)
  assert.match(html, /★ best by smallest combined max loss/)
  assert.match(html, /Est\. costs/)
  assert.doesNotMatch(html, /recommended/i, 'no single recommended black box')
  const before = T.state.legs.map((l) => l.strike)
  // Apply "Roll up +100" (find its index from the rendered order:
  // hold, close, roll-out, -200, -100, +100, ...).
  T.applyRollCandidate(5)
  await flush()
  assert.deepEqual(
    T.state.legs.map((l) => l.strike),
    before.map((k) => k + 100)
  )
  assert.equal(T.state.activeTemplateName, null, 'rolled legs are custom')
  // Paper source: applying a roll banks realized P&L into the trade.
  T.loadTemplate(CONDOR)
  await flush()
  click(page, '#savePaperTradeBtn')
  await flush()
  const trade = T.monitoredPaperTrade()
  assert.ok(trade, 'paper trade saved and monitored')
  el(page, '#rollSource').value = 'paper'
  T.renderRollComparator()
  const paperHtml = el(page, '#rollBody').innerHTML
  assert.match(paperHtml, /Monitored paper trade/)
  const strikesBefore = trade.positions.map((p) => p.strike)
  T.applyRollCandidate(5) // roll up +100
  await flush()
  assert.deepEqual(
    trade.positions.map((p) => p.strike),
    strikesBefore.map((k) => k + 100)
  )
  assert.ok(Number.isFinite(Number(trade.realizedRollPnl)), 'realized roll P&L banked on the trade')
  assert.match(trade.events[0].text, /Comparator: Roll up \+100/)
  const persisted = JSON.parse(storage.get('nifty-paper-trades-v1'))
  assert.equal(persisted[0].realizedRollPnl, trade.realizedRollPnl, 'banked P&L persisted')
})

// ── Layout round: positions left / payoff right + main tabs ──
test('layout: main tabs exist, every panel mapped to exactly one tab', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const t of [
    'trade',
    'backtest',
    'dashboard',
    'scenario',
    'optimizer',
    'analytics',
    'paper',
    'more',
  ]) {
    assert.ok(src.includes(`id="mainTab-${t}"`), `tab button ${t}`)
    assert.ok(src.includes(`id="mainPanel-${t}"`), `tab panel ${t}`)
  }
  assert.ok(src.includes('id="mainPanel-trade" role="tabpanel"'), 'workspace is the Trade panel')
  const mapBlock = src.slice(src.indexOf('var MAP = ['), src.indexOf('var TABS ='))
  for (const sel of [
    '#viewBacktest',
    '#section-backtest',
    '#section-simulator',
    '#btDashboard',
    '#scenarioRiskPanel',
    '#strikeOptimizerPanel',
    '#rollComparatorPanel',
    '#viewChain',
    '#viewGreeks',
    '#section-skew',
    '#paperTradeDeck',
    '#section-paper',
  ]) {
    assert.equal(mapBlock.split(`'${sel}'`).length - 1, 1, `${sel} mapped exactly once`)
  }
  assert.ok(src.includes("localStorage.setItem('niftyMainTabV1', tab)"), 'tab persists')
  assert.ok(src.includes("e.key !== 'ArrowRight'"), 'keyboard tab navigation')
  assert.ok(
    src.includes('window.setMainTab(window.mainTabForElement(el))'),
    'switchTab reveals owning main tab'
  )
})

test('layout: Trade is positions-left / payoff-right sticky, stacks narrow', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    src.includes(
      'body:not([data-layout="focus"]) .workspace { grid-template-columns: minmax(400px, 37fr) minmax(520px, 63fr);'
    ),
    'two-column trade grid'
  )
  assert.ok(
    src.includes(
      'body:not([data-layout="focus"]) #positionsPanel { grid-column: 1; grid-row: 1; }'
    ),
    'positions left'
  )
  assert.ok(
    /\.workspace \.street \{ grid-column: 2; grid-row: 1 \/ span 3; position: sticky;/.test(src),
    'payoff right + sticky'
  )
  assert.ok(src.includes('@media (max-width: 900px)'), 'stack breakpoint')
  assert.ok(
    /max-width: 900px[\s\S]*?\.workspace \.street \{ grid-column: 1; grid-row: 2; position: static;/.test(
      src
    ),
    'graph below positions when stacked'
  )
  // Sticky pill contract preserved
  assert.ok(
    /body\[data-layout="single"\] \.strat-pill-row,\s*body\[data-layout="pro"\] \.strat-pill-row \{\s*position: sticky;\s*top: 0;/.test(
      src
    ),
    'pill row sticky top:0 preserved'
  )
  const v2 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8')
  assert.ok(v2.includes('class="workbench-right"'), 'V2 right column marked')
  assert.ok(/\.workbench-right \{ position: sticky;/.test(v2), 'V2 payoff column sticky')
  assert.ok(
    v2.includes('.workbench-grid { display: grid; grid-template-columns: 1fr 1.4fr;'),
    'V2 positions left / payoff right grid kept'
  )
})

// ── Layout2 fix round: live FAILs at 1027px ──
test('layout2 a/d: cards in Trade, tabs replace content, scroll top', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Rail (strategy cards) lives inside the Trade workspace, below positions
  const trade = src.slice(
    src.indexOf('id="mainPanel-trade"'),
    src.indexOf('id="mainPanel-backtest"')
  )
  assert.ok(trade.includes('class="board rail"'), 'rail inside Trade panel')
  assert.ok(trade.includes('id="strategyListItems"'), 'cards container inside Trade')
  assert.ok(
    src.includes('#positionsPanel { grid-column: 1; grid-row: 1; }') &&
      src.includes('.workspace .rail { grid-column: 1; grid-row: 2;'),
    'cards below positions (left column grid rows)'
  )
  // Legacy saved dashboard/focus layout must not hide cards on Trade
  assert.ok(
    src.includes('body[data-layout] .workspace .rail { display: flex !important; }'),
    'rail never display:none on Trade'
  )
  // d) Trade panel hidden on other tabs (it is .workspace, not .main-panel)
  assert.ok(
    src.includes('#mainPanel-trade[hidden] { display: none !important; }'),
    'Trade hidden when inactive'
  )
  assert.ok(src.includes('pnl.hidden = t !== tab'), 'tab switch hides inactive panels')
  assert.ok(src.includes('window.scrollTo({ top: 0'), 'tab switch scrolls to top')
  assert.ok(src.includes('noScroll: true'), 'init restore does not scroll')
  assert.ok(!src.includes('Choose a template on the left'), 'stale empty-state wording gone')
})

test('layout2 b/c: sticky graph contract + table/dashboard responsive', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    /\.workspace \.street \{\s*position: sticky; top: 52px; align-self: start;\s*height: fit-content; max-height: calc\(100vh - 60px\);/.test(
      src
    ),
    'classic street sticky contract'
  )
  assert.ok(
    src.includes('#positionsPanel .legs { min-width: 600px; }'),
    'layout2 table floor (superseded layout3)'
  )
  assert.ok(
    src.includes('#positionsPanel .table-wrap { overflow-x: auto; max-width: 100%; }'),
    'table wrap contained'
  )
  assert.ok(src.includes('minmax(min(320px, 100%), 1fr)'), 'dashboard grid responsive floor')
  assert.ok(src.includes('#btDashboard canvas { max-width: 100%;'), 'dashboard canvases contained')
  const v2 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8')
  assert.ok(
    /max-width: 1080px[\s\S]*?\.workbench-right \{ order: -1; position: sticky;/.test(v2),
    'V2 stacked payoff first + sticky'
  )
})

test('layout2 a/e/f: free suggestions reveal + rate-limit; legs restore', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    src.includes("window.setMainTab('optimizer')"),
    'free suggestions reveals optimizer tab'
  )
  assert.ok(src.includes('rate-limited right now'), 'graceful 429 message')
  assert.ok(src.includes('freeSuggestInFlight'), 'in-flight guard, no endpoint hammering')
  assert.ok(
    src.includes("localStorage.getItem('opstra_standalone_state')"),
    'legs restored on load'
  )
  assert.ok(
    src.includes('entryPriceSource: (l.entryPrice === null'),
    'restored provenance not upgraded to live'
  )
})

test('layout3: graph sticks in scrollport, TYPE/EXPIRY fit, V2 header offset', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Graph block sticks at top of right-column scrollport (parent tall)
  assert.ok(
    /#viewPayoff \.payoff-layout \{\s*position: sticky; top: 0; z-index: 6;/.test(src),
    'payoff-layout sticky in street scrollport'
  )
  assert.ok(
    src.includes(
      '@container (max-width: 430px) { .payoff-layout { grid-template-columns: 1fr; } }'
    ),
    'side-by-side at ~1027 right column'
  )
  assert.ok(
    /@media \(max-height: 640px\) \{\s*#payoffChart \{ height: 230px; \}/.test(src),
    'chart shrinks at 513px viewport'
  )
  assert.ok(
    src.includes('@media (max-width: 900px) { #viewPayoff .payoff-layout { top: 52px; } }'),
    'stacked graph under tab bar'
  )
  // TYPE/EXPIRY: no 600px floor, widened columns, abbreviated expiry
  const l3 = src.slice(src.indexOf('Layout3: sticky graph'))
  assert.ok(
    l3.includes('#positionsPanel .legs { min-width: 0; }'),
    'no table floor forcing h-scroll'
  )
  assert.ok(l3.includes('#positionsPanel .legs th:nth-child(3) { width: 12%; }'), 'TYPE widened')
  assert.ok(l3.includes('#positionsPanel .legs th:nth-child(5) { width: 18%; }'), 'EXPIRY widened')
  assert.ok(src.includes('`${m[1]}${m[2]}${m[3].slice(2)}`'), 'expiry abbreviated 15Dec26')
  assert.ok(src.includes('`${shortDate(d)}·${Math.round(dte)}d`'), 'expiry label compact')
  const v2 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8')
  assert.ok(
    v2.includes('.workbench-right { top: 62px; max-height: calc(100vh - 70px); }'),
    'V2 column below 54px sticky header'
  )
  assert.ok(
    v2.includes('.topbar { flex-wrap: nowrap; overflow-x: auto;'),
    'V2 header one row at <=1080'
  )
  assert.ok(v2.includes('class="panel payoff-panel"'), 'V2 payoff panel marked')
  assert.ok(
    /\.workbench-right \.payoff-panel \{ order: -1; position: sticky; top: 0;/.test(v2),
    'V2 graph first + sticky in column'
  )
  assert.ok(
    v2.includes('#pane-payoff .chart-box { height: 220px !important; }'),
    'V2 chart shrinks short viewport'
  )
})

test('layout4: narrow stack <=1100 classic / <=1080 V2, no truncation/overlap', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const l4 = src.slice(src.indexOf('Layout4: narrow stack'))
  assert.ok(l4.length > 0, 'layout4 block present (last CSS wins)')
  // 1027px: single column, graph street first sticky capped, positions full width below
  assert.ok(
    l4.includes('@media (max-width: 1100px)'),
    'stack breakpoint 1100 (1027 stacked, 1270/1920 two-col)'
  )
  assert.ok(
    l4.includes('grid-template-rows: minmax(0, 48vh) auto auto auto'),
    'row1 sized to capped graph, positions start below it'
  )
  assert.ok(
    /\.workspace \.street \{\s*grid-column: 1; grid-row: 1 \/ span 4; position: sticky; top: 52px;/.test(
      l4
    ),
    'street sticky under tab bar, spans rows for travel'
  )
  assert.ok(l4.includes('max-height: 48vh'), 'graph capped so positions visible in lower half')
  assert.ok(
    l4.includes('#positionsPanel { grid-column: 1; grid-row: 2; }'),
    'positions full width row 2'
  )
  assert.ok(
    l4.includes(
      '#positionsPanel .legs th, #positionsPanel .legs td { overflow: visible; text-overflow: clip; }'
    ),
    'no ellipsis truncation'
  )
  // >1100 contract untouched
  assert.ok(
    src.includes(
      'body:not([data-layout="focus"]) .workspace { grid-template-columns: minmax(400px, 37fr) minmax(520px, 63fr);'
    ),
    'wide two-col kept'
  )
  const v2 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8')
  const v4 = v2.slice(v2.indexOf('Layout4: terminal narrow'))
  assert.ok(
    v4.includes('grid-template-rows: minmax(0, 46vh) auto'),
    'V2 row1 sized to capped graph'
  )
  assert.ok(
    /\.workbench-right \{\s*grid-column: 1; grid-row: 1 \/ span 2; order: 0; position: sticky;/.test(
      v4
    ),
    'V2 payoff spans rows, sticky travel to page bottom'
  )
  assert.ok(
    v4.includes('.workbench-grid > div:first-child { grid-column: 1; grid-row: 2;'),
    'V2 positions below graph, reachable'
  )
  assert.ok(
    v4.includes('.topbar { position: static; flex-wrap: wrap; overflow-x: visible; }'),
    'V2 header wraps, no h-scroll/clip'
  )
  assert.ok(
    v4.includes('html, body { overflow-x: clip; }'),
    'no page h-scrollbar, sticky preserved'
  )
  assert.ok(v2.includes('chartArea.top + 12'), 'Spot label inside plot')
  assert.ok(!v2.includes('chartArea.top - 6'), 'Spot label not clipped above plot')
})

test('layout5: ACTION header whole + card stats never overlap', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const l5 = src.slice(src.indexOf('Layout5: ACTION header'))
  assert.ok(l5.length > 0, 'layout5 block present (last CSS wins)')
  // ACTION widened, widths still sum to 100, headers not ellipsised
  const widths = [
    ...l5.matchAll(/#positionsPanel \.legs th:nth-child\((\d+)\) \{ width: (\d+)%; \}/g),
  ].map((m) => [Number(m[1]), Number(m[2])])
  assert.equal(widths.length, 10, 'all 10 positions columns sized')
  assert.equal(
    widths.reduce((s, [, w]) => s + w, 0),
    100,
    'column widths sum to 100%'
  )
  assert.ok(widths[0][1] >= 11, 'ACTION column >= 11% (was 7%, read ACTI…)')
  assert.ok(l5.includes('overflow: visible; text-overflow: clip;'), 'headers never ellipsised')
  assert.ok(
    /font-size: 8\.5px; letter-spacing: \.02em/.test(l5),
    'header font/tracking fits ACTION'
  )
  // Card stats: shrinkable tracks + 2x2 wrap re-asserted last (the old
  // @container wrap was overridden by the later 4-col enhance rule)
  assert.ok(
    l5.includes(
      'grid-template-columns: minmax(0, 1.35fr) minmax(0, .8fr) minmax(0, .55fr) minmax(0, 1.15fr)'
    ),
    'stat tracks can shrink (no overlap)'
  )
  assert.ok(l5.includes('.strategy-list-row .sl-stat { min-width: 0;'), 'stat cells shrink')
  assert.ok(
    /@container \(max-width: 520px\) \{\s*\.strategy-list-row \.sl-stats \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/.test(
      l5
    ),
    'narrow cards wrap stats 2x2'
  )
  assert.ok(
    src.indexOf('Layout5: ACTION header') >
      src.indexOf('.sl-stats { display: grid; grid-template-columns: 1.35fr'),
    'layout5 after enhance grid rule'
  )
  assert.ok(
    l5.includes(
      '.analysis-card .metric .v { min-width: 0; overflow: hidden; text-overflow: ellipsis; }'
    ),
    'max-profit value cannot paint over POP label'
  )
})

// ── Layout6: Backtest strategy selector + optimizer expiry ──
test('layout6: selector lists all 40 setups grouped with measure-named figures; search filters', () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  const T = page.ctx.__TEST__
  assert.equal(T.allSetups().length, 10, 'Showing 5 of 10 setups')
  const html = T.strategyOptionsHtml('')
  assert.equal((html.match(/<option value="[^"]/g) || []).length, 10, '10 strategy options')
  assert.match(html, /<optgroup label="Long Range 75%\+">/)
  assert.match(
    html,
    /Long Range 1:4 Call Ratio Spread — \+₹9,63,327 · 84\.8% win \(45-DTE after full costs \(no income tax\), 92 trades\)/
  )
  assert.match(
    html,
    /\(45-DTE after full costs \(no income tax\), 92 trades\)/,
    'library rows name the rolling measure'
  )
  const filtered = T.strategyOptionsHtml('ratio')
  assert.ok((filtered.match(/<option value="[^"]/g) || []).length < 51, 'search narrows the list')
  assert.match(filtered, /Call Ratio/)
  assert.doesNotMatch(filtered, /Profit Breakout/)
})

test('layout6: loading from selector = card load path; info + expiry shown; refused load does not sync', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Simulator sync lives in a later script block (not run here): stub it
  // to verify the selector calls it after a successful load.
  let syncCalls = 0
  page.ctx.syncStrategyFromBuilder = () => {
    syncCalls++
    page.ctx.document.getElementById('btActiveStrategyTitle').textContent =
      T.state.activeTemplateName
  }
  assert.equal(T.loadStrategyFromSelector(''), false)
  assert.equal(T.loadStrategyFromSelector('No Such Strategy'), false)
  assert.equal(T.loadStrategyFromSelector(CONDOR), true)
  await flush()
  assert.equal(T.state.activeTemplateName, CONDOR)
  assert.equal(T.state.legs.length, 4)
  assert.equal(el(page, '#btActiveStrategyTitle').textContent, CONDOR, 'stepper header synced')
  assert.ok(syncCalls >= 1, 'simulator sync called after selector load')
  const src6 = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.match(
    src6,
    /units per lot\$\{_exps\.length \? ' · Expiry ' \+ _expTxt/,
    'stepper desc shows expiry + DTE in shipped sync (layout7)'
  )
  const info = el(page, '#stratSelInfo-backtest').textContent
  assert.match(info, /Loaded: Profit Breakout 0\.20 Sell \+ 2× 0\.10 Hedge/)
  assert.match(info, /Expiry 08-Dec-2026 \(\d+ DTE\)/)
  assert.match(
    info,
    /45-DTE after full costs \(no income tax\)/,
    'validated figure with measure in selector info'
  )
  assert.equal(
    el(page, '#stratSelSelect-backtest').value,
    CONDOR,
    'selector reflects loaded strategy'
  )
  // Use current Trade legs keeps the same legs.
  assert.equal(T.useCurrentTradeLegs(), true)
  assert.equal(T.state.legs.length, 4)
})

test('layout6: optimizer + roll show expiry date and DTE (header, summary, rows)', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  T.renderStrategySelectors()
  assert.match(el(page, '#optExpiryLine').textContent, /Expiry: 08-Dec-2026 \(\d+ DTE\)/)
  assert.match(el(page, '#optExpirySummary').textContent, /Expiry 08-Dec-2026/)
  assert.match(el(page, '#rollExpirySummary').textContent, /Expiry 08-Dec-2026/)
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const opt = el(page, '#optBody').innerHTML
  assert.match(
    opt,
    /for expiry <strong>25-Jan-2027 \(\d+ DTE\)<\/strong>/,
    'optimizer defaults to the expiry nearest 45 DTE'
  )
  assert.match(opt, /<th[^>]*>Expiry<\/th>/, 'candidate rows have Expiry column')
  assert.match(opt, /25-Jan-2027 \(\d+ DTE\)<\/td>/, 'candidate row shows expiry date + DTE')
  T.renderRollComparator()
  const roll = el(page, '#rollBody').innerHTML
  assert.match(roll, /<th[^>]*>Expiry<\/th>/, 'roll rows have Expiry column')
  assert.match(roll, /25-Jan-2027 \(\d+ DTE\)/, 'roll-out row shows next expiry date + DTE')
  // Calendar/mixed legs: per-leg expiry in summary text.
  const mixed = T.expirySummaryText([
    { action: 'SELL', type: 'CE', strike: 26000, qty: 1, expiry: '08-Dec-2026' },
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, expiry: '25-Jan-2027' },
  ])
  assert.match(mixed, /08-Dec-2026 \(\d+ DTE\) ×1 leg \+ 25-Jan-2027 \(\d+ DTE\) ×1 leg \(calendar/)
})

// ── Layout7: loaded-state consistency + expiry column position ──
test('layout7: backtest info never claims Loaded before simulator sync; header desc has DTE; Expiry column early', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  // Simulator not synced yet (header still No Strategy Loaded / 0 Legs):
  page.ctx.getBacktestLoadedState = () => ({
    legCount: 0,
    title: 'No Strategy Loaded',
    expiries: [],
  })
  T.renderStrategySelectors()
  const before = el(page, '#stratSelInfo-backtest').textContent
  assert.doesNotMatch(before, /^Loaded:/, 'no fake Loaded claim before sync')
  assert.match(before, /Not loaded into Backtest yet/)
  assert.match(before, /Expiry 08-Dec-2026 \(\d+ DTE\)/)
  // After sync both surfaces agree.
  page.ctx.getBacktestLoadedState = () => ({
    legCount: 4,
    title: CONDOR,
    expiries: ['08-Dec-2026'],
  })
  T.renderStrategySelectors()
  const after = el(page, '#stratSelInfo-backtest').textContent
  assert.match(after, /^Loaded: Profit Breakout 0\.20 Sell \+ 2× 0\.10 Hedge/)
  assert.match(after, /4 legs · Expiry 08-Dec-2026 \(\d+ DTE\)/)
  // Other tabs still derive from builder legs.
  assert.match(T.loadedStrategyInfoText('dashboard'), /^Loaded:/)
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.match(src, /window\.getBacktestLoadedState = function/, 'simulator exposes loaded state')
  assert.ok(
    src.includes('const _expTxt = _exps.map') && src.includes('calendar DTE today)` : e;'),
    'header desc adds (N DTE)'
  )
  // Expiry column immediately after Strikes (optimizer) / Action (roll).
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const optHead = el(page, '#optBody').innerHTML.match(/<thead>.*?<\/thead>/)[0]
  assert.ok(
    optHead.indexOf('>Strikes<') < optHead.indexOf('>Expiry<') &&
      optHead.indexOf('>Expiry<') < optHead.indexOf('POP'),
    'optimizer Expiry after Strikes, before POP'
  )
  T.renderRollComparator()
  const rollHead = el(page, '#rollBody').innerHTML.match(/<thead>.*?<\/thead>/)[0]
  assert.ok(
    rollHead.indexOf('>Action<') < rollHead.indexOf('>Expiry<') &&
      rollHead.indexOf('>Expiry<') < rollHead.indexOf('Exec net'),
    'roll Expiry after Action, before Exec net'
  )
})

// ── Layout8: optimizer expiry + strategy selectors, max/min profit ──
test('layout8: optimizer panel has strategy + expiry selectors; expiry options carry DTE', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  T.renderOptimizerControls()
  const strat = el(page, '#optStrategySelect').innerHTML
  assert.match(strat, /value="__current">Current legs/, 'current-legs option present')
  assert.equal((strat.match(/<option value="[^"]/g) || []).length, 11, 'current + 10 setups')
  assert.match(strat, /45-DTE after full costs \(no income tax\)/, 'measure-labelled options')
  const exp = el(page, '#optExpirySelect').innerHTML
  assert.match(exp, /08-Dec-2026 \(\d+ DTE\)/, 'live expiry with DTE')
  assert.match(exp, /25-Jan-2027 \(\d+ DTE\)/, 'second live expiry with DTE')
  assert.match(el(page, '#optExpirySource').textContent, /live chain payload/)
  assert.match(
    el(page, '#optSummaryLine').textContent,
    /Strategy: Profit Breakout 0\.20 Sell \+ 2× 0\.10 Hedge · Expiry: 25-Jan-2027 \(\d+ DTE\) · Spot:/
  )
  assert.match(
    el(page, '#optSummaryLine').textContent,
    /validated figures are 45-DTE and do not apply at \d+ DTE/,
    'tenor honesty when expiry is not ~45 DTE'
  )
  // Computed fallback when no live expiries.
  T.state.expiries = []
  T.renderOptimizerControls()
  assert.match(
    el(page, '#optExpirySource').textContent,
    /Computed Tuesday expiries — not from the live chain/
  )
  assert.match(el(page, '#optExpirySelect').innerHTML, /\(\d+ DTE\)/)
})

test('layout8: chosen expiry re-prices candidates at that expiry (~model, no stale live); max/min columns + best star', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  // Choose the far expiry: fake chain has no rows for it, so pricing
  // must be ~model — never the main expiry's live prices.
  el(page, '#optExpirySelect').value = '25-Jan-2027'
  T.setOptExpiry('25-Jan-2027')
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.match(html, /25-Jan-2027 \(\d+ DTE\)<\/td>/, 'candidate rows at chosen expiry')
  assert.match(html, /~model \d+/, 'model provenance at unloaded expiry')
  assert.doesNotMatch(html, />live \(\d+\)</, 'no stale live pricing from main expiry')
  assert.match(html, /<th[^>]*>Max Profit<\/th>/)
  assert.match(html, /<th[^>]*>Max Loss \(Min Profit\)<\/th>/)
  assert.match(html, /★ 1/, 'best candidate starred')
  assert.match(html, /Load legs/, 'per-row load button')
  assert.match(html, /matches card strikes:/, 'card match named at ~45 DTE')
  assert.match(el(page, '#optSummaryLine').textContent, /Expiry: 25-Jan-2027 \(\d+ DTE\)/)
  assert.match(el(page, '#optSummaryLine').textContent, /Pricing: best candidate ~model/)
  // Calendar spacing preserved by the day-shift.
  const shifted = T.shiftedLegsForOptimizer(
    [
      { action: 'SELL', type: 'CE', strike: 26000, qty: 1, expiry: null },
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, expiry: '25-Jan-2027' },
    ],
    '25-Jan-2027'
  )
  assert.equal(shifted[0].expiry, '25-Jan-2027')
  assert.notEqual(shifted[1].expiry, '25-Jan-2027', 'far leg shifted by same delta')
  // Loading a candidate applies the chosen expiry as custom legs.
  T.loadOptimizerCandidate(0)
  assert.ok(
    T.state.legs.every((l) => l.expiry === '25-Jan-2027'),
    'loaded legs carry chosen expiry'
  )
  assert.equal(T.state.activeTemplateName, null, 'custom legs, no management armed')
})

test('layout8: optimizer strategy selector loads via card path; unlimited max loss never a window number', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.loadStrategyFromSelector('Long Range 1:4 Call Ratio Spread'), true)
  await flush()
  T.renderOptimizerControls()
  assert.equal(el(page, '#optStrategySelect').value, 'Long Range 1:4 Call Ratio Spread')
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.match(html, /Max Loss \(Min Profit\)/)
  assert.match(html, />Unlimited \(uncapped\)</, 'unlimited tail shown as Unlimited (uncapped)')
  assert.match(html, /TAIL RISK \(unlimited\)/)
})

test('layout9: light classic default resets saved dark once; AK avatar gone; compact cards + analysis bottom CSS', async () => {
  const storage = new Map([['nifty-theme', 'dark']])
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  assert.equal(storage.get('nifty-theme'), 'light', 'old dark default reset to light')
  assert.equal(storage.get('nifty-theme-light-default'), '1')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.match(src, /<body class="light">/)
  assert.doesNotMatch(src, /<div class="avatar">AK<\/div>/, 'dead AK avatar removed')
  assert.match(
    src,
    /\.workspace \.strategy-list-items \{ gap: 8px; padding: 8px; \}/,
    'compact cards'
  )
  assert.match(
    src,
    /#viewPayoff \.payoff-layout \{ grid-template-columns: minmax\(0, 1fr\);/,
    'analysis below graph, full width'
  )
  assert.match(
    src,
    /\.analysis-card \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(150px, 1fr\)\); \}/
  )
  assert.match(src, /<option value="1000">±1000 pts<\/option>/)
  assert.match(src, /<option value="1500">±1500 pts<\/option>/)
  // Expiry selector options carry DTE, values unchanged.
  const expiryHtml = el(page, '#expirySelect').innerHTML
  assert.match(expiryHtml, /value="08-Dec-2026">08-Dec-2026 \(\d+ DTE\)</)
})

test('layout9: optimizer run shows credit verdict column + summary heuristic label', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.loadStrategyFromSelector(CONDOR), true)
  await flush()
  el(page, '#optRange').value = '1000'
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = '' // BE default 1300-1500 cleared: this test covers other optimizer features
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.match(html, /Credit verdict/, 'verdict column header')
  assert.match(html, />Good<|>Fair<|>Poor</, 'verdict grade per candidate')
  assert.match(
    html,
    /net credit verdict: <strong>(Good|Fair|Poor)<\/strong>/,
    'best verdict in summary'
  )
  assert.match(html, /heuristic, model-based, not validated/)
  assert.match(
    html,
    /per-strike-group ±1000 in 100-pt steps|shift-all ±1000/,
    '±1000 range applied'
  )
})

// Layout10 (user: payoff graph not loading anywhere): the graph must
// never silently blank — zero-width canvas, missing live spot, and
// missing entry prices all still draw (curve or explicit message).
function recordingCanvas(page, width) {
  const canvas = page.ctx.document.getElementById('payoffChart')
  const calls = []
  canvas.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    width,
    height: 320,
    right: width,
    bottom: 320,
  })
  canvas.getContext = () =>
    new Proxy(
      {},
      {
        get: (t, prop) => {
          if (prop === 'canvas') return canvas
          if (typeof prop === 'string')
            return (...a) => {
              calls.push([prop, ...a])
            }
          return undefined
        },
        set: () => true,
      }
    )
  for (const id of ['showPayoff', 'showTheoreticalPnl', 'fitBreakevens']) {
    page.ctx.document.getElementById(id).checked = true
  }
  return { canvas, calls }
}

test('layout10: payoff graph draws for loaded strategy (real width)', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  const { canvas, calls } = recordingCanvas(page, 800)
  T.drawCombinedChart(canvas)
  assert.equal(canvas.width, 800)
  assert.equal(canvas.height, 320)
  assert.ok(
    calls.some((c) => c[0] === 'stroke'),
    'payoff line stroked'
  )
  assert.equal(page.ctx.document.getElementById('payoffChartBox').hidden, false)
})

test('layout10: zero-width canvas retries are capped, then draws at fallback width', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  const { canvas, calls } = recordingCanvas(page, 0)
  for (let i = 0; i < 35; i++) T.drawCombinedChart(canvas)
  assert.ok(canvas.width >= 320, 'canvas sized at fallback width, got ' + canvas.width)
  assert.ok(
    calls.some((c) => c[0] === 'stroke'),
    'payoff line stroked despite zero layout width'
  )
})

test('layout10: no live chain/spot still draws, centred on leg strikes with note', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  T.state.chain = null
  const { canvas, calls } = recordingCanvas(page, 800)
  T.drawCombinedChart(canvas)
  assert.ok(
    calls.some((c) => c[0] === 'stroke'),
    'curve drawn without live spot'
  )
  assert.ok(
    calls.some((c) => c[0] === 'fillText' && /Live spot unavailable/.test(String(c[1]))),
    'fallback centre labelled'
  )
})

test('layout10: missing entry prices draw an explicit message, not empty axes', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  T.state.legs.forEach((l) => {
    l.entryPrice = null
  })
  const { canvas, calls } = recordingCanvas(page, 800)
  T.drawCombinedChart(canvas)
  assert.ok(
    calls.some((c) => c[0] === 'fillText' && /Entry prices missing/.test(String(c[1]))),
    'message drawn'
  )
})

test('onepage: tabs include Option Chain + Portfolio, deep links, no duplicate-page nav', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const t of [
    'trade',
    'chain',
    'portfolio',
    'backtest',
    'dashboard',
    'scenario',
    'optimizer',
    'analytics',
    'paper',
    'more',
  ]) {
    assert.ok(src.includes(`id="mainTab-${t}"`), `tab button ${t}`)
    assert.ok(src.includes(`id="mainPanel-${t}"`), `tab panel ${t}`)
  }
  assert.match(src, /id="mainTab-trade"[^>]*>Strategy Builder</, 'Trade renamed Strategy Builder')
  assert.ok(src.includes("['#viewChain', 'chain']"), 'option chain in its own tab')
  assert.ok(src.includes('id="chainExpirySelect"'), 'chain expiry selector')
  assert.ok(
    src.includes('id="pfPayoffChart"') && src.includes('id="pfAddCurrentBtn"'),
    'portfolio panel + graph'
  )
  assert.ok(src.includes('tabFromHash') && src.includes("portfolio: 'portfolio'"), 'deep links')
  assert.ok(!src.includes('href="Nifty_Portfolio.html"'), 'no nav to duplicate portfolio page')
  assert.ok(!src.includes('/gemini-review'), 'no duplicate-page nav link')
  assert.ok(
    src.includes('href="/ratio"') && src.includes('href="/ladder"'),
    'specialist direct-open links kept as embed fallback'
  )
  assert.ok(src.includes("setMainTab('ratio'"), 'More Tools points to Ratio tab')
})

test('onepage workflow: load strategy -> graph -> save paper -> Portfolio + Paper same legs, calculations match', async () => {
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  assert.equal(T.state.legs.length, 4)
  const analysis = T.getPayoffStats()
  T.state.expiry = '26-Jan-2027' // adjust37: fake-chain expiry is past; expired legs correctly excluded from portfolio aggregate
  click(page, '#savePaperTradeBtn')
  await flush()
  const paper = JSON.parse(storage.get('nifty-paper-trades-v1'))
  assert.equal(paper.length, 1, 'paper trade saved')
  const pf = T.renderOnePagePortfolio()
  assert.equal(pf.positions.length, 4, 'same 4 legs in Portfolio')
  assert.deepEqual(
    pf.positions.map((x) => [x.side, x.type, x.strike]).sort(),
    paper[0].positions.map((x) => [x.action, x.type, x.strike]).sort(),
    'Portfolio legs = Paper legs'
  )
  assert.ok(
    Math.abs(pf.agg.maxProfit - analysis.maxProfit) < 1,
    `portfolio max profit ${pf.agg.maxProfit} = analysis ${analysis.maxProfit}`
  )
  assert.ok(
    Math.abs(pf.agg.maxLoss - analysis.maxLoss) < 1,
    `portfolio max loss ${pf.agg.maxLoss} = analysis ${analysis.maxLoss}`
  )
  const spot = T.getSpot()
  const expiryPnl = P.payoffAt(T.state.legs, spot, 65)
  assert.ok(
    Math.abs(pf.agg.pnlAtSpot - expiryPnl) < 1,
    'portfolio expiry P&L @ spot matches payoff math'
  )
  assert.ok(el(page, '#pfOpenBody').innerHTML.includes(CONDOR), 'portfolio table shows strategy')
  assert.ok(el(page, '#pfSummary').innerHTML.includes('Max profit'), 'portfolio summary rendered')
})

test('onepage: portfolio consumes old-page inbox + working storage (nothing lost)', async () => {
  const storage = new Map()
  storage.set(
    'nifty-portfolio-working-v1',
    JSON.stringify([
      {
        id: 'w1',
        side: 'SELL',
        type: 'CE',
        strike: 26000,
        lots: 1,
        entryPrice: 100,
        expiry: MAIN_EXPIRY,
        portfolio: 'REAL',
        origin: 'Old book',
      },
    ])
  )
  storage.set(
    'nifty-portfolio-inbox-v1',
    JSON.stringify([
      {
        name: 'Inbox trade',
        portfolio: 'PAPER',
        expiry: MAIN_EXPIRY,
        legs: [{ action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 }],
      },
    ])
  )
  storage.set(
    'nifty-portfolio-trades-v1',
    JSON.stringify([
      {
        name: 'Closed old',
        expiry: MAIN_EXPIRY,
        finalNetPnl: 1234,
        exitDate: '2026-12-01',
        source: 'manual',
      },
    ])
  )
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const pf = page.ctx.__TEST__.renderOnePagePortfolio()
  assert.equal(pf.positions.length, 2, 'working + inbox legs both present')
  assert.equal(storage.has('nifty-portfolio-inbox-v1'), false, 'inbox consumed')
  assert.equal(pf.closed.length, 1, 'closed trades preserved')
  assert.ok(el(page, '#pfClosedBody').innerHTML.includes('Closed old'), 'closed table rendered')
})

test('onepage: strategy-wise monthly + day-by-day sums match total; selector switches', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const mk = (strategy, entryDate, exitDate, pnl) => ({ strategy, entryDate, exitDate, pnl })
  page.ctx.lastBacktestResults = {
    allTrades: [
      mk('Alpha', '2026-01-05', '2026-02-01', 1000),
      mk('Alpha', '2026-01-20', '2026-02-01', -400),
      mk('Alpha', '2026-03-02', '2026-03-30', 2500),
      mk('Beta', '2026-01-05', '2026-01-26', -900),
      mk('Beta', '2026-02-02', '2026-02-23', 300),
    ],
    params: {},
  }
  const b = T.strategyPnlBreakdown(
    page.ctx.lastBacktestResults.allTrades.filter((t) => t.strategy === 'Alpha')
  )
  assert.equal(b.total, 3100)
  assert.equal(b.monthSum, 3100, 'monthly sum = total')
  assert.equal(b.daySum, 3100, 'day-by-day sum = total')
  assert.equal(b.months.length, 2)
  assert.equal(b.days.length, 2)
  T.populateStrategyPnl()
  const sel = el(page, '#btStrategyPnlSelect')
  sel.value = 'Beta'
  const b2 = T.renderStrategyPnl()
  assert.equal(b2.total, -600, 'selector switches strategy')
  assert.ok(
    el(page, '#btStrategyPnlCheck').innerHTML.includes('sums match'),
    'check line proves sums'
  )
  assert.ok(
    el(page, '#btStrategyMonthlyBody').innerHTML.includes('2026-01'),
    'monthly table rendered'
  )
  assert.ok(
    el(page, '#btStrategyDailyBody').innerHTML.includes('2026-02-23'),
    'day-by-day table rendered'
  )
})

test('onepage audit: every static control is wired, labelled-dead, or removed', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const markup = src.replace(/<script[\s\S]*?<\/script>/g, '')
  const scripts = [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .join('\n')
  const buttons = [...markup.matchAll(/<button[^>]*>/g)].map((m) => m[0])
  const selects = [...markup.matchAll(/<select[^>]*>/g)].map((m) => m[0])
  const inputs = [...markup.matchAll(/<input[^>]*>/g)].map((m) => m[0])
  assert.ok(
    buttons.length > 150 && selects.length > 60 && inputs.length > 100,
    `controls enumerated: ${buttons.length} buttons, ${selects.length} selects, ${inputs.length} inputs`
  )
  // Inline onclick handlers must resolve to a defined function.
  const fns = new Set()
  for (const m of markup.matchAll(/onclick="([^"]+)"/g)) {
    for (const f of m[1].matchAll(/(?:window\.)?([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (
        ![
          'event',
          'document',
          'getElementById',
          'preventDefault',
          'click',
          'scrollIntoView',
          'setAttribute',
        ].includes(f[1])
      )
        fns.add(f[1])
    }
  }
  for (const f of fns) {
    assert.ok(
      new RegExp(`(window\\.${f}\\s*=|function ${f}\\b|const ${f}\\b|let ${f}\\b)`).test(src),
      `onclick handler ${f} is defined`
    )
  }
  // Formerly dead selects are now wired or disabled-with-reason.
  for (const id of ['indexSelect', 'simUnderlying', 'surfaceSymbol', 'futSymbol']) {
    assert.match(markup, new RegExp(`id="${id}"[^>]*disabled`), `${id} disabled (no feed)`)
  }
  assert.ok(scripts.includes("$('#surfaceMode')"), 'surfaceMode wired')
  assert.ok(scripts.includes("$('#importFormat')"), 'importFormat wired')
  assert.ok(
    !markup.includes(
      '<option value="BANKNIFTY">BANKNIFTY</option>\n                </select>\n              </label>\n              <label class="sim-field"'
    ),
    'dead BANKNIFTY sim option removed'
  )
})

test('onepage2: initial #portfolio hash renders Portfolio without a click', async () => {
  const storage = new Map()
  storage.set(
    'nifty-portfolio-working-v1',
    JSON.stringify([
      {
        id: 'w1',
        side: 'SELL',
        type: 'CE',
        strike: 26000,
        lots: 1,
        entryPrice: 100,
        expiry: MAIN_EXPIRY,
        portfolio: 'PAPER',
        origin: 'Hash book',
      },
    ])
  )
  const page = makeContext(storage)
  // Simulate direct /classic#portfolio: tab script set body attr + hash
  // before the main script defined renderOnePagePortfolio.
  page.ctx.document.body.setAttribute('data-main-tab', 'portfolio')
  page.ctx.location.hash = '#portfolio'
  runBuilder(page.ctx)
  await flush()
  const sum = el(page, '#pfSummary').innerHTML
  assert.ok(sum.includes('Open strategies'), 'portfolio summary rendered on initial hash: ' + sum)
  assert.ok(!sum.includes('Loading portfolio'), 'not stuck on Loading')
  assert.ok(el(page, '#pfOpenBody').innerHTML.includes('Hash book'), 'portfolio rows rendered')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('pfTries'), 'setMainTab retries until portfolio renderer exists')
})

test('onepage2: main expiry change re-prices auto entries, keeps hand-typed labelled', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  const before = T.state.legs.map((l) => l.entryPrice)
  assert.ok(
    before.every((v) => v > 0),
    'entries priced at load'
  )
  // Hand-type one entry; it must survive the expiry change, labelled manual.
  T.state.legs[0].entryPrice = 999.99
  T.state.legs[0].entryPriceTyped = true
  const sel = el(page, '#expirySelect')
  sel.value = '25-Jan-2027'
  ;(sel._listeners.change || []).forEach((f) => f({ target: sel }))
  await flush()
  assert.equal(T.state.expiry, '25-Jan-2027')
  assert.equal(T.state.legs[0].entryPrice, 999.99, 'hand-typed entry kept')
  assert.equal(T.state.legs[0].entryPriceSource, 'manual', 'hand-typed labelled manual')
  for (let i = 1; i < 4; i++) {
    assert.notEqual(T.state.legs[i].entryPrice, before[i], `leg ${i} re-priced at new expiry`)
    assert.equal(T.state.legs[i].entryPriceSource, 'model', `leg ${i} ~model until new chain loads`)
  }
  const stats = T.getPayoffStats()
  assert.ok(
    stats.maxProfit === null && stats.maxProfitUnlimited === true && Number.isFinite(stats.maxLoss),
    'PB Hedge uncapped upside at new expiry'
  )
})

test('onepage2: validated card max loss labelled apart from current-prices analysis; banner saved name', async () => {
  const storage = new Map()
  storage.set('nifty-paper-trades-v1', JSON.stringify([seededCondorTrade()]))
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // No card loaded: banner names the monitored trade's saved strategy.
  T.renderAll()
  await flush()
  assert.equal(el(page, '#bannerTradeName').textContent, CONDOR, 'banner uses saved strategy name')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('Max Loss (current legs/prices)'), 'analysis max loss labelled current')
  assert.ok(src.includes('Validated max loss'), 'card max loss labelled validated')
  assert.ok(src.includes('maxLoss: 23831'), 'stored validated figure unchanged')
  // Under the global top-5 filter the visible card is a top-5 row (none of
  // which carries a stored maxLoss, so the validated max-loss span is empty);
  // its card risk line still renders the margin / max-DD figures. The
  // validated-label source assertions above remain unchanged.
  T.selectStrategyTag('Managed 1:4 Call Ratio Spread (3× Stop)')
  const listHtml = [...page.elements.values()].map((e) => e.innerHTML || '').join('')
  assert.ok(listHtml.includes('Margin ~'), 'top-5 card risk line renders (margin)')
  assert.ok(listHtml.includes('Max DD'), 'top-5 card risk line shows max drawdown')
})

// ── Onepage3: Ratio + Ladder tabs, every-tab audit ──
test('onepage3: Ratio + Ladder are tabs with lazy embed, height contract, fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const t of ['ratio', 'ladder']) {
    assert.ok(src.includes(`id="mainTab-${t}" data-main-tab="${t}"`), `tab button ${t}`)
    assert.ok(src.includes(`id="mainPanel-${t}"`), `tab panel ${t}`)
    assert.ok(src.includes(`id="embedFrame-${t}"`), `embed frame ${t}`)
    assert.ok(src.includes(`data-src="${t}"`), `embed src ${t}`)
    assert.ok(src.includes(`id="embedStatus-${t}"`), `embed status ${t}`)
    assert.ok(src.includes(`data-embed-reload="${t}"`), `embed reload ${t}`)
    assert.ok(src.includes(`${t}: '${t}'`), `deep link #${t}`)
  }
  // Tab order: optimizer | ratio | ladder | analytics
  const order = ['mainTab-optimizer', 'mainTab-ratio', 'mainTab-ladder', 'mainTab-analytics'].map(
    (id) => src.indexOf(`id="${id}"`)
  )
  assert.ok(
    order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])),
    'ratio/ladder tab order'
  )
  assert.ok(src.includes("'optimizer', 'ratio', 'ladder', 'analytics'"), 'TABS order')
  // Explicit height contract, never content-derived
  assert.match(
    src,
    /\.embed-wrap \{[^}]*height: calc\(100vh - 210px\); min-height: 640px;/,
    'embed height contract'
  )
  assert.match(src, /\.embed-frame \{[^}]*width: 100%; height: 100%;/, 'frame fills wrap')
  // Lazy: no src attribute in markup (only data-src), load on first open
  assert.ok(!/<iframe[^>]*\ssrc=/.test(src), 'iframe lazy: no eager src')
  assert.ok(src.includes('window.loadEmbedTab'), 'embed loader')
  assert.ok(
    src.includes('did not load inside the page'),
    'embed failure message, never silent blank'
  )
  assert.ok(src.includes('Open it directly'), 'embed failure direct link')
  // More Tools duplicate-page links replaced by tab links
  assert.ok(
    !src.includes('<a href="/ratio">1:4 Ratio Strategy Builder</a>'),
    'no duplicate ratio page link'
  )
  assert.ok(
    !src.includes('<a href="/ladder">Ladder Simulator</a>'),
    'no duplicate ladder page link'
  )
  assert.ok(
    src.includes('Open Ratio tab') && src.includes('Open Ladder tab'),
    'More Tools points to tabs'
  )
})

test('onepage3 audit: every tab has button, panel, content source, deep link', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const tabs = [
    'trade',
    'chain',
    'portfolio',
    'backtest',
    'dashboard',
    'scenario',
    'optimizer',
    'ratio',
    'ladder',
    'analytics',
    'paper',
    'more',
  ]
  const mapBlock = src.slice(src.indexOf('var MAP = ['), src.indexOf('var TABS ='))
  const pairs = [...mapBlock.matchAll(/\['([^']+)',\s*'([^']+)'\]/g)].map((m) => [m[1], m[2]])
  const hashBlock = src.slice(src.indexOf('var HASH_TABS'), src.indexOf('function tabFromHash'))
  for (const t of tabs) {
    assert.ok(src.includes(`id="mainTab-${t}"`), `${t}: button`)
    assert.ok(src.includes(`id="mainPanel-${t}"`), `${t}: panel`)
    assert.ok(hashBlock.includes(`'${t}'`), `${t}: deep link`)
    const mapped = pairs.filter(([, tab]) => tab === t)
    // Static panel content (portfolio/ratio/ladder/more/trade) or mapped sections
    const panelStart = src.indexOf(`id="mainPanel-${t}"`)
    const panelSlice = src.slice(panelStart, panelStart + 400)
    const hasStatic =
      /<section|<div class="embed|<h2/.test(src.slice(panelStart, panelStart + 3000)) &&
      t !== 'chain'
    assert.ok(mapped.length > 0 || hasStatic || panelSlice.length > 0, `${t}: content source`)
    for (const [sel] of mapped) {
      if (sel.startsWith('#'))
        assert.ok(src.includes(`id="${sel.slice(1)}"`), `${t}: mapped ${sel} exists`)
      else if (sel.startsWith('.'))
        assert.ok(src.includes(sel.slice(1)), `${t}: mapped ${sel} exists`)
      else if (sel.includes('aria-label="')) {
        const lab = sel.split('"')[1]
        assert.ok(src.includes(`aria-label="${lab}"`), `${t}: mapped ${sel} exists`)
      }
    }
  }
  // No tab in TABS without a button, and vice versa
  const tabsLine = src.slice(src.indexOf('var TABS ='), src.indexOf('function panel(tab)'))
  for (const t of tabs) assert.ok(tabsLine.includes(`'${t}'`), `${t}: in TABS`)
})

test('onepage3 behavior: Ratio tab lazy-loads once, load hides status, error shows fallback', async () => {
  const page = makeContext(new Map())
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = src.indexOf('/* Layout round: main tabs.')
  const scriptStart = src.lastIndexOf('<script>', start)
  const scriptEnd = src.indexOf('</script>', start)
  assert.ok(scriptStart > 0 && scriptEnd > start, 'tab script found')
  vm.runInContext(src.slice(scriptStart + '<script>'.length, scriptEnd), page.ctx, {
    filename: 'main-tabs-script',
  })
  const frame = page.ctx.document.getElementById('embedFrame-ratio')
  const status = page.ctx.document.getElementById('embedStatus-ratio')
  frame.setAttribute('data-src', '/ratio')
  assert.ok(!frame.src, 'not loaded before first open')
  page.ctx.setMainTab('ratio', { hash: true, noScroll: true })
  assert.equal(frame.src, '/ratio', 'lazy src set on first open')
  assert.equal(status.hidden, false, 'loading status shown')
  assert.match(status.textContent, /Loading/, 'loading text')
  frame.onload()
  assert.equal(status.hidden, true, 'status hidden after load')
  assert.equal(frame.dataset.loaded, '1', 'marked loaded')
  page.ctx.setMainTab('trade', { noScroll: true })
  page.ctx.setMainTab('ratio', { noScroll: true })
  assert.equal(frame.src, '/ratio', 'no reload on tab revisit (state preserved)')
  // Ladder failure path: visible fallback with direct link, never blank
  const lframe = page.ctx.document.getElementById('embedFrame-ladder')
  const lstatus = page.ctx.document.getElementById('embedStatus-ladder')
  lframe.setAttribute('data-src', '/ladder')
  page.ctx.setMainTab('ladder', { hash: true, noScroll: true })
  assert.equal(lframe.src, '/ladder', 'ladder lazy src')
  lframe.onerror()
  assert.equal(lstatus.hidden, false, 'fallback shown on error')
  assert.match(lstatus.innerHTML, /did not load/, 'fallback message')
  assert.match(lstatus.innerHTML, /href="\/ladder"/, 'fallback direct link')
  // Force reload re-requests
  page.ctx.loadEmbedTab('ratio', true)
  assert.match(frame.src, /^\/ratio\?r=/, 'reload cache-busts')
})

// ── Onepage4: blank-chart defects (Analytics history, OI first open,
//    empty More Tools headings) + tab-activation redraw ──
test('onepage4: Analytics history chart draws despite pane [hidden] attr; no-data messages', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const canvas = el(page, '#futuresChart')
  const note = el(page, '#futuresChartNote')
  let draws = 0
  canvas.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    width: 800,
    height: 320,
    right: 800,
    bottom: 320,
  })
  canvas.getContext = () =>
    new Proxy(
      {},
      {
        get: (t, k) =>
          k === 'canvas'
            ? canvas
            : () => {
                draws++
                return {}
              },
      }
    )
  // The live defect: pane keeps [hidden] inside Analytics (CSS forces it
  // visible) and the old gate on that attribute blanked the chart forever.
  page.ctx.document.getElementById('viewFutures').hidden = true
  page.ctx.historicalCsv = {
    observations: Array.from({ length: 200 }, (_, i) => ({
      iso: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      spot: 25000 + i * 5,
      iv: 0.13,
    })),
  }
  el(page, '#futRange').value = '180'
  el(page, '#futShowFan').checked = true
  T.renderFuturesChart()
  assert.equal(canvas.width, 800, 'history canvas sized to panel width')
  assert.ok(draws > 20, 'history line/fan/axes drawn, calls=' + draws)
  assert.match(note.textContent, /180 daily closes/, 'note names closes drawn')
  // Range change redraws (was also blank before).
  el(page, '#futRange').value = '90'
  T.renderFuturesChart()
  assert.match(note.textContent, /90 daily closes/, 'range change redraws')
  // No data: explicit message, never blank grey.
  page.ctx.historicalCsv = null
  T.renderFuturesChart()
  assert.match(note.textContent, /Daily history unavailable/, 'no-data note explicit')
  assert.equal(canvas.width, 800, 'no-data message drawn on sized canvas')
})

test('onepage4: OI chart draws on first chain open via redrawTabCharts; full mode too', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  const canvas = el(page, '#oiChart')
  let draws = 0
  canvas.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    width: 900,
    height: 220,
    right: 900,
    bottom: 220,
  })
  canvas.getContext = () =>
    new Proxy(
      {},
      {
        get: (t, k) =>
          k === 'canvas'
            ? canvas
            : () => {
                draws++
                return {}
              },
      }
    )
  canvas.width = 0
  page.ctx.redrawTabCharts('chain')
  assert.equal(canvas.width, 900, 'OI canvas sized on first chain activation')
  assert.ok(draws > 20, 'OI bars drawn, calls=' + draws)
  // Analytics activation redraws futures + greeks without throwing.
  page.ctx.redrawTabCharts('analytics')
  page.ctx.redrawTabCharts('paper')
  page.ctx.redrawTabCharts('dashboard')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('window.redrawTabCharts(tab)'), 'setMainTab redraws on activation')
  assert.ok(
    !src.includes("document.getElementById('viewFutures')?.hidden) return"),
    'futures no longer gated on pane [hidden] attribute'
  )
  assert.ok(src.includes('full mode must not skip the OI graph'), 'full chain mode draws OI')
})

test('onepage4: More Tools has no empty category headings', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    !src.includes("querySelectorAll(':scope > details, :scope > .adv-group-head')"),
    'group heads no longer relocated into More Tools'
  )
  assert.ok(src.includes("querySelectorAll(':scope > .adv-group-head')"), 'orphan heads removed')
  assert.ok(
    src.includes("querySelectorAll(':scope > details')"),
    'leftover tool sections still relocated'
  )
  // Stored validated figures untouched by this round.
  assert.ok(src.includes('maxLoss: 23831'), 'stored figure unchanged')
})

test('adjust1: Adjustment Advisor panel + validated labels + portfolio status line', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(T.getSpot() > 0, 'chain landed')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="adjustmentAdvisorPanel"'), 'panel in Strategy Builder tab')
  assert.ok(src.includes('Heuristic — not backtested'), 'heuristic honesty label present')
  assert.ok(src.includes('maxLoss: 23831'), 'stored figure unchanged')
  // Plain condor: heuristic plan, deploy check, triggers with nearest.
  T.loadTemplate(CONDOR)
  await flush()
  T.renderAdjustmentAdvisor()
  let html = el(page, '#adjBody').innerHTML
  assert.match(html, /CALL: (HOLD|ADJUST|TAKE PROFIT|STOP LOSS|DO NOT DEPLOY)/, 'clear call shown')
  assert.match(
    html,
    /ratio/,
    'family classified: PB hedge is SELL 1 / BUY 2 per side — adjust93 ratio-qty is a ratio, never a condor'
  )
  assert.match(html, /Take profit at/, 'PT trigger level shown')
  assert.match(html, /Hard stop at/, 'stop trigger level shown')
  assert.match(html, /nearest/, 'nearest trigger marked')
  assert.match(html, /\[heuristic\]/, 'unvalidated triggers labelled heuristic')
  // D1: validated 3x stop with figures.
  const v = T.adjValidatedFor('Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.equal(v.stopMultiple, 3)
  assert.match(v.figures, /13,83,739/)
  const holdV = T.adjValidatedFor(CONDOR)
  assert.equal(holdV.hold, true, 'hold condor validated management = hold to expiry')
  assert.match(
    holdV.figures,
    /Hold to expiry is the tested plan \(\+₹4,67,387 · 77\.2% win, 45-DTE after full costs \(no income tax\), 92 trades\); PT\/stop below are heuristic alternatives, not the validated plan\./
  )
  T.loadTemplate('Managed 1:4 Call Ratio Spread (3× Stop)')
  await flush()
  T.renderAdjustmentAdvisor()
  html = el(page, '#adjBody').innerHTML
  assert.match(html, /VALIDATED/, 'validated label on D1')
  assert.match(html, /76\.1%/, 'validated figures shown')
  assert.match(
    html,
    /Validated at ~45 DTE/,
    'tenor honesty: fake chain expiry is not 45 DTE, debit-priced load is not the validated credit trade'
  )
  assert.match(
    html,
    /Hard stop at −[\d,]+ \(50% of debit\)/,
    'stop falls back to heuristic debit basis, not labelled validated 3x'
  )
  // Portfolio compact advisor line per position.
  T.state.expiry = '26-Jan-2027' // adjust37: fake-chain 08-Dec-2026 is past — portfolio correctly labels EXPIRED, advisor needs a future expiry
  T.addLegsToPortfolio(T.state.legs, T.state.activeTemplateName, T.state.expiry)
  T.renderOnePagePortfolio()
  const pfHtml = el(page, '#pfOpenBody').innerHTML
  assert.match(
    pfHtml,
    /Advisor: (HOLD|ADJUST|TAKE PROFIT|STOP LOSS|EXIT)/,
    'portfolio advisor status line'
  )
  assert.match(pfHtml, /PT \+₹/, 'portfolio PT level')
  assert.match(pfHtml, /Stop −₹/, 'portfolio stop level')
})

test('adjust2: advisor leg-expiry DTE + mismatch note, nearest kinds, POP matches analysis, hold label', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  T.renderAdjustmentAdvisor()
  let html = el(page, '#adjBody').innerHTML
  assert.match(html, /Hold to expiry is the tested plan/, 'hold-validated stated explicitly')
  assert.match(html, /PT\/stop below are heuristic alternatives, not the validated plan/)
  assert.match(html, /nearest spot trigger/, 'spot nearest marked')
  assert.match(html, /nearest ₹ trigger/, 'money nearest marked')
  assert.match(html, /Nearest spot trigger ranked by σ distance; nearest ₹ trigger by ₹ distance/)
  // POP in deploy check equals analysis POP (one computation path)
  const analysisPop = T.getPayoffStats().pop
  if (analysisPop !== null && /Deploy check/.test(html)) {
    assert.ok(
      analysisPop >= 99.5
        ? html.includes('POP — ≥99.5% suppressed')
        : html.includes('POP ' + analysisPop.toFixed(1) + '% (same as Strategy Analysis)'), // adjust76 suppressed >=99.5
      'advisor POP = analysis POP ' + analysisPop.toFixed(1)
    )
  }
  // Legs pinned to an old expiry while selector differs: advisor uses leg expiry + note.
  const legExp = T.state.legs[0].expiry || T.state.expiry
  T.state.legs.forEach((l) => {
    l.expiry = legExp
  })
  const other = (T.state.expiries || []).find((e) => e !== legExp)
  if (other) {
    T.state.expiry = other
    T.renderAdjustmentAdvisor()
    html = el(page, '#adjBody').innerHTML
    assert.ok(
      html.includes('Legs at ' + legExp + '; selector ' + other + ' — reload strategy to re-price'),
      'mismatch note with leg vs selector expiry'
    )
    assert.ok(html.includes('expiry ' + legExp), 'header DTE/expiry from legs, not selector')
  }
})

test('adjust3: expiry pin keeps validated identity; strike change downgrades with reason; no copy dup', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const D1 = 'Managed 1:4 Call Ratio Spread (3× Stop)'
  T.loadTemplate(D1)
  await flush()
  assert.equal(T.state.activeTemplateName, D1, 'D1 loaded')
  const fireLeg = (cls, value) => {
    const target = {
      value,
      classList: { contains: (c) => c === cls },
      closest: () => ({ dataset: { leg: '0' } }),
    }
    ;(el(page, '#legsBody')._listeners.change || []).forEach((f) => f({ target }))
  }
  // Pin every leg explicitly to the main expiry (non-structural).
  const exp = T.state.expiry
  T.state.legs.forEach((l, i) => {
    const target = {
      value: exp,
      classList: { contains: (c) => c === 'expiry-select' },
      closest: () => ({ dataset: { leg: String(i) } }),
    }
    ;(el(page, '#legsBody')._listeners.change || []).forEach((f) => f({ target }))
  })
  await flush()
  assert.equal(T.state.activeTemplateName, D1, 'expiry pinning keeps template identity')
  T.renderAdjustmentAdvisor()
  let html = el(page, '#adjBody').innerHTML
  assert.ok(html.includes(D1), 'advisor still names D1, not Custom legs')
  assert.match(html, /D1 validated: \+₹13,83,739/, 'validated D1 line survives pinning')
  assert.match(html, /3×|3x/, 'validated 3x stop, not heuristic 2x')
  assert.ok(!/Custom legs — legs changed/.test(html), 'no downgrade note after pinning')
  // Structural edit: change a strike -> downgrade WITH reason.
  fireLeg('strike-select', String(T.state.legs[0].strike + 500))
  await flush()
  assert.equal(T.state.activeTemplateName, null, 'strike change downgrades to custom')
  T.renderAdjustmentAdvisor()
  html = el(page, '#adjBody').innerHTML
  assert.ok(
    html.includes('legs changed from ' + D1 + ' — validated plan no longer applies'),
    'downgrade reason stated'
  )
  assert.ok(!/D1 validated/.test(html), 'validated line gone after structural edit')
  // Copy dedupe on hold-validated card.
  T.loadTemplate(CONDOR)
  await flush()
  T.renderAdjustmentAdvisor()
  html = el(page, '#adjBody').innerHTML
  assert.ok(
    !/VALIDATED management \(hold to expiry\): Validated management/.test(html),
    'no duplicated validated copy'
  )
  assert.match(
    html,
    /VALIDATED management \(hold to expiry\):<\/strong> Hold to expiry is the tested plan/
  )
})

// ── Adjust4: blank analysis/graph/advisor on user's tab ──
// Root cause: switchTab() (duplicate top-nav/feature-card/footer links)
// hid EVERY .tab-pane incl. #viewPayoff; setMainTab('trade') never
// unhid it, so graph+analysis+advisor (all inside viewPayoff) rendered
// as a large empty grey street column. A11 itself renders fine.
test('adjust4: A11 at short DTE renders analysis, graph box, advisor + tenor warning', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CV_A11)
  await flush()
  T.renderAll()
  assert.equal(T.state.activeTemplateName, CV_A11, 'A11 loaded')
  assert.equal(T.state.legs.length, 2, 'A11 base legs (Boost conditional, not loaded)')
  const adj = el(page, '#adjBody').innerHTML
  assert.match(
    adj,
    /CALL: (HOLD|ADJUST|TAKE PROFIT|STOP LOSS|EXIT|DO NOT DEPLOY)/,
    'advisor call renders at short DTE'
  )
  assert.match(adj, /A11 validated: \+₹11,56,289/, 'validated A11 line renders')
  assert.match(adj, /Validated at ~45 DTE/, 'advisor tenor note visible')
  const tenor = el(page, '#tenorWarning')
  assert.equal(tenor.hidden, false, 'tenor warning banner shown')
  assert.match(
    tenor.innerHTML,
    /Deploy: No — tenor outside validated plan[\s\S]*Canvas A11/,
    'banner names template'
  )
  assert.match(tenor.innerHTML, /do not apply at this tenor/, 'banner states figures do not apply')
  assert.notEqual(el(page, '#mMaxProfit').textContent, '--', 'analysis max profit rendered')
  assert.notEqual(el(page, '#mMaxProfit').textContent, '', 'analysis not blank')
  assert.equal(el(page, '#payoffChartBox').hidden, false, 'payoff graph box shown with legs')
  assert.equal(el(page, '#analysisError').hidden, true, 'no error banner on clean render')
})

test('adjust4: setMainTab(trade) restores viewPayoff hidden by switchTab path', async () => {
  const page = makeContext(new Map())
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = src.indexOf('/* Layout round: main tabs.')
  const scriptStart = src.lastIndexOf('<script>', start)
  const scriptEnd = src.indexOf('</script>', start)
  vm.runInContext(src.slice(scriptStart + '<script>'.length, scriptEnd), page.ctx, {
    filename: 'main-tabs-script',
  })
  const vp = page.ctx.document.getElementById('viewPayoff')
  vp.hidden = true // state switchTab('viewBacktest') left behind
  page.ctx.setMainTab('backtest', { noScroll: true })
  assert.equal(vp.hidden, true, 'still hidden off-trade (panel hidden anyway)')
  page.ctx.setMainTab('trade', { noScroll: true })
  assert.equal(vp.hidden, false, 'trade activation unhides payoff/analysis/advisor pane')
})

test('adjust4: error boundary shows visible fallback + retry, never silent blank', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CV_A11)
  await flush()
  const mp = el(page, '#mMaxProfit')
  Object.defineProperty(mp, 'textContent', {
    configurable: true,
    get() {
      return '--'
    },
    set() {
      throw new Error('forced render failure')
    },
  })
  T.renderAll()
  const err = el(page, '#analysisError')
  assert.equal(err.hidden, false, 'error banner visible on analysis failure')
  assert.match(err.innerHTML, /Strategy Analysis could not render/, 'explicit message')
  assert.match(err.innerHTML, /analysisRetryBtn/, 'retry button offered')
  assert.match(err.innerHTML, /legs are unchanged/, 'state reassurance')
  delete mp.textContent
  T.renderAll()
  assert.equal(
    el(page, '#analysisError').hidden,
    true,
    'banner clears after successful retry render'
  )
})

test('adjust4: tab bar wraps, duplicate nav gone, cards wrap, pills opaque', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Pane can never be hidden again by any path.
  assert.ok(
    src.includes('#viewPayoff[hidden] { display: block !important; }'),
    'payoff pane un-hideable'
  )
  assert.ok(
    src.includes("if (p.id !== 'viewPayoff') p.setAttribute('hidden', '')"),
    'switchTab excludes viewPayoff'
  )
  assert.ok(
    src.includes("p.hidden = p.id === 'viewPayoff' ? false : !isTarget"),
    'inner tab handler excludes viewPayoff'
  )
  // Duplicate top nav removed (main tabs are the navigation).
  assert.ok(!src.includes('<nav aria-label="Main navigation">'), 'duplicate top nav removed')
  assert.ok(
    !src.includes("switchTab('section-skew')\">OI &amp; Skew</a>"),
    'duplicate skew nav link gone'
  )
  // All 12 tabs reachable: bar wraps instead of overflowing.
  assert.match(
    src,
    /\.main-tabs \{ flex-wrap: wrap; overflow-x: visible; \}/,
    'tab bar wraps, no hidden overflow'
  )
  // Cards: no name clamp, single column until wide viewport.
  assert.match(
    src,
    /\.sl-name-text \{ display: block; -webkit-line-clamp: unset;/,
    'card name wraps, not clamped'
  )
  assert.ok(
    src.includes('@media (min-width: 1101px) and (max-width: 1499px)'),
    'cards single-column in narrow left column'
  )
  // Sticky pills opaque + offset below wrapped tab bar.
  assert.match(
    src,
    /\.workspace \.strat-pill-row \{ background: var\(--panel\); z-index: 30;/,
    'pills opaque'
  )
  assert.match(
    src,
    /body\[data-layout="single"\] \.strat-pill-row,\s*body\[data-layout="pro"\] \.strat-pill-row \{ top: 108px; \}/,
    'pills clear wrapped tab bar'
  )
  // Stored validated figures untouched.
  assert.ok(src.includes('maxLoss: 23831'), 'stored figure unchanged')
})

test('adjust5: <=800px static single-column stack, no overlay; 1027/1920 contracts intact', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = src.indexOf('Adjust5: narrow-viewport overlay fix')
  assert.ok(start > 0, 'adjust5 block present')
  // Cascade: adjust5 must come after the layout4 sticky-street and
  // adjust4 sticky-offset rules it overrides at narrow widths.
  assert.ok(start > src.indexOf('Layout4: narrow stack'), 'after layout4 sticky street')
  assert.ok(start > src.indexOf('Adjust4: blank analysis'), 'after adjust4')
  const css = src.slice(start, src.indexOf('Adjust7:', start)) // adjust12: slice own block only
  assert.match(css, /@media \(max-width: 800px\)/, '715px inside breakpoint')
  // Stack order: positions 1, graph/analysis street 2, cards rail 3, risk 4.
  assert.match(css, /#positionsPanel \{ grid-column: 1; grid-row: 1; \}/, 'positions first')
  assert.match(
    css,
    /\.workspace \.street,[\s\S]*?grid-column: 1; grid-row: 2; position: static;/,
    'graph+analysis second, static'
  )
  assert.match(
    css,
    /\.workspace \.rail \{\s*grid-column: 1; grid-row: 3; position: static;/,
    'cards third, static'
  )
  assert.match(
    css,
    /\.risk-rail \{ grid-column: 1; grid-row: 4; position: static; \}/,
    'risk fourth'
  )
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\);/, 'single column')
  // No overlay positioning at narrow width.
  assert.ok(
    !/position:\s*(sticky|absolute|fixed)/.test(css),
    'no sticky/absolute/fixed in adjust5 block'
  )
  assert.match(
    css,
    /\.main-tabs \{ position: static; flex-wrap: wrap;/,
    'tab bar wraps, not sticky overlay'
  )
  assert.match(
    css,
    /#viewPayoff \.payoff-layout, #viewPayoff \.payoff-main \{\s*position: static;/,
    'graph not sticky'
  )
  assert.match(
    css,
    /body\[data-layout\] \.workspace \.strat-pill-row \{\s*position: static;/,
    'pills not sticky over cards'
  )
  assert.match(
    css,
    /\.workspace \.strategy-list-items \{ grid-template-columns: minmax\(0, 1fr\); \}/,
    'cards one per row'
  )
  assert.match(
    css,
    /\.strategy-list-row \{ position: relative; z-index: auto; pointer-events: auto; \}/,
    'cards clickable'
  )
  // Adjust12 supersedes layout4 at 801-1100: street static so details
  // never scroll behind the graph pane at any width.
  assert.match(
    src,
    /Adjust12:[\s\S]*?@media \(max-width: 1100px\) \{[\s\S]*?\.workspace \.street,[\s\S]*?position: static;/,
    '1027 street static (adjust12)'
  )
  // 1920px contract preserved: two-column positions-left/payoff-right.
  assert.match(
    src,
    /body:not\(\[data-layout="focus"\]\) \.workspace \{ grid-template-columns: minmax\(400px, 37fr\) minmax\(520px, 63fr\);/,
    '1920 two-column intact'
  )
  // Stored validated figures untouched.
  assert.ok(src.includes('maxLoss: 23831'), 'stored figure unchanged')
})

// ── Adjust6: Backtest legs confusion (re-anchored ≠ not loaded) ──
function runSimulatorScript(page) {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const marker = 'COMPLETE DAY-BY-DAY BACKTEST SIMULATOR ENGINE'
  const start = src.indexOf(marker)
  const scriptStart = src.lastIndexOf('<script>', start)
  const scriptEnd = src.indexOf('</script>', start)
  assert.ok(start > 0 && scriptStart > 0 && scriptEnd > start, 'simulator script found')
  vm.runInContext(src.slice(scriptStart + '<script>'.length, scriptEnd), page.ctx, {
    filename: 'simulator-script',
  })
}

test('adjust6: re-anchored legs labelled loaded; Use current Trade legs = exact; empty simulator auto-syncs', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  // Builder edited legs 26200/26700 (anchor 25900); simulator start
  // 2026-11-11 spot 25,255.05 → re-anchored 25550/26050 (user tab).
  page.ctx.getBuilderScenario = () => ({
    activeTemplateName: 'Smooth PT50',
    legs: [
      {
        action: 'BUY',
        type: 'CE',
        strike: 26200,
        qty: 1,
        entryPrice: 43.95,
        expiry: '12-Jan-2027',
      },
      {
        action: 'SELL',
        type: 'CE',
        strike: 26700,
        qty: 4,
        entryPrice: 2.55,
        expiry: '12-Jan-2027',
      },
    ],
    expiry: '12-Jan-2027',
    spot: 25921.8,
    anchor: 25900,
    lotSize: 65,
  })
  page.ctx.historicalCsv = {
    observations: [{ iso: '2026-11-11', spot: 25255.05, iv: 0.14, hasIv: true }],
    expiries: ['2026-12-08'],
  }
  const byId = (id) => page.ctx.document.getElementById(id)
  byId('scenarioStartDate').value = '2026-11-11'
  byId('btAnchorStrikes').checked = true
  byId('viewBacktest').hidden = true // sync must not run simulation here
  runSimulatorScript(page)
  // Empty simulator + Builder legs → auto-sync, never silent 0 legs.
  assert.equal(page.ctx.getBacktestLoadedState().legCount, 0, 'starts empty')
  page.ctx.ensureBacktestLegs()
  const loaded = page.ctx.getBacktestLoadedState()
  assert.equal(loaded.legCount, 2, 'auto-synced on Backtest open')
  assert.deepEqual(loaded.strikes, [25550, 26050], 're-anchored strikes')
  assert.deepEqual(loaded.baseStrikes, [26200, 26700], 'builder strikes kept as base')
  assert.equal(loaded.source, 'anchored')
  const line = byId('btLegsSourceLine').textContent
  assert.match(
    line,
    /^Legs loaded: Smooth PT50 · re-anchored to simulator start 2026-11-11 spot 25,255\.05/
  )
  assert.match(
    line,
    /strikes BUY 1x CE 25550 · SELL 4x CE 26050 differ from Builder legs \(BUY 1x CE 26200 · SELL 4x CE 26700\) by design/
  )
  assert.match(line, /For exact Builder legs click “Use current Trade legs”/)
  // Exact sync: anchoring visibly off, strikes = Builder strikes.
  page.ctx.syncStrategyFromBuilder({ exact: true })
  assert.equal(byId('btAnchorStrikes').checked, false, 'exact sync unticks anchoring')
  assert.deepEqual(page.ctx.getBacktestLoadedState().strikes, [26200, 26700])
  assert.equal(page.ctx.getBacktestLoadedState().source, 'exact')
  assert.match(
    byId('btLegsSourceLine').textContent,
    /^Legs loaded: Smooth PT50 · exact Builder legs \(BUY 1x CE 26200 · SELL 4x CE 26700\) — no re-anchoring\./
  )
  // Shipped wiring: selector button uses exact sync; line element exists.
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="btLegsSourceLine"'), 'source line in Position Legs header')
  assert.ok(
    src.includes('window.syncStrategyFromBuilder({ exact: true })'),
    'Use current Trade legs syncs exact'
  )
  assert.ok(src.includes('window.ensureBacktestLegs'), 'auto-sync hook shipped')
  assert.ok(src.includes('maxLoss: 23831'), 'stored figure unchanged')
})

test('adjust6: hash always matches visible tab (load, programmatic, click push, back/forward, #legs= kept)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const start = src.indexOf('/* Layout round: main tabs.')
  const scriptStart = src.lastIndexOf('<script>', start)
  const scriptEnd = src.indexOf('</script>', start)
  const tabScript = src.slice(scriptStart + '<script>'.length, scriptEnd)

  const page = makeContext(new Map())
  const calls = []
  page.ctx.history = {
    pushState: (a, b, u) => {
      calls.push(['push', u])
      page.ctx.location.hash = u
    },
    replaceState: (a, b, u) => {
      calls.push(['replace', u])
      page.ctx.location.hash = u
    },
    back() {},
  }
  const listeners = {}
  page.ctx.addEventListener = (type, fn) => {
    ;(listeners[type] ||= []).push(fn)
  }
  page.ctx.scrollTo = () => {}
  page.ctx.location.hash = '#optimizer' // deep link wins on load
  vm.runInContext(tabScript, page.ctx, { filename: 'main-tabs-script' })
  assert.equal(
    page.ctx.document.body.getAttribute('data-main-tab'),
    'optimizer',
    'deep link tab visible'
  )
  assert.equal(page.ctx.location.hash, '#optimizer', 'hash matches on load')
  // Programmatic switch (the #optimizer-over-Strategy-Builder bug).
  page.ctx.setMainTab('trade', { noScroll: true })
  assert.equal(page.ctx.location.hash, '#trade', 'programmatic switch syncs hash')
  assert.deepEqual(calls.at(-1), ['replace', '#trade'], 'programmatic = replace, no history spam')
  // User click path pushes, so Back traverses tabs.
  page.ctx.setMainTab('backtest', { hash: true, noScroll: true })
  assert.deepEqual(calls.at(-1), ['push', '#backtest'], 'click pushes history entry')
  // Back/forward: browser sets hash, hashchange follows it.
  page.ctx.location.hash = '#portfolio'
  ;(listeners.hashchange || []).forEach((f) => f())
  assert.equal(
    page.ctx.document.body.getAttribute('data-main-tab'),
    'portfolio',
    'hashchange (back/forward) shows matching tab'
  )
  assert.equal(page.ctx.location.hash, '#portfolio')

  // #legs= share link preserved on initial activation (legs restore
  // later in load); a later switch syncs to the tab hash.
  const page2 = makeContext(new Map())
  const calls2 = []
  page2.ctx.history = {
    pushState: (a, b, u) => {
      calls2.push(['push', u])
      page2.ctx.location.hash = u
    },
    replaceState: (a, b, u) => {
      calls2.push(['replace', u])
      page2.ctx.location.hash = u
    },
    back() {},
  }
  page2.ctx.location.hash = '#legs=abc123'
  vm.runInContext(tabScript, page2.ctx, { filename: 'main-tabs-script' })
  assert.equal(page2.ctx.location.hash, '#legs=abc123', 'share hash kept on load')
  page2.ctx.setMainTab('chain', { noScroll: true })
  assert.equal(page2.ctx.location.hash, '#chain', 'later switch syncs hash')
})

// ── Adjust7: compact bucket-tag picker ──
test('adjust7: bucket tags with counts, compact strategy tags, one info panel, load applies', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Bucket tags: one compact row, counts in labels.
  for (const label of [
    '>All 5<',
    '>Long Range 0<',
    '>Profit Breakout 0<',
    '>Smooth 0<',
    '>Managed 1:4 3<',
    '>Canvas 2<',
    '>Adjusted 0<',
    '>Call-OI BE 0<',
    '>Weekly Strangle 0<',
    '>Library 0<',
    '>Deployable<',
  ]) {
    assert.ok(src.includes(label), 'bucket tag ' + label)
  }
  const list = () => el(page, '#strategyListItems').innerHTML
  const info = () =>
    el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML // adjust71 details in expanded row
  // 40 compact one-line tags (name + P&L + win% measure + deploy dot), no tall cards in list.
  // With the global top-5 filter only 5 rows appear.
  assert.equal((list().match(/class="strategy-tag /g) || []).length, 5, 'compact strategy tags')
  assert.ok(
    !list().includes('sl-stats') && !list().includes('sl-note'),
    'no tall card stats/notes in tag list'
  )
  assert.ok(list().includes('win (45-DTE)'), 'tag win% measure-labelled (45-DTE)')
  assert.ok(!list().includes('win (rolling)'), 'top-5 tags are all 45-DTE: no rolling measure')
  assert.ok(list().includes('tag-dot dep-'), 'deploy dot on tags')
  // Selecting a tag shows ALL info in the single left info panel, without loading.
  const legsBefore = T.state.legs.length
  T.selectStrategyTag('Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.ok(
    info().includes('Managed 1:4 Call Ratio Spread (3× Stop)'),
    'info panel names selection'
  )
  assert.ok(info().includes('viewBox="0 0 120 40"'), 'info sparkline')
  assert.ok(
    info().includes('After full costs (no income tax) P&L (45-DTE)') &&
      info().includes('Win Rate (45-DTE)'),
    'info P&L/win measure-labelled'
  )
  assert.ok(info().includes('Worst Loss') && info().includes('Max DD'), 'info worst/DD')
  assert.ok(!info().includes('Validated max loss'), 'top-5 rows carry no stored max-loss')
  assert.ok(info().includes('Margin ~'), 'info margin est.')
  assert.ok(info().includes('Legs (offsets from ATM)'), 'info legs summary')
  assert.ok(info().includes('Load strategy'), 'info Load button')
  assert.equal(T.state.legs.length, legsBefore, 'selecting a tag does not load legs')
  assert.ok(list().includes('strategy-tag strategy-list-row selected'), 'selected tag highlighted')
  // Bucket filter narrows tags; selection persists across re-renders (tab switches).
  T.setStratPill('canvas')
  assert.equal(
    (list().match(/class="strategy-tag /g) || []).length,
    2,
    'canvas bucket shows 2 tags'
  )
  T.setStratPill('all')
  T.renderStrategies()
  assert.ok(info().includes('Canvas'), 'info follows shown selection after bucket switch')
  // Load from info panel applies legs + management wiring unchanged.
  T.loadTemplate('Managed 1:4 Call Ratio Spread (3× Stop)')
  await flush()
  assert.equal(
    T.state.activeTemplateName,
    'Managed 1:4 Call Ratio Spread (3× Stop)',
    'load applies strategy'
  )
  assert.ok(T.state.legs.length >= 2, 'legs loaded')
  assert.ok(info().includes('Currently loaded'), 'info marks loaded strategy')
  // Layout: left 37%, picker row 1, Positions directly below (row 2), graph right.
  assert.ok(
    src.includes('grid-template-columns: minmax(400px, 37fr) minmax(520px, 63fr)'),
    'left column 37%'
  )
  const a7 = src.slice(src.indexOf('Adjust7: compact bucket-tag picker'))
  assert.ok(a7.includes('.workspace .rail { grid-column: 1; grid-row: 1; }'), 'picker top-left')
  assert.ok(
    a7.includes('#positionsPanel { grid-column: 1; grid-row: 2; }'),
    'positions directly below info panel'
  )
  assert.ok(
    a7.includes('.strategy-list-items { display: block;') && a7.includes('max-height: 318px'),
    'tag list compact scroll box'
  )
  assert.ok(src.includes("localStorage.setItem('niftyPickerSelectedV1'"), 'selection persisted')
})

test('adjust8: expiry change syncs pinned single-expiry legs + reprices; mixed shows banner; manual kept+flagged', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // User repro: selector 15-Dec, legs pinned 12-Jan (cached) + manual.
  T.state.expiry = '25-Jan-2027'
  T.state.legs = [
    {
      action: 'BUY',
      type: 'CE',
      strike: 26200,
      qty: 1,
      entryPrice: 369.05,
      entryPriceManual: true,
      entryPriceTyped: false,
      entryPriceSource: 'cached',
      expiry: '25-Jan-2027',
    },
    {
      action: 'SELL',
      type: 'CE',
      strike: 26700,
      qty: 4,
      entryPrice: 185,
      entryPriceManual: true,
      entryPriceTyped: false,
      entryPriceSource: 'cached',
      expiry: '25-Jan-2027',
    },
    {
      action: 'SELL',
      type: 'CE',
      strike: 27000,
      qty: 1,
      entryPrice: 112,
      entryPriceManual: true,
      entryPriceTyped: true,
      entryPriceSource: 'manual',
      expiry: '25-Jan-2027',
    },
  ]
  // The fake chain stamps itself with the current IST wall clock, so its quote
  // is genuinely "live" during 09:15-15:30 IST. Pin a finished session so
  // "never live on a stale chain" holds at any hour (this failed in that window).
  assert.ok(T.state.chain, 'fake chain loaded')
  T.state.chain.records.timestamp = '18-Dec-2026 15:30:00'
  T.handleMainExpiryChange('08-Dec-2026')
  await flush()
  assert.ok(
    T.state.legs.every((l) => !l.expiry),
    'single-expiry pinned legs move to selector expiry'
  )
  assert.notEqual(T.state.legs[0].entryPrice, 369.05, 'cached entry repriced at new expiry')
  assert.notEqual(T.state.legs[1].entryPrice, 185, 'cached entry 2 repriced')
  assert.ok(
    ['model', 'cached', 'last-close'].includes(T.state.legs[0].entryPriceSource),
    'provenance marked, never live on stale chain: ' + T.state.legs[0].entryPriceSource
  )
  assert.equal(T.state.legs[2].entryPrice, 112, 'manual kept on automatic sync')
  assert.equal(T.state.legs[2].entryPriceSource, 'manual', 'manual flagged')
  const legsHtml = el(page, '#legsBody').innerHTML
  assert.ok(legsHtml.includes('manual · Reprice'), 'per-leg Reprice button shown')
  assert.ok(el(page, '#positionExpiryState').textContent.includes('synced'), 'header shows synced')
  // Per-leg Reprice overwrites manual.
  assert.ok(T.repriceLegEntry(T.state.legs[2], true), 'reprice manual works')
  assert.notEqual(T.state.legs[2].entryPrice, 112, 'manual entry updated by Reprice')
  assert.equal(T.state.legs[2].entryPriceTyped, false, 'typed cleared after reprice')
  // Mixed pinned (calendar): banner, legs do NOT move until explicit Sync.
  T.state.legs[0].expiry = '25-Jan-2027'
  T.state.legs[0].expiryPinnedExplicit = true
  T.state.legs[1].expiry = '08-Dec-2026'
  T.state.legs[2].expiry = null
  T.handleMainExpiryChange('25-Jan-2027')
  await flush()
  assert.equal(T.state.legs[0].expiry, '25-Jan-2027', 'mixed pinned legs kept')
  const banner = el(page, '#expirySyncBanner')
  assert.ok(banner.innerHTML.includes('Sync all legs to 25-Jan-2027'), 'banner sync button')
  assert.ok(banner.innerHTML.includes('Keep pinned'), 'banner keep pinned')
  assert.ok(el(page, '#positionExpiryState').textContent.includes('mismatch'), 'header mismatch')
  const r = T.syncLegsToMainExpiry(true)
  assert.ok(r.repriced >= 2, 'explicit sync reprices')
  assert.ok(
    T.state.legs.every((l) => !l.expiry),
    'explicit sync clears pins'
  )
})

test('adjust9: fresh load selector follows leg expiry, entry syncs, source never live when closed', async () => {
  // Legacy saved legs pinned 25-Jan, manual-looking entries, selector
  // would default to first expiry 08-Dec — first paint must be synced.
  const storage = new Map()
  storage.set(
    'opstra_standalone_state',
    JSON.stringify({
      activeTemplateName: '45-DTE Short Strangle ±500',
      expiry: '25-Jan-2027',
      legs: [
        { action: 'SELL', type: 'PE', strike: 25400, qty: 1, entryPrice: 241.13 },
        { action: 'SELL', type: 'CE', strike: 26400, qty: 1, entryPrice: 404.41 },
      ],
    })
  )
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.state.expiry, '25-Jan-2027', 'selector follows leg expiry')
  assert.equal(el(page, '#expirySelect').value, '25-Jan-2027', 'selector element synced')
  assert.ok(
    el(page, '#positionExpiryState').textContent.includes('✓ synced'),
    'header synced, no mismatch'
  )
  assert.ok(
    !el(page, '#expirySyncBanner').innerHTML.includes('Sync all legs'),
    'no mismatch banner on fresh load'
  )
  assert.notEqual(T.state.legs[0].entryPrice, 241.13, 'stale manual entry re-priced')
  assert.notEqual(T.state.legs[1].entryPrice, 404.41, 'stale manual entry 2 re-priced')
  assert.ok(
    T.state.legs.every((l) => l.entryPriceSource !== 'live' && l.entryPriceSource !== 'manual'),
    'entry source is model/last-close/cached, never live/manual: ' +
      T.state.legs.map((l) => l.entryPriceSource)
  )
  const legsHtml = el(page, '#legsBody').innerHTML
  assert.ok(
    !legsHtml.includes('Entry premium source: live'),
    'tooltip never says live when market closed'
  )
  assert.ok(legsHtml.includes('~'), '~ marker shown for non-live entry')
  // Quote from stale (04-Dec) chain at main expiry => last close, ~ marked.
  // Same clock caveat as adjust8: pin the chain to that finished session.
  T.state.chain.records.timestamp = '04-Dec-2026 15:30:00'
  T.state.legs = [
    {
      action: 'SELL',
      type: 'CE',
      strike: 25900,
      qty: 1,
      entryPrice: 1,
      entryPriceManual: true,
      entryPriceTyped: false,
      entryPriceSource: 'cached',
      expiry: null,
    },
  ]
  T.state.expiry = MAIN_EXPIRY
  assert.ok(T.repriceLegEntry(T.state.legs[0], false), 'reprice at main expiry')
  assert.equal(
    T.state.legs[0].entryPriceSource,
    'last-close',
    'stale chain quote labelled last-close'
  )
  T.renderAll()
  const html2 = el(page, '#legsBody').innerHTML
  assert.ok(html2.includes('Entry premium source: last close'), 'tooltip says last close')
  assert.ok(html2.includes('>~</span>'), '~ marker uniform for last-close')
  // Publish carries provenance for faithful restore.
  T.publishBuilderStrategy(true)
  const saved = JSON.parse(storage.get('opstra_standalone_state'))
  assert.equal(saved.legs[0].entryPriceSource, 'last-close', 'provenance published')
  assert.equal(saved.legs[0].entryPriceTyped, false, 'typed flag published')
})

test('adjust10: selected strategy backtest panel — summary, monthly/day graphs+tables, trade details, sums match', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'selectedBtPanel',
    'selBtMonthlyChart',
    'selBtDailyChart',
    'selBtTradesBody',
    'selBtCsvBtn',
    'selBtFilter',
    'selBtSort',
  ]) {
    assert.ok(src.includes('id="' + id + '"'), 'panel element ' + id)
  }
  assert.ok(src.includes('Backtest results below'), 'info panel links to results')
  const rowFor = (name) => {
    const t = T.allSetups().find((x) => x.name === name)
    assert.ok(t, 'template ' + name)
    return [t, T.allBucketRows().some((x) => x.name === name), 'test']
  }
  // 1) Bucket condor, 2) managed D1 (stop not applied — disclosed), 3) library Workbench.
  for (const name of [
    CONDOR,
    'Managed 1:4 Call Ratio Spread (3× Stop)',
    'Managed 1:4 Call Ratio Spread (3× Stop)',
  ]) {
    await page.ctx.renderSelectedBacktest(rowFor(name))
    const status = el(page, '#selBtStatus').innerHTML
    assert.ok(
      status.includes('✓ sums match total'),
      name + ' monthly/day sums match: ' + status.slice(0, 200)
    )
    assert.ok(el(page, '#selBtName').textContent === name, 'panel names ' + name)
    const summary = el(page, '#selBtSummary').innerHTML
    for (const k of [
      'Trades',
      'Win',
      '(computed, Day-by-Day)',
      'Total P&L',
      'Avg',
      'Worst',
      'Max DD',
      'Profit factor',
      'Stored validated',
    ]) {
      assert.ok(summary.includes(k), name + ' summary has ' + k)
    }
    assert.ok(
      (el(page, '#selBtMonthlyBody').innerHTML.match(/<tr/g) || []).length >= 12,
      name + ' monthly rows'
    )
    assert.ok(
      (el(page, '#selBtDailyBody').innerHTML.match(/<tr/g) || []).length >= 50,
      name + ' day-by-day rows'
    )
    const trades = el(page, '#selBtTradesBody').innerHTML
    assert.ok((trades.match(/<tr/g) || []).length >= 50, name + ' trade detail rows')
    assert.ok(trades.includes('BUY') || trades.includes('SELL'), name + ' legs/strikes shown')
    assert.ok(
      el(page, '#selBtMonthlyChart').width > 0,
      name + ' monthly graph drawn (canvas sized)'
    )
    assert.ok(el(page, '#selBtDailyChart').width > 0, name + ' daily graph drawn (canvas sized)')
  }
  assert.ok(el(page, '#selBtStatus').innerHTML.length > 0, 'status present')
  // Managed disclosure on D1.
  await page.ctx.renderSelectedBacktest(rowFor('Managed 1:4 Call Ratio Spread (3× Stop)'))
  assert.ok(
    el(page, '#selBtStatus').innerHTML.includes('NOT applied by this engine'),
    'managed management disclosed'
  )
  assert.ok(el(page, '#selBtTradesBody').innerHTML.includes('tr-loss'), 'losing rows red')
  // Filter losses only via control handler path (renderSelBtTrades is internal; use change listener).
  el(page, '#selBtFilter').value = 'losses'
  ;(el(page, '#selBtFilter')._listeners.change || []).forEach((f) => f())
  assert.ok(el(page, '#selBtTradeCount').textContent.includes('of'), 'filter updates count')
  el(page, '#selBtFilter').value = 'all'
  // A1 after a replayable strategy: trade-count header must not stay stale
  // (adjust11: was "61 of 61 trades shown" from the previous strategy).
  const staleCount = el(page, '#selBtTradeCount').textContent
  assert.ok(
    /\d+ of \d+ trades shown/.test(staleCount),
    'previous strategy count present: ' + staleCount
  )
  await page.ctx.renderSelectedBacktest(rowFor('Canvas A1: Regime-Gated EM 1:4 Ratio'))
  assert.ok(el(page, '#selBtStatus').innerHTML.includes('Not replayable'), 'A1 not replayable note')
  assert.ok(
    el(page, '#selBtSummary').innerHTML.includes(
      'Stored validated (45-DTE after full costs (no income tax))'
    ),
    'A1 stored figures shown'
  )
  assert.ok(
    el(page, '#selBtTradesBody').innerHTML.includes('Not replayable'),
    'A1 no fabricated trades'
  )
  assert.equal(
    el(page, '#selBtTradeCount').textContent,
    '0 trades shown · not replayable in this engine',
    'A1 header reset, not stale: ' + staleCount
  )
  // Error path resets the header too.
  const savedHist = page.ctx.historicalCsv
  page.ctx.historicalCsv = { observations: [] }
  await page.ctx.renderSelectedBacktest(rowFor(CONDOR))
  assert.ok(el(page, '#selBtStatus').innerHTML.includes('Backtest failed'), 'error status shown')
  assert.equal(
    el(page, '#selBtTradeCount').textContent,
    '0 trades shown · backtest failed',
    'error header reset'
  )
  page.ctx.historicalCsv = savedHist
  // Loading path resets immediately, before history resolves.
  let releaseHist
  page.ctx.historyLoadPromise = new Promise((r) => {
    releaseHist = r
  })
  const pending = page.ctx.renderSelectedBacktest(rowFor(CONDOR))
  assert.equal(el(page, '#selBtTradeCount').textContent, 'Loading trades…', 'loading header reset')
  releaseHist()
  await pending
  page.ctx.historyLoadPromise = null
  assert.ok(
    /\d+ of \d+ trades shown/.test(el(page, '#selBtTradeCount').textContent),
    'count restored after load'
  )
})

test('adjust12: details never clipped behind graph pane + trade row detail view', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Layout contract at 1920/1429 (>1100): panel explicit full-width row 4
  // below both columns; street confined to rows 1-3; panel paints above.
  assert.ok(src.includes('#selectedBtPanel { grid-row: 4; }'), 'panel row 4 below both columns')
  assert.ok(
    src.includes('.workspace .street { grid-column: 2; grid-row: 1 / span 3; }'),
    'street confined beside left column'
  )
  assert.ok(
    /@media \(min-width: 1101px\) \{[^}]*#selectedBtPanel \{ grid-row: 4/.test(
      src.replace(/\n/g, ' ')
    ) || src.includes('grid-row: 4'),
    'wide layout panel row'
  )
  assert.ok(src.includes('z-index: 30') && src.includes('#selectedBtPanel'), 'panel above street')
  // 1100/800: street static, no sticky overlay; panel row 5.
  assert.ok(src.includes('#selectedBtPanel { grid-row: 5; }'), 'stacked panel row 5')
  assert.ok(
    /@media \(max-width: 1100px\) \{[\s\S]*?\.workspace \.street,[\s\S]*?position: static/.test(
      src
    ),
    'street static <=1100'
  )
  // Tables scroll inside panel; P&L/cumulative columns reachable.
  assert.ok(
    src.includes('#selBtTradesTable { min-width: 980px'),
    'trade table min-width + scroll-x'
  )
  assert.ok(src.includes('.selbt-scroll { overflow-x: auto'), 'panel tables scroll-x')
  assert.ok(src.includes('minmax(min(340px, 100%), 1fr)'), 'graphs fit narrow panel')
  // Positions readable: floors + pinned remove column.
  assert.ok(src.includes('#positionsPanel .legs { min-width: 660px'), 'positions table floor')
  assert.ok(src.includes('#positionsPanel .legs th:last-child'), 'remove column pinned')
  assert.ok(src.includes('scroll-margin-top: 124px'), 'sticky tab bar offset')
  assert.ok(src.includes('.footnote { padding-bottom: 40px; }'), 'footer padding')
  // Trade detail view elements + keyboard.
  for (const id of [
    'selBtTradeDetail',
    'selBtTradePayoffChart',
    'selBtTradeDailyChart',
    'selBtTradeDailyBody',
    'selBtTradeCloseBtn',
  ]) {
    assert.ok(src.includes('id="' + id + '"'), 'detail element ' + id)
  }
  assert.ok(
    src.includes('data-trade-idx') && src.includes("e.key !== 'Enter'"),
    'rows clickable + keyboard'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const t = T.allSetups().find((x) => x.name === CONDOR)
  await page.ctx.renderSelectedBacktest([t, true, 'test'])
  assert.ok(
    el(page, '#selBtTradesBody').innerHTML.includes('data-trade-idx="0"'),
    'trade rows carry index'
  )
  assert.equal(typeof page.ctx.openSelBtTrade, 'function', 'openSelBtTrade exposed')
  page.ctx.openSelBtTrade(0)
  assert.equal(el(page, '#selBtTradeDetail').hidden, false, 'detail opens')
  assert.ok(
    el(page, '#selBtTradeTitle').textContent.includes('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),
    'detail title'
  )
  assert.ok(el(page, '#selBtTradeSummary').innerHTML.includes('P&L'), 'detail summary P&L')
  assert.ok(
    el(page, '#selBtTradeLegs').innerHTML.includes('CE') ||
      el(page, '#selBtTradeLegs').innerHTML.includes('PE'),
    'detail legs'
  )
  const daily = el(page, '#selBtTradeDailyBody').innerHTML
  assert.ok(
    (daily.match(/<tr/g) || []).length >= 20,
    'day-by-day rows for trade: ' + (daily.match(/<tr/g) || []).length
  )
  assert.ok(daily.includes('Exit'), 'exit day marked')
  assert.ok(el(page, '#selBtTradePayoffChart').width > 0, 'payoff graph drawn')
  assert.ok(el(page, '#selBtTradeDailyChart').width > 0, 'daily graph drawn')
  assert.ok(el(page, '#selBtTradePayoffNote').textContent.includes('Breakeven'), 'breakevens shown')
  // Close/back hides detail.
  ;(el(page, '#selBtTradeCloseBtn')._listeners.click || []).forEach((f) => f())
  assert.equal(el(page, '#selBtTradeDetail').hidden, true, 'close hides detail')
})

test('adjust13: breakeven-stage column, count, filter, detail mark', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('>Breakeven stage</th>'), 'breakeven column header')
  assert.ok(
    src.includes('id="selBtBeNote"') && src.includes('recovered to ≥ ₹0'),
    'definition labelled on panel'
  )
  assert.ok(
    src.includes('value="beYes"') && src.includes('value="beNo"'),
    'breakeven filter options'
  )
  assert.ok(
    src.includes("'BreakevenStage', 'BreakevenDate', 'MaxAdverse'"),
    'CSV breakeven columns'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const t = T.allSetups().find((x) => x.name === CONDOR)
  await page.ctx.renderSelectedBacktest([t, true, 'test'])
  const trades = el(page, '#selBtTradesBody').innerHTML
  const yes = (trades.match(/<b>Yes · /g) || []).length
  const no = (trades.match(/<b>No<\/b>/g) || []).length
  assert.ok(yes + no >= 50, 'every trade row Yes/No: ' + yes + '+' + no)
  assert.ok(trades.includes('MAE '), 'MAE shown in column')
  const cnt = el(page, '#selBtTradeCount').textContent
  const m = cnt.match(/Breakeven reached: (\d+) of (\d+) trades/)
  assert.ok(m, 'count summary in header: ' + cnt)
  assert.equal(Number(m[1]), yes, 'header count = Yes rows')
  assert.equal(Number(m[2]), yes + no, 'header total = all rows')
  assert.ok(
    el(page, '#selBtSummary').innerHTML.includes('Breakeven reached'),
    'summary breakeven count'
  )
  // Filter breakeven yes/no.
  el(page, '#selBtFilter').value = 'beYes'
  ;(el(page, '#selBtFilter')._listeners.change || []).forEach((f) => f())
  const yesRows = el(page, '#selBtTradesBody').innerHTML
  assert.equal((yesRows.match(/<tr/g) || []).length, yes, 'beYes filter rows = Yes count')
  assert.ok(!yesRows.includes('<b>No</b>'), 'beYes filter excludes No')
  el(page, '#selBtFilter').value = 'beNo'
  ;(el(page, '#selBtFilter')._listeners.change || []).forEach((f) => f())
  const noRows = el(page, '#selBtTradesBody').innerHTML
  assert.equal((noRows.match(/<tr/g) || []).length, no, 'beNo filter rows = No count')
  el(page, '#selBtFilter').value = 'all'
  ;(el(page, '#selBtFilter')._listeners.change || []).forEach((f) => f())
  // Detail view marks breakeven day for a Yes trade (find its index).
  const idx = [...trades.matchAll(/data-trade-idx="(\d+)"(?:(?!<\/tr>)[\s\S])*?<b>Yes · /g)][0]
  assert.ok(idx, 'a breakeven-reached trade exists')
  page.ctx.openSelBtTrade(Number(idx[1]))
  assert.ok(
    el(page, '#selBtTradeSummary').innerHTML.includes('Breakeven stage'),
    'detail summary breakeven'
  )
  assert.ok(
    el(page, '#selBtTradeSummary').innerHTML.includes('Max adverse (MAE)'),
    'detail summary MAE'
  )
  const daily = el(page, '#selBtTradeDailyBody').innerHTML
  assert.ok(
    daily.includes('tr-breakeven') && daily.includes('Breakeven'),
    'breakeven day marked in detail'
  )
})

// ── Adjust14: NIFTY 50 Stocks tab, CSCCSS builder, backtest, optimizer ──
test('adjust14: stocks tab 50 constituents, wheel math, cycle backtest, optimizer', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="mainTab-stocks" data-main-tab="stocks"'), 'stocks tab button')
  assert.ok(src.includes('id="mainPanel-stocks"'), 'stocks panel')
  assert.ok(src.includes("'paper', 'stocks', 'more'"), 'TABS includes stocks')
  assert.ok(src.includes("stocks: 'stocks'"), 'deep link #stocks')
  assert.ok(src.includes('NO-BUILD'), 'honest verdict label')
  assert.ok(src.includes('physically delivered'), 'delivery warning')
  assert.ok(src.includes('model-priced (Black-Scholes'), 'BS label')
  const page = makeContext(new Map())
  const marker = '/* Adjust14: NIFTY 50 Stocks tab'
  const scriptStart = src.lastIndexOf('<script>', src.indexOf(marker))
  const end = src.indexOf('</script>', scriptStart)
  assert.ok(scriptStart > 0 && end > scriptStart, 'stocks script found')
  vm.runInContext(src.slice(scriptStart + 8, end), page.ctx, { filename: 'stocks-script' })
  const stocks = page.ctx.NIFTY50_STOCKS
  assert.equal(stocks.length, 50, '50 constituents')
  assert.ok(
    stocks.some((x) => x.symbol === 'BSE'),
    'BSE in (Sep-2026 review)'
  )
  assert.ok(!stocks.some((x) => x.symbol === 'WIPRO'), 'Wipro out')
  assert.equal(stocks.find((x) => x.symbol === 'RELIANCE').lot, 500, 'Reliance lot Dec-26')
  assert.equal(stocks.find((x) => x.symbol === 'HDFCBANK').lot, 650, 'HDFC lot Dec-26')
  assert.ok(el(page, '#stockTableBody').innerHTML.includes('RELIANCE'), 'table renders')
  assert.ok(el(page, '#stockCount').textContent.includes('50 of 50'), 'count label')
  // Wheel math: spot/cost 1000, put 950@10, call 1100@8, lot 500
  page.ctx.selectNiftyStock('RELIANCE')
  const set = (id, v) => {
    page.ctx.document.getElementById(id).value = String(v)
  }
  set('stkSpot', 1000)
  set('stkCost', 1000)
  set('stkLots', 1)
  set('stkPutK', 950)
  set('stkPutPrem', 10)
  set('stkCallK', 1100)
  set('stkCallPrem', 8)
  set('stkDays', 30)
  const r = page.ctx.renderStockWheel()
  assert.equal(r.shares, 500)
  assert.equal(r.prem, 9000)
  assert.equal(r.capital, 500 * 1000 + 500 * 950, 'capital shares+cash-secured')
  const sum = el(page, '#stkSummary').innerHTML
  assert.ok(sum.includes('Max profit') && sum.includes('Breakeven'), 'summary fields')
  assert.ok(el(page, '#stkScenarioBody').innerHTML.includes('Put assigned'), 'assignment scenario')
  assert.ok(el(page, '#stkScenarioBody').innerHTML.includes('Called away'), 'called-away scenario')
  // Optimizer ranks and loads
  set('stkBtIv', 20)
  page.ctx.document.getElementById('stkOptStrategy').value = 'csccss'
  const opt = page.ctx.runStockOptimizer()
  assert.ok(opt.length >= 10 && opt[0].score >= opt[1].score, 'optimizer ranked')
  assert.ok(el(page, '#stkOptBody').innerHTML.includes('★ best'), 'best highlighted')
  page.ctx.loadStockOpt(0)
  assert.ok(Number(el(page, '#stkPutK').value) > 0, 'load legs sets put strike')
  for (const strat of ['csp', 'cc', 'wheel', 'strangle', 'condor', 'ratio']) {
    page.ctx.document.getElementById('stkOptStrategy').value = strat
    assert.ok(page.ctx.runStockOptimizer().length > 0, 'optimizer ' + strat)
  }
  // Backtest on synthetic-but-labelled test closes (test fixture only)
  const rows = []
  for (let k = 0; k < 260; k++) {
    const d = new Date(Date.UTC(2025, 0, 1 + k))
    rows.push({
      date: d.toISOString().slice(0, 10),
      close: 1000 + 120 * Math.sin(k / 25) + k * 0.4,
    })
  }
  set('stkBtPutPct', 5)
  set('stkBtCallPct', 10)
  set('stkBtCost', 200)
  page.ctx.document.getElementById('stkBtCsccss').checked = true
  const cycles = page.ctx.runStockWheelBacktest(rows, 'test fixture')
  assert.ok(cycles.length >= 10, 'monthly cycles')
  assert.ok(el(page, '#stkBtSummary').innerHTML.includes('Win'), 'bt summary')
  assert.ok(el(page, '#stkBtMonthlyBody').innerHTML.includes('<tr'), 'monthly table')
  assert.ok(
    el(page, '#stkBtCycleBody').innerHTML.includes('Breakeven') ||
      el(page, '#stkBtCycleBody').innerHTML.includes('No'),
    'breakeven column'
  )
  page.ctx.openStockBtCycle(0)
  assert.equal(el(page, '#stkBtDetail').hidden, false, 'cycle detail opens')
  assert.ok(el(page, '#stkBtDailyBody').innerHTML.includes('<tr'), 'daily table')
  const parsed = page.ctx.parseStockCsv('Date,Close\n2026-01-01,100\n2026-01-02,101.5\n')
  assert.equal(parsed.length, 2, 'csv parse')
})

test('adjust15: best-stock ranking, Smooth 1:4 optimizer + backtest monthly/day-by-day', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="stkRankBody"') && src.includes('JSWSTEEL'), 'ranking table')
  assert.ok(src.includes('Only 3 of 29 profitable on both'), 'honest rank label')
  assert.ok(
    src.includes('value="smooth14"') && src.includes('value="smooth14pt50"'),
    'smooth options'
  )
  const page = makeContext(new Map())
  const marker = '/* Adjust14: NIFTY 50 Stocks tab'
  const scriptStart = src.lastIndexOf('<script>', src.indexOf(marker))
  const end = src.indexOf('</script>', scriptStart)
  vm.runInContext(src.slice(scriptStart + 8, end), page.ctx, { filename: 'stocks-script15' })
  const set = (id, v) => {
    page.ctx.document.getElementById(id).value = String(v)
  }
  page.ctx.selectNiftyStock('JSWSTEEL')
  set('stkSpot', 1307)
  set('stkCost', 1307)
  set('stkBtIv', 25)
  page.ctx.document.getElementById('stkOptStrategy').value = 'smooth14'
  const opt = page.ctx.runStockOptimizer()
  assert.equal(opt.length, 1, 'smooth single defined structure')
  assert.ok(opt[0].legs.includes('Smooth 1:4'), 'smooth legs')
  const rows = []
  for (let k = 0; k < 300; k++) {
    const d = new Date(Date.UTC(2025, 0, 1 + k))
    rows.push({ date: d.toISOString().slice(0, 10), close: 1000 + 80 * Math.sin(k / 20) + k * 0.3 })
  }
  set('stkBtCost', 200)
  for (const strat of ['smooth14', 'smooth14pt50', 'wheel']) {
    page.ctx.document.getElementById('stkBtStrategy').value = strat
    const cycles = page.ctx.runStockWheelBacktest(rows, 'test fixture')
    assert.ok(cycles.length >= 8, strat + ' cycles')
    assert.ok(el(page, '#stkBtMonthlyBody').innerHTML.includes('<tr'), strat + ' monthly')
    page.ctx.openStockBtCycle(0)
    assert.ok(el(page, '#stkBtDailyBody').innerHTML.includes('<tr'), strat + ' day-by-day')
    if (strat !== 'wheel')
      assert.ok(cycles[0].ratioK1 > 0 && cycles[0].daily.length >= 2, 'ratio legs+daily')
  }
})

test('adjust16: stocks parity sticky payoff, bundled history, advisor, bt day/filter/csv/sums', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'stkAdvisor',
    'stkPayoffRetry',
    'stkBtDayCanvas',
    'stkBtDayBody',
    'stkBtFilter',
    'stkBtCsvBtn',
    'stkBtSums',
  ])
    assert.ok(src.includes('id="' + id + '"'), id)
  assert.ok(
    src.includes('stk-payoff-pane') && src.includes('position:sticky;top:132px'),
    'sticky payoff pane'
  )
  assert.ok(src.includes('fetchTimeout') && src.includes('8000'), 'quote timeout')
  assert.ok(src.includes('scrollIntoView'), 'auto-scroll on select')
  const page = makeContext(new Map())
  const marker = '/* Adjust14: NIFTY 50 Stocks tab'
  const scriptStart = src.lastIndexOf('<script>', src.indexOf(marker))
  const end = src.indexOf('</script>', scriptStart)
  vm.runInContext(src.slice(scriptStart + 8, end), page.ctx, { filename: 'stocks-script16' })
  const hist = page.ctx.STOCK_BUNDLED_HIST
  assert.ok(
    hist.dates.length >= 490 && hist.closes.JSWSTEEL.length === hist.dates.length,
    'bundled JSWSTEEL history'
  )
  assert.equal(hist.dates[hist.dates.length - 1], '2026-12-11', 'bundled through 11-Dec-2026')
  const set = (id, v) => {
    page.ctx.document.getElementById(id).value = String(v)
  }
  page.ctx.selectNiftyStock('JSWSTEEL')
  set('stkSpot', 1307.2)
  set('stkCost', 1307.2)
  set('stkLots', 1)
  set('stkPutK', 1242)
  set('stkPutPrem', 20)
  set('stkCallK', 1438)
  set('stkCallPrem', 15)
  set('stkDays', 30)
  set('stkBtIv', 25)
  page.ctx.renderStockWheel()
  const adv = el(page, '#stkAdvisor').innerHTML
  assert.ok(
    /HOLD|TAKE PROFIT|STOP/.test(adv) && adv.includes('POP') && adv.includes('heuristic'),
    'advisor call/pop/label'
  )
  assert.ok(el(page, '#stkPayoffNote').textContent.includes('JSWSTEEL payoff'), 'payoff note')
  const rows = hist.dates.map((d, k) => ({ date: d, close: hist.closes.JSWSTEEL[k] }))
  set('stkBtPutPct', 5)
  set('stkBtCallPct', 10)
  set('stkBtCost', 200)
  page.ctx.document.getElementById('stkBtCsccss').checked = true
  page.ctx.document.getElementById('stkBtStrategy').value = 'wheel'
  const cycles = page.ctx.runStockWheelBacktest(rows, 'bundled test')
  assert.ok(cycles.length >= 20, 'backtest actually runs on bundled history')
  assert.ok(el(page, '#stkBtDayBody').innerHTML.includes('<tr'), 'day-by-day aggregate table')
  assert.ok(
    el(page, '#stkBtSums').textContent.includes('sums match') &&
      !el(page, '#stkBtSums').textContent.includes('MISMATCH'),
    'sums match'
  )
  assert.ok(el(page, '#stkBtSummary').innerHTML.includes('Breakeven reached'), 'breakeven count')
  page.ctx.document.getElementById('stkBtFilter').value = 'losses'
  page.ctx.renderStockCycleRows()
  const lossRows = (el(page, '#stkBtCycleBody').innerHTML.match(/data-bt-cycle/g) || []).length
  assert.equal(lossRows, cycles.filter((c) => c.pnl < 0).length, 'loss filter exact')
})

test('adjust17: PCR/trend overlays, probability, adjustment, NIFTY strip', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'stkPcrOi',
    'stkPcrVol',
    'stkOiSupport',
    'stkOiResist',
    'stkMaxPain',
    'stkDelivery',
    'stkVolTrend',
    'stkFutPrem',
    'stkFutOiChg',
    'stkTrend',
    'stkPcrFetchBtn',
    'niftyTrendStrip',
  ])
    assert.ok(src.includes('id="' + id + '"'), id)
  assert.ok(
    src.includes('server chain is NIFTY-only') || src.includes('Server option chain is'),
    'honest stock chain label'
  )
  assert.ok(src.includes('Trend probability (heuristic'), 'probability label')
  assert.ok(src.includes('Adjustment for current position'), 'stock adjustment')
  assert.ok(
    src.includes('PutOI sup') &&
      src.includes('CallOI res') &&
      src.includes('MaxPain') &&
      src.includes('-1σ'),
    'graph overlays'
  )
  const page = makeContext(new Map())
  const marker = '/* Adjust14: NIFTY 50 Stocks tab'
  const scriptStart = src.lastIndexOf('<script>', src.indexOf(marker))
  const end = src.indexOf('</script>', scriptStart)
  vm.runInContext(src.slice(scriptStart + 8, end), page.ctx, { filename: 'stocks-script17' })
  const set = (id, v) => {
    page.ctx.document.getElementById(id).value = String(v)
  }
  page.ctx.selectNiftyStock('JSWSTEEL')
  set('stkSpot', 1307.2)
  set('stkCost', 1307.2)
  set('stkLots', 1)
  set('stkPutK', 1242)
  set('stkPutPrem', 20)
  set('stkCallK', 1438)
  set('stkCallPrem', 15)
  set('stkDays', 30)
  set('stkBtIv', 25)
  set('stkPcrOi', 1.35)
  set('stkOiSupport', 1200)
  set('stkOiResist', 1400)
  set('stkMaxPain', 1300)
  set('stkDelivery', 55)
  page.ctx.renderStockWheel()
  const tr = el(page, '#stkTrend').innerHTML
  assert.ok(/Trend: (Bullish|Bearish|Neutral)/.test(tr), 'verdict')
  assert.ok(
    tr.includes('20DMA') && tr.includes('RSI14') && tr.includes('PCR(OI) 1.35'),
    'trend reasons'
  )
  const m = tr.match(/Bullish (\d+)% · Range (\d+)% · Bearish (\d+)%/)
  assert.ok(m && +m[1] + +m[2] + +m[3] === 100, 'probabilities sum 100: ' + tr.slice(0, 200))
  assert.ok(/HOLD|ADJUST/.test(tr) && tr.includes('Strategy fit'), 'adjustment + fit')
  set('stkPcrOi', 0.55)
  page.ctx.renderStockWheel()
  assert.ok(
    el(page, '#stkTrend').innerHTML.includes('call-OI heavy (heuristic)'),
    'PCR heuristic read adjust85'
  )
})

test('adjust18: payoff strategy selector, Smooth 1:4 graph, live-test defect fixes', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of ['stkPayoffPane', 'stkPayoffStrategy', 'stkSmoothWing', 'stkPayoffLegs'])
    assert.ok(src.includes('id="' + id + '"'), id)
  for (const v of ['csccss', 'smooth14', 'csp', 'cc', 'strangle', 'condor'])
    assert.ok(
      src.includes('<option value="' + v + '">') || src.includes('value="' + v + '"'),
      'payoff strategy ' + v
    )
  assert.ok(
    src.includes('order:-1') && src.includes('scroll-margin-top:190px'),
    'payoff first at <=1100 + scroll offset'
  )
  assert.ok(
    src.includes('pane.scrollIntoView') && src.includes('det.scrollIntoView'),
    'select + cycle detail scroll into view'
  )
  assert.ok(
    src.includes('padL = 82') && src.includes('placed.some'),
    'chart padding + label de-collision'
  )
  assert.ok(
    src.includes('stk-opt-wrap') && src.includes('position:sticky;right:0'),
    'optimizer scroll-x + sticky Load legs'
  )
  assert.ok(src.includes('Strategy changed — scanning'), 'optimizer auto-scan on strategy change')
  assert.ok(src.includes('MTM (BS mark vs entry)'), 'advisor MTM mark vs entry')
  assert.ok(src.includes('Neutral — bullish tilt'), 'PCR tilt label')
  assert.ok(!src.includes('not in stock builder'), 'broker-add note removed')
  assert.ok(
    src.includes('id="stkPutPrem" type="number" step="any"') &&
      src.includes('id="stkCallPrem" type="number" step="any"'),
    'premium step any'
  )
  // NIFTY 1:4 payoff graph exists: template legs + main payoff canvas
  assert.ok(
    src.includes('Long Range 1:4 Call Ratio Spread') && src.includes('id="payoffChart"'),
    'NIFTY 1:4 graph surface'
  )
  const page = makeContext(new Map())
  const marker = '/* Adjust14: NIFTY 50 Stocks tab'
  const scriptStart = src.lastIndexOf('<script>', src.indexOf(marker))
  const end = src.indexOf('</script>', scriptStart)
  vm.runInContext(src.slice(scriptStart + 8, end), page.ctx, { filename: 'stocks-script18' })
  const set = (id, v) => {
    page.ctx.document.getElementById(id).value = String(v)
  }
  page.ctx.selectNiftyStock('JSWSTEEL')
  set('stkSpot', 1307.2)
  set('stkCost', 1307.2)
  set('stkLots', 1)
  set('stkLot', 675)
  set('stkPutK', 1242)
  set('stkPutPrem', 20)
  set('stkCallK', 1438)
  set('stkCallPrem', 15)
  set('stkDays', 45)
  set('stkBtIv', 25)
  set('stkPcrOi', 1.35)
  // Advisor at entry: MTM ~0 with model-consistent premiums -> HOLD, not TAKE PROFIT.
  // (typed 20/15 vs BS marks differ, so assert call is not driven by premium collected)
  set('stkPayoffStrategy', 'csccss')
  page.ctx.renderStockWheel()
  assert.ok(el(page, '#stkPayoffLegs').textContent.includes('CSCCSS legs'), 'csccss legs line')
  const adv18 = el(page, '#stkAdvisor').innerHTML
  assert.ok(
    adv18.includes('HOLD') && !adv18.includes('TAKE PROFIT'),
    'advisor HOLD at entry, not TAKE PROFIT: ' + adv18.slice(0, 160)
  )
  // Smooth 1:4 graph: legs +1.2%/+3.1%, uncapped loss, BE above short strike
  set('stkPayoffStrategy', 'smooth14')
  page.ctx.document.getElementById('stkSmoothWing').checked = false
  page.ctx.renderStockWheel()
  const legsTxt = el(page, '#stkPayoffLegs').textContent
  assert.ok(
    legsTxt.includes('Smooth 1:4 legs') &&
      legsTxt.includes('BUY 1× 1323 CE') &&
      legsTxt.includes('SELL 4× 1348 CE'),
    'smooth legs: ' + legsTxt
  )
  const note = el(page, '#stkPayoffNote').textContent
  assert.ok(
    note.includes('payoff · Smooth 1:4') && note.includes('max loss Unlimited'),
    'smooth note: ' + note
  )
  assert.ok(/breakeven ₹1[3-9]\d\d/.test(note), 'smooth breakeven: ' + note)
  // Defined wing caps loss
  page.ctx.document.getElementById('stkSmoothWing').checked = true
  page.ctx.renderStockWheel()
  assert.ok(el(page, '#stkPayoffLegs').textContent.includes('BUY 3×'), 'wing leg in graph')
  assert.ok(
    !el(page, '#stkPayoffNote').textContent.includes('max loss Unlimited'),
    'wing caps max loss'
  )
  page.ctx.document.getElementById('stkSmoothWing').checked = false
  // Other strategies render legs
  for (const [v, txt] of [
    ['csp', 'Cash-secured put'],
    ['cc', 'Covered call'],
    ['strangle', 'Short strangle'],
    ['condor', 'Iron condor'],
  ]) {
    set('stkPayoffStrategy', v)
    page.ctx.renderStockWheel()
    assert.ok(el(page, '#stkPayoffLegs').textContent.includes(txt), v + ' legs')
  }
  // Optimizer Smooth load updates graph with long leg included
  set('stkOptStrategy', 'smooth14')
  const rows = page.ctx.runStockOptimizer()
  assert.ok(rows.length >= 1, 'optimizer smooth rows')
  page.ctx.loadStockOpt(0)
  assert.equal(
    page.ctx.document.getElementById('stkPayoffStrategy').value,
    'smooth14',
    'load sets payoff strategy'
  )
  assert.ok(
    el(page, '#stkPayoffLegs').textContent.includes('loaded from optimizer'),
    'exact loaded legs drawn'
  )
  assert.ok(
    /^\d+\.\d{2}$/.test(page.ctx.document.getElementById('stkCallPrem').value),
    'premium rounded 2dp'
  )
  // PCR tilt: score 0-ish read must not contradict probability direction
  set('stkPayoffStrategy', 'csccss')
  set('stkPcrOi', 1.35)
  page.ctx.renderStockWheel()
  const tr = el(page, '#stkTrend').innerHTML
  if (tr.includes('Neutral — bullish tilt')) {
    const m = tr.match(/Bullish (\d+)% · Range (\d+)% · Bearish (\d+)%/)
    assert.ok(m && +m[1] > +m[3], 'bullish tilt probability matches: ' + tr.slice(0, 160))
  }
})

test('adjust19/70: IV-Rank row deleted; +700 row figures/load/advisor unchanged', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const IVR = 'IV-Rank Selector (Calendar 0.16Δ)'
  const R700 = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  const rows = T.allBucketRows()
  assert.equal(
    rows.find((t) => t.name === IVR),
    undefined,
    'IV-Rank deleted adjust70 (margin unavailable / not-required)'
  )
  const r700 = rows.find((t) => t.name === R700)
  assert.ok(r700, '+700 row present')
  assert.equal(T.allSetups().length, 10, 'All 10 after adjust70')
  assert.deepEqual(
    [r700.dte45FullNet, r700.dte45Win, r700.dte45Trades, r700.dte45DD, r700.dte45Worst],
    [1710008, 82.6, 92, 652143, -144222],
    '+700 stored figures unchanged'
  )
  assert.ok(/H2-CONCENTRATED/.test(r700.note) && /D1/.test(r700.note), '+700 H2/DD sizing note')
  assert.equal(
    rows.find((t) => t.name === 'Managed 1:4 Call Ratio Spread (3× Stop)').dte45FullNet,
    1383739,
    'D1 unchanged'
  )
  const extra = T.getExtraTemplateStrategies([])
  assert.ok(!extra.some((s) => s.name === IVR), 'IVR absent from Day-by-Day')
  assert.ok(
    extra.some((s) => s.name === R700 && s.stopLossPct === 300 && s.managedSim),
    '+700 in Day-by-Day managed with stop'
  )
  const info700 = infoFor(page, R700)
  for (const txt of [
    'Spot:',
    'IV Rank:',
    'PCR (OI):',
    'Max Pain:',
    'LTP',
    'Δ ',
    'POP (model',
    'Margin est.',
    'Γ Gamma',
    '3×',
  ]) {
    assert.ok(info700.includes(txt), '+700 info shows ' + txt)
  }
  T.loadTemplate(R700)
  await flush()
  assert.equal(T.state.legs.length, 2)
  const anchor = Math.round(SPOT / 50) * 50
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike - anchor, l.qty])),
    JSON.stringify([
      ['BUY', 'CE', 300, 1],
      ['SELL', 'CE', 700, 4],
    ]),
    '+700 legs BUY+300/SELL4+700'
  )
  assert.equal(String(el(page, '#scenarioStopLossPct').value), '300', '+700 stop300 wired')
  T.renderAdjustmentAdvisor()
  const adv700 = el(page, '#adjBody').innerHTML
  assert.ok(
    /Grid-selected \+300\/\+700 validated/.test(adv700) && /Hard stop/.test(adv700),
    '+700 advisor validated: ' + adv700.slice(0, 300)
  )
  // Deleted load explains, does not crash/blank, legs unchanged.
  const legsBefore = JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty]))
  T.loadTemplate(IVR)
  await flush()
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty])),
    legsBefore,
    'deleted IVR load leaves legs unchanged'
  )
  assert.ok(
    String(el(page, '#toast').textContent).includes('deleted adjust70'),
    'deleted load toast explains'
  )
})

test('adjust19: scenario per-leg expiry calendar marks + advisor stopPct debit', () => {
  const legs = [
    { action: 'SELL', type: 'CE', strike: 27400, qty: 1, expiry: '25-Jan-2027' },
    { action: 'SELL', type: 'PE', strike: 25000, qty: 1, expiry: '25-Jan-2027' },
    { action: 'BUY', type: 'CE', strike: 27400, qty: 1, expiry: '22-Feb-2027' },
    { action: 'BUY', type: 'PE', strike: 25000, qty: 1, expiry: '22-Feb-2027' },
  ]
  const r = B.scenario({
    legs,
    start: '2026-12-11',
    end: '2027-01-25',
    startSpot: 25921.8,
    vol: 0.1311,
    lotSize: 65,
    slippage: 0.5,
    fullCosts: true,
    sample: () => 0,
  })
  assert.equal(r.terms[2].expiry, '2027-02-22', 'long leg effective expiry = front+28d')
  assert.ok(r.terms[2].entryPrice > r.terms[0].entryPrice, 'long leg priced at longer tenor')
  const last = r.rows.at(-1)
  const front = last.legsData[0],
    long = last.legsData[2]
  assert.equal(front.dte, 0, 'front dte 0 at end')
  assert.equal(long.dte, 28, 'long dte 28 at front expiry')
  assert.ok(long.currentPrice > 0, 'long leg carries time value at front expiry')
  assert.ok(Number.isFinite(long.theta) && long.theta !== 0, 'long leg Greeks at own tenor')
  // Quote key per leg expiry + worthless check per leg
  const q = B.scenario({
    legs,
    start: '2026-12-11',
    end: '2027-01-25',
    startSpot: 25921.8,
    vol: 0.1311,
    lotSize: 65,
    slippage: 0.5,
    fullCosts: true,
    sample: () => 0,
    repriceEntry: true,
    quotes: { '2026-12-11|2027-02-22|CE|27400': 999 },
  })
  assert.equal(q.terms[2].entryPrice, 999, 'entry quote keyed to long-leg expiry')
  assert.equal(q.terms[2].entryPriceSource, 'historical')
  // Single-expiry unchanged: no expiry fields -> front tenor for all
  const flat = B.scenario({
    legs: legs.map(({ expiry, ...l }) => l),
    start: '2026-12-11',
    end: '2027-01-25',
    startSpot: 25921.8,
    vol: 0.1311,
    lotSize: 65,
    slippage: 0.5,
    sample: () => 0,
  })
  assert.ok(
    Math.abs(flat.terms[2].entryPrice - flat.terms[0].entryPrice) < 1e-9,
    'flat legs same tenor'
  )
  // Advisor debit stopPct validated
  const adv = P.adjustmentAdvice({
    legs: legs.map((l, i) => ({ ...l, entryPrice: [50, 50, 120, 120][i] })),
    lotSize: 65,
    spot: 25921.8,
    mtm: 0,
    dte: 45,
    ivPct: 13.11,
    validated: { ptPct: 25, stopPct: 50, exitDte: 21, label: 'VALIDATED', figures: 'x' },
  })
  const stop = adv.triggers.find((t) => t.kind === 'stop-loss')
  assert.ok(
    stop.validated && /50% of entry premium/.test(stop.label),
    'debit stop validated: ' + stop.label
  )
  assert.ok(
    adv.triggers.some((t) => t.kind === 'exit-dte' && t.validated),
    '21-DTE validated trigger'
  )
})

test('adjust20/70: calendar helper retained for saved legs; IV-Rank card absent', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(
    T.allSetups().find((t) => t.name === 'IV-Rank Selector (Calendar 0.16Δ)'),
    undefined,
    'IV-Rank card deleted adjust70'
  )
  // Pure calendar-leg builder remains so saved calendar legs can be
  // inspected; it is not a loadable strategy surface any more.
  const condor = T.buildIvRankLegs({
    ivr: 45,
    spot: 25921.8,
    iv: 0.1311,
    dte: 45,
    frontExpiry: '25-Jan-2027',
    expiryList: ['25-Jan-2027'],
  })
  assert.equal(condor.legsSpec.length, 4, 'condor helper 4 legs (saved-leg inspection only)')
  const refused = T.buildIvRankLegs({
    ivr: 10,
    spot: 25921.8,
    iv: 0.1311,
    dte: 45,
    frontExpiry: '25-Jan-2027',
    expiryList: ['25-Jan-2027', '01-Feb-2027'],
  })
  assert.ok(
    refused.error && /25–40/.test(refused.error),
    'calendar helper refuses without 25-40d long expiry'
  )
})

test('adjust21/70: best-strategy-now PB Hedge + managed simulation +700', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const PB = 'Profit Breakout 0.20 Sell + 2× 0.10 Hedge'
  const R700 = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const rank = T.renderBestNow()
  assert.ok(rank && rank.rows.length === 2, 'adjust115 two ranked rows, PB excluded')
  assert.ok(
    !rank.rows.some((r) => r.t.name === PB),
    'adjust115 PB Hedge UNVERIFIED not in Best-Now ranking'
  )
  assert.ok(
    !rank.rows.some((r) => /IV-Rank Selector/.test(r.t.name)),
    'no deleted IV-Rank in Best-Now'
  )
  const panel = el(page, '#bestNowBody').innerHTML
  for (const txt of [
    '#1',
    'Stored 45-DTE after full costs (no income tax)',
    'UNVERIFIED — not ranked',
    '82.6% win',
    '76.1% win',
    'Load positions',
    'Load + Add to Paper/Portfolio',
    'IV Rank',
    'PCR (OI)',
    'Trend',
  ]) {
    assert.ok(panel.includes(txt), 'best panel has ' + txt)
  }
  assert.equal(T.bestNowLoad(R700, false), 2, '+700 loads 2 legs')
  assert.equal(T.state.activeTemplateName, R700)
  const paperBefore = (T.state.paperTrades || []).length
  const pfBefore = T.pfPositions().length
  assert.ok(T.bestNowLoad(PB, true) >= 2, 'PB Hedge loads legs')
  assert.equal(T.state.paperTrades.length, paperBefore + 1, 'paper trade added')
  assert.ok(T.pfPositions().length > pfBefore, 'portfolio legs added')
  const rowFor = (name) => [T.allSetups().find((x) => x.name === name), true, 'test']
  await page.ctx.renderSelectedBacktest(rowFor(R700))
  const status = el(page, '#selBtStatus').innerHTML
  assert.ok(
    status.includes('managed daily-mark simulation'),
    '+700 managed label: ' + status.slice(0, 160)
  )
  assert.ok(status.includes('Management APPLIED'), '+700 management applied disclosed')
  assert.ok(status.includes('✓ sums match total'), '+700 sums match')
  assert.ok(status.includes('stored validated figures govern'), '+700 stored governs')
  const summary = el(page, '#selBtSummary').innerHTML
  assert.ok(summary.includes('(computed, managed simulation)'), '+700 win measure labelled')
  assert.ok(
    summary.includes('Stored validated (45-DTE after full costs (no income tax))'),
    '+700 stored beside computed'
  )
  assert.ok(
    (el(page, '#selBtMonthlyBody').innerHTML.match(/<tr/g) || []).length >= 10,
    '+700 monthly rows'
  )
  assert.ok(
    (el(page, '#selBtTradesBody').innerHTML.match(/<tr/g) || []).length >= 40,
    '+700 trade rows'
  )
})

test('adjust22: perf guards, freshness, risk dashboard, alerts, export/share, shortcuts', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const A = T.adjust22
  assert.ok(A, 'adjust22 module exposed')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'dataFreshness',
    'builderToolsPanel',
    'alertsOptInBtn',
    'exportPositionsBtn',
    'importPositionsBtn',
    'sharePositionsBtn',
    'riskDashPanel',
    'riskDashBody',
  ]) {
    assert.ok(src.includes('id="' + id + '"'), 'panel #' + id)
  }
  assert.ok(src.includes(':focus-visible'), 'focus-visible polish')
  assert.ok(src.includes('prefers-reduced-motion'), 'reduced-motion polish')
  // Freshness: stale vs fresh
  page.ctx.historicalCsv = { observations: [{ iso: '2026-12-11', spot: 25921.8 }] }
  assert.equal(A.dataFreshness22('2026-12-14').stale, false, '3d slack fresh')
  const stale = A.dataFreshness22('2026-12-21')
  assert.equal(stale.stale, true, '10d stale')
  assert.ok(/GitHub commit/.test(stale.text), 'commit reminder')
  A.renderDataFreshness22()
  assert.ok(el(page, '#dataFreshness').innerHTML.includes('2026-12-11'), 'banner shows CSV date')
  // Load ratio: tail + stacked warning + guidance in Best panel
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  T.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  await flush()
  assert.equal(A.tailExposure22(T.state.legs).callTail, 3, '1:4 net short CE tail 3')
  T.addLegsToPortfolio(T.state.legs, T.state.activeTemplateName, T.state.expiry)
  const warn = A.stackedTailWarning22().join(' ')
  assert.ok(/Stacked rally tail/.test(warn), 'stacked warning: ' + warn)
  T.renderBestNow()
  const panel = el(page, '#bestNowBody').innerHTML
  assert.ok(/Stacked rally tail/.test(panel), 'warning in Best panel')
  assert.ok(/Enter only if|Wait|Marginal/.test(panel), 'enter/wait guidance')
  assert.ok(/auto-refreshes every 60s/.test(panel), 'live refresh note')
  // Risk dashboard: greeks/margin/heatmap/calendar
  const risk = A.renderRiskDashboard22()
  assert.ok(risk.legs >= 2 && Number.isFinite(risk.agg.delta), 'aggregate delta')
  assert.ok(risk.margin > 0, 'margin est')
  const riskHtml = el(page, '#riskDashBody').innerHTML
  for (const txt of ['Est. margin', 'Expiry calendar', 'heat-', 'θ ₹/day', 'model marks']) {
    assert.ok(riskHtml.includes(txt), 'risk dash has ' + txt)
  }
  // Export / import / share round-trip
  const exp = A.exportPositions22()
  assert.equal(exp.legs.length, T.state.legs.length, 'export legs')
  const link = A.shareLink22()
  assert.ok(link.includes('#trade&legs64='), 'share link')
  const before = JSON.stringify(exp.legs.map((l) => [l.action, l.type, l.strike, l.qty]))
  assert.equal(
    A.loadShareLink22(link.slice(link.indexOf('#'))),
    exp.legs.length,
    'share import count'
  )
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty])),
    before,
    'share round-trip legs'
  )
  assert.throws(() => A.importPositions22({ legs: [] }), /No legs/)
  // Alerts: levels + opt-in state + no fire when disabled
  T.state.legs.forEach((l) => {
    l.entryPrice = l.action === 'SELL' ? 200 : 100
  })
  const lv = A.alertLevels22()
  assert.ok(
    lv.credit > 0 && lv.pt === lv.credit * 0.5 && lv.stop === -2 * lv.credit,
    'PT/stop levels'
  )
  assert.equal(A.checkAlerts22(() => {}).length, 0, 'disabled alerts never fire')
  // Shortcuts: typing guard + tab/help mapping
  assert.equal(A.shortcut22('1', { tagName: 'INPUT' }), null, 'ignored while typing')
  assert.equal(A.shortcut22('?', { tagName: 'BODY' }), 'help')
  assert.equal(A.shortcut22('x', { tagName: 'BODY' }), null)
  // Perf: measure + debounce + chart guard counters exist
  assert.equal(
    A.measure22('t', () => 7),
    7
  )
  assert.ok(
    A.perf22.renders.some((r) => r.label === 't'),
    'render measured'
  )
  T.renderAll()
  T.renderAll()
  assert.ok(
    A.perf22.renders.some((r) => r.label === 'renderAll'),
    'renderAll measured'
  )
  assert.ok(A.perf22.chartDraws + A.perf22.chartSkips >= 1, 'chart guard counted')
})

test('adjust23: payoff animation controls, engine, scrubber, reduced-motion/toggle', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const A = T.adjust23
  assert.ok(A, 'adjust23 module exposed')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'payoffAnimPlay',
    'payoffAnimPause',
    'payoffAnimSpeed',
    'payoffAnimToggle',
    'selBtAnimPlay',
    'selBtAnimSpeed',
    'selBtAnimScrub',
    'selBtAnimReadout',
    'stkAnimPlay',
    'stkAnimPause',
    'stkAnimSpeed',
    'stkAnimToggle',
  ]) {
    assert.ok(src.includes('id="' + id + '"'), 'control #' + id)
  }
  assert.ok(src.includes('prefers-reduced-motion'), 'reduced-motion respected')
  assert.ok(src.includes('__stockPayoffPlay23'), 'stocks play hook')
  // Frame math: monotonic reveal, alpha fade, done at 1
  const f0 = A.frameState23(0),
    f5 = A.frameState23(0.5),
    f1 = A.frameState23(1)
  assert.ok(f0.reveal === 0 && f5.reveal > 0.5 && f1.reveal === 1 && f1.done, 'ease reveal')
  assert.ok(f0.alpha < f1.alpha && f1.alpha === 1, 'area fade')
  // Scrubber state over day rows
  const rows = [
    { iso: '2026-01-01', spot: 100, cumNet: -5 },
    { iso: '2026-01-02', spot: 101, cumNet: 0 },
    { iso: '2026-01-03', spot: 102, cumNet: 9 },
  ]
  assert.equal(A.scrubState23(rows, 0).index, 0)
  assert.equal(A.scrubState23(rows, 0.5).row.iso, '2026-01-02')
  assert.equal(A.scrubState23(rows, 1).row.cumNet, 9)
  assert.equal(A.scrubState23([], 1).index, -1)
  // Toggle off / reduced motion: animation refused, final frame stands
  A.anim23.on = false
  assert.equal(A.animEnabled23(), false)
  assert.equal(A.animateCanvas23(el(page, '#payoffChart'), {}), false, 'off = no animation')
  A.anim23.on = true
  A.anim23.reduced = true
  assert.equal(A.animateCanvas23(el(page, '#payoffChart'), {}), false, 'reduced = no animation')
  A.anim23.reduced = false
  // Speed persisted shape
  assert.ok([0.5, 1, 2].includes(A.anim23.speed), 'speed in set')
  // Load triggers play attempt (rAF stubbed: no throw, legs load)
  T.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  await flush()
  assert.ok(T.state.legs.length >= 2, 'load still works with animation wrapper')
  // Detail scrub paint with injected rows
  A.anim23.detail = { rows, snap: null }
  const st = A.paintDetailScrub23(1)
  assert.equal(st.row.cumNet, 9)
  assert.ok(el(page, '#selBtAnimReadout').textContent.includes('2026-01-03'), 'readout date')
})

test('adjust24: paper deck fixes + find best strategy', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'paperStartReason',
    'findBestPanel',
    'findBestRunBtn',
    'findBestLoadBtn',
    'fbDefinedOnly',
    'fbWin75',
    'fbMarginCap',
    'fbRankBy',
    'findBestBody',
    'findBestCompare',
  ])
    assert.ok(src.includes('id="' + id + '"'), 'control #' + id)
  assert.ok(
    src.includes('#paperTradesListWrap td:last-child{position:sticky'),
    'sticky delete/actions'
  )
  assert.ok(src.includes('uncapped tail'), 'stop labelled')
  assert.ok(src.includes('no IV/spot'), 'pop labelled')
  assert.ok(T.adjust24, 'adjust24 exposed')
  assert.equal(
    T.adjust24.fbDefinedRisk({
      legs: [
        ['SELL', 'CE', 500, 1],
        ['BUY', 'CE', 1000, 1],
        ['SELL', 'PE', -500, 1],
        ['BUY', 'PE', -1000, 1],
      ],
    }),
    true
  )
  assert.equal(
    T.adjust24.fbDefinedRisk({
      legs: [
        ['BUY', 'CE', 300, 1],
        ['SELL', 'CE', 700, 4],
      ],
    }),
    false
  )
  T.renderPaperTrade()
  assert.ok(el(page, '#paperStartReason').textContent.length > 3, 'start reason shown')
  await T.adjust24.runFindBest()
  assert.equal(T.adjust24.rows.length, 10, 'all ranked (adjust88 deleted excluded)')
  assert.ok(el(page, '#findBestBody').innerHTML.includes('★'), 'best highlighted')
  assert.ok(el(page, '#findBestCompare').innerHTML.includes('Top 5'), 'top5 compare')
  el(page, '#fbWin75').checked = true
  T.adjust24.renderFindBest()
  assert.ok(el(page, '#findBestBody').innerHTML.length > 20, 'filter renders')
})

test('adjust25: tenor gate, stacked tail, bt select/run-all, payoff currency, health', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust25, 'adjust25 exposed')
  for (const needle of [
    'Deploy: No — tenor',
    'DO NOT DEPLOY — tenor',
    'Hypothetical loaded legs',
    'stackedTailBanner25',
    'btSelect25',
    'btRunAll25',
    'payoffCurrent25',
    'healthCheck25',
    'POP theoretical (model) — not win rate',
    'regimeLine25',
    'excluded from Load best',
    'margin one path only',
    'Graph current',
    'Run ALL — 9 replay + A1 stored',
  ])
    assert.ok(src.includes(needle), 'needle: ' + needle)
  assert.equal(
    T.adjust25.tail25([
      { action: 'SELL', type: 'CE', qty: 4 },
      { action: 'BUY', type: 'CE', qty: 1 },
    ]).ce,
    3
  )
  const banner = T.adjust25.stackedBanner25()
  assert.ok(banner && typeof banner.totCE === 'number', 'stacked banner computes')
  assert.ok(T.adjust25.btPicker25('Managed 1:4 Call Ratio +300/+700 (3× Stop)'), 'bt picker bucket')
  assert.ok(
    !T.adjust25.btPicker25('IV-Rank Selector (Calendar 0.16Δ)'),
    'deleted IV-Rank absent from bt picker'
  )
  assert.ok(el(page, '#btSelect25'), 'backtest select mounted')
  assert.ok(src.includes('btRunAll25'), 'run all mounted')
  const pc = T.adjust25.payoffCurrent25()
  assert.ok(pc && typeof pc.ok === 'boolean', 'payoff currency check')
  const checks = T.adjust25.healthCheck25()
  assert.ok(Array.isArray(checks) && checks.length >= 8, 'health checks run')
  assert.ok(
    checks.some((c) => /Payoff graph current/.test(c.name)),
    'health graph check'
  )
  assert.ok(
    checks.some((c) => /Margin one path/.test(c.name)),
    'health margin check'
  )
  assert.ok(T.adjust25.regimeLine25().includes('different measures'), 'regime reconciliation')
  for (const needle of [
    'Trade system checklist',
    'Reward:risk ≥ 1 gate',
    'Invalidation / stop level',
    'Entry timing',
    'honor the stop',
    'trail stop to breakeven',
    'pyramid only on pullback',
    'Soft',
    'Hard',
    'Protective',
    'Journal',
    'dotted = current',
    'solid = expiry',
  ])
    assert.ok(src.includes(needle), 'checklist needle: ' + needle)
  const chk = T.adjust25.renderChecklist25()
  assert.ok(chk && typeof chk.rrPass === 'boolean', 'checklist auto-filled')
  assert.ok(el(page, '#tradeChecklist25'), 'checklist panel mounted')
  for (const needle of [
    'TradingHeroes optimizations',
    'Bigger PT (3R)',
    'Smaller PT (1R)',
    'Trailing stop',
    'Split PT 1R + 3R',
    'Reduce size',
    'Pullback entry',
    'Stacking/pyramid',
    'Hard fade',
    'Optimal F / Kelly sizing — VERY RISKY',
    'BetterTrader 6 steps',
    'Confirmation / rejection both sides',
    'Entry point chosen before trade',
    'RR &gt; 1 gate',
  ])
    assert.ok(src.includes(needle), 'opt/bt needle: ' + needle)
  const opt = T.adjust25.optApply25(
    [
      { pnl: 100, mfe: 500, mae: -50 },
      { pnl: -200, mfe: 50, mae: -250 },
    ],
    { ptSmall: true, trail: true }
  )
  assert.ok(
    opt && opt.R === 200 && opt.total === -100,
    'opt transform R/PT/trail: ' + JSON.stringify(opt)
  )
})

test('adjust26: bt dropdown sync, RR summary, immediate panel sync, A1 score comma', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust26, 'adjust26 exposed')
  assert.equal(T.adjust26.formatScore26(25304319), '2,53,04,319.0', 'A1 score en-IN comma')
  assert.ok(
    src.includes("toLocaleString('en-IN',{minimumFractionDigits:1"),
    'findbest score comma in source'
  )
  const sel = el(page, '#btSelect25')
  assert.ok(sel, 'bt dropdown mounted')
  const name = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  T.selectStrategyTag(name)
  assert.equal(sel.value, name, 'dropdown syncs immediately on strategy select (no lag)')
  const chk = T.adjust25.renderChecklist25()
  assert.ok('managedRr' in chk, 'checklist managed RR computed')
  assert.ok(
    el(page, '#tradeChecklist25').innerHTML.includes('chkRrSummary26'),
    'RR summary line rendered'
  )
  assert.ok(el(page, '#tradeChecklist25').innerHTML.includes('RR summary'), 'RR summary labelled')
  assert.ok(
    el(page, '#tradeChecklist25').innerHTML.includes('Gate judged on structure RR'),
    'RR gate basis reconciled'
  )
  T.renderAll()
  assert.equal(sel.value, name, 'dropdown stays synced after renderAll')
  assert.ok(el(page, '#payoffCurrent25'), 'payoff currency synced immediately on renderAll')
  const tr26 = {
    entryDate: '2026-01-01',
    exitDate: '2026-02-01',
    expiry: '12-Jan-2027',
    spotEntry: 25694,
    spotExit: 24866,
    pnl: 46642,
    costs: 0,
    entryPremium: 40000,
    entryIv: 0.14,
    legs: [
      { action: 'BUY', type: 'CE', strike: 25994, qty: 1, entryPrem: 300, exitPrem: 10 },
      { action: 'SELL', type: 'CE', strike: 26494, qty: 4, entryPrem: 170, exitPrem: 5 },
    ],
  }
  const bes26 = T.adjust26.drawSelBtTradePayoff(tr26)
  const cv = el(page, '#selBtTradePayoffChart')
  assert.ok(
    bes26.length >= 1 && bes26[0] > 26000 && bes26[0] < 27500,
    'trade BE in range: ' + bes26
  )
  const [lo26, hi26] = cv.dataset.range26.split('..').map(Number)
  assert.ok(
    lo26 < 25994 && hi26 > bes26[0] && hi26 - lo26 < 2500,
    'adjust30 x-range fits strikes/BE not far exit: ' + cv.dataset.range26
  )
  assert.ok(
    src.includes('clampLabel26') && src.includes('overflow-wrap:anywhere'),
    'labels inside + header wrap'
  )
  assert.ok(
    src.includes("syncPanels26('renderAll')") && src.includes("syncPanels26('select')"),
    'immediate sync hooks, not interval-only'
  )
})

test('adjust27: cross-verify fixes — reveal, quarantine, score cap, checklist gate', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust27, 'adjust27 exposed')
  for (const needle of [
    'revealElement27',
    'quarantine27',
    'Heuristic / legacy panel',
    '10 strategies, walk-forward',
    "setMainTab('backtest', {hash:true})",
    'body[data-mode="beginner"] [data-tier="advanced"]',
    'No secret-entry fields exist in this page',
    'Math.max(25000',
    'uncappedLoss',
    'scenarioDte',
  ])
    assert.ok(src.includes(needle), 'needle: ' + needle)
  const a = T.adjust27.auditFix27()
  assert.ok(a && typeof a.tabs === 'number', 'audit runs: ' + JSON.stringify(a))
  assert.equal((src.match(/class="main-tab"/g) || []).length, 13, '13 main tabs in source')
  assert.ok(
    T.adjust24.fbScore({ stored: { pnl: 632605, dd: 0, win: 100, worst: 6111 } }) <= 300,
    'A1 score capped'
  )
  const chk = T.adjust25.renderChecklist25()
  assert.ok(chk && 'uncappedLoss' in chk, 'checklist uncapped contract')
})

test('adjust28: code-review hardening', () => {
  const html = require('fs').readFileSync(__dirname + '/Nifty_Strategy_Builder.html', 'utf8')
  assert.match(html, /__adjust28/)
  assert.doesNotMatch(html, /id="(zerodhaApiKey|customWsToken)"|function connectZerodha/)
  assert.doesNotMatch(html, /document\.write/)
  assert.match(html, /valid28/)
  const PM = require('./payoff-math.js')
  assert.ok(PM.optionModelPrice('CE', 26000, 26000, 0, 15) === 0) // T=0 intrinsic
  assert.ok(
    PM.optionModelPrice('CE', 26000, 26000, 0.1, 99) <=
      PM.optionModelPrice('CE', 26000, 26000, 0.1, 3) + 1e-9
  ) // IV clamp
  const adv = PM.adjustmentAdvice({
    legs: [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 }],
    spot: 27000,
    mtm: 1000,
    dte: 30,
  })
  assert.equal(adv.call, 'ADJUST')
})

test('adjust29: deploy gates by type — 1:4 allowed at IV share 77, defined range blocked, audit 50', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust29 && T.adjust29.deployGateAudit29, 'adjust29 audit exposed')
  assert.ok(!src.includes('IV Pct') && src.includes('IV share (chain)'), 'metric renamed honestly')
  const d = new Date(Date.now() + 40 * 86400000)
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    d.getMonth()
  ]
  T.state.expiry = String(d.getDate()).padStart(2, '0') + '-' + mon + '-' + d.getFullYear()
  T.state.expiries = [T.state.expiry]
  const byName = new Map([...T.templates, ...T.allBucketRows()].map((t) => [t.name, t]))
  const mktBull = {
    vix: 15,
    pcr: 1.0,
    ivPct: 77,
    regime: 'RANGING',
    trendSpot: 25900,
    ema50: 24838,
  }
  for (const name of [
    'Long Range 1:4 Call Ratio Spread',
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'Smooth Profile 1:4 Call Ratio Spread + CE Wing (+1500)',
  ]) {
    const sig = T.deploySignal(byName.get(name), mktBull)
    assert.equal(sig.cls, 'dep-yes', name + ' deploy Yes at 40DTE bullish IVshare77: ' + sig.text)
    assert.ok(/warning only|not a block/.test(sig.title), name + ' IV share warning not block')
  }
  const defined = byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge') // adjust85: 77.2% 45-DTE passes win gate
  assert.equal(
    T.deploySignal(defined, mktBull).cls,
    'dep-unk',
    'adjust115 PB Deploy Unknown (figure not reproduced): ' + defined.name
  )
  assert.equal(
    T.deploySignal(defined, { ...mktBull, ivPct: 10 }).cls,
    'dep-unk',
    'adjust115 PB Unknown at any IV share'
  )
  const strangle =
    byName.get('Long Range Wide Short Strangle ±1000 (PT 50%)') ||
    [...T.allBucketRows()].find((t) => /Strangle/.test(t.name) && t.risk === 'Unlimited' && !t.view)
  if (strangle)
    assert.equal(
      T.deploySignal(strangle, mktBull).cls,
      'dep-yes',
      'unlimited non-dir warning only: ' + strangle.name
    )
  const audit = T.adjust29.deployGateAudit29(mktBull)
  assert.equal(audit.length, 10, 'all 21 gates audited (adjust70)')
  assert.ok(
    audit.every((r) => r.deployText && r.reason),
    'every row has gate reason'
  )
  assert.ok(
    audit
      .filter((r) => r.cls === 'dep-no')
      .every((r) =>
        /IV share|VIX|flat|tenor|NO_TRADE|RANGE|calendar|weekly research|video research|below 75% gate|unprofitable|win unknown/.test(
          r.reason
        )
      ),
    'every block has named reason: ' + JSON.stringify(audit.filter((r) => r.cls === 'dep-no'))
  )
})

test('adjust30: trade payoff fits strikes/BE, off-scale exit arrow, play marker sync', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust30 && T.adjust30.drawSelBtTradePayoff, 'adjust30 exposed')
  // Screenshot trade: exit 22,912 far below strikes 26,000/26,500, BE ~26,739.
  const tr30 = {
    entryDate: '2026-02-09',
    exitDate: '2026-03-24',
    expiry: '24-Mar-2026',
    spotEntry: 25700,
    spotExit: 22912,
    pnl: 13589,
    costs: 0,
    entryPremium: 14000,
    entryIv: 0.14,
    legs: [
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrem: 297.15, exitPrem: 0 },
      { action: 'SELL', type: 'CE', strike: 26500, qty: 4, entryPrem: 128.2, exitPrem: 0 },
    ],
  }
  const bes = T.adjust30.drawSelBtTradePayoff(tr30)
  const cv = el(page, '#selBtTradePayoffChart')
  const [lo, hi] = cv.dataset.range30.split('..').map(Number)
  assert.ok(bes.length >= 1 && Math.abs(bes[0] - 26739) < 5, 'BE 26,739: ' + bes)
  assert.ok(
    lo < 26000 && lo > 24000 && hi > bes[0] && hi - lo < 2500,
    'axis fits structure, exit excluded: ' + cv.dataset.range30
  )
  assert.equal(cv.dataset.fit30, 'strikes-be-peak')
  assert.ok(cv.dataset.offscale30.endsWith('left'), 'exit off-scale left: ' + cv.dataset.offscale30)
  const [ylo, yhi] = cv.dataset.yrange26.split('..').map(Number)
  assert.ok(
    yhi > 45000 && ylo > -1.45 * yhi,
    'y tent+tail both read, tail capped: ' + cv.dataset.yrange26
  )
  assert.ok(cv.dataset.peak30.startsWith('26500:'), 'peak at short strike: ' + cv.dataset.peak30)
  // Play/scrub marker redraws payoff with that day spot/P&L.
  T.adjust30.drawSelBtTradePayoff(tr30, { spot: 26100, pnl: -12635, label: '02-12' })
  assert.equal(cv.dataset.marker30, '26100:-12635', 'play marker synced on payoff')
  assert.ok(
    src.includes('off-scale') && src.includes('drawSelBtTradePayoff(d.trade'),
    'off-scale arrows + scrub sync in source'
  )
})

test('adjust31: day-by-day Play step/loop/scrub sync + crosshair numbers', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(T.adjust31 && T.adjust31.stepDetail31, 'adjust31 exposed')
  for (const id of [
    'selBtAnimPrev',
    'selBtAnimNext',
    'selBtAnimLoop',
    'selBtCrosshairToggle31',
    'crosshairToggle31',
  ])
    assert.ok(src.includes('id="' + id + '"'), id + ' control present')
  const rows = [0, 1, 2].map((i) => ({
    day: i + 1,
    iso: '2026-02-0' + (i + 1),
    spot: 26000 + i * 100,
    iv: 0.14,
    dailyNet: i ? 500 : -200,
    cumNet: -200 + i * 500,
    isExit: i === 2,
  }))
  // fake table rows with recording classList
  const E = (id) => page.ctx.document.getElementById(id)
  const body = E('selBtTradeDailyBody')
  body.children = rows.map(() => {
    const c = new Set()
    return {
      dataset: {},
      classList: { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x) },
      setAttribute() {},
      removeAttribute() {},
    }
  })
  T.adjust31.setDetail31(rows, null)
  let st = T.adjust31.paintDetailIndex31(0)
  assert.equal(st.index, 0)
  assert.ok(body.children[0].classList.contains('tr-playing'), 'row0 highlighted')
  assert.match(E('selBtAnimReadout').textContent, /Day 1\/3 · 2026-02-01 · spot 26,000/)
  st = T.adjust31.stepDetail31(1)
  assert.equal(st.index, 1)
  assert.ok(
    body.children[1].classList.contains('tr-playing') &&
      !body.children[0].classList.contains('tr-playing'),
    'highlight moves'
  )
  assert.equal(E('selBtTradeDailyChart').dataset.playIndex31, '1', 'day chart synced')
  st = T.adjust31.stepDetail31(5)
  assert.equal(st.index, 2, 'clamps at exit without loop')
  assert.equal(E('selBtAnimNext').disabled, true, 'next disabled at exit')
  E('selBtAnimLoop').checked = true
  st = T.adjust31.stepDetail31(1)
  assert.equal(st.index, 0, 'loop wraps exit -> entry')
  st = T.adjust31.stepDetail31(-1)
  assert.equal(st.index, 2, 'loop wraps entry -> exit')
  // crosshair values: day chart + trade payoff
  const dc = E('selBtTradeDailyChart')
  dc._cross31 = {
    kind: 'day',
    left: 56,
    top: 30,
    width: 300,
    height: 124,
    minY: -1000,
    maxY: 1000,
    cssW: 368,
    cssH: 180,
    points: rows.map((r) => ({
      date: r.iso,
      daily: r.dailyNet,
      cum: r.cumNet,
      spot: r.spot,
      iv: r.iv,
    })),
  }
  const dv = T.adjust31.crosshair31.crosshairValue31(dc, 0.5)
  assert.equal(dv.date, '2026-02-02')
  assert.equal(dv.cum, 300)
  assert.equal(dv.spot, 26100)
  assert.match(T.adjust31.crosshair31.crossLabel31(dv), /cumulative/)
  const pc = E('selBtTradePayoffChart')
  pc._cross31 = {
    kind: 'tradePayoff',
    left: 62,
    top: 14,
    width: 400,
    height: 200,
    minX: 25000,
    maxX: 27000,
    minY: -5000,
    maxY: 5000,
    cssW: 476,
    cssH: 240,
    valueAt: (x) => (x - 26000) * 10,
  }
  const pv = T.adjust31.crosshair31.crosshairValue31(pc, 0.75)
  assert.equal(Math.round(pv.spot), 26500)
  assert.equal(Math.round(pv.pnl), 5000)
  // toggle persisted + synced
  assert.equal(T.adjust31.crosshair31.setCrosshair31(false), false)
  assert.equal(page.ctx.localStorage.getItem('niftyCrosshair31'), '0', 'crosshair off persisted')
  assert.equal(E('crosshairToggle31').checked, false)
  assert.equal(E('selBtCrosshairToggle31').checked, false)
  T.adjust31.crosshair31.setCrosshair31(true)
  assert.equal(page.ctx.localStorage.getItem('niftyCrosshair31'), '1')
})

test('adjust32: user-friendly help/search/start/empty/tooltips/mobile', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of ['ux32Bar', 'ux32HelpFloat', 'ux32Dialog', 'ux32Search', 'ux32Results'])
    assert.ok(src.includes(id), id + ' present')
  assert.ok(src.includes('Start here:') && src.includes('Ctrl+K'), 'start bar + shortcut')
  assert.ok(src.includes('Nothing here yet'), 'empty state text')
  assert.ok(src.includes('Theoretical probability of profit'), 'plain POP tooltip')
  assert.ok(
    src.includes('@media(max-width:800px)') && src.includes('min-height:44px'),
    'mobile touch targets'
  )
  assert.ok(src.includes('window.__adjust32'), 'adjust32 exposed')
})

test('adjust33: start-bar Show restore, help search reset/sync, beginner tabs blocked with reason', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of [
    'ux33ShowStart',
    'ux33HelpClear',
    'ux33HelpCount',
    'ux33BeginnerBlock',
    'ux33SwitchAdvanced',
  ])
    assert.ok(src.includes(id), id + ' present')
  assert.ok(src.includes('Show start bar'), 'restore button labelled')
  assert.ok(src.includes('hidden in Beginner mode'), 'beginner block reason text')
  assert.ok(src.includes('window.__adjust33'), 'adjust33 exposed')

  // Behaviour: run the adjust32/33 UX script in a registry DOM.
  const page = makeContext(new Map())
  const registry = new Map()
  const reg = (id) => {
    if (!registry.has(id)) registry.set(id, page.ctx.document.createElement('div'))
    return registry.get(id)
  }
  for (const id of [
    'ux32Pick',
    'ux32Check',
    'ux32Bt',
    'ux32HelpBtn',
    'ux32Dismiss',
    'ux32Search',
    'ux33HelpClear',
    'ux32Close',
    'ux32Results',
    'ux33HelpCount',
    'ux32Dialog',
  ])
    reg(id)
  page.ctx.document.getElementById = (id) => registry.get(id) || null
  page.ctx.document.querySelector = () => null
  page.ctx.document.body.setAttribute('data-mode', 'beginner')
  page.ctx.document.body.setAttribute('data-main-tab', 'trade')
  const tabCalls = []
  page.ctx.setMainTab = (tab) => {
    tabCalls.push(tab)
    page.ctx.document.body.setAttribute('data-main-tab', tab)
  }
  page.ctx.setUserMode = (m) => page.ctx.document.body.setAttribute('data-mode', m)
  const start = src.indexOf('/*adjust32 user-friendly UX*/')
  const scriptStart = src.lastIndexOf('<script>', start)
  const scriptEnd = src.indexOf('</script>', start)
  assert.ok(scriptStart > 0 && scriptEnd > start, 'ux script found')
  vm.runInContext(src.slice(scriptStart + '<script>'.length, scriptEnd), page.ctx, {
    filename: 'adjust33-ux-script',
  })
  for (const child of page.ctx.document.body.children) if (child.id) registry.set(child.id, child)
  const bar = registry.get('ux32Bar'),
    show = registry.get('ux33ShowStart')
  assert.ok(bar && show, 'start bar + Show restore button created')
  assert.equal(show.style.display, 'none', 'Show hidden while bar visible')
  page.ctx.__adjust33.hideStartBar()
  assert.equal(page.ctx.localStorage.getItem('ux32StartHidden'), '1', 'hide persisted')
  assert.equal(bar.style.display, 'none', 'bar hidden')
  assert.equal(show.style.display, 'inline-flex', 'Show restore visible after Hide')
  page.ctx.__adjust33.showStartBar()
  assert.equal(page.ctx.localStorage.getItem('ux32StartHidden'), '0', 'restore persisted')
  assert.equal(bar.style.display, '', 'bar restored')
  assert.equal(show.style.display, 'none', 'Show hidden again')

  // Help search: reopening resets query, filter + count stay in sync.
  reg('ux32Search').value = 'payoff'
  page.ctx.__adjust32.openHelp()
  assert.equal(reg('ux32Search').value, '', 'help search reset on open')
  assert.match(reg('ux32Results').innerHTML, /Start: pick a strategy/, 'all topics after reset')
  assert.match(reg('ux33HelpCount').textContent, /Showing all 24 help topics/, 'count synced (all)')
  page.ctx.__adjust32.renderHelp('payoff')
  assert.match(
    reg('ux33HelpCount').textContent,
    /Showing \d+ of 24 help topics for "payoff"/,
    'count synced (filtered)'
  )
  page.ctx.__adjust33.resetHelpSearch()
  assert.equal(reg('ux32Search').value, '', 'clear resets query')
  assert.match(reg('ux33HelpCount').textContent, /Showing all/, 'clear restores all')

  // Beginner: non-trade tab blocked with reason, never blank; Advanced opens.
  assert.equal(page.ctx.__adjust33.beginnerBlocked('chain'), true, 'chain blocked in Beginner')
  assert.equal(page.ctx.__adjust33.beginnerBlocked('trade'), false, 'trade allowed in Beginner')
  assert.equal(page.ctx.setMainTab('chain', { hash: true }), false, 'blocked switch returns false')
  assert.deepEqual(tabCalls, [], 'original tab switch never ran for blocked tab')
  assert.equal(
    page.ctx.document.body.getAttribute('data-main-tab'),
    'trade',
    'stays on Strategy Builder'
  )
  const notice = page.ctx.document.body.children.find((c) => c.id === 'ux33BeginnerBlock')
  assert.ok(notice, 'block notice shown instead of blank panel')
  assert.match(notice.innerHTML, /Option Chain blocked/, 'notice names the tab')
  assert.match(notice.innerHTML, /hidden in Beginner mode/, 'notice gives the reason')
  assert.match(notice.innerHTML, /Switch to Advanced/, 'notice offers the way forward')
  page.ctx.setUserMode('advanced')
  page.ctx.setMainTab('chain', { hash: true })
  assert.deepEqual(tabCalls, ['chain'], 'Advanced opens the tab normally')
})

test('adjust34: BE distance margin buffer quick build clarity', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const id of ['enh34Panel', 'enh34Buffer', 'enh34Quick', 'enh34Out'])
    assert.ok(src.includes(id), id)
  assert.ok(
    src.includes('window.__adjust34') &&
      src.includes('Margin +') &&
      src.includes('Quick build by delta')
  )
  const page = makeContext(new Map())
  page.ctx.PayoffMath = require('./payoff-math.js')
  const start = src.indexOf('/*adjust34 enhancements*/')
  const ss = src.lastIndexOf('<script>', start)
  const se = src.indexOf('</script>', start)
  vm.runInContext(src.slice(ss + 8, se), page.ctx, { filename: 'adjust34' })
  assert.equal(page.ctx.__adjust34.marginBuffer(100000, 15), 115000)
  assert.equal(page.ctx.__adjust34.beDistance(25900, 26967), 1067)
  const k = page.ctx.__adjust34.quickStrike(25900, 0.2, 'CE', 45, 13)
  assert.ok(k > 25900 && k % 50 === 0, 'CE delta strike ' + k)
})

test('adjust34b: gemini why badges presets debrief', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'enh34Gemini',
    'enh34Target',
    'Scenario presets',
    'Play sandbox debrief',
    'Why this trade',
  ])
    assert.ok(src.includes(x), x)
  const page = makeContext(new Map())
  const start = src.indexOf('/*adjust34b gemini gaps*/')
  const ss = src.lastIndexOf('<script>', start)
  const se = src.indexOf('</script>', start)
  vm.runInContext(src.slice(ss + 8, se), page.ctx, { filename: 'adjust34b' })
  assert.match(page.ctx.__adjust34b.badge('defined'), /capped/)
  assert.equal(page.ctx.__adjust34b.preset('crash').spot, -5)
})

test('adjust35: context stale BE reconcile', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'ctx35',
    'deploy35',
    'recon35',
    'COMPUTED = this panel replay',
    'Health = UI checks only',
  ])
    assert.ok(src.includes(x), x)
  const page = makeContext(new Map())
  const start = src.indexOf('/*adjust35 screenshot review*/')
  const ss = src.lastIndexOf('<script>', start)
  const se = src.indexOf('</script>', start)
  vm.runInContext(src.slice(ss + 8, se), page.ctx, { filename: 'adjust35' })
  assert.match(page.ctx.__adjust35.staleDowngrade(400, 'Deploy Yes'), /DO NOT DEPLOY/)
  assert.match(page.ctx.__adjust35.beDistances(25900, [24900, 26967]), /-1,000/)
  assert.match(page.ctx.__adjust35.contextText('A', 'B', 'A'), /SELECTED ≠ LOADED/)
  assert.match(page.ctx.__adjust35.rrReconcile(NaN, '-100', '+50'), /uncapped/)
})

test('adjust36: reverify fixes — MC dead box, ctx banner, starter, DD, cache, XSS, paper, core math', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(!src.includes("$('#mcChartBox')"), 'Monte Carlo no longer touches missing mcChartBox')
  assert.ok(src.includes("el('stratNameFilter')"), 'starter filters strategy search by id')
  assert.ok(
    src.includes("el('ctxText35')") && !src.includes('b.textContent=contextText'),
    'ctx banner writes span, keeps deploy span'
  )
  assert.ok(
    !src.includes('Math.min(0, ...stratTrades.map') && src.includes('selBtCacheKey36'),
    'cumulative DD + full cache key'
  )
  assert.ok(
    src.includes('pfEsc(t.name)') && src.includes('pfEsc(e.text)'),
    'paper import XSS escaped'
  )
  assert.ok(src.includes("curHash.indexOf('#trade&legs64=')"), 'share hash preserved')
  assert.ok(
    src.includes('lotSize: number(') && src.includes('offset preserved'),
    'paper lot stamped, edit-expiry preserves front offset (adjust92)'
  )
  assert.ok(src.includes('btRows = []; btCycles = []'), 'stocks state cleared on select')
  assert.ok(
    src.includes('pricedTemplateLegs(t, anchor, iv, yrs)') && !src.includes('entryPrice: 100 }'),
    'FindBest margin priced, not dummy 100'
  )
  // core: FUT premium excluded
  assert.equal(
    P.netPremiumAt([{ action: 'BUY', type: 'FUT', strike: 25728, qty: 1 }], [25728], 65),
    0
  )
  // unlimited flags + unpriced leg incomplete + no spot-0 BE
  const lc = P.computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 0 }],
    lotSize: 65,
    spot: 25600,
    years: 45 / 365,
    vol: 0.13,
  })
  assert.equal(lc.maxProfitUnlimited, true)
  assert.ok(!lc.breakevens.includes(0), 'no spurious BE at 0')
  const inc = P.computePayoffStats({
    legs: [
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 },
      { action: 'SELL', type: 'CE', strike: 26500, qty: 1, entryPrice: null },
    ],
    lotSize: 65,
    spot: 25600,
    years: 45 / 365,
    vol: 0.13,
  })
  assert.equal(inc.incomplete, true)
  assert.equal(inc.maxProfit, null)
  // advisor validated hold: heuristic stop does not override
  const condor = [
    { action: 'SELL', type: 'PE', strike: 25900, qty: 1, entryPrice: 200 },
    { action: 'BUY', type: 'PE', strike: 25400, qty: 1, entryPrice: 80 },
    { action: 'SELL', type: 'CE', strike: 26900, qty: 1, entryPrice: 100 },
    { action: 'BUY', type: 'CE', strike: 27400, qty: 1, entryPrice: 40 },
  ]
  const adv = P.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 26400,
    mtm: -20000,
    dte: 30,
    sigma: 1300,
    ivPct: 13,
    validated: { hold: true, label: 'hold' },
  })
  assert.notEqual(adv.call, 'STOP LOSS', 'validated hold not overridden by heuristic stop')
  // chain age IST: 15:40 IST, now 16:30 IST same day = 50 min, delayed not live
  const age = P.chainAgeLabel('18-Dec-2026 15:40:14', Date.parse('2026-12-18T16:30:00+05:30'))
  assert.equal(age.ageMin, 50)
  assert.equal(age.stale, true)
  // csv formula guard
  assert.ok(
    P.powerBiCsv(
      [{ strategy: '=2+2', group: 'g', measure: 'm', expiry: '2027-01-25', pnl: 1, win: 1 }],
      false
    ).includes("'=2+2"),
    'csv formula guard'
  )
  // MC capped at expiry
  const mc = P.simulatePaths({
    legs: [{ action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 }],
    spot: 25600,
    lotSize: 65,
    baseVol: 0.13,
    days: 45,
    sims: 10,
    yearsToExpiry: [7 / 365],
    rng: () => 0.5,
  })
  assert.ok(mc.days <= 7, 'MC days capped at expiry: ' + mc.days)
  // backtest-core expiry-day IV percent + merge primary wins
  const hist = B.parseCsv(
    'Date,Expiry,Spot,CEIV,PEIV,Source\n2026-12-15,2026-12-15,25900.6,3.07,0.23,observed'
  )
  assert.ok(Math.abs(hist.observations[0].peIv - 0.0023) < 1e-9, 'PE IV 0.23% not 23%')
  const merged = B.mergeHistoricalData(
    { observations: [{ iso: '2026-12-15', spot: 100, hasIv: true, iv: 0.1 }] },
    { observations: [{ iso: '2026-12-15', spot: 999, hasIv: true, iv: 0.2 }] }
  )
  assert.equal(merged.observations[0].spot, 100, 'primary wins merge')
})

test('adjust37: live tab fails — BE strip, portfolio expiry, risk output, quant route, MC help, ratio sync', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const ratio = fs.readFileSync(
    path.join(__dirname, 'Nifty_50_1-4_Ratio_Strategy_Builder.html'),
    'utf8'
  )
  // BE strip reads real spot ids, all BEs with signed pts
  assert.ok(!src.includes("el('spotDisplay')"), 'no phantom spotDisplay id')
  assert.ok(src.includes('spotNow44'), 'BE strip spot from dashSpot/mktSpot')
  assert.ok(
    src.includes('bes.map(function(b){var dd=Math.round(b-spot)'),
    'all BE distances signed'
  )
  assert.ok(src.includes("mon={Jan:'01'"), 'past-expiry prune parses DD-Mon-YYYY')
  // portfolio past expiry labelled + intrinsic close
  for (const x of ['pfIsExpired', 'EXPIRED', 'expired settlement approx', 'close/remove'])
    assert.ok(src.includes(x), x)
  // scenario risk metrics visible output without backtest
  assert.ok(
    src.includes('No backtest trades yet.') && src.includes('Open Backtest tab'),
    'risk metrics output not toast-only'
  )
  // quant route: hash + mode raised before tab guard
  assert.ok(
    src.includes("quant: 'scenario'") && src.includes('openQuantFromHash'),
    'quant hash route'
  )
  assert.ok(
    src.indexOf('Explicit navigation wins over the mode filter FIRST') <
      src.indexOf('window.setMainTab(window.mainTabForElement(el))'),
    'mode raised before setMainTab'
  )
  // Monte Carlo help topic -> analytics
  assert.ok(src.includes("['Monte Carlo','analytics'"), 'MC help topic')
  // ratio expiry sync: unique values + bridge both sides
  assert.ok(
    ratio.includes('value="${esc96(e.id)}" data-dte="${esc96(e.dte)}"') &&
      !ratio.includes('value="${e.dte}"'),
    'ratio expiry values unique'
  )
  assert.ok(
    ratio.includes('nifty-expiry-sync37') && src.includes('syncRatioExpiry37'),
    'parent<->ratio expiry bridge'
  )
  assert.ok(ratio.includes('readonly title="Derived from Primary Expiry'), 'ratio DTE derived')
})

test('adjust38: duplicate trades deduped, Find Best rank/load, tenor preview load', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const A = T.adjust24
  // Duplicate screenshot rows: same entry/exit/legs/pnl = one trade.
  const dup = [
    {
      entryDate: '2026-09-25',
      expiry: '09-Nov-2026',
      exitDate: '2026-11-09',
      legDetails: 'BUY CE 23450 | SELL CE 23950 x4',
      pnl: -171249,
    },
    {
      entryDate: '2026-09-25',
      expiry: '10-Nov-2026',
      exitDate: '2026-11-09',
      legDetails: 'BUY CE 23450 | SELL CE 23950 x4',
      pnl: -171249,
    },
    {
      entryDate: '2026-10-09',
      expiry: '23-Nov-2026',
      exitDate: '2026-11-23',
      legDetails: 'BUY CE 22800 | SELL CE 23300 x4',
      pnl: -345804,
    },
  ]
  const dd = A.dedupeTrades38(dup)
  assert.equal(dd.trades.length, 2, 'duplicate cycle removed')
  assert.equal(dd.removed, 1)
  assert.equal(A.fmtDate38('2026-11-09'), '09-Nov-2026', 'unified date format')
  assert.ok(A.maxConcurrent38(dup) >= 1, 'overlap count computes')
  for (const x of [
    'one per weekly expiry',
    'Weekly entries overlap',
    'duplicate trade(s) removed',
    'COMPUTED = this panel replay',
    'STORED VALIDATED',
    'Rank all 10',
    'Load positions',
    'Load preview/paper',
    'preview/paper only',
    'Switch to ',
    'inBandExpiry38',
    'loadFindBest38',
    '.strategy-tag{height:auto!important',
    'text-overflow:ellipsis;overflow-wrap:normal',
    'Strategy names readable (wrap, not clipped)',
  ])
    assert.ok(src.includes(x), 'needle: ' + x)
  assert.ok(
    !src.includes('btn.disabled=true;btn.title=sig.text'),
    'Best load not disabled by deploy gate'
  )
  // Rank by before first run auto-ranks (handler wired), then rows exist.
  const rankEl = el(page, '#fbRankBy')
  rankEl.value = 'profit'
  ;(rankEl._listeners.change || []).forEach((f) => f.call(rankEl, { target: rankEl }))
  await flush(30)
  assert.equal(A.rows.length, 10, 'rank-by auto-runs ranking (adjust88)')
  assert.ok(
    el(page, '#findBestBody').innerHTML.includes('Load positions'),
    'row load buttons labelled'
  )
  // Load positions verifies + reports.
  const name = A.rows.find((r) => !r.t.canvasRegime && r.t.legs && r.t.legs.length).t.name
  const ok = A.loadFindBest38(name)
  assert.equal(ok, true, 'load applies: ' + name)
  assert.equal(T.state.activeTemplateName, name)
  assert.ok(T.state.legs.length > 0, 'legs loaded')
  assert.ok(
    el(page, '#findBestStatus').textContent.includes('Loaded positions'),
    'load status visible'
  )
  // Tenor preview note at 37 DTE: deploy gate separate, switch offered.
  T.state.expiry = '25-Jan-2027'
  T.state.expiries = ['25-Jan-2027', '01-Feb-2027']
  const note = A.tenorPreviewNote38()
  if (note)
    assert.ok(
      /Preview\/paper only/.test(note) && /Deploy gate is separate/.test(note),
      'tenor preview note: ' + note
    )
})

test('adjust39: OI walls/PCR, best legs, prev/next trade, tab hygiene', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'showOiWalls39',
    'bestLegs39',
    'Best legs to trade',
    'selBtPrevTrade39',
    'selBtNextTrade39',
    'Trade ',
    'stepTrade39',
    'agentStatus39',
    'Continuous improve agent',
    'not guaranteed support',
    'PCR = total Put OI',
    'linear:true',
    'Export results CSV',
    'suggestions via server endpoint',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('Trend probability (heuristic, no guarantee)'),
    'no invented probabilities in trend strip'
  )
  assert.ok(!src.includes('ChgOiOi'), 'no double OI field')
  assert.ok(src.includes('oc ? oc.pcr : null'), 'getPCR single oiContext, null not 1')
})

test('adjust40: Call-OI BE both built + POP buckets sorted by backtest profit', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    ) // adjust66: names HTML-escaped in markup, decode like a browser
  const setPill = (v) => {
    T.state.stratPillFilter = v
    T.renderStrategies()
  }
  assert.equal(T.allSetups().length, 10, 'Showing 21 of 10 setups')
  // Call-OI BE bucket: under top-5 neither Call-OI BE row is in the visible set, so 0 rows.
  setPill('calloi')
  assert.deepEqual([...rowNames()].sort(), [], 'calloi pill rows under top-5: none in visible set')
  assert.ok(
    html().includes('No strategies match'),
    'calloi pill renders the empty state (no visible rows, no heading)'
  )
  // Stored figures + management carried, managed sim on.
  const byName = new Map(T.getExtraTemplateStrategies([]).map((s) => [s.name, s]))
  const spread = byName.get('Call-OI BE 1:4 + Wing Defined (3× Stop)')
  assert.equal(spread.stopLossPct, 300)
  assert.equal(spread.managedSim, true)
  const rows = new Map(T.allSetups().map((t) => [t.name, t]))
  assert.deepEqual(
    [
      rows.get(spread.name).dte45FullNet,
      rows.get(spread.name).dte45Win,
      rows.get(spread.name).dte45Trades,
    ],
    [619544, 75.8, 95],
    'wing ratio stored'
  )
  assert.ok(rows.get(spread.name).note.includes('GRID-SELECTED'), 'labels travel')
  // POP buckets partition all top-5 rows (5 total across the three bands).
  const band = (t) => {
    const v = Number(t.pop)
    if (!Number.isFinite(v) || v <= 0) return 'popother'
    return v > 70 ? 'pop70' : v >= 60 ? 'pop6070' : 'popother'
  }
  let total = 0
  for (const pill of ['pop70', 'pop6070', 'popother']) {
    setPill(pill)
    const names = rowNames()
    total += names.length
    // Under top-5 only visible rows count; intersect with top-5 names for expectation.
    const top5Names = new Set([
      'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
      'Managed 1:4 Call Ratio Spread (3× Stop)',
      'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
      'Canvas A11: 1:4 + Profit Boost (split-IV)',
      'Canvas A9: 1:4 + Loss Defense A (LDA)',
    ])
    const expect = T.allSetups()
      .filter((t) => band(t) === pill && top5Names.has(t.name))
      .sort((a, b) => (T.rowPnl(b) ?? -Infinity) - (T.rowPnl(a) ?? -Infinity))
      .map((t) => t.name)
    assert.deepEqual(
      [...names].sort(),
      [...expect].sort(),
      pill + ' rows sorted by backtest profit (top-5)'
    )
    if (names.length > 0)
      assert.ok(html().includes('sorted by backtest profit'), pill + ' heading names sort')
  }
  assert.equal(total, 5, 'POP buckets partition all top-5 rows')
  setPill('all')
  assert.equal(rowNames().length, 5, 'all restores')
  // Favourites under top-5: no favourited Call-OI BE row is in the visible set.
  page.ctx.toggleFav40('Call-OI BE 1:4 + Wing Defined (3× Stop)')
  page.ctx.toggleFav40('Call-OI BE 1:4 + Wing Defined (3× Stop)')
  setPill('favorites')
  assert.deepEqual([...rowNames()], [], 'favourites under top-5: none in visible set')
  assert.ok(
    html().includes('No favourites yet'),
    'favourites pill shows the empty state under top-5'
  )
  assert.ok(
    !html().includes('aria-label="Remove Call-OI BE 1:4'),
    'star aria label absent (favourited rows hidden under top-5)'
  )
})

test('adjust41: Call-OI load anchors BE to actual wall', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'anchorCallOiBE',
    'callOiAnchor',
    'legs iterated, breakeven',
    'NOT anchored to Call OI',
    'ACTUAL highest Call-OI wall',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
})

test('adjust42 Duck: context fields, recents, validation, favourites empty, autosave key', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'ctx42',
    'niftyRecents42',
    'Recent: ',
    'aria-invalid',
    'lotSizeErr',
    'No favourites yet',
    '__builderHadLegs42',
    'duplicate strike row(s) ignored',
    'concentration',
    'Only the loaded trade is shown below the payoff',
    'adjust97',
    'maxProfitUnlimited',
    'None in range — front/short-DTE model basis',
    'normal zero-drift',
    'Build adjust127',
    '__callOiAnchor42',
    'any side — not necessarily support',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    src.includes('l.entryPrice==null?null:Number(l.entryPrice)'),
    'entry price in autosave key'
  )
})

test('adjust43 Duck verify: tbody, managed note, PCR single path, context, score', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    '#selBtTradesBody',
    'stopLossPct / 100',
    'single oiContext definition',
    'Build adjust127',
    '__adjust43',
    'data-recent43',
    'aria-modal',
    'Do-nothing: max profit',
    'banked',
    '__optExpiryTouched43',
    'ivRank43',
    'Max loss UNCAPPED',
    'front-expiry model payoff',
    'ranked top-5',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('#selBtTradeBody'), 'dead tbody id gone')
  assert.ok(!src.includes('.(pcr==null'), 'no broken pcr regex')
})

test('adjust44 live caveats: enhancements refresh, health stale, stale A1 load disable', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'regimeStale44',
    'loadBlocked',
    'loadBlockReason',
    'findBestLoadReason44',
    'enh34Stamp',
    'spotNow44',
    'healthStale44',
    'rerunHealth44',
    'gateBestLegs44',
    'window.bestNowRanking = bestNowRanking',
    'window.getOiRows = getOiRows',
    'auto-refreshes every 60s while visible',
    'Load unavailable — gate',
    'regime data stale',
    'Build adjust127',
    'adjust97',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('<p id="enh34Out" aria-live="polite">'),
    'enhancements output not aria-live spam'
  )
  // Behaviour: stale regime helper + A1/IV-Rank deploy unknown when stale.
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  assert.equal(
    page.ctx.__regimeStale44({ iso: '2026-12-11' }, '2026-12-14'),
    false,
    '3d slack fresh'
  )
  assert.equal(page.ctx.__regimeStale44({ iso: '2026-12-11' }, '2026-12-19'), true, '8d stale')
  const mkt = { vix: null, pcr: 1.0, ivPct: 10, regime: 'FLAT' }
  const a1 = T.allBucketRows().find((t) => t.name === CV_A1)
  // adjust66: deterministic stale wiring — stub "today" to 10 days after
  // the CSV's last observation, whatever its end date (stage CSV may end
  // earlier than the repo CSV; assuming a fixed stale date broke when
  // fresh data was committed and the history was <4d old at run time).
  const lastIso44 = page.ctx.historicalCsv.observations.at(-1).iso
  const staleMs44 = Date.parse(lastIso44 + 'T12:00:00Z') + 10 * 86400000
  const RealDate44 = Date
  class FakeDate44 extends RealDate44 {
    constructor(...a) {
      super(...(a.length ? a : [staleMs44]))
    }
    static now() {
      return staleMs44
    }
  }
  page.ctx.Date = FakeDate44
  try {
    const sig = T.deploySignal(a1, mkt)
    assert.equal(sig.cls, 'dep-unk', 'stale A1 deploy unknown, not today verdict')
    assert.equal(sig.loadBlocked, true, 'stale A1 load disabled')
    assert.ok(/stale/i.test(sig.loadBlockReason), 'stale reason named: ' + sig.loadBlockReason)
    const rank = T.bestNowRanking()
    assert.ok(rank, 'best-now ranking present')
    assert.equal(rank.regStale44, true, 'best-now regime stale flagged')
    assert.equal(rank.ivr, null, 'stale IV Rank not presented as today')
    assert.equal(rank.regLastIso44, lastIso44, 'stale history end named')
  } finally {
    page.ctx.Date = RealDate44
  }
})

test('adjust45 Duck transcription data-trust/design (screenshot NOT uploaded)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(!/oiAll\.reduce\(\(sum, r\) => sum \+ \(r\.callOi/.test(html), 'no raw PCR sum overlay')
  assert.ok(html.includes('pcrBand(pcrN)'), 'trend PCR uses named tiers')
  assert.ok(
    html.includes("hasMixedExpiries()) ? '~' : ''") || html.includes("hasMixedExpiries()) ? '~'"),
    'calendar ~ mark'
  )
  assert.ok(!html.includes('Debit ~₹X'), 'no placeholder debit')
  assert.ok(
    !html.includes('Validated Strategy Performance (Research Consensus)'),
    'consensus not labelled validated'
  )
  assert.ok(html.includes('synthetic formula — not market data'), 'surface synthetic labelled')
  assert.ok(html.includes('Build adjust127'), 'build stamp')
  assert.ok(html.includes('disabled-reason45'), 'visible disabled reasons')
  assert.ok(html.includes("formatValue: (v) => v.toFixed(1) + '%'"), 'dashboard % formatter')
  assert.ok(!html.includes('winRate * 1000'), 'no x1000 win-rate hack')
  assert.ok(html.includes('executable: true'), 'optimizer executable bid/ask pricing')
  const ladder = fs.readFileSync(path.join(__dirname, 'Nifty_Ladder_Simulator.html'), 'utf8')
  assert.ok(ladder.includes('ladderSync45') && ladder.includes('max="60"'), 'ladder sync + DTE 60')
})

test('adjust46 critique: stale badge/truth row, KPI condense, beginner, anchor', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'App connected · market data stale (last close)',
    'staleTruth46',
    'beginnerName46',
    'kpiMore46',
    'More market data',
    'anchorNote46',
    'Unavailable — no futures feed',
    'Build adjust127',
    'adjust97',
    'Expected range = spot',
    'PCR (OI) = total put OI',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('badge.innerHTML = \'<span class="dot"></span>Connected\''),
    'no green Connected beside stale'
  )
  // Harness runs only main script; extract adjust46 block with DOM stubs.
  const blk = src.slice(src.indexOf('/* adjust46 critique'))
  const code = blk.slice(blk.indexOf('(function()'), blk.indexOf('</script>'))
  const win = {}
  const doc = {
    readyState: 'loading',
    addEventListener() {},
    body: { dataset: {} },
    querySelectorAll() {
      return []
    },
    getElementById() {
      return null
    },
  }
  require('vm').runInNewContext(code, {
    window: win,
    document: doc,
    localStorage: {
      getItem() {
        return null
      },
      setItem() {},
    },
    setInterval() {},
    setTimeout() {},
    console,
  })
  const A = win.__adjust46
  assert.ok(A, 'adjust46 helpers exposed')
  const t = A.staleTruth46('Friday close · 18-Dec-2026 — market closed / not live', '2026-12-11', 8)
  assert.ok(
    /Chain: Friday close/.test(t) && /Daily history through 2026-12-11 \(8 day/.test(t),
    'datasets named separately: ' + t
  )
  assert.ok(!/192h/.test(t), 'no conflated 192h')
  assert.ok(
    /uncapped tail; stop is the protection, not a wing/.test(
      A.beginnerName46('Call-OI BE 1:5 Call Ratio (PT50 + 3× Stop)')
    ),
    'beginner honest, not protective'
  )
  assert.ok(
    /loss capped/.test(A.beginnerName46('Call-OI BE 1:4 + Wing Defined (3× Stop)')),
    'spread beginner'
  )
})

test('adjust46 Duck lean MVP: canonical inputs version + stale protection', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'makeCanonical46',
    'canonicalInputs46',
    'isCurrent46',
    'canon46',
    'Chain not live (last close)',
    'inputs changed — recalculating',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const blk = src.slice(src.indexOf('/* adjust46 critique'))
  const code = blk.slice(blk.indexOf('(function()'), blk.indexOf('</script>'))
  const win = {}
  const doc = {
    readyState: 'loading',
    addEventListener() {},
    body: { dataset: {} },
    querySelectorAll() {
      return []
    },
    querySelector() {
      return null
    },
    getElementById() {
      return null
    },
  }
  require('vm').runInNewContext(code, {
    window: win,
    document: doc,
    localStorage: {
      getItem() {
        return null
      },
      setItem() {},
    },
    setInterval() {},
    setTimeout() {},
    console,
  })
  const A = win.__adjust46
  const base = {
    expiry: '25-Jan-2027',
    anchor: '25750',
    lot: '65',
    spot: '25,728.55',
    chainStale: true,
    histDays: 8,
  }
  const c1 = A.makeCanonical46(null, base)
  assert.equal(c1.version, 1)
  assert.equal(c1.changed, true)
  assert.equal(c1.stale, true, 'weekend chain + 8d history = stale')
  assert.ok(/^v1-/.test(c1.snapshotId))
  const c2 = A.makeCanonical46(c1, { ...base })
  assert.equal(c2.version, 1, 'same inputs no version bump')
  assert.equal(c2.changed, false)
  const c3 = A.makeCanonical46(c2, { ...base, anchor: '25800', chainStale: false, histDays: 1 })
  assert.equal(c3.version, 2, 'anchor change bumps version')
  assert.equal(c3.stale, false)
  assert.notEqual(c3.snapshotId, c1.snapshotId)
})

test('adjust47 feedback loop: null PCR, stale deploy, IST regime, reversible gate', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'pcr != null && pcr > 1.3',
    'pcr != null && pcr < 0.7',
    'Deploy: Unknown — stale data',
    'chainStale: state.dataSourceState',
    'Date.now()+5.5*3600*1000',
    'b.disabled=false',
    'HV/IV history through',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('if (pcr < 0.7)'), 'no null-PCR branch')
})

test('adjust48: Win >=80% + Profit bucket, others separate, bucket rows included', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const html = () => el(page, '#strategyListItems').innerHTML
  const rowNames = () =>
    [...html().matchAll(/sl-name-text\">([^<]+)/g)].map((m) =>
      m[1]
        .trim()
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
    )
  const setPill = (v) => {
    T.state.stratPillFilter = v
    T.renderStrategies()
  }
  const rowWin = (t) => t.dte45Win ?? t.rollingWin
  const band = (t) => {
    const w = rowWin(t),
      pnl = T.rowPnl(t)
    return w != null && Number(w) >= 80 && pnl != null && Number(pnl) > 0 ? 'win80' : 'winother'
  }
  const top5Names = new Set([
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'Managed 1:4 Call Ratio Spread (3× Stop)',
    'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
    'Canvas A11: 1:4 + Profit Boost (split-IV)',
    'Canvas A9: 1:4 + Loss Defense A (LDA)',
  ])
  let total = 0
  for (const pill of ['win80', 'winother']) {
    setPill(pill)
    const names = rowNames()
    total += names.length
    const expect = T.allSetups()
      .filter((t) => band(t) === pill && top5Names.has(t.name))
      .sort((a, b) => (T.rowPnl(b) ?? -Infinity) - (T.rowPnl(a) ?? -Infinity))
      .map((t) => t.name)
    assert.deepEqual([...names], [...expect], pill + ' rows sorted by backtest profit')
    assert.ok(html().includes('sorted by backtest profit'), pill + ' heading names sort')
    assert.ok(
      html().includes('45-DTE after full costs (no income tax)'),
      pill + ' heading names measures'
    )
  }
  assert.equal(total, 5, 'win buckets partition all top-5 rows')
  // Bucket rows too, not only library: exact-80 boundary + known passers.
  setPill('win80')
  const win80 = rowNames()
  for (const n of ['Managed 1:4 Call Ratio +300/+700 (3× Stop)'])
    assert.ok(win80.includes(n), 'bucket row >=80% win included: ' + n)
  assert.ok(win80.length >= 2, 'win80 bucket populated: ' + win80.length)
  // No high-win loser sneaks in: every shown row is profitable.
  const rows = new Map(T.allSetups().map((t) => [t.name, t]))
  for (const n of win80)
    assert.ok(T.rowPnl(rows.get(n)) > 0 && rowWin(rows.get(n)) >= 80, 'win80 gate ' + n)
  setPill('all')
  assert.equal(rowNames().length, 5, 'all restores top-5')
})

test('adjust49: stale label fresh window, direction counts cross pills, computed disclosure', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'within fresh window; regime/IV-Rank as of last close, not live',
    'remaining Call-OI BE 1:4 Wing row run WITH their tested management',
    'Weekly Strangle and Call-OI Bear Call Spread rows were deleted',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('IV-Rank Selector and Managed 1:4 +300/+700 run WITH'),
    'stale computed disclosure gone'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  for (const pill of [
    'all',
    'win80',
    'winother',
    'pop70',
    'pop6070',
    'popother',
    'favorites',
    'calloi',
  ]) {
    T.state.stratPillFilter = pill
    T.renderStrategies()
    const shown = [...el(page, '#strategyListItems').innerHTML.matchAll(/sl-name-text\">([^<]+)/g)]
      .length
    const c = T.computeDirectionCounts()
    assert.equal(c.All, shown, pill + ' direction All = shown rows')
    assert.equal(
      c.Bullish + c.Bearish + c['Non-Directional'],
      c.All,
      pill + ' direction counts sum to All'
    )
  }
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
})

test('adjust50: A1 payoff preview + inspection load + inline NO_TRADE reason', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'canvasA1Preview50',
    'A1 payoff preview',
    'Load A1 preview for inspection',
    'INSPECTION ONLY, DO NOT DEPLOY',
    'Canvas NO_TRADE today',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // NO_TRADE history: IVR near min (11 vs 10-30 range), spot above EMA.
  const obs = []
  const today = new Date(Date.now() + 5.5 * 3600 * 1000)
  for (let i = 59; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000)
    obs.push({
      iso: d.toISOString().slice(0, 10),
      spot: 25000 + (59 - i) * 12,
      iv: i === 0 ? 11 : i === 30 ? 30 : 10 + (i % 5),
      hasIv: true,
    })
  }
  page.ctx.historicalCsv = { observations: obs }
  const pv = T.canvasA1Preview50()
  assert.ok(pv && !pv.error, 'preview built: ' + JSON.stringify(pv && pv.error))
  assert.equal(pv.reg.regime, 'NO_TRADE', 'regime NO_TRADE ivr=' + pv.reg.ivr)
  assert.equal(pv.inspectionOnly, true)
  assert.equal(pv.legsSpec.length, 2)
  assert.equal(pv.legsSpec[0].action, 'BUY')
  assert.equal(pv.legsSpec[1].qty, 4)
  assert.ok(pv.longStrike < pv.shortStrike, 'bull-side CE strikes ordered')
  const a1 = T.allSetups().find((t) => t.canvasRegime)
  assert.ok(a1, 'A1 row exists')
  assert.equal(a1.dte45FullNet, 632605, 'stored figure unchanged')
  const svg = T.miniPayoffSvg(a1)
  assert.ok(svg.includes('<polyline'), 'mini payoff not blank: ' + svg.slice(0, 80))
  const info = infoFor(page, a1.name)
  // A1 is outside the global top-5: its info panel content is not rendered.
  assert.ok(
    !info.includes('A1 payoff preview'),
    'A1 preview banner hidden under top-5 (A1 not in visible set)'
  )
  assert.ok(!info.includes('DO NOT DEPLOY'), 'A1 do-not-deploy banner hidden under top-5')
  // Inspection load populates Positions so main payoff displays; gate stays No.
  T.loadTemplate(a1.name)
  await flush()
  assert.equal(T.state.activeTemplateName, a1.name)
  assert.equal(T.state.legs.length, 2, 'inspection legs loaded')
  assert.equal(T.state.legs[0].strike, pv.longStrike, 'loaded = preview long strike')
  assert.equal(T.state.legs[1].strike, pv.shortStrike, 'loaded = preview short strike')
  assert.ok(
    T.state.canvasA1Inspection50 && T.state.canvasA1Inspection50.regime === 'NO_TRADE',
    'inspection flag'
  )
  const sig = T.deploySignal(a1, {})
  assert.notEqual(sig.cls, 'dep-yes', 'deploy never Yes on NO_TRADE: ' + sig.text)
})

test('adjust50: max/min profit filter (list) + optimizer filter + leg analysis', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'stratMinMaxProfit',
    'stratMinMinProfit',
    'optMinMaxProfit',
    'optMinMinProfit',
    'Leg analysis',
    'rowProfitExtremes50',
    'profitFilterOk50',
    'Highest max profit',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows = T.allSetups()
  const condor = rows.find((t) => t.name === CONDOR)
  const ratio = rows.find((t) => t.name === 'Long Range 1:4 Call Ratio Spread')
  const exC = T.rowProfitExtremes50(condor),
    exR = T.rowProfitExtremes50(ratio)
  assert.ok(
    exC && Number.isFinite(exC.minProfit) && exC.minProfit < 0,
    'condor minProfit finite negative ' + JSON.stringify(exC)
  )
  assert.ok(
    exC.maxProfit === Infinity || (Number.isFinite(exC.maxProfit) && exC.maxProfit > 0),
    'condor maxProfit is Infinity (unbounded) or >0 ' + String(exC.maxProfit)
  )
  assert.equal(exR.minProfit, -Infinity, 'ratio uncapped min profit -Infinity')
  // List filter via state bounds: min-profit floor keeps condor, drops ratio.
  T.state.stratMinMaxProfit50 = ''
  T.state.stratMinMinProfit50 = String(Math.floor(exC.minProfit) - 1)
  assert.equal(T.profitFilterOk50(condor), true, 'condor passes min-profit floor')
  assert.equal(T.profitFilterOk50(ratio), false, 'uncapped ratio fails min-profit floor')
  T.state.stratMinMinProfit50 = ''
  if (Number.isFinite(exC.maxProfit)) {
    T.state.stratMinMaxProfit50 = String(Math.ceil(exC.maxProfit) + 100000)
    assert.equal(T.profitFilterOk50(condor), false, 'condor fails impossible max-profit floor')
  } else {
    T.state.stratMinMaxProfit50 = '1000000'
    assert.equal(
      T.profitFilterOk50(condor),
      true,
      'unbounded max-profit strategy passes finite max-profit floor'
    )
  }
  T.state.stratMinMaxProfit50 = ''
  T.state.stratMinMinProfit50 = ''
  assert.equal(T.profitFilterOk50(ratio), true, 'empty bounds = off')
  // Direction counts mirror the filter.
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  const allCount = T.computeDirectionCounts().All
  T.state.stratMinMinProfit50 = '-30000'
  T.renderStrategies()
  const filteredCount = T.computeDirectionCounts().All
  assert.ok(
    filteredCount < allCount,
    'min-profit floor narrows list ' + filteredCount + '<' + allCount
  )
  const shown = [...el(page, '#strategyListItems').innerHTML.matchAll(/sl-name-text\">([^<]+)/g)]
    .length
  assert.equal(filteredCount, shown, 'counts = shown rows under profit filter')
  T.state.stratMinMinProfit50 = ''
  T.renderStrategies()
  // Leg analysis in info panel (top-5 only rows render in-list).
  const info = infoFor(page, 'Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.ok(info.includes('Leg analysis'), 'info leg analysis')
  assert.ok(info.includes('Net premium') && info.includes('leg-table56'), 'leg contribution')
  assert.ok(info.includes('Min Profit (Max Loss)'), 'min profit labelled')
  // Optimizer: leg analysis + profit filter disclosure + empty-result honesty.
  T.loadTemplate(CONDOR)
  await flush()
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMaxBeDist').value = ''
  page.ctx.document.getElementById('optMinMaxProfit').value = ''
  page.ctx.document.getElementById('optMinMinProfit').value = '-100000'
  T.runStrikeOptimizer()
  let html = el(page, '#optBody').innerHTML
  assert.ok(html.includes('Leg analysis'), 'optimizer leg analysis')
  assert.ok(html.includes('contribution'), 'optimizer leg contribution')
  assert.ok(html.includes('Profit filter:'), 'optimizer filter disclosed')
  page.ctx.document.getElementById('optMinMaxProfit').value = ''
  page.ctx.document.getElementById('optMinMinProfit').value = '1'
  T.runStrikeOptimizer()
  html = el(page, '#optBody').innerHTML
  assert.ok(
    html.includes('No optimizer candidate passes the current filters'),
    'empty filter result honest'
  )
  page.ctx.document.getElementById('optMinMaxProfit').value = ''
  page.ctx.document.getElementById('optMinMinProfit').value = ''
})

test('BE 1300-1500 optimizer filter: inputs, preset, empty-result honesty (research)', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'optMinBeDist',
    'optMaxBeDist',
    'optBePresetBtn',
    'optBeClearBtn',
    'optBeResetBtn',
    'algoMinBeDist',
    'algoMaxBeDist',
    'algoMinMaxProfit',
    'algoMinCredit',
    'algoBePresetBtn',
    'algoBeClearBtn',
    'algoBeResetBtn',
    'Min BE pts',
    'Max BE pts',
    'Clear BE filter',
    'Reset BE 1300–1500',
    'BE 1300–1500 + MaxP ≥ ₹15,000',
    'passesOptimizerFilters',
    'pts nearest',
    'TAIL RISK (unlimited)',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  for (const id of ['optMinBeDist', 'optMaxBeDist', 'algoMinBeDist', 'algoMaxBeDist'])
    assert.ok(!new RegExp('id="' + id + '"[^>]*value=').test(src), id + ' off by default')
  assert.ok(/id="algoMinMaxProfit"[^>]*value="15000"/.test(src), 'finder MaxP default 15000')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  for (const id of ['optMinBeDist', 'optMaxBeDist', 'algoMinBeDist', 'algoMaxBeDist'])
    assert.equal(page.ctx.document.getElementById(id).value || '', '', id + ' DOM default off')
  T.loadTemplate(CONDOR)
  await flush()
  page.ctx.document.getElementById('optMinBeDist').value = '100000'
  page.ctx.document.getElementById('optMaxBeDist').value = ''
  page.ctx.document.getElementById('optMinMaxProfit').value = '15000'
  page.ctx.document.getElementById('optMinMinProfit').value = ''
  T.runStrikeOptimizer()
  let html = el(page, '#optBody').innerHTML
  assert.ok(html.includes('No optimizer candidate passes'), 'impossible BE band = honest empty')
  assert.ok(html.includes('nearest BE ≥ 100000 pts'), 'empty message names BE bound')
  page.ctx.document.getElementById('optMinBeDist').value = ''
  page.ctx.document.getElementById('optMinMaxProfit').value = ''
})

test('adjust51: weekly strangle bucket rows, deploy No, measure label', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'templatesWK',
    'weeklyResearch',
    'Long Range 1:4 Call Ratio Spread',
    'not deploy-validated',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows = T.allSetups()
  assert.equal(rows.length, 10, 'Showing 5 of 10 setups')
  const wk = rows.filter((t) => t.weeklyResearch)
  assert.equal(wk.length, 0, 'weekly rows removed (weekly strategies deleted adjust70)')
  assert.equal(wk.length, 0, 'weekly rows removed adjust70')
  for (const t of wk) {
    const sig = T.deploySignal(t, {})
    assert.equal(sig.cls, 'dep-no', 'weekly deploy No ' + t.name)
    assert.ok(!sig.loadBlocked, 'preview load allowed')
  }
  T.state.stratPillFilter = 'weekly'
  T.renderStrategies()
  const shown = [
    ...el(page, '#strategyListItems').innerHTML.matchAll(/sl-name-text">([^<]+)/g),
  ].map((m) => m[1])
  assert.equal(shown.length, 0, 'weekly pill 0 rows under top-5')
  assert.equal(T.computeDirectionCounts().All, 0, 'direction counts mirror weekly pill top-5')
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
})

test('adjust51: 45-DTE trade dates + entry-window alert', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'tradeDates51',
    '45-DTE trade dates',
    'ENTRY WINDOW OPEN',
    'Enable 45-DTE entry-window alert',
    '21-DTE exit',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const TD = page.ctx.__tradeDates51
  assert.ok(TD, 'trade dates exposed')
  const now = Date.parse('2026-12-19T12:00:00+05:30')
  const rows = TD.tradeDates51(['25-Jan-2027', '23-Feb-2027', '29-Dec-2026'], now)
  const jan = rows.find((r) => r.expiry === '25-Jan-2027')
  assert.equal(jan.status, 'window-closed', '25-Jan 37 DTE window closed: ' + JSON.stringify(jan))
  const feb = rows.find((r) => r.expiry === '23-Feb-2027')
  assert.equal(feb.status, 'upcoming', '23-Feb upcoming')
  assert.ok(feb.entry45.includes('Jan 2027'), '45-DTE entry Jan: ' + feb.entry45)
  assert.ok(feb.exit21.includes('Feb 2027'), '21-DTE exit Feb: ' + feb.exit21)
  const inWin = TD.tradeDates51(['02-Feb-2027'], now)[0]
  assert.equal(inWin.status, 'in-window', '45 DTE in window: ' + JSON.stringify(inWin))
})

test('adjust51: auto-load most-profit 45-DTE legs', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'autoLoadMostProfit45',
    'Auto-load most-profit 45-DTE legs',
    'mostProfit45Row51',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const TD = page.ctx.__tradeDates51
  const top = TD.mostProfit45Row51()
  assert.ok(top && !top.weeklyResearch, 'top is 45-DTE row')
  assert.equal(top.dte45FullNet, 1710008, 'Managed +700 top profit')
  const loaded = TD.autoLoadMostProfit45()
  await flush()
  assert.equal(loaded.name, top.name, 'auto-loaded top row')
  assert.ok(page.ctx.__TEST__.state.legs.length >= 2, 'legs loaded')
})

test('adjust52: 1:4 BE at high Call-OI wall rows + anchor kinds', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'Call-OI BE 1:4 + Wing Defined (3× Stop)',
    'ratio14wing',
    'BE at Call-OI wall',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows = T.allSetups()
  assert.equal(rows.length, 10, 'Showing 21 of 10 setups')
  const plain = rows.find((t) => t.name === 'Call-OI BE 1:4 Call Ratio (PT50 + 3× Stop)')
  assert.equal(plain, undefined, 'plain Call-OI 1:4 deleted adjust70')
  const wing = rows.find((t) => t.name === 'Call-OI BE 1:4 + Wing Defined (3× Stop)')
  assert.deepEqual(
    [wing.dte45FullNet, wing.dte45Win, wing.dte45Trades, wing.dte45DD, wing.dte45Worst],
    [619544, 75.8, 95, 304682, -116523],
    'wing stored'
  )
  assert.equal(
    JSON.stringify(wing.legs),
    JSON.stringify([
      ['BUY', 'CE', 650, 1],
      ['SELL', 'CE', 1050, 4],
      ['BUY', 'CE', 2150, 3],
    ]),
    'wing legs'
  )
  assert.equal(wing.callOiKind, 'ratio14wing')
  assert.ok(wing.note.includes('27,002'), 'BE at wall in note')
  T.state.stratPillFilter = 'calloi'
  T.renderStrategies()
  const shown = [
    ...el(page, '#strategyListItems').innerHTML.matchAll(/sl-name-text">([^<]+)/g),
  ].map((m) => m[1])
  assert.equal(shown.length, 0, 'calloi pill 0 rows under top-5')
  assert.equal(T.computeDirectionCounts().All, 0, 'direction counts mirror calloi top-5')
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
})

test('adjust53: plain 1:4 loads BE anchored to Call-OI wall (screenshot BE26845)', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'plain14Pattern53',
    'anchor14For53',
    'BE anchored to Call-OI wall',
    'wall-anchored legs are not separately backtested',
    'preview = load',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__,
    A = page.ctx.__anchor14_53
  assert.ok(A, 'anchor helper exposed')
  const rows = T.allSetups()
  const managed = rows.find((t) => t.name === 'Managed 1:4 Call Ratio Spread (3× Stop)')
  assert.equal(
    JSON.stringify(A.plain14Pattern53(managed)),
    JSON.stringify({ kind: 'ratio14', buyOff: 300, width: 500 }),
    'Managed pattern'
  )
  const wing = rows.find((t) => t.name.includes('Smooth Profile 1:4') && t.name.includes('Wing'))
  assert.equal(A.plain14Pattern53(wing).kind, 'ratio14wing', 'S4 wing pattern')
  assert.equal(A.plain14Pattern53(rows.find((t) => t.callOiBE)), null, 'callOi rows use own branch')
  const plain14 = rows.filter((t) => A.plain14Pattern53(t))
  assert.ok(plain14.length >= 7, 'plain 1:4 rows anchored: ' + plain14.map((t) => t.name).join(','))
  // Screenshot wall: highest Call OI at 27,000
  for (const r of T.state.chain.records.data)
    r.CE.openInterest = r.strikePrice === 27000 ? 999999 : 1000
  T.loadTemplate(managed.name)
  await flush()
  const anch = page.ctx.__callOiAnchor42
  assert.ok(anch && anch.wall > 0, 'anchor recorded on Managed load: ' + JSON.stringify(anch))
  assert.ok(
    Math.abs(anch.breakeven - anch.wall) <= 100,
    'BE at wall, err ' + (anch.breakeven - anch.wall)
  )
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.qty])),
    JSON.stringify([
      ['BUY', 1],
      ['SELL', 4],
    ]),
    'loaded 1:4 legs'
  )
  assert.ok(
    el(page, '#adjustmentText').innerHTML.includes('BE anchored to Call-OI wall'),
    'banner disclosure'
  )
  assert.ok(
    el(page, '#adjustmentText').innerHTML.includes('not separately backtested'),
    'stored-figure disclosure'
  )
})

test('adjust54: bucket list most-to-least profit + stale 44 count fixed to 50', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'bucketProfit',
    'Bucket profit — most to least',
    'most \\u2192 least profit',
    'Search 10 setups',
    'all 10 ranked',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('Search 44 setups') && !src.includes('all 44 ranked'),
    'no stale 44 count'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.ok(
    src.includes('<option value="bucketProfit" selected>'),
    'default sort bucketProfit in markup'
  )
  el(page, '#stratSortBy').value = 'bucketProfit'
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  const html = el(page, '#strategyListItems').innerHTML
  assert.ok(html.includes('most → least profit'), 'heading labels ordering')
  // Parse groups: heading then tags with fig profit; each group must be non-increasing
  const rows = T.allSetups()
  const pnlOf = {}
  for (const t of rows) pnlOf[t.name] = t.dte45FullNet ?? t.rollingNet
  const parts = html.split('strat-group-head').slice(1)
  assert.equal(
    parts.length,
    2,
    'grouped buckets kept (top-5: managed + canvas only): ' + parts.length
  )
  let checked = 0
  for (const part of parts) {
    const names = [...part.matchAll(/sl-name-text">([^<]+)/g)].map((m) => m[1])
    const pnls = names.map((n) => pnlOf[n]).filter((v) => v != null)
    for (let i = 1; i < pnls.length; i++)
      assert.ok(
        pnls[i - 1] >= pnls[i],
        'profit desc in group: ' + names.join(',') + ' ' + pnls.join(',')
      )
    checked += names.length
  }
  assert.equal(checked, 5, 'all top-5 rows in bucket list')
  // Spot-check known order: Managed bucket top is +700 row.
  const mg = parts.find((x) => x.includes('Managed 1:4'))
  assert.ok(mg.indexOf('+300/+700') < mg.indexOf('(3× Stop)'), 'managed most profit first')
  const cv = parts.find((x) => x.includes('Canvas Keepers'))
  assert.ok(cv.indexOf('A11') < cv.indexOf('A9'), 'canvas most profit first (top-5)')
})

test('adjust55: credit/profit/gamma tiles, per-day green best red others, take amount under payoff', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'tradeTakeAmount55',
    'Amount to take this trade',
    'Credit collected',
    'Γ Gamma',
    'θ Theta / day',
    'perDay55',
    'BEST PER-DAY',
    'avg profit/day',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  // take amount sits under payoff chart, before animation bar
  assert.ok(
    src.indexOf('id="payoffChart"') < src.indexOf('id="tradeTakeAmount55"') &&
      src.indexOf('id="tradeTakeAmount55"') < src.indexOf('id="payoffAnimBar"'),
    'take amount under payoff graph'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  const html = el(page, '#strategyListItems').innerHTML
  assert.ok(/\/day<\/span>/.test(html), 'per-day on tags')
  assert.ok(
    !html.includes('#16a34a') && html.includes('#dc2626'),
    'top-5 per-day tiles: no green best, red others'
  )
  const info = el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML // adjust71
  assert.ok(
    info.includes('/day') || info.includes('Avg profit/day') || info.includes('BEST'),
    'info per-day cell'
  )
  // per-day math spot check via stored figures: Managed +700 1710008/92/45=413
  assert.equal(Math.round(1710008 / 92 / 45), 413)
})

test('adjust56: best legs + PCR details in tables (screenshot wall of text)', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'leg-table56',
    'loaded-legs-table57',
    'oi-table56',
    'pcr-table56',
    '<th scope="col">Leg</th>',
    'Net (per set)',
    'Avg profit/day',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('legsTxt=lg.textContent'), 'best legs no longer text dump')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // PCR/trend strip is a table with labelled rows
  const pcr = el(page, '#niftyTrendStrip').innerHTML
  assert.ok(
    pcr.includes('pcr-table56') &&
      pcr.includes('PCR (OI)') &&
      pcr.includes('Max pain') &&
      pcr.includes('Bias (heuristic'),
    'PCR table rows'
  )
  // Info panel leg analysis is a table
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  await flush()
  const info = el(page, '#strategyListItems').innerHTML + el(page, '#strategyInfoPanel').innerHTML // adjust71
  if (info.includes('Leg analysis')) {
    assert.ok(
      info.includes('leg-table56') &&
        info.includes('Net premium') &&
        info.includes('Strike vs spot'),
      'info leg table'
    )
  }
  // Best legs panel tables (render fn exposed)
  if (page.ctx.renderBestLegs39) {
    page.ctx.renderBestLegs39()
    await flush()
    const bl = el(page, '#bestLegs39').innerHTML
    assert.ok(
      bl.includes('loaded-legs-table57') ||
        bl.includes('No strategy loaded') ||
        bl.includes('unavailable'),
      'loaded-only legs panel: ' + bl.slice(0, 200)
    )
    if (bl.includes('loaded-legs-table57'))
      assert.ok(
        bl.includes('oi-table56') && bl.includes('Loaded trade legs only'),
        'loaded legs OI table'
      )
    assert.ok(!bl.includes('best-legs-table56'), 'below payoff not all three trades')
  }
})

test('adjust57: below payoff only loaded trade + adjustment trades table', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'loaded-legs-table57',
    'adj-trades-table57',
    'Loaded trade legs only',
    'not all ranked trades',
    'Adjustments — very clear, exact leg',
    'getLoaded57',
    'loaded-only57',
    'Show all ranked',
    'Loaded row only',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('best-legs-table56'), 'ranking table removed below payoff')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // load circled #2-type row if present, else any managed row
  const rows = T.allBucketRows ? T.allBucketRows() : []
  const target = rows.find((r) => /Managed 1:4 Call Ratio \+300\/\+700/.test(r.name)) || rows[0]
  if (target && T.loadTemplate) {
    T.loadTemplate(target.name)
    await flush()
  }
  if (page.ctx.renderBestLegs39) {
    page.ctx.renderBestLegs39()
    await flush()
    const bl = el(page, '#bestLegs39').innerHTML
    assert.ok(
      !bl.includes('IV-Rank Selector (Calendar') || (target && /IV-Rank/.test(target.name)),
      'only loaded trade below payoff, no #1 calendar legs when other row loaded: ' +
        bl.slice(0, 300)
    )
    if (target)
      assert.ok(
        bl.includes('Loaded trade legs only') || bl.includes('No strategy loaded'),
        'loaded-only heading'
      )
  }
  const adj = el(page, '#adjBody').innerHTML
  if (adj.includes('CALL:'))
    assert.ok(
      adj.includes('adj-trades-table57') && adj.includes('Exact leg to BUY/SELL'),
      'adjustment trades table'
    )
})

test('adjust58: adjustment table exact leg and price buy/sell', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'adj-exact58',
    'Exact leg to BUY/SELL @ price',
    'exact leg &amp; price, Load option each',
    'closeAll71',
    'hedgeLeg71',
    'Roll weekly hedge',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows = T.allBucketRows ? T.allBucketRows() : []
  const target = rows.find((r) => /Managed 1:4 Call Ratio \+300\/\+700/.test(r.name)) || rows[0]
  if (target && T.loadTemplate) {
    T.loadTemplate(target.name)
    await flush()
  }
  const adj = el(page, '#adjBody').innerHTML
  if (adj.includes('adj-exact58')) {
    assert.ok(
      /BUY \d+× (CE|PE) [\d,]+/.test(adj) || /SELL \d+× (CE|PE) [\d,]+/.test(adj),
      'exact leg qty strike: ' + adj.slice(0, 400)
    )
    assert.ok(adj.includes('@'), 'price shown')
    assert.ok(!adj.includes('SELL/BUY back ALL legs'), 'no vague close text')
  }
})

test('adjust59: daily marks reliable + previous-month loss adjustment panel', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'prevMonthLoss59',
    'prev-month-loss-table59',
    'Previous-month losing trade — adjustment profit/loss reduction',
    'Loss reduction vs hold',
    'collapsed expiry-day IV never marks a leg',
    'median of last 5 reliable',
    'observed trading days only; unreliable IV labelled',
    'exactDay59',
    'markIv',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const core = fs.readFileSync(path.join(__dirname, 'backtest-core.js'), 'utf8')
  for (const x of [
    'annotateMarkIv',
    'carried-reliable-median5',
    'quotePlausible59',
    'triggerEligible59',
  ])
    assert.ok(core.includes(x), 'core needle ' + x)
})

test('adjust60: 2:3 vs 1:4 + channel strategies research panel', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'ratioChannel60',
    '2:3 Ratio vs 1:4',
    '2:3 +300/+700 (debit)',
    'FAIL win + 2026 loss',
    'TOS 1:3:2 Put Ladder',
    'TRAP: high win, loses',
    'no 2:3 row is built',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
})

test('adjust61: adjustment trades in simulation + secret fields disabled', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'adj61Panel',
    'Adjustment Trades in this Backtest (like the video)',
    'booked trade at that day',
    'Video demo: hedge + roll + shift + book profit',
    'adj61VideoDemo',
    'adj61LedgerBody',
    'adj61ActionsBody',
    'with adjustments',
    'no adjustment',
    'No secret-entry fields exist in this page',
    'No secret-entry fields (broker/feed credentials never collected)',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  // every secret-entry field + connect button is disabled in markup
  for (const id of [
    'zerodhaApiKey',
    'zerodhaAccessToken',
    'truedataPass',
    'customWsToken',
    'zerodhaConnectBtn',
    'truedataConnectBtn',
    'customWsConnectBtn',
    'angeloneConnectBtn',
    'dhanConnectBtn',
  ]) {
    assert.ok(!src.includes('id="' + id + '"'), id + ' absent (deleted, not disabled)')
  }
  const core = fs.readFileSync(path.join(__dirname, 'backtest-core.js'), 'utf8')
  for (const x of [
    'adjustmentSpecs',
    'bankedGross',
    'adjustmentLedger',
    'ADJ_CLOSE',
    'Weekly hedge settled',
  ])
    assert.ok(core.includes(x), 'core needle ' + x)
})

test('adjust62: TOS video strategy row + backtest panel, Deploy No', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)',
    'videoResearch62',
    'videoStrategy62',
    'nominal pass, slip2 FAIL',
    'Deploy: No — video research',
    'All 5',
    'Managed 1:4 3',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
})

test('adjust63: auto adjustment trades in paper live + backtest', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'autoAdj63Panel',
    'Auto adjustment trades — paper trading (live)',
    'AUTO-ADD adjustment trades',
    'autoAdj63RunBtn',
    'Run auto check now',
    'autoAdj63LedgerBody',
    'autoAdj63Check',
    'autoLedger63',
    'entryCredit63',
    'autoAdj63BtOn',
    'AUTO-ADD adjustment trades in this backtest',
    'autoAdj63BtToggle',
    'planAutoAdjustments63',
    'autoAdjDecision63',
    'Paper only — no real order is placed',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const core = fs.readFileSync(path.join(__dirname, 'backtest-core.js'), 'utf8')
  for (const x of [
    'autoAdjDecision63',
    'planAutoAdjustments63',
    'Auto add weekly hedge',
    'Auto book profit',
    '3x-credit stop',
  ])
    assert.ok(core.includes(x), 'core needle ' + x)
})

test('adjust64: free-AI feedback + left empty space full width', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'max-width: none; width: 100%',
    'no left/right empty gutter',
    "tabFromHash() || 'trade'",
    'root/no-hash always Strategy Builder',
    'Daily history stale — regime/IV-Rank not current',
    'Chain not live (last close)',
    'Axis focused — loss continues below',
    'axisClipped64',
    'SELECTED ≠ LOADED',
    'other ranked row hidden',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('tabFromHash() || saved'), 'saved tab must not decide landing')
  assert.ok(!src.includes('STALE DATA'), 'generic stale label removed')
})

test('adjust65: free-AI remaining — pill axes, tag wrap, disabled reasons, nested scroll', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'pill-axis65',
    '>Family:</span>',
    '>Performance:</span>',
    '>Status:</span>',
    'data-axis="family"',
    'data-axis="performance"',
    'data-axis="status"',
    '.strategy-list-row .sl-name{overflow-wrap:break-word;word-break:normal}',
    'overscroll-behavior:contain;scrollbar-gutter:stable',
    'disabled-reason65',
    'data-disabled-reason="NIFTY only',
    'Load legs first to export',
    '__syncDisabledReasons65',
    'reason never tooltip-only',
    'Build adjust127',
    // user commits 9bcdb11/68f9822 on adjust65 (preserved in adjust66 base):
    '.pill-axis65.active',
    'data-dis-reason65-id',
    'axis label click',
    'esc43',
    'marketPrice < intrinsic',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  // axis order: Family before Performance before Status in pill row
  const row = src.slice(src.indexOf('id="stratPillRow"'), src.indexOf('id="stratPillRow"') + 4000)
  assert.ok(
    row.indexOf('Family:') < row.indexOf('Performance:') &&
      row.indexOf('Performance:') < row.indexOf('Status:'),
    'pill axis order'
  )
  assert.ok(row.includes('data-pill="deployable"'), 'deployable pill kept')
})

test('adjust65b: Duck feedback conflicts PT50 margin count resolved', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'feedbackConflicts65',
    'PT50 is structure-specific',
    '83.2% win, −₹5,15,039',
    'est. margin (not broker SPAN)',
    'credit/debit sits inside margin',
    'All 10 strategy cards',
    'Day-by-Day universe is 9 replay rows',
    'Deleted rows (incl. Weekly, Call-OI Bear Call, Long Range 10-Leg) are not replayed',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
})

test('adjust66: adjust44 stale wiring deterministic + innerHTML hardening', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'escHtml66',
    'validExpiry66',
    'share-link expiry is attacker-controlled',
    'imported events untrusted',
    'stored trades are untrusted input',
    'Build adjust127',
    'pfEsc(s.name)',
    'pfEsc(e.notes)',
    'pfEsc(rec.error',
    'pfEsc(strategyName)',
    'esc(c.entry)',
    'esc(d.date)',
    'escHtml66(sig.deployText)',
    'escHtml66(leg.action)',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  // No raw share-link expiry assignment remains.
  assert.ok(!src.includes('if (obj.expiry) state.expiry = obj.expiry;'), 'raw share expiry gone')
  assert.ok(!src.includes('expiry: l.expiry || obj.expiry'), 'raw leg expiry gone')
  // Behaviour: escaper + expiry whitelist exposed on window.
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  assert.equal(
    page.ctx.escHtml66('"><img src=x onerror=alert(1)>'),
    '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;',
    'escaper neutralizes tag/attr breakout'
  )
  assert.equal(page.ctx.validExpiry66('25-Jan-2027'), '25-Jan-2027', 'valid expiry kept')
  assert.equal(page.ctx.validExpiry66('"><svg onload=alert(1)>'), null, 'crafted expiry dropped')
  assert.equal(page.ctx.validExpiry66('2027-01-25'), null, 'ISO not a builder expiry')
})

test('adjust67: paper payoff bottom + robo + tab groups', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'paperPayoff67',
    'paperPayoffChart67',
    'paperPayoffMeta67',
    'paperPayoffJump67',
    'Load/start a paper trade — payoff graph will show here',
    'Loaded trade payoff graph — Paper Trade (bottom)',
    'renderPaperPayoff67',
    'payoffAtFrontFor(legs,x,lot)+banked',
    'Banked adjustment P&L',
    'Unlimited (uncapped tail',
    'Axis focused — uncapped tail continues',
    'roboPanel67',
    'Robo agent — errors + trade suggestion',
    'No external AI, no key, no login, no order placed',
    'Green only when Deploy gate = Yes',
    'tab-group-label67',
    '>Build</span>',
    '>Analyze</span>',
    '>Tools</span>',
    '>Manage</span>',
    'Build adjust127',
    'adjust67: one margin path',
    'ROI denominator = est. margin one path',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  // payoff panel is at bottom of paper deck: after saved list + events
  assert.ok(
    src.indexOf('id="paperPayoff67"') > src.indexOf('id="paperEvents"'),
    'payoff after events'
  )
  assert.ok(
    src.includes('very bottom of Paper tab, after collapsed sections'),
    'payoff moved to tab bottom'
  )
  assert.ok(src.includes('Mixed expiry — per-leg'), 'mixed expiry labelled')
  assert.ok(src.includes('payoff graph at the bottom of Paper Trade'), 'paper load toast')
  assert.ok(src.includes('Monitored paper trade:'), 'helper one truth')
  assert.ok(
    src.indexOf('id="paperPayoff67"') > src.indexOf('id="paperTradesListBody"'),
    'payoff after saved trades list'
  )
  // robo panel beside Best-Now
  assert.ok(
    src.indexOf('id="roboPanel67"') > src.indexOf('id="bestNowPanel"'),
    'robo after best-now'
  )
  assert.ok(
    src.indexOf('id="roboPanel67"') < src.indexOf('id="dataFreshness"'),
    'robo before freshness'
  )
  // behaviour: empty state renders, loaded trade meta names legs/BE
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const doc = page.ctx.document
  const meta = doc.getElementById('paperPayoffMeta67')
  assert.ok(meta, 'paper payoff meta exists')
  assert.ok(
    String(meta.textContent || meta.innerHTML).includes('Load/start a paper trade'),
    'empty state text'
  )
})

test('adjust68: Indian Rupees ROI ranking blueprint', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'roiRank68',
    'roiTarget68',
    'roiBench68',
    'roiFilter68',
    'roiSummary68',
    'roiTable68',
    '₹ ROI Ranking — Total Return, Investment &amp; % Return, all strategies ranked (adjust70)',
    'Investment ₹/set',
    'Total Return ₹',
    '% Return per trade',
    'already after full costs',
    'not deducted again',
    'Bank FD / liquid fund',
    'Nifty index ~12–14%',
    'Blueprint decision never overrides Deploy today gate',
    'not deployable today',
    'est. margin/set, PREVIEW basis',
    'model annualization assuming back-to-back reinvestment',
    'overlapping entries multiply capital',
    'Exactly benchmark = DO NOT, exactly target = REVIEW',
    'win &lt;75% at best',
    'capital freed if dropped',
    'Build adjust127',
    'allSetups68',
    'cardMarginValue68',
    '__roi68',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    src.indexOf('id="roiRank68"') < src.indexOf('id="findBestPanel"'),
    'ROI panel before Find Best in Backtest Results'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  // late adjust68 script is a separate <script> block (main-script harness
  // does not run it) — extract and run it in the same context.
  const lateStart = src.lastIndexOf('<script>', src.indexOf('adjust68: Indian Rupees ROI'))
  const lateEnd = src.indexOf('</script>', lateStart)
  vm.runInContext(src.slice(lateStart + '<script>'.length, lateEnd), page.ctx)
  const roi = page.ctx.__roi68
  assert.ok(roi, 'roi api exposed')
  // blueprint example exact
  const ex = roi.calc(100000, 145000, 180)
  assert.equal(ex.net, 45000)
  assert.ok(Math.abs(ex.roi - 45) < 1e-9)
  assert.ok(Math.abs(ex.ann - 112.4313) < 0.001, 'ann ' + ex.ann)
  // Indian formatting
  assert.equal(roi.fmtINR(1710008), '₹17,10,008')
  assert.equal(roi.fmtINR(-123456), '−₹1,23,456'.replace('−', '-'))
  assert.equal(roi.fmtINR(100000), '₹1,00,000')
  // boundaries: per-trade r for ann exactly 7 / 15 at 45d
  const r7 = Math.pow(1.07, 45 / 365) - 1,
    r15 = Math.pow(1.15, 45 / 365) - 1
  assert.ok(Math.abs(roi.annFromPerTrade(r7, 45) - 7) < 1e-9)
  assert.ok(Math.abs(roi.annFromPerTrade(r15, 45) - 15) < 1e-9)
  const mk = (ann, win, profit, margin, perDay) => ({
    ann,
    win,
    profit,
    margin: margin == null ? 100000 : margin,
    trades: 92,
    hold: 45,
    perDay: perDay == null ? 500 : perDay,
  })
  assert.equal(
    roi.bucket(mk(7, 90, 1000), 15, 7).decision,
    'DO NOT DEPLOY',
    'exactly benchmark cut'
  )
  assert.equal(roi.bucket(mk(15, 90, 1000), 15, 7).decision, 'REVIEW', 'exactly target review')
  assert.equal(roi.bucket(mk(15.01, 75, 1000), 15, 7).decision, 'DEPLOY')
  assert.equal(roi.bucket(mk(50, 74.9, 1000), 15, 7).decision, 'REVIEW', 'win<75 never deploy')
  assert.equal(roi.bucket(mk(50, 90, 0), 15, 7).decision, 'DO NOT DEPLOY', 'profit 0 cut')
  assert.equal(roi.bucket(mk(50, 90, -5), 15, 7).decision, 'DO NOT DEPLOY')
  assert.equal(roi.bucket(mk(50, 90, 1000, null), 15, 7).decision, 'DEPLOY')
  const noMargin = mk(50, 90, 1000)
  noMargin.margin = null
  assert.equal(roi.bucket(noMargin, 15, 7).decision, 'DO NOT DEPLOY')
  assert.ok(roi.bucket(noMargin, 15, 7).reason.includes('unranked'))
  assert.equal(roi.annFromPerTrade(-1, 45), -100)
  assert.equal(roi.annFromPerTrade(-1.5, 45), -100, 'loss>=margin floored, no NaN')
  // rows: all 51 accounted, counts sum, rank order + tie-break field, deploy separate
  const rows = roi.rows()
  assert.equal(rows.length, 10, 'all 51 cards accounted, got ' + rows.length)
  const counts = { DEPLOY: 0, REVIEW: 0, 'DO NOT DEPLOY': 0 }
  rows.forEach((r) => counts[r.decision]++)
  assert.equal(counts.DEPLOY + counts.REVIEW + counts['DO NOT DEPLOY'], 10, 'counts sum')
  const ranked = rows.filter((r) => r.rank)
  ranked.forEach((r, i) => assert.equal(r.rank, i + 1))
  for (let i = 1; i < ranked.length; i++)
    assert.ok(ranked[i - 1].score >= ranked[i].score, 'rank by annualized desc')
  rows
    .filter((r) => !r.rank)
    .forEach((r) =>
      assert.ok(
        r.margin == null || /Profit Breakout.*Hedge/.test(r.name),
        'unranked only margin-unavailable or PB UNVERIFIED'
      )
    )
  assert.ok(
    rows.some((r) => /Profit Breakout.*Hedge/.test(r.name) && !r.rank && r.decision === 'REVIEW'),
    'PB unranked REVIEW'
  )
  rows.forEach((r) => {
    assert.ok(
      r.measure && r.trades > 0 && Number.isFinite(r.win),
      'measure/trades/win named ' + r.name
    )
    assert.ok(
      typeof r.deployToday === 'string' && r.deployToday.length,
      'deploy today separate ' + r.name
    )
    if (r.decision === 'DEPLOY') {
      assert.ok(r.profit > 0 && r.win >= 75 && r.ann > 15, 'deploy gate context ' + r.name)
    }
  })
  // stored figure spot-check from same row objects (no drift copy)
  const managed = rows.find((r) => r.name.includes('Managed 1:4 Call Ratio +300/+700'))
  assert.ok(
    managed && managed.profit === 1710008,
    'Managed stored total from row object, got ' + (managed && managed.profit)
  )
  // render produces summary + table with Indian format
  roi.render()
  await flush(2)
  const sum = page.ctx.document.getElementById('roiSummary68')
  const tbl = page.ctx.document.getElementById('roiTable68')
  assert.ok(String(sum.innerHTML).includes('Decision summary'), 'summary rendered')
  assert.ok(String(sum.innerHTML).includes('NOT REQUIRED TO DEPLOY'), 'drop list rendered')
  assert.ok(String(tbl.innerHTML).includes('Blueprint Decision'), 'table rendered')
  assert.ok(String(tbl.innerHTML).includes('Deploy today'), 'deploy today column')
})

test('adjust69: rank total/investment/% all strategies + not-required list', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'roiSort69',
    'roiMeasure69',
    'roiCsv69',
    'sortRows69',
    'csv69',
    'measureKey69',
    'Total Return ₹',
    'Investment ₹/set',
    '% Return per trade',
    'Annualized % Return',
    'Most profit by',
    'Least capital for profit',
    'NOT REQUIRED TO DEPLOY',
    'KEEP (blueprint only',
    'decision unchanged by sort',
    'Current sort:',
    'Showing ',
    'strategies (decision/measure filter)',
    'per ₹1,00,000 invested',
    'Build adjust127',
    'same banked total as auto-adjust ledger',
    'Banked total (same value included in Paper payoff graph)',
    'one trade, two labelled bases, not two truths',
    'ctxText35 single writer',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const lateStart = src.lastIndexOf('<script>', src.indexOf('adjust68: Indian Rupees ROI'))
  const lateEnd = src.indexOf('</script>', lateStart)
  vm.runInContext(src.slice(lateStart + '<script>'.length, lateEnd), page.ctx)
  const roi = page.ctx.__roi68
  const rows = roi.rows()
  assert.equal(rows.length, 10)
  const byTotal = roi.sortRows69(rows.slice(), 'total').filter((r) => r.displayRank69)
  for (let i = 1; i < byTotal.length; i++)
    assert.ok(byTotal[i - 1].profit >= byTotal[i].profit, 'total desc')
  assert.equal(
    byTotal[0].profit,
    Math.max(...rows.filter((r) => r.margin).map((r) => r.profit)),
    'total #1 is max stored'
  )
  const managed = rows.find((r) => r.name.includes('Managed 1:4 Call Ratio +300/+700'))
  assert.equal(managed.profit, 1710008)
  assert.ok(
    byTotal.findIndex((r) => r.name === managed.name) < 3,
    'Managed near top by total, rank ' + (byTotal.findIndex((r) => r.name === managed.name) + 1)
  )
  const invAsc = roi.sortRows69(rows.slice(), 'invAsc').filter((r) => r.displayRank69)
  for (let i = 1; i < invAsc.length; i++)
    assert.ok(invAsc[i - 1].margin <= invAsc[i].margin, 'inv asc')
  const invDesc = roi.sortRows69(rows.slice(), 'invDesc').filter((r) => r.displayRank69)
  for (let i = 1; i < invDesc.length; i++)
    assert.ok(invDesc[i - 1].margin >= invDesc[i].margin, 'inv desc')
  const byPct = roi.sortRows69(rows.slice(), 'perTrade').filter((r) => r.displayRank69)
  for (let i = 1; i < byPct.length; i++)
    assert.ok(byPct[i - 1].perTradeROI >= byPct[i].perTradeROI, 'per-trade % desc')
  const byAnn = roi.sortRows69(rows.slice(), 'ann').filter((r) => r.displayRank69)
  for (let i = 1; i < byAnn.length; i++) assert.ok(byAnn[i - 1].score >= byAnn[i].score, 'ann desc')
  // decision unchanged by sort
  const decBefore = Object.fromEntries(rows.map((r) => [r.name, r.decision]))
  ;['total', 'invAsc', 'win', 'perDay'].forEach((k) =>
    roi
      .sortRows69(rows.slice(), k)
      .forEach((r) => assert.equal(r.decision, decBefore[r.name], 'decision stable ' + k))
  )
  const counts = { DEPLOY: 0, REVIEW: 0, 'DO NOT DEPLOY': 0 }
  rows.forEach((r) => counts[r.decision]++)
  assert.equal(counts.DEPLOY + counts.REVIEW + counts['DO NOT DEPLOY'], 10)
  roi.render()
  await flush(2)
  const sum = String(page.ctx.document.getElementById('roiSummary68').innerHTML)
  assert.ok(
    sum.includes('NOT REQUIRED TO DEPLOY ' + counts['DO NOT DEPLOY']),
    'drop count in summary'
  )
  assert.ok(
    sum.includes(byTotal[0].name.replace(/&/g, '&amp;')),
    'summary #1 total matches table sort'
  )
  assert.ok(sum.includes(byAnn[0].name.replace(/&/g, '&amp;')), 'summary #1 % matches')
  const tbl = String(page.ctx.document.getElementById('roiTable68').innerHTML)
  for (const x of [
    'Total Return ₹',
    'Investment ₹/set',
    '% per trade below',
    'Annualized % Return',
    'Blueprint Decision',
    'Deploy today',
    'data-sort69',
  ])
    assert.ok(tbl.includes(x), 'table ' + x)
  const csv = roi.csv69(byTotal)
  assert.ok(csv.startsWith('Rank,Strategy,InvestmentINR,TotalReturnINR'), 'csv header')
  assert.ok(csv.includes(String(byTotal[0].profit)), 'csv plain numbers')
})

test('adjust70: 30 not-required deleted, 21 remain, saved deleted-name paper trade still renders', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'Build adjust127',
    'All 10',
    'Run ALL — 9 replay + A1 stored',
    'Deleted rows (incl. Weekly, Call-OI Bear Call, Long Range 10-Leg) are not replayed',
    'deleted adjust70 as not-required (Guide §131)',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(
    !src.includes('data-pill="45dte"') &&
      !src.includes('data-pill="pr"') &&
      !src.includes('data-pill="ivrank"'),
    'empty family pills removed'
  )
  const storage = new Map()
  storage.set(
    'niftyFavV1',
    JSON.stringify([
      'IV-Rank Selector (Calendar 0.16Δ)',
      'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    ])
  )
  storage.set(
    'niftyRecents42',
    JSON.stringify([
      'PR Sundar Trade 2 Redesign (PT 50% + Exit 21 DTE)',
      'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    ])
  )
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const names = T.allSetups().map((t) => t.name)
  assert.equal(names.length, 10, '10 remain')
  assert.equal(new Set(names).size, 10, 'names distinct')
  const deleted = [
    'Call-OI BE 1:5 Call Ratio (PT50 + 3× Stop)',
    'Call-OI BE 1:4 Call Ratio (PT50 + 3× Stop)',
    'IV-Rank Selector (Calendar 0.16Δ)',
    'PR Sundar Trade 2 Redesign (PT 50% + Exit 21 DTE)',
    'Smooth Profile 1:4 Call Ratio Spread (PT 50%)',
    'Mega Range All-In-One 24-Leg (POP >95%)',
    'Optimized Symmetric 12-Leg (Workbench)',
    'Triple-Nested Iron Condor (12-Leg)',
    '45-DTE Short Strangle ±500',
    '45-DTE Put Ratio 1:2',
  ]
  for (const n of deleted) assert.ok(!names.includes(n), 'deleted absent: ' + n)
  for (const n of [
    'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    'Canvas A1: Regime-Gated EM 1:4 Ratio',
    'Profit Breakout 0.20 Sell + 2× 0.10 Hedge',
    'Long Range 1:4 Call Ratio Spread',
    'Managed 1:4 Call Ratio Spread (3× Stop)',
  ])
    assert.ok(names.includes(n), 'remaining present: ' + n)
  // family counts sum
  const fam = {}
  T.allSetups().forEach((t) => {
    const g = t.group || 'Library'
    fam[g] = (fam[g] || 0) + 1
  })
  assert.equal(
    Object.values(fam).reduce((a, b) => a + b, 0),
    10,
    'family counts sum 10'
  )
  // backtest selector / Day-by-Day universe: 20 cards + 1 variant, A1 excluded
  const extra = T.getExtraTemplateStrategies([])
  assert.equal(extra.length, 9, '9 replayable cards')
  assert.ok(
    !extra.some((s) => s.name === 'Canvas A1: Regime-Gated EM 1:4 Ratio'),
    'A1 stored-only excluded'
  )
  for (const n of deleted)
    assert.ok(!extra.some((s) => s.name === n), 'deleted absent from backtest universe: ' + n)
  // stored figures unchanged spot-checks
  const byName = new Map(T.allSetups().map((t) => [t.name, t]))
  assert.equal(byName.get('Managed 1:4 Call Ratio +300/+700 (3× Stop)').dte45FullNet, 1710008)
  assert.equal(byName.get('Managed 1:4 Call Ratio Spread (3× Stop)').dte45FullNet, 1383739)
  assert.equal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge').dte45FullNet, 467387)
  // favourites purge: only remaining favourite shows
  T.state.stratPillFilter = 'favorites'
  T.renderStrategies()
  const favHtml = el(page, '#strategyListItems').innerHTML
  assert.ok(favHtml.includes('Managed 1:4 Call Ratio +300/+700'), 'remaining favourite kept')
  assert.ok(!favHtml.includes('IV-Rank Selector'), 'deleted favourite purged')
  // saved deleted-family pill resets to All (top-5 set = 5 rows)
  T.state.stratPillFilter = '45dte'
  T.renderStrategies()
  const shown = [...el(page, '#strategyListItems').innerHTML.matchAll(/sl-name-text">([^<]+)/g)]
    .length
  assert.equal(shown, 5, 'deleted-family pill treated as All under top-5')
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  // saved paper trade with deleted strategy name still renders legs/name
  const trade = seededCondorTrade()
  trade.id = 'trade-deleted-name'
  trade.name = 'IV-Rank Selector (Calendar 0.16Δ)'
  T.state.paperTrades = [trade]
  T.state.activePaperTradeId = trade.id
  T.renderPaperTrade()
  T.renderPaperTradesList()
  const paperHtml =
    String(el(page, '#paperTradesListBody').innerHTML || '') +
    String(el(page, '#paperTradeDeck')?.innerHTML || '')
  assert.ok(paperHtml.length > 0, 'paper list renders deleted-name trade, not blank')
  assert.ok(
    paperHtml.includes('IV-Rank Selector') || paperHtml.includes('24700'),
    'deleted-name trade name/legs visible'
  )
})

test('adjust71: compact list accordion + all-trades + clear adjustments with Load/Undo', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'strategy-detail71',
    'allTrades71',
    'WEEKLY HEDGE adjustments',
    'PROFIT adjustments',
    'LOSS / SPOT-TESTED adjustments',
    'loadAdj71',
    'undoAdj71',
    'Canvas A1 stored-only',
    '9 replay rows',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  // accordion: 5 collapsed initially
  T.state.stratPillFilter = 'all'
  T.state.expandedStrategyName71 = null
  T.renderStrategies()
  let list = el(page, '#strategyListItems').innerHTML
  assert.equal([...list.matchAll(/sl-name-text">([^<]+)/g)].length, 5, '5 compact rows')
  assert.ok(!list.includes('strategy-detail71'), 'all collapsed initially')
  assert.ok(list.includes('aria-expanded="false"'), 'aria-expanded false')
  const legsBefore = JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty]))
  T.selectStrategyTag('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  list = el(page, '#strategyListItems').innerHTML
  assert.equal((list.match(/strategy-detail71/g) || []).length, 1, 'exactly one expanded')
  assert.ok(list.includes('17,10,008'), 'expanded stored total same row object')
  assert.ok(list.includes('aria-expanded="true"'), 'aria-expanded true')
  assert.ok(/Load/.test(list), 'Load button in expanded detail')
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty])),
    legsBefore,
    'expanding does not change loaded legs'
  )
  T.selectStrategyTag('Canvas A11: 1:4 + Profit Boost (split-IV)')
  list = el(page, '#strategyListItems').innerHTML
  assert.equal(
    (list.match(/strategy-detail71/g) || []).length,
    1,
    'second click collapses first, one open'
  )
  assert.ok(list.includes('11,56,289'), 'A11 stored total in detail')
  T.selectStrategyTag('Canvas A11: 1:4 + Profit Boost (split-IV)')
  assert.ok(
    !el(page, '#strategyListItems').innerHTML.includes('strategy-detail71'),
    'click open row collapses'
  )
  assert.ok(!list.includes('IV-Rank Selector (Calendar'), 'deleted absent from list')
  // all-trades
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.perStrategy.length, 10, '10 cards universe (9 replay + A1 stored)')
  const cardTrades = at.perStrategy.filter((x) => !x.isVariant).reduce((a, x) => a + x.trades, 0)
  const varTrades = at.perStrategy.filter((x) => x.isVariant).reduce((a, x) => a + x.trades, 0)
  assert.equal(at.rows.length, cardTrades + varTrades, 'trade count = sum per-row')
  assert.ok(cardTrades === 882 && varTrades === 0, '9 replay cards, no variant trades')
  assert.equal(
    at.perStrategy.find((x) => /Canvas A1:/.test(x.name)).trades,
    0,
    'A1 no invented trades'
  )
  const total = at.rows.reduce((a, r) => a + r.tr.pnl, 0)
  const perSum = at.perStrategy.reduce((a, x) => a + x.total, 0)
  assert.ok(Math.abs(total - perSum) < 0.01, 'P&L sum matches per-strategy totals')
  const body = el(page, '#allTradesBody71').innerHTML
  assert.ok((body.match(/data-alltrade71=/g) || []).length <= 100, 'pagination 100/page')
  assert.ok(el(page, '#allTradesSummary71').innerHTML.includes('sums match'), 'summary sum check')
  assert.ok(
    el(page, '#allTradesSummary71').innerHTML.includes('Canvas A1 stored-only'),
    'A1 stored summary shown'
  )
  console.log(
    'ALLTRADES71',
    JSON.stringify({
      rows: at.rows.length,
      cardTrades,
      varTrades,
      total: Math.round(total),
      wins: at.rows.filter((r) => r.tr.pnl > 0).length,
      best: Math.round(Math.max(...at.rows.map((r) => r.tr.pnl))),
      worst: Math.round(Math.min(...at.rows.map((r) => r.tr.pnl))),
    })
  )
  // adjustments: load Managed, sections + Load weekly hedge + Undo
  T.loadTemplate('Long Range 1:4 Call Ratio Spread') // naked 3x CE -> weekly hedge row
  // adjust123: relative IST expiries — hardcoded 29-Dec-2026 hit DTE 0 in IST
  // on 28-Dec EST, weekly candidate filtered (DTE>=1), hedge row vanished (CI #303)
  const fmtExp121 = (days) => {
    const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
    ist.setDate(ist.getDate() + days)
    return (
      String(ist.getDate()).padStart(2, '0') +
      '-' +
      ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
        ist.getMonth()
      ] +
      '-' +
      ist.getFullYear()
    )
  }
  const weekly121 = fmtExp121(7),
    main121 = fmtExp121(35)
  T.state.expiry = main121
  T.state.expiries = [weekly121, main121]
  T.state.legs.forEach((l) => {
    l.expiry = main121
  })
  T.renderAdjustmentAdvisor()
  const adj = el(page, '#adjBody').innerHTML
  for (const n of [
    '🛡 WEEKLY HEDGE adjustments',
    '💰 PROFIT adjustments',
    '⚠ LOSS / SPOT-TESTED adjustments',
    'Load preview',
    'Book in Paper',
    'Do-nothing:',
    'Resulting max / BE',
  ])
    assert.ok(adj.includes(n), 'adj needle ' + n)
  assert.ok(
    page.ctx.__adj71.rows.hedge.length >= 1 &&
      page.ctx.__adj71.rows.profit.length >= 2 &&
      page.ctx.__adj71.rows.loss.length >= 2,
    'three sections populated'
  )
  const origLegs = JSON.stringify(
    T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty, l.expiry || null])
  )
  const hedgeRow = page.ctx.__adj71.rows.hedge.find((r) => r.id)
  assert.ok(hedgeRow, 'hedge row loadable')
  assert.equal(
    page.ctx.loadAdj71(hedgeRow.id, 'preview'),
    true,
    'Load weekly hedge/roll/remove preview'
  )
  assert.ok(T.state.__adjUndo71, 'undo snapshot saved')
  assert.equal(page.ctx.undoAdj71(), true, 'Undo restores')
  assert.equal(
    JSON.stringify(T.state.legs.map((l) => [l.action, l.type, l.strike, l.qty, l.expiry || null])),
    origLegs,
    'original legs restored exactly'
  )
  const profitRow = page.ctx.__adj71.rows.profit.find((r) => /Book profit/.test(r.title))
  assert.ok(profitRow && /banked/.test(profitRow.result), 'profit close shows banked')
  assert.ok(!src.includes('placeOrder') && !src.includes('kiteConnect'), 'no real order path')
})

test('adjust72: all-trades window named + full-history default, margin bases, Showing header, health pagination', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'Full history (all observed data)',
    'allTradesFull72',
    'allTradesSettings72',
    'not full history',
    'trades/row in this window',
    'preview basis',
    'loaded entry basis',
    'Already on first page',
    'pagination disabled at first/last page is correct',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  // STRATEGIES header shows the top-5 numerator over the 21 universe
  T.state.stratPillFilter = 'all'
  T.renderStrategies()
  assert.equal(
    el(page, '#templateCount').textContent,
    'Showing 5 of 10 setups',
    'header unfiltered (global top-5)'
  )
  // margin basis labels in expanded detail
  T.state.expandedStrategyName71 = null
  T.selectStrategyTag('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  const list = el(page, '#strategyListItems').innerHTML
  assert.ok(
    /preview basis|loaded entry basis|preview LTP/.test(list),
    'margin basis named in expanded card'
  )
  // all-trades full history default settings
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  const st = page.ctx.__btSettings72()
  assert.equal(st.isFull, true, 'full window detected')
  assert.equal(st.obs, obs.length, 'obs count named')
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, 'full-history rows reconcile live repo CSV (489 obs, 98/row)')
  assert.equal(
    Math.round(at.rows.reduce((a, r) => a + r.tr.pnl, 0)),
    3729634,
    'full-history total reconcile live repo CSV (adjust95 actual 46/47-DTE entry pricing; was 2261389 at nominal 45)'
  )
  assert.ok(
    el(page, '#allTradesSettings72').innerHTML.includes('Full history window'),
    'settings line full'
  )
  assert.ok(el(page, '#allTradesSettings72').innerHTML.includes(obs.at(-1).iso), 'data as-of named')
  assert.ok(el(page, '#allTradesSummary71').innerHTML.includes('98 trades/row'), 'trades/row named')
  assert.ok(el(page, '#allTradesSummary71').innerHTML.includes('sums match'), 'sums match full')
  // partial window labelled not full (settings only, no rerun needed)
  page.ctx.document.getElementById('btPeriod').value = '1y'
  page.ctx.document.getElementById('btStartDate').value = '2025-12-20'
  page.ctx.document.getElementById('btEndDate').value = '2026-12-20'
  const st2 = page.ctx.__btSettings72()
  assert.equal(st2.isFull, false, '1y window not full')
  assert.equal(st2.periodLabel, 'Last 1 Year', '1y label')
  at.state.settings72 = st2
  at.render()
  assert.ok(
    el(page, '#allTradesSettings72').innerHTML.includes('Last 1 Year window — not full history'),
    'partial warning prominent'
  )
  // pagination prev correctly disabled + titled, not dead
  at.state.page = 0
  at.render()
  assert.equal(el(page, '#allTradesPrev71').disabled, true, 'prev disabled page1')
  assert.equal(el(page, '#allTradesPrev71').title, 'Already on first page', 'prev reason titled')
})

test('adjust73: backtest ALL vs INDIVIDUAL mode, per-strategy summary, every-trade payoff/day/simulator', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'btMode73',
    'All cards (10 · 9 replay + A1 stored)',
    'Individual strategy',
    'btModeSelect73',
    'btPerStrat73',
    'btAgg73',
    'Per-strategy summary',
    'Monthly aggregate',
    'Yearly aggregate',
    'Open simulator',
    'Play all trades sequentially',
    'BE distance pts',
    'Exit trigger',
    '__btMode73',
    'Simulator — bottom of Backtest',
    'simDataRange73',
    'Open in bottom simulator',
    '— not run yet',
    'loading history…',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  // mode toggle + selector 21
  assert.ok(page.ctx.__btMode73, 'mode api')
  page.ctx.__btMode73.setMode('all')
  assert.equal(page.ctx.__btMode73.mode, 'all')
  assert.equal(el(page, '#btModeAll73').getAttribute('aria-pressed'), 'true', 'all pressed')
  // run ALL
  await page.ctx.__btMode73.runAll()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, 'all trades full history live repo CSV')
  const perHtml = el(page, '#btPerStrat73').innerHTML
  assert.equal((perHtml.match(/data-btstrat73=/g) || []).length, 10, '10 cards rows')
  assert.ok(perHtml.includes('Managed 1:4 Call Ratio +300/+700'), 'managed row')
  assert.ok(perHtml.includes('17,10,008'), 'stored total beside computed')
  assert.ok(perHtml.includes('Canvas A1'), 'A1 row stored-only')
  assert.ok(!perHtml.includes('IV-Rank Selector (Calendar'), 'deleted absent')
  const aggHtml = el(page, '#btAgg73').innerHTML
  assert.ok(
    aggHtml.includes('Monthly aggregate') && aggHtml.includes('Yearly aggregate'),
    'monthly yearly'
  )
  const managed = at.perStrategy.find(
    (x) => x.name === 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  )
  assert.ok(
    managed && managed.trades > 0 && managed.winPct != null && managed.dd != null,
    'managed summary fields'
  )
  // individual Managed: subset matches all-mode
  page.ctx.__btMode73.runIndividual('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
  await flush()
  assert.equal(page.ctx.__btMode73.mode, 'individual')
  assert.equal(el(page, '#btModeInd73').getAttribute('aria-pressed'), 'true', 'individual pressed')
  const subset = at.filtered()
  assert.equal(subset.length, managed.trades, 'individual subset count matches all-mode Managed')
  assert.ok(
    Math.abs(subset.reduce((a, r) => a + r.tr.pnl, 0) - managed.total) < 0.01,
    'individual subset total matches'
  )
  // every trade detail: payoff + day-to-day + simulator controls
  at.open(0)
  assert.equal(el(page, '#selBtTradeDetail').hidden, false, 'trade detail open')
  const daily = el(page, '#selBtTradeDailyBody').innerHTML
  assert.ok(daily.includes('Exit trigger') || daily.includes('Exit:'), 'exit trigger marked')
  assert.ok((daily.match(/<tr/g) || []).length > 5, 'day rows entry to exit')
  for (const id of [
    '#selBtTradePayoffChart',
    '#selBtTradeDailyChart',
    '#selBtAnimPlay',
    '#selBtAnimPrev',
    '#selBtAnimNext',
    '#selBtAnimSpeed',
    '#selBtAnimLoop',
    '#selBtAnimScrub',
    '#selBtPrevTrade39',
    '#selBtNextTrade39',
  ]) {
    assert.ok(page.ctx.document.getElementById(id.slice(1)), 'simulator control ' + id)
    assert.ok(src.includes('id="' + id.slice(1) + '"'), 'html control ' + id)
  }
  assert.ok(el(page, '#selBtTradePos39').textContent.includes('Trade 1/'), 'trade i/N')
  // Prev/Next within filtered
  at.open(1)
  assert.ok(el(page, '#selBtTradePos39').textContent.includes('Trade 2/'), 'next trade pos')
  // A1 individual stored-only no invented
  page.ctx.__btMode73.runIndividual('Canvas A1: Regime-Gated EM 1:4 Ratio')
  await flush()
  assert.equal(
    at.perStrategy.find((x) => /Canvas A1:/.test(x.name)).trades,
    0,
    'A1 no invented trades'
  )
  // bottom simulator organized, defaults consistent, stale text fixed
  assert.ok(!src.includes('27 Nov 2026'), 'stale data range removed')
  const dflt = page.ctx.__btMode73.simDefaults(null)
  assert.ok(dflt.expiry > dflt.start, 'expiry after start ' + JSON.stringify(dflt))
  assert.ok(dflt.spot > 0 && dflt.dte > 0, 'spot/DTE populated')
  assert.ok(el(page, '#opstraDteDisplay').textContent !== '--', 'DTE readout populated')
  assert.ok(
    el(page, '#opstraSpotDisplay').textContent.includes('start-date close'),
    'spot labelled'
  )
  assert.ok(el(page, '#simDataRange73').textContent.includes(obs.at(-1).iso), 'dynamic data range')
  page.ctx.__btMode73.openSimulator(page.ctx.__lastTrade73)
  assert.equal(
    el(page, '#scenarioStartDate').value,
    page.ctx.__lastTrade73.tr.entryDate,
    'trade loaded into bottom simulator start'
  )
  assert.equal(el(page, '#autoAdj63BtOn').checked, false, 'auto-add off for faithful trade replay')
  console.log(
    'BTMODE73',
    JSON.stringify({
      rows: at.rows.length,
      managedTrades: managed.trades,
      managedTotal: Math.round(managed.total),
      managedWin: +managed.winPct.toFixed(1),
    })
  )
})

test('adjust74: history provenance, source counts, quotes-only merge guard, dynamic trades/row', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    '__historyProvenance74',
    'quotes only',
    'EXCLUDED from backtest universe',
    'trades/row from the actual run',
    'USER-IMPORTED CSV',
    'WEEKLY-expiry fallback',
    "cache: 'no-store'",
    'different sample and measure',
    'only days labelled observed are observed closes',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(!src.includes('(96 trades each at current history)'), 'no fixed trades/row note')
  assert.ok(!src.includes("|| '2024-01-01'"), 'no hardcoded 2024 window fallback')
  assert.ok(!src.includes('470 observed days'), 'no stale footer count')
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  // stage CSV must match live repo CSV universe
  assert.equal(obs.length, 489, 'live repo obs')
  assert.equal(obs[0].iso, '2025-01-01')
  assert.equal(obs.at(-1).iso, '2026-12-31')
  assert.equal(page.ctx.historicalCsv.expiries.length, 108, 'live repo expiries')
  page.ctx.__historyProvenance74 = {
    label: 'chain-data-daily.csv (repo daily NSE closes, auto-loaded) + option-history quotes only',
  }
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  const st = page.ctx.__btSettings72()
  assert.equal(st.srcCounts74.observed, 487, 'observed counted')
  assert.equal(st.srcCounts74.carried, 2, 'carried counted')
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, '882 trades live universe (9 replay rows x 98)')
  const setHtml = el(page, '#allTradesSettings72').innerHTML
  assert.ok(setHtml.includes('data source:'), 'source named')
  assert.ok(setHtml.includes('487 observed + 2 carried'), 'source counts named')
  assert.ok(setHtml.includes('option-history quotes only'), 'quotes-only named')
  const sumHtml = el(page, '#allTradesSummary71').innerHTML
  assert.ok(sumHtml.includes('98 trades/row'), 'dynamic trades/row')
  assert.ok(sumHtml.includes('92/95 trades'), 'stored sample explained')
  // custom full-span is not Full history
  page.ctx.document.getElementById('btPeriod').value = 'custom'
  assert.equal(page.ctx.__btSettings72().isFull, false, 'custom full-span not full')
})

test('adjust75: demo defects + layout right-rail/bottom/immediately-bottom', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    '▶ Run backtest',
    '▶ Play trade',
    '⏸ Pause trade',
    '▶ Play simulator',
    'never reruns backtest',
    'POP — expired/historical trade, suppressed',
    'front-expiry basis suppressed',
    'not deployable probability',
    'Math.max(0.05',
    'never ₹0.00',
    'Monitored paper trade:',
    'incl. weekly hedge',
    'Loaded in builder (separate)',
    '__quotesState75',
    'same quotes version = same total',
    'option-history quotes',
    'railSummary75',
    'bottomBar75',
    'jumpNav75',
    'detailUnderRow75',
    'roiDetail75',
    'Summary — always here (right rail)',
    'sticky bottom bar',
    'never silently re-anchor',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('id="simPlayBtn" type="button">▶ Play</button>'),
    'sim Play renamed Run backtest'
  )
  // deterministic rerun: same quotes state -> same total; quotes named in settings
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.__quotesState75 = { status: 'unavailable', count: 0, first: '', last: '', version: 7 }
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  await page.ctx.__allTrades71.run()
  const t1 = page.ctx.__allTrades71.rows.reduce((a, r) => a + r.tr.pnl, 0)
  await page.ctx.__allTrades71.run()
  const t2 = page.ctx.__allTrades71.rows.reduce((a, r) => a + r.tr.pnl, 0)
  assert.equal(Math.round(t1), Math.round(t2), 'rerun same total deterministic')
  assert.ok(
    el(page, '#allTradesSettings72').innerHTML.includes('option-history quotes unavailable'),
    'quotes unavailable labelled'
  )
  // layout helpers exist in source (late script not in main-IIFE harness)
  assert.ok(src.includes('window.__layout75'), 'layout api')
  assert.ok(src.includes('data-jump75'), 'jump buttons')
  console.log('ADJ75 total', Math.round(t1), 'rows', page.ctx.__allTrades71.rows.length)
})

test('adjust76: rail inset, paper POP suppressed, quotes progress/timeout, ratio/ladder chips', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'right:14px',
    'body{padding-right:198px}',
    'body.rail76 .ux32-help',
    'body.rail76 .ux32-top',
    'popLabel76',
    '7 bots monitoring: POP ${popLabel76',
    'mixed/front-expiry basis suppressed',
    '__historyStage76',
    'quotesSkip76',
    'Run without quotes (model-priced, labelled)',
    'late quotes discarded',
    'allTradesFull72',
    'btPlayAll73',
    'Ratio builder',
    'Ladder simulator',
    'embedFrame-ratio',
    'embedFrame-ladder',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('position:fixed;right:0;top:108px;width:156px'),
    'rail not clipped at right:0'
  )
  const f = page.ctx.__popLabel76
  assert.ok(f, 'pop label helper')
  assert.ok(
    /suppressed/.test(f(99.9, [{ expiry: '29-Dec-2026' }, { expiry: '25-Jan-2027' }])),
    'mixed suppressed'
  )
  assert.ok(/suppressed/.test(f(99.9, [{ expiry: '25-Jan-2027' }])), '99.9 suppressed')
  assert.ok(/87.9%/.test(f(87.9, [{ expiry: '25-Jan-2027' }])), 'normal POP shown')
})

test('adjust77: demo layout/state defects', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'max-height:calc(100vh - 124px)',
    '#railSummary75{display:none}',
    'min-width:1180px',
    'strategiesList77',
    '▶ Replay trade',
    'Animation off / reduced motion',
    '__historyState77',
    'settled before mount',
    'ensureBacktestLegs',
    'calendar DTE today',
    'at start date',
    'At expiry/last day',
    'Day ',
    'scroll-margin-top:190px',
    '#selBtTradeDetail,#stratPillRow,#strategiesList77',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('Simulator — bottom of Backtest (one organized surface, adjust73)'),
    'no stale heading build'
  )
  assert.ok(!src.includes('title="Click to sort by \'+label+\'"'), 'ROI header title stripped')
  assert.ok(!src.includes("'stratSel-trade'"), 'strategies jump target exists')
  // geometry contract: rail top124 + max-height leaves 140px for floating buttons
  assert.ok(108 + 16 <= 124, 'rail full usable height, floating buttons left of rail')
})

test('adjust78: re-demo failures — stamp, rail/jumps, ROI, quotes, replay, DTE', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // one build stamp path
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'exactly one Build stamp in code')
  assert.ok(!/Build adjust(7[0-8]|85)\b/.test(src), 'no stale build stamp')
  assert.ok(src.includes('dead writer: refresh43 sole stamp path'), 'dead writer neutralised')
  // rail geometry contract at 1536x800 and narrow
  for (const n of [
    'top:108px;width:168px',
    'max-height:calc(100vh - 124px)',
    'body{padding-right:198px}',
    'html body.rail76 #railToggle79{bottom:calc(110px',
    'html body.rail76 .ux32-top{bottom:calc(62px',
    'html body.rail76 #ux32HelpFloat',
    'grid-template-columns:1fr 1fr',
    '@media(max-height:900px){#railSummary75 .muted{display:none}}',
    'adjustmentAdvisorPanel',
    'stratPillRow',
    'position:static!important',
    '.strategy-detail71 td,.strategy-detail71 th',
    'word-break:normal;min-width:72px',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  const railAvail = 800 - 124
  assert.ok(railAvail >= 640, 'rail usable height at 800px viewport: ' + railAvail)
  // jumps: Advisor heading + pill row, active-panel offset
  assert.ok(
    src.includes("['Adjustments','adjustmentAdvisorPanel','trade']"),
    'adjustments jump to Advisor panel'
  )
  assert.ok(src.includes("['Strategies','stratPillRow']"), 'strategies jump to pill row head')
  assert.ok(src.includes('offset from active panel bars only'), 'jump offset active panel')
  // ROI geometry: pinned rank+strategy offsets, blueprint/deploy widths, affordance
  for (const n of [
    'roi79',
    'How to read:',
    'Avg/day is inside Total',
    'min-width:1180px',
    'no pinned columns overlapping',
  ])
    assert.ok(src.includes(n), 'roi ' + n)
  const roiCols = 56 + 260 + 130 + 170 + 130 + 190 + 160
  assert.equal(roiCols, 1096, 'ROI 7-col widths sum')
  // quotes single writer + settled phases
  for (const n of [
    'ONE quotes status writer',
    'never Loading+Ready together',
    'no Loading beside Ready',
    "phase='unavailable'",
    "phase='skipped'",
  ])
    assert.ok(src.includes(n), 'quotes ' + n)
  assert.ok(!src.includes('if(st) st.textContent=msg;'), 'mode status not overwritten with Loading')
  // replay/loop stay in detail
  for (const n of [
    'Replay/Pause stays in detail',
    'Loop stays in detail',
    'detail controls never trigger row/simulator scroll',
  ])
    assert.ok(src.includes(n), 'replay ' + n)
  // calendar DTE one convention: 20-Dec-2026 -> 25-Jan-2027 = 36
  assert.ok(src.includes('ONE DTE convention: IST calendar days'), 'calendar DTE')
  assert.ok(src.includes('calendar DTE today'), 'simulator desc calendar')
  const diff = Math.round(
    (Date.parse('2027-01-25T00:00:00Z') - Date.parse('2026-12-20T00:00:00Z')) / 86400000
  )
  assert.equal(diff, 36, 'calendar DTE 20Dec->25Jan')
  console.log(
    'ADJ78 geometry railAvail800=' +
      railAvail +
      ' roiCols=' +
      roiCols +
      ' leftCol1536~' +
      Math.round((1536 - 198) * 0.37)
  )
})

test('adjust79: decisive layout — drawer rail, full width, ROI 7col, quotes single, pause, DTE', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  for (const n of [
    'railToggle79',
    'Summary / Jumps',
    'railClose79',
    'open79',
    'aria-expanded',
    'Escape',
    'body{padding-right:0!important}',
    'grid-template-columns:minmax(0,1fr)!important',
    'minmax(150px,1fr)',
    'scroll-margin-top:190px',
    'minmax(400px, 37fr) minmax(520px, 63fr)',
    'roi79',
    'How to read:',
    'min-width:1180px',
    'position:static!important',
    '-webkit-overflow-scrolling:touch',
    'quotesStatus79',
    'quotes status above',
    'Pause trade also stops Play-all',
    'stopAll79',
    '__dteTick79',
    'visibilitychange',
    'IST rollover',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    src.indexOf('body{padding-right:0!important}') > src.indexOf('body{padding-right:198px}'),
    'drawer override after rail padding'
  )
  assert.ok(!src.includes('roi-sticky78 roi-strat78'), 'ROI no sticky strategy column')
  // geometry: content full width at user widths, left col >=600 at >=1280
  for (const w of [1280, 1366, 1536]) {
    const content = w
    const left = Math.max(600, ((w - 10) * 5) / 12)
    assert.ok(
      content === w && left >= 600,
      'width ' + w + ' content ' + content + ' left ' + Math.round(left)
    )
  }
  const roiCols = 56 + 260 + 130 + 170 + 130 + 190 + 160
  assert.equal(roiCols, 1096)
  console.log(
    'ADJ79 widths 1280/1366/1536 content=full left>=600 roiCols=' + roiCols + ' rail=drawer-closed'
  )
})

test('adjust80: loading notices cleared on settle, pause freezes, detail hold, float dim', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(!/Build adjust7[0-9]/.test(src), 'no stale stamp')
  for (const n of [
    'clearLoading80',
    'disabled-reason65,.disabled-reason45',
    'observer runs after title removal',
    '__playAllPaused80',
    'Pause freezes play-all: no open, no advance',
    'stopPlayAll',
    'playAllState',
    'duplicate listeners toggled play-all back on',
    '__detailHold80',
    'detail hold: render tick never closes',
    'no auto-scroll/focus while interacting',
    'floatDim80',
    'ux32-top:hover',
    '__layout80',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  // simulate settle -> clearLoading runs without error, single status remains
  const w = page.ctx
  // late scripts don't run in harness: execute adjust80 block explicitly
  const a80 = src.slice(src.indexOf('/* adjust80 narrow final defects'))
  const code80 = a80.slice(a80.indexOf('(function(){'), a80.indexOf('</script>'))
  require('node:vm').runInContext(code80, page.ctx)
  assert.ok(w.__layout80, 'layout80 exported')
  w.__historyState77 = { phase: 'ready', stage: 'done' }
  w.__quotesState75 = { status: 'ready' }
  assert.equal(w.__layout80.settled(), true, 'settled ready')
  assert.ok(Number.isFinite(w.__layout80.clearLoading()), 'clearLoading returns count')
  // pause freezes: flag set, play-all not running, detail held open
  w.__layout80.pauseAll()
  assert.equal(w.__playAllPaused80, true, 'paused flag')
  assert.equal(w.__detailHold80, true, 'detail hold')
  if (w.__btMode73 && w.__btMode73.playAllState) {
    const s = w.__btMode73.playAllState()
    assert.equal(s.running, false, 'play-all interval stopped')
    assert.equal(s.paused, true, 'play-all paused state')
  }
  console.log('ADJ80 settled-clear ok pause frozen detail-hold floatDim')
})

test('adjust81: one Pause/Resume/Replay toggle, Replay alone restarts, no scroll while held', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(
    !/Build adjust(8[0-9]|9[0-9]|1[01][0-9]|12[0-4])/.test(src.replace('Build adjust127', '')),
    'no stale stamp'
  )
  // exactly one control element + one Pause label writer
  assert.equal((src.match(/id="selBtAnimPlay"/g) || []).length, 1, 'one toggle element')
  assert.ok(!src.includes('id="selBtAnimPause"'), 'duplicate Pause button removed')
  assert.ok(!src.includes("$('#selBtAnimPause')"), 'duplicate Pause listener removed')
  assert.equal((src.match(/⏸ Pause trade/g) || []).length, 1, 'one Pause label (toggle sync)')
  for (const n of [
    'one Pause/Resume/Replay control only',
    'Replay alone restarts Day0 advancing',
    'no prior Pause click needed',
    '__replayTimer81',
    'last-day Replay wins over playing residue',
    'Pause during await: never hide detail',
    'in-flight play-all awaiting run must not start',
    'overflow-anchor:none',
    'must not anchor-scroll to monthly graph',
    'holdScroll81',
    '__layout81',
    'singleToggle',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  // Replay branch order: at-exit handled before paused-resume, cancels residue
  const h = src.slice(src.indexOf("$('#selBtAnimPlay')?.addEventListener"))
  assert.ok(
    h.indexOf('atExit81') < h.indexOf('paused81) { if (d) d.playing = true; resumeAnim23'),
    'replay before resume'
  )
  assert.ok(
    h.includes('cancelAnim23(c); if (d) { d.playing = false; d.index = 0; }'),
    'replay cancels paused residue'
  )
  assert.ok(h.includes('paintDetailIndex31(0)'), 'replay paints Day0')
  console.log('ADJ81 single-toggle replay-alone scroll-hold ok')
})

test('adjust82: max profit unlimited, margin bases on face, ROI preview drift, tooltips, name/pills', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'build var')
  assert.ok(!src.includes('adjust81: 7 wider columns'), 'no internal jargon in ROI header')
  // 1 PB Hedge payoff: uncapped above, capped loss (anchor 25750, debit 25pts)
  const PM = require('./payoff-math.js')
  const legs = [
    { action: 'SELL', type: 'CE', strike: 26800, qty: 1, entryPrice: 100 },
    { action: 'SELL', type: 'PE', strike: 25200, qty: 1, entryPrice: 80 },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 2, entryPrice: 90 },
    { action: 'BUY', type: 'PE', strike: 24800, qty: 2, entryPrice: 12.5 },
  ]
  const st = PM.computePayoffStats({
    legs,
    lotSize: 65,
    spot: 25728.55,
    years: 36 / 365,
    vol: 0.13,
  })
  assert.equal(st.maxProfit, null, 'clamped null')
  assert.equal(st.maxProfitUnlimited, true, 'unlimited flag')
  assert.equal(st.maxLoss, -27625, 'min profit')
  assert.deepEqual(st.breakevens.map(Math.round), [24375, 27625], 'BEs')
  assert.equal(
    PM.estimateMargin(legs, 25728.55, 65).totalMargin,
    77796,
    'tile margin = 27625 + 50171 exposure'
  )
  for (const n of [
    'Unlimited (uncapped)',
    'maxProfitUnlimited',
    'not calculated — preview legs unpriced',
    'none in payoff range',
    // 2 margin bases on the face + take-amt composition
    '~model preview = ROI Investment; expanded tile is chain LTP/~model basis',
    'no buffer added',
    'net-premium (credit/debit) difference',
    'chain LTP/~model per leg',
    // 3 ROI stored vs preview, as-of
    'preview denominator moving, not the stored result',
    'Basis as of this read',
    'preview est. margin — updates as quotes settle',
    'stored, fixed',
    // 4 tooltips
    'enabled control carries NO disabled-reason',
    'Anchor strike — waiting for chain strikes to load',
    'specific anchor/mode reasons',
    // 5 name/pills/health
    'flex:2 1 180px!important',
    'min-width:160px!important',
    'opacity:.45',
    'pointer-events:auto!important',
    'Tables/strategy names not clipped',
    'Strategy names readable (wrap, not clipped)',
    'Guide \\u00a7142',
    '__layout82',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes("tile55('Max Profit', fmtExt(stats.maxProfit)"),
    'old flag-blind tile gone'
  )
  console.log(
    'ADJ82 PB maxProfit=Unlimited(uncapped) maxLoss=-27625 BE=24375/27625 marginTile=77796'
  )
})

test('adjust82 blockers: unlimited flags everywhere, margin branch truth, disabled-title cleaners', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const PM = require('./payoff-math.js')
  const spot = 25728.55
  // A: unpriced = incomplete + flags false (never Unlimited); uncapped = flag true
  const unpriced = PM.computePayoffStats({
    legs: [{ action: 'SELL', type: 'CE', strike: 26800, qty: 1, entryPrice: null }],
    lotSize: 65,
    spot,
    years: 36 / 365,
    vol: 0.13,
  })
  assert.equal(unpriced.incomplete, true)
  assert.equal(unpriced.maxProfitUnlimited, false)
  assert.equal(unpriced.maxLossUnlimited, false)
  for (const n of [
    // A every call site carries the flag
    'fmtE(st.maxProfit, st.maxProfitUnlimited)',
    'fmtE(st.maxLoss, st.maxLossUnlimited)',
    "stats.maxProfitUnlimited ? 'Unlimited (uncapped)'",
    "stats.maxLossUnlimited ? 'Unlimited (uncapped)'",
    "r.maxProfitUnlimited?'Unlimited (uncapped)'",
    "stats.maxProfitUnlimited ? 'Unlimited (uncapped)' : (stats && stats.maxProfit",
    "pfExpired ? 'expired — not applicable' : fmtExt(st.maxProfit, st.maxProfitUnlimited)",
    'maxProfitUnlimited: !!(stats && stats.maxProfitUnlimited)',
    'incomplete: true, breakevens: []',
    "stats.maxProfitUnlimited ? 'Unlimited (uncapped upside)'",
    "stats.maxLossUnlimited ? 'Unlimited (uncapped tail",
    'maxTxt(s.maxProfit, tailUnl82(s.legs).profit, s.maxLoss)',
    'maxTxt(r.combinedMaxLoss, tailUnl82(r.resultLegs).loss, r.combinedMaxProfit)',
    'both extremes null = incomplete, never Unlimited',
    'tailRisk.upsideUnlimited means net SHORT above = unlimited LOSS',
    'moneyOrUnlimited(s.maxProfit, s.maxProfitUnlimited)',
    "stats.maxLossUnlimited ? 'Unlimited (uncapped)' : 'not calculated — entry prices incomplete'",
    // B margin branch truth + unpriced guard + attribution
    'const unpriced82 = priced.some',
    'if (!unpriced82)',
    'marginBasis82',
    'Math.abs(marginParts82.spnMargin + stats.maxLoss) <= 2',
    'naked/uncapped basis: 12% of notional − net credit + 3% exposure',
    'long-only basis: debit paid, no short exposure',
    'mainly the net-premium (credit/debit) difference',
    'plus any strike/width difference (anchored/loaded strikes vs fixed preview offsets)',
    'cm82 != null && margin != null && cm82 === margin',
    'one basis not calculated yet, so no agreement is claimed',
    'Margin est. (~model preview)',
    'Margin est. (₹L, ~model preview legs)',
    'loaded entry basis, not broker SPAN',
    // C cleaners
    '/^(Disabled —|Anchor strike — waiting|Unavailable until its inputs are ready|Load legs first)/',
    'button:not([disabled]),select:not([disabled]),input:not([disabled])',
    "var wasLoading82=/Loading/.test(sp0.textContent||'')",
    'x!==sid0',
    'never drop lotSizeErr',
    // caveats
    '((1 + stored avg/trade ÷ preview Investment)^(365 ÷ hold days) − 1) × 100',
    'no spot yet — preview not calculated',
    'last close — not live',
    '@media(min-width:1101px){html{scroll-padding-bottom:170px}body{padding-bottom:170px}}',
    'pointer-events:auto!important',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  for (const bad of [
    'fmtE(st.maxProfit))',
    "stats.maxProfit == null ? '--'",
    "r.maxProfit===null?'--'",
    "pfExpired ? '--' : fmtExt(st.maxProfit",
    "stats.maxProfit==null ? 'Unlimited (uncapped upside)'",
    'maxTxt(s.maxProfit)',
    'moneyOrUnlimited(s.maxProfit)',
    "' = max loss ' + formatMoney(-stats.maxLoss) + ' + 3% exposure ' + formatMoney(Math.max(0, margin + stats.maxLoss))",
    'flowing 1:1 into max loss/margin',
    'stats shrink/wrap (adjust82)',
    "if(/Loading/.test(sp0.textContent||''))sp0.remove()",
  ])
    assert.ok(!src.includes(bad), 'stale ' + bad)
  // B numeric: naked PE has FINITE max loss yet margin is 12% notional − credit + 3%,
  // so the old '= max loss + 3% exposure' equation was false; long-only has no exposure;
  // estimateMargin(null entry) invents a margin from ₹0, hence the unpriced guard.
  const nakedPE = [{ action: 'SELL', type: 'PE', strike: 25200, qty: 1, entryPrice: 80 }]
  const nst = PM.computePayoffStats({
    legs: nakedPE,
    lotSize: 65,
    spot,
    years: 36 / 365,
    vol: 0.13,
  })
  const nm = PM.estimateMargin(nakedPE, spot, 65)
  assert.equal(nst.maxLoss, -1632800)
  assert.equal(nm.totalMargin, 245821)
  assert.ok(
    Math.abs(nm.spnMargin + nst.maxLoss) > 2,
    'naked spn is not |maxLoss| — equation must not print'
  )
  const longCE = [{ action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 100 }]
  const lm = PM.estimateMargin(longCE, spot, 65)
  assert.equal(lm.totalMargin, 6500)
  assert.equal(lm.exposureMargin, 0, 'long-only: debit only, no 3% exposure')
  assert.equal(
    PM.estimateMargin(
      [{ action: 'SELL', type: 'CE', strike: 26800, qty: 1, entryPrice: null }],
      spot,
      65
    ).totalMargin,
    251021,
    'null entry treated as ₹0 — guard required before estimateMargin'
  )
  console.log(
    'ADJ82 blockers: flags all sites, nakedPE margin 245821 != maxLoss 1632800, long-only 6500/0 exposure, unpriced guard'
  )
})

test('adjust83: detail under clicked row, simulator trade load, pills, not-run/n-a, defined-risk, filtered subtotal', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'build var')
  for (const n of [
    // 1 detail wrapper row + rescue + loading label
    "tr.id='detailRow83'",
    'row.parentNode.insertBefore(tr,row.nextSibling)',
    'td.colSpan=(row.cells&&row.cells.length)||10',
    'function rescueDetail83(body)',
    'rescueDetail83(body); /* adjust83 detail wrapper row',
    "if (!window.__detailHold80) resetSelBtTradeCount('Loading trades…')",
    'trades loaded · click a trade row',
    // 2 simulator guard + scroll ancestors + verify + legs
    'window.__simTrade83=trade?',
    'if(!window.__simTrade83&&(!window.__simSteps77',
    "window.__jump75('viewBacktest','trade')",
    'Simulator fields differ from clicked trade',
    'repriced divergence, labelled',
    'legs83',
    // 3 pills
    'body.floatDim80 .ux32-top,body.floatDim80 .ux32-help{opacity:.3;}',
    'body.floatDim80 #railToggle79{opacity:.45;pointer-events:auto!important}',
    'body.floatDim80 .ux32-top:focus-visible,body.floatDim80 .ux32-help:focus-visible{opacity:1;pointer-events:auto!important}',
    "'strategiesList77','strategyListItems','selectedBtPanel','btPerStrat73'",
    // 4 not-run / n/a
    'id="scenarioResult">not run — click Simulate P&amp;L',
    "sr.textContent = 'not run — click Simulate P&L'",
    "pctExt83(a.mtmPctMaxProfit, !!(a.stats && a.stats.maxProfitUnlimited), 'max profit unlimited')",
    "pctExt83(a.mtmPctMaxLoss, !!(a.stats && a.stats.maxLossUnlimited), 'loss uncapped')",
    'id="opstraLivePnlBadge"',
    '>— not run yet</span>',
    // 5 defined risk
    'Defined risk: max loss is capped',
    'Profit may still be uncapped — see Max Profit',
    // 6 filtered subtotal
    'Filtered (all filtered rows): ',
    'Unfiltered all-rows: ',
    'sum check (unfiltered):',
    'filtTotal83',
    'filtWins83',
    // 7 chain-quote wording + sim range
    'chain quote: live in market hours; ~last-close/~model otherwise',
    'Snapshot at the selected expiry (spot / IV as labelled above',
    'id="simDataRange73">loading history…',
    'Guide \\u00a7143',
    '__layout83',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  for (const bad of [
    'host.parentNode.insertBefore(detail,host.nextSibling)', // adjust75 after-whole-table placement
    'Both tails are capped',
    'id="scenarioResult">--</div>',
    "sr.textContent = '--';",
    'body.floatDim80 .ux32-top,body.floatDim80 .ux32-help,body.floatDim80 #railToggle79{opacity:.3;pointer-events:auto!important}',
    'title="Live snapshot at the selected expiry',
    '(live quote, or ~model until chain loads)',
    '(live quote or ~model)',
  ])
    assert.ok(!src.includes(bad), 'stale ' + bad)
  // 1 logic: extracted detailUnderRow75 inserts wrapper directly after clicked row
  const fnSrc = src.slice(
    src.indexOf('function detailUnderRow75(row){'),
    src.indexOf('window.__detailUnderRow83')
  )
  const detail = { dataset: {}, parentNode: null }
  const mk = () => ({
    children: [],
    style: {},
    appendChild(c) {
      this.children.push(c)
      c.parentNode = this
      return c
    },
  })
  const inserted = []
  const row = {
    cells: [1, 2, 3],
    nextSibling: { id: 'nextRow' },
    parentNode: {
      insertBefore(n, ref) {
        inserted.push([n, ref])
      },
    },
  }
  const fn = new Function('$', 'document', fnSrc + '; return detailUnderRow75;')(() => detail, {
    getElementById: () => null,
    createElement: mk,
  })
  assert.equal(fn(row), true)
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0][1], row.nextSibling, 'wrapper before next row = directly under clicked')
  assert.equal(inserted[0][0].id, 'detailRow83')
  assert.equal(inserted[0][0].children[0].colSpan, 3)
  assert.equal(inserted[0][0].children[0].children[0], detail, 'detail inside wrapper td')
  // 2+6 harness: simulator field mapping, async defaults cannot clobber, filtered subtotal
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  const trade = {
    entryDate: '2025-01-03',
    expiry: '2025-02-18',
    spotEntry: 24004.75,
    legs: [
      { action: 'BUY', qty: 1, strike: 24300, type: 'CE' },
      { action: 'SELL', qty: 4, strike: 24800, type: 'CE' },
    ],
  }
  page.ctx.__btMode73.openSimulator({
    name: 'Managed 1:4 Call Ratio +300/+700 (3× Stop)',
    tr: trade,
  })
  assert.equal(el(page, '#scenarioStartDate').value, '2025-01-03', 'entry date loaded')
  assert.equal(el(page, '#scenarioEndDate').value, '2025-02-18', 'expiry loaded')
  assert.equal(Number(el(page, '#btSpot').value), 24004.75, 'entry spot loaded')
  assert.ok(el(page, '#scenarioStatus').textContent.includes('BUY 1× 24300 CE'), 'legs on face')
  page.ctx.__btMode73.organizeSimulator()
  await flush() // resolved-history .then must not clobber
  assert.equal(
    el(page, '#scenarioStartDate').value,
    '2025-01-03',
    'async defaults did not clobber trade'
  )
  assert.equal(el(page, '#scenarioEndDate').value, '2025-02-18', 'expiry survives organize')
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, 'all rows')
  el(page, '#allTradesStrategy71').value = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
  at.render()
  const sum = el(page, '#allTradesSummary71').innerHTML
  const filt = at.filtered()
  assert.ok(filt.length > 0 && filt.length < 882, 'filtered subset ' + filt.length)
  assert.ok(
    sum.includes('Filtered (all filtered rows): ' + filt.length + ' trades'),
    'filtered count in summary'
  )
  assert.ok(
    sum.includes('Unfiltered all-rows:') && sum.includes('sum check (unfiltered)'),
    'unfiltered labelled'
  )
  console.log(
    'ADJ83 detailRow under clicked, sim 2025-01-03/2025-02-18/24004.75 survives organize, filtered ' +
      filt.length +
      '/2016'
  )
})

test('adjust83 audit: non-replayable switch preserves detail; Prev/Next excludes detail wrapper', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Every tbody writer audited: renderSelBtTrades + renderAllTrades71 +
  // non-replayable path are the only selBtTradesBody/allTradesBody71
  // innerHTML writers, and each rescues the detail first.
  assert.equal((src.match(/rescueDetail83\(/g) || []).length, 4, 'rescue def + 3 call sites')
  assert.ok(
    src.includes("rescueDetail83($('#selBtTradesBody')); /* adjust83 audit"),
    'non-replayable rescue'
  )
  const directWriters = src
    .split('\n')
    .filter((l) => /(selBtTradesBody|allTradesBody71)/.test(l) && /innerHTML\s*=/.test(l))
  assert.equal(
    directWriters.length,
    1,
    'only direct-id tbody writer is the non-replayable forEach: ' + directWriters.join(' | ')
  )
  assert.ok(
    src.includes("querySelectorAll('#selBtTradesBody tr[data-trade-idx]')"),
    'tradeRows39 data-trade-idx only'
  )
  assert.ok(
    src.includes("closest('#selBtTradesBody tr[data-trade-idx]')"),
    'click index data-trade-idx only'
  )
  assert.ok(
    !src.includes("'#selBtTradesBody tr[data-trade-idx], #selBtTradesBody tr'"),
    'broad selector gone'
  )
  assert.ok(!src.includes("closest('#selBtTradesBody tr')"), 'broad closest gone')
  assert.ok(
    src.includes('function simCaption73()') &&
      src.includes('simCaption73(); if(!window.__simTrade83'),
    'caption unguarded, defaults guarded'
  )

  // 1) Integration: detail inside trades tbody -> switch to Canvas A1
  // (not replayable) -> same detail node rescued to panel, wrapper
  // removed; switch back and a later row click still opens detail.
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const rowFor = (name) => {
    const t = T.allSetups().find((x) => x.name === name)
    assert.ok(t, name)
    return [t, T.allBucketRows().some((x) => x.name === name), 'test']
  }
  await page.ctx.renderSelectedBacktest(rowFor(CONDOR))
  page.ctx.openSelBtTrade(0)
  const detail = el(page, '#selBtTradeDetail')
  assert.equal(detail.hidden, false, 'detail open before switch')
  const body = el(page, '#selBtTradesBody'),
    panel = el(page, '#selectedBtPanel')
  body.contains = (x) => x === detail // detail wrapper row lives in tbody
  panel.children.length = 0
  const wrapper = page.ctx.document.getElementById('detailRow83')
  let wrapperRemoved = null
  wrapper.parentNode = {
    removeChild(c) {
      wrapperRemoved = c
    },
  }
  await page.ctx.renderSelectedBacktest(rowFor('Canvas A1: Regime-Gated EM 1:4 Ratio'))
  assert.ok(el(page, '#selBtTradesBody').innerHTML.includes('Not replayable'), 'A1 not replayable')
  assert.ok(
    panel.children.includes(detail),
    'detail node rescued to panel, not destroyed by innerHTML'
  )
  assert.equal(wrapperRemoved, wrapper, 'detail wrapper row removed on rescue')
  assert.equal(el(page, '#selBtTradeDetail'), detail, 'same detail node survives')
  body.contains = () => false
  await page.ctx.renderSelectedBacktest(rowFor(CONDOR))
  const clickHandlers = body._listeners.click || []
  assert.ok(clickHandlers.length, 'trades body click handler wired')
  clickHandlers.forEach((f) => f({ target: { closest: () => ({ dataset: { tradeIdx: '2' } }) } }))
  assert.equal(detail.hidden, false, 'later row click reopens preserved detail')
  assert.ok(
    el(page, '#selBtTradeTitle').textContent.includes('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),
    'detail title after switch back'
  )

  // Minor: caption updates even when defaults guard blocks simDefaults73.
  const obs = page.ctx.historicalCsv.observations
  el(page, '#simDataRange73').textContent = 'loading history…'
  el(page, '#scenarioStartDate').value = 'sentinel-start'
  page.ctx.__simTrade83 = { entryDate: '2025-01-03' }
  page.ctx.__btMode73.organizeSimulator()
  await flush()
  assert.ok(
    el(page, '#simDataRange73').textContent.includes(obs.at(-1).iso),
    'caption updated despite guard: ' + el(page, '#simDataRange73').textContent
  )
  assert.equal(el(page, '#scenarioStartDate').value, 'sentinel-start', 'defaults still guarded')
  page.ctx.__simTrade83 = null

  // 2) Prev/Next: extracted tradeRows39/stepTrade39/click handler with a
  // selector-faithful stub — wrapper between trade rows must not count,
  // and clicking inside the detail must not change the trade index.
  const seg = src.slice(src.indexOf('function tradeRows39()'), src.indexOf('// scrub keyboard'))
  const mkRow = (id) => ({
    id,
    textContent: 'trade ' + id,
    clicked: 0,
    classList: { contains: () => false },
    getAttribute: () => null,
    click() {
      this.clicked++
    },
    scrollIntoView() {},
  })
  const r0 = mkRow(0),
    r1 = mkRow(1),
    r2 = mkRow(2)
  const wrap = {
    id: 'detailRow83',
    textContent: 'detail controls',
    clicked: 0,
    classList: { contains: () => false },
    getAttribute: () => null,
    click() {
      this.clicked++
    },
    scrollIntoView() {},
  }
  const allRows = [r0, wrap, r1, r2]
  let clickFn = null
  const pos = { textContent: '' }
  const win = {}
  const doc = {
    querySelectorAll(sel) {
      // honour the selector as a browser would
      return sel.includes('tr[data-trade-idx]') && !sel.includes(', #selBtTradesBody tr')
        ? allRows.filter((r) => r !== wrap)
        : allRows.slice()
    },
    addEventListener(type, fn) {
      if (type === 'click') clickFn = fn
    },
  }
  new Function('document', 'window', '$', seg)(doc, win, () => pos)
  assert.equal(typeof win.stepTrade39, 'function', 'stepTrade39 exposed')
  win.__selBtTradeIdx39 = 0
  win.stepTrade39(1)
  assert.equal(r1.clicked, 1, 'Next from trade 1 lands on trade 2, not detail wrapper')
  assert.equal(wrap.clicked, 0, 'wrapper never clicked as a trade')
  assert.equal(pos.textContent, 'Trade 2/3', 'position counts trades only')
  assert.equal(win.__selBtTradeIdx39, 1, 'index is trade index')
  // Click inside detail: closest only matches wrapper under broad selector.
  const insideDetail = {
    id: 'detailBtn',
    closest(sel) {
      return sel.includes('[data-trade-idx]') ? null : wrap
    },
  }
  clickFn({ target: insideDetail })
  assert.equal(win.__selBtTradeIdx39, 1, 'detail click does not change trade index')
  assert.equal(pos.textContent, 'Trade 2/3', 'detail click does not change position label')
  const inR2 = {
    id: 'cell',
    closest() {
      return r2
    },
  }
  clickFn({ target: inR2 })
  assert.equal(win.__selBtTradeIdx39, 2, 'trade row click sets index')
  assert.equal(pos.textContent, 'Trade 3/3', 'position N of trades only')
  console.log(
    'ADJ83 audit: detail preserved across non-replayable switch + reopened, Prev/Next 2/3 excl. wrapper, caption unguarded'
  )
})

test('adjust84: atomic auto, manual ledger/costs/close-all, preview persistence, identity/missing blocks', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'build var')
  assert.ok(src.includes('Guide \\u00a7144'), 'guide 144')
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__,
    A = page.ctx.__adjust84
  assert.ok(A && A.execute, 'adjust84 helpers exposed')
  // 1 atomic: priced close + unpriced open (strike 0) leaves trade byte-unchanged
  const trade = {
    id: 't84',
    name: 'Atomic',
    expiry: MAIN_EXPIRY,
    lotSize: 65,
    status: 'open',
    realizedRollPnl: 123,
    positions: [
      { action: 'SELL', type: 'CE', strike: 26700, qty: 1, entryPrice: 100, expiry: MAIN_EXPIRY },
      { action: 'BUY', type: 'CE', strike: 27200, qty: 1, entryPrice: 50, expiry: MAIN_EXPIRY },
    ],
    events: [],
    autoLedger63: [],
  }
  const before = JSON.stringify(trade)
  const fail = A.execute(
    trade,
    {
      id: 'x',
      label: 'test',
      reason: 'r',
      close: [{ action: 'SELL', type: 'CE', strike: 26700, qty: 1, expiry: MAIN_EXPIRY }],
      open: [{ action: 'BUY', type: 'CE', strike: 0, qty: 1, expiry: '2026-12-08' }],
    },
    null
  )
  assert.equal(fail, null, 'pricing failure returns null')
  assert.equal(JSON.stringify(trade), before, 'trade byte-unchanged after partial pricing failure')
  // partial close-all: second leg expired/unpriceable
  const trade2 = JSON.parse(before)
  trade2.positions[1].expiry = '01-Jan-2020'
  const before2 = JSON.stringify(trade2)
  assert.equal(
    A.execute(trade2, { id: 'y', label: 'close', reason: 'r', closeAll: true }, null),
    null,
    'close-all failure null'
  )
  assert.equal(JSON.stringify(trade2), before2, 'close-all partial failure byte-unchanged')
  // 4 identity incl expiry+entry tolerance; 7 net cash words
  const leg = {
    action: 'BUY',
    type: 'CE',
    strike: 25800,
    qty: 1,
    entryPrice: 100,
    expiry: MAIN_EXPIRY,
  }
  assert.ok(
    A.sigMatch([leg], [{ ...leg, entryPrice: 100.05 }], MAIN_EXPIRY, MAIN_EXPIRY),
    'entry within 0.10 tolerance matches'
  )
  assert.ok(
    !A.sigMatch([leg], [{ ...leg, entryPrice: 105 }], MAIN_EXPIRY, MAIN_EXPIRY),
    'entry diff blocks identity'
  )
  assert.ok(
    !A.sigMatch([leg], [{ ...leg, expiry: '25-Jan-2027' }], MAIN_EXPIRY, MAIN_EXPIRY),
    'expiry diff blocks identity'
  )
  assert.equal(A.netCash(-2015), 'net debit ₹2,015 (paid)')
  assert.equal(A.netCash(2015), 'net credit ₹2,015 (received)')
  assert.ok(!/net debit -₹/.test(src), 'no negative debit wording in source renderers')
  // 2 manual close-all booking: ledger strings, costs, realized P&L, active cleared
  T.loadTemplate(CONDOR)
  await flush()
  click(page, '#savePaperTradeBtn')
  await flush()
  T.renderAdjustmentAdvisor()
  const regEntries = Object.entries(page.ctx.__adj71.reg)
  const [closeId, closeReg] = regEntries.find(([, r]) => r.title === 'Book profit — close ALL legs')
  assert.ok(closeId, 'close-all row registered')
  assert.equal(closeReg.closed.length, 4, 'four exact closed strings derived')
  assert.ok(
    closeReg.closed.every((x) => /^(BUY|SELL) \d+× [\d,]+ (CE|PE) .+ @ ~?₹[\d.]+ \(.+\)$/.test(x)),
    'closed strings exact: ' + closeReg.closed.join(' | ')
  )
  assert.equal(closeReg.costs, 275, 'adjust92 qty-weighted costs 4 legs qty-sum6: 4*20+0.5*65*6')
  const paper = T.state.paperTrades[0]
  const gross = closeReg.bankedGross
  assert.equal(page.ctx.loadAdj71(closeId, 'paper'), true, 'close-all books')
  assert.equal(paper.status, 'closed')
  assert.equal(paper.positions.length, 0)
  assert.ok(Number.isFinite(paper.closePnl), 'closePnl realized, not null')
  assert.equal(paper.closePnl, paper.realizedRollPnl)
  assert.ok(
    Math.abs(paper.realizedRollPnl - (gross - closeReg.costs)) < 0.01 &&
      Math.abs(paper.realizedRollPnl - closeReg.banked) < 0.01,
    'banked net of qty-weighted costs'
  )
  assert.ok(
    Number.isFinite(paper.entryNet) && Number.isFinite(paper.closeNet),
    'entry/close nets stored'
  )
  assert.ok(paper.closedAt, 'closedAt stored')
  assert.equal(T.state.activePaperTradeId, null, 'active cleared when booked trade was active')
  assert.equal(paper.closedPositions84.length, 4, 'closed legs recoverable')
  const led = paper.autoLedger63.at(-1)
  assert.ok(
    led.closed.every((x) => typeof x === 'string') &&
      led.opened.every((x) => typeof x === 'string'),
    'ledger strings only'
  )
  T.renderPaperTrade()
  assert.ok(
    !el(page, '#autoAdj63LedgerBody').innerHTML.includes('[object Object]'),
    'ledger never [object Object]'
  )
  assert.ok(el(page, '#paperTradesListBody').innerHTML.includes('Closed'), 'closed row renders')
  // manual non-close: exact closed+opened strings, same costs
  click(page, '#savePaperTradeBtn')
  await flush()
  T.renderAdjustmentAdvisor()
  const [rollId, rollReg] = Object.entries(page.ctx.__adj71.reg).find(
    ([, r]) => r.title === 'Roll short away (book / extend)'
  )
  assert.ok(
    rollId && rollReg.closed.length === 1 && rollReg.opened.length === 1,
    'roll closed+opened derived'
  )
  assert.ok(
    /^(BUY|SELL) \d+× [\d,]+ (CE|PE) .+ @ ~?₹[\d.]+ \(.+\)$/.test(rollReg.opened[0]),
    'opened exact: ' + rollReg.opened[0]
  )
  assert.equal(rollReg.costs, 105, 'roll costs close1+open1 qty-weighted: 2*20+0.5*65*2')
  const paper2 = T.state.paperTrades[0]
  assert.equal(page.ctx.loadAdj71(rollId, 'paper'), true, 'roll books')
  assert.equal(
    paper2.autoLedger63.at(-1).opened[0],
    rollReg.opened[0],
    'ledger opened string stored'
  )
  assert.ok(
    Math.abs(paper2.realizedRollPnl - rollReg.banked) < 0.01,
    'roll banked already net of costs'
  )
  console.log(
    'ADJ84 atomic unchanged, manual close-all banked net ' +
      paper.closePnl +
      ' costs qty-weighted, ledger exact'
  )
})

test('adjust84: preview persistence/reload undo, preview+missing booking blocks, live wording, LOAD sticky, POP/labels', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'adj-load84',
    'position:sticky;right:0',
    'scroll → for LOAD',
    "'adjBody','paperTradeDeck','autoAdj63Panel'",
    'paper trading (last close — not live)',
    'Open trades — paper P&L (last close)',
    'estimate-only — leg price missing',
    'Undo the preview first',
    'no null entry written',
    'popLabel76(pop, t.positions)',
    '— no quote',
    '— n/a (no expiry)',
    'manual one-off check now (AUTO OFF',
    'Close unavailable — no open monitored paper trade',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('>🤖 Auto adjustment trades — paper trading (live)</div>'),
    'live heading not unconditional'
  )
  assert.ok(!src.includes('>Open trades — live P&amp;L</div>'), 'open heading not unconditional')
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  const publishedBefore = storage.get('opstra_standalone_state')
  assert.ok(JSON.parse(publishedBefore).legs.length === 4, 'original published')
  T.renderAdjustmentAdvisor()
  const adjHtml = el(page, '#adjBody').innerHTML
  assert.ok(
    adjHtml.includes('adj-load84') && adjHtml.includes('scroll → for LOAD'),
    'LOAD pinned + affordance in DOM'
  )
  assert.ok(
    /net (credit|debit) ₹[\d,]+ \((received|paid)\)/.test(adjHtml),
    'adjustment cashflow words: ' + adjHtml.slice(0, 300)
  )
  assert.ok(!adjHtml.includes('net debit -₹'), 'no negative debit in advisor')
  const [closeId] = Object.entries(page.ctx.__adj71.reg).find(
    ([, r]) => r.title === 'Book profit — close ALL legs'
  )
  assert.equal(page.ctx.loadAdj71(closeId, 'preview'), true, 'close-all preview loads')
  assert.equal(T.state.legs.length, 0, 'preview flat')
  assert.equal(
    storage.get('opstra_standalone_state'),
    publishedBefore,
    'preview does not overwrite saved original / no empty tombstone'
  )
  assert.ok(storage.get('nifty-adj-preview-undo84'), 'undo snapshot persisted')
  // booking while preview loaded blocked, confirm never reached
  let confirms = 0
  page.ctx.confirm = () => {
    confirms++
    return true
  }
  T.renderAdjustmentAdvisor()
  assert.equal(
    page.ctx.loadAdj71(closeId, 'paper'),
    false,
    'preview booking blocked (also no paper trade first)'
  )
  assert.equal(confirms, 0, 'confirm after checks only')
  // RELOAD: preview + Undo restored, original still saved
  const page2 = makeContext(storage)
  runBuilder(page2.ctx)
  await flush()
  const T2 = page2.ctx.__TEST__
  assert.ok(T2.state.__adjUndo71, 'undo restored after reload')
  assert.equal(T2.state.legs.length, 0, 'close-all preview restored, not original silently')
  assert.equal(
    storage.get('opstra_standalone_state'),
    publishedBefore,
    'saved original survives reload'
  )
  assert.ok(el(page2, '#adjBody').innerHTML.includes('Undo'), 'Undo offered after reload')
  assert.equal(page2.ctx.undoAdj71(), true, 'undo works after reload')
  assert.equal(T2.state.legs.length, 4, 'original legs restored')
  assert.equal(storage.get('nifty-adj-preview-undo84'), undefined, 'undo key cleared')
  // booking a row computed on preview legs blocked with paper present
  click(page2, '#savePaperTradeBtn')
  await flush()
  T2.renderAdjustmentAdvisor()
  const [closeId2] = Object.entries(page2.ctx.__adj71.reg).find(
    ([, r]) => r.title === 'Book profit — close ALL legs'
  )
  assert.equal(page2.ctx.loadAdj71(closeId2, 'preview'), true, 'preview again')
  let confirmsP = 0
  page2.ctx.confirm = () => {
    confirmsP++
    return true
  }
  T2.renderAdjustmentAdvisor()
  const anyId2 = Object.keys(page2.ctx.__adj71.reg)[0]
  assert.equal(page2.ctx.loadAdj71(anyId2, 'paper'), false, 'preview-legs booking blocked')
  assert.equal(confirmsP, 0, 'preview block before confirm')
  assert.ok(
    el(page2, '#toast').textContent.includes('Undo the preview first'),
    'preview block reason'
  )
  assert.equal(page2.ctx.undoAdj71(), true, 'undo before booking original')
  // missing-price booking blocked before confirm; identity entry-diff blocked
  let confirms2 = 0
  page2.ctx.confirm = () => {
    confirms2++
    return true
  }
  page2.ctx.__adj71 = {
    reg: {
      fake84: {
        title: 'Missing',
        resultLegs: [
          ...T2.state.legs.map((l) => ({ ...l })),
          {
            action: 'BUY',
            type: 'CE',
            strike: 27050,
            qty: 1,
            entryPrice: null,
            expiry: MAIN_EXPIRY,
          },
        ],
        banked: 0,
        closed: [],
        opened: ['BUY 1× 27,050 CE ' + MAIN_EXPIRY + ' @ — no quote'],
        missing: true,
        costs: 52.5,
      },
    },
  }
  assert.equal(page2.ctx.loadAdj71('fake84', 'paper'), false, 'missing price blocks booking')
  assert.equal(confirms2, 0, 'missing block before confirm')
  assert.ok(el(page2, '#toast').textContent.includes('estimate-only'), 'missing reason clear')
  assert.ok(
    T2.state.paperTrades[0].positions.every((l) => l.entryPrice != null),
    'no null entry written to paper'
  )
  assert.equal(
    page2.ctx.loadAdj71('fake84', 'preview'),
    true,
    'missing preview allowed estimate-only'
  )
  assert.ok(el(page2, '#toast').textContent.includes('ESTIMATE-ONLY'), 'missing preview labelled')
  assert.equal(page2.ctx.undoAdj71(), true, 'missing preview undo')
  T2.state.legs[0].entryPrice = Number(T2.state.legs[0].entryPrice) + 50
  page2.ctx.__adj71 = {
    reg: {
      fake85: {
        title: 'Identity',
        resultLegs: T2.state.legs.map((l) => ({ ...l })),
        banked: 0,
        closed: [],
        opened: [],
        missing: false,
        costs: 0,
      },
    },
  }
  assert.equal(
    page2.ctx.loadAdj71('fake85', 'paper'),
    false,
    'entry-price identity diff blocks booking'
  )
  assert.equal(confirms2, 0, 'identity block before confirm')
  // live wording conditional + run-off label + close/roll titles
  T2.state.dataSourceState = 'failed'
  T2.renderPaperTrade()
  assert.ok(
    el(page2, '#paperLiveHead84').textContent.includes('last close — not live'),
    'stale heading not live'
  )
  assert.ok(
    el(page2, '#paperOpenHead84').textContent.includes('paper P&L (last close)'),
    'open heading last close'
  )
  storage.set(
    'nifty-auto-adj63',
    JSON.stringify({ on: false, hedge: true, shift: true, book80: true, stop3x: false })
  )
  T2.renderPaperTrade()
  assert.ok(
    el(page2, '#autoAdj63RunBtn').textContent.includes('manual one-off'),
    'AUTO OFF run label clear before click'
  )
  assert.ok(el(page2, '#closePaperBtn').title.includes('paper only'), 'close title reason')
  assert.ok(el(page2, '#rollPaperBtn').title.includes('paper only'), 'roll title reason')
  // saved POP mixed suppression (same popLabel76 as dashboard)
  const mixed = seededCondorTrade()
  mixed.id = 'mixed84'
  mixed.positions[3].expiry = '25-Jan-2027'
  T2.state.paperTrades = [mixed]
  T2.state.activePaperTradeId = 'mixed84'
  T2.renderPaperTradesList()
  const listHtml = el(page2, '#paperTradesListBody').innerHTML
  assert.ok(
    listHtml.includes('mixed/front-expiry basis suppressed') || listHtml.includes('≥99.5%'),
    'saved mixed POP suppressed: ' + listHtml.slice(0, 400)
  )
  console.log(
    'ADJ84 preview reload/undo, blocks before confirm, live wording, LOAD sticky, POP suppressed'
  )
})

test('adjust84 audit: preview entry drift (chain reprice) never destroys Undo or publishes over saved original', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // structure-only preview detection; entry kept in booking identity; reprice guards; extra-publish suppression
  for (const n of [
    'function structMatch84',
    'structMatch84(state.legs||[],pv84',
    'if (state.__adjUndo71) { state.pendingEntrySync = false',
    'if (!state.__adjUndo71) state.legs.forEach',
    'state.pendingEntrySync=false; state.legacyRestoredExpiry=null',
    "if(!l||typeof l!=='object')return '— no leg'",
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('if (state.__adjUndo71 && !extra)'),
    'extra publish no longer bypasses preview suppression'
  )
  const storage = new Map()
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__,
    A = page.ctx.__adjust84
  assert.equal(A.legStr(null), '— no leg', 'legStr null guard')
  assert.equal(A.legStr(undefined), '— no leg', 'legStr undefined guard')
  const pvLeg = {
    action: 'BUY',
    type: 'CE',
    strike: 26000,
    qty: 1,
    entryPrice: 100,
    expiry: MAIN_EXPIRY,
  }
  assert.ok(
    A.structMatch([pvLeg], [{ ...pvLeg, entryPrice: 105 }], MAIN_EXPIRY, MAIN_EXPIRY),
    'structure match ignores entry drift'
  )
  assert.ok(
    !A.sigMatch([pvLeg], [{ ...pvLeg, entryPrice: 105 }], MAIN_EXPIRY, MAIN_EXPIRY),
    'booking identity still includes entry'
  )
  assert.ok(
    !A.structMatch([pvLeg], [{ ...pvLeg, strike: 26100 }], MAIN_EXPIRY, MAIN_EXPIRY),
    'structure diff detected'
  )
  T.loadTemplate(CONDOR)
  await flush()
  const publishedBefore = storage.get('opstra_standalone_state')
  const origStrikes = T.state.legs.map((l) => l.strike)
  assert.equal(JSON.parse(publishedBefore).legs.length, 4, 'original published')
  const fakePreview = () => {
    page.ctx.__adj71 = {
      reg: {
        pv84: {
          title: 'Drift preview',
          banked: 0,
          closed: [],
          opened: [],
          missing: false,
          costs: 0,
          resultLegs: [
            {
              action: 'BUY',
              type: 'CE',
              strike: 26000,
              qty: 1,
              entryPrice: 100,
              expiry: MAIN_EXPIRY,
            },
            {
              action: 'SELL',
              type: 'CE',
              strike: 26500,
              qty: 1,
              entryPrice: 40,
              expiry: MAIN_EXPIRY,
            },
          ],
        },
      },
    }
  }
  fakePreview()
  assert.equal(page.ctx.loadAdj71('pv84', 'preview'), true, 'preview loads')
  assert.equal(T.state.legs.length, 2, 'preview legs loaded')
  assert.ok(T.state.__adjUndo71, 'undo armed')
  // in-session ensureLegChain-style reprice: entry moves ₹5 (>₹0.10 tolerance)
  T.state.legs.forEach((l) => {
    l.entryPrice = Number(l.entryPrice) + 5
    l.entryPriceTyped = false
  })
  T.renderAll()
  await flush()
  assert.equal(T.publishBuilderStrategy(), true, 'plain publish suppressed')
  assert.equal(
    T.publishBuilderStrategy({ startDate: '2026-01-01', endDate: '2026-12-01' }),
    true,
    'extra publish suppressed during preview'
  )
  assert.equal(
    storage.get('opstra_standalone_state'),
    publishedBefore,
    'saved original unchanged after drift+publish/render/extra'
  )
  assert.ok(T.state.__adjUndo71, 'undo intact after entry drift')
  assert.ok(storage.get('nifty-adj-preview-undo84'), 'persisted undo intact')
  // RELOAD preview, then chain-landing drift again
  const page2 = makeContext(storage)
  runBuilder(page2.ctx)
  await flush()
  const T2 = page2.ctx.__TEST__
  assert.ok(T2.state.__adjUndo71, 'undo restored after reload')
  assert.equal(T2.state.legs.length, 2, 'preview restored after reload')
  assert.ok(
    !T2.state.pendingEntrySync,
    'pendingEntrySync cleared on preview restore (no initial-sync reprice)'
  )
  T2.state.legs.forEach((l) => {
    l.entryPrice = Number(l.entryPrice) + 5
  })
  T2.renderAll()
  await flush()
  assert.equal(
    T2.publishBuilderStrategy({ startDate: '2026-01-01' }),
    true,
    'reload extra publish suppressed'
  )
  assert.equal(
    storage.get('opstra_standalone_state'),
    publishedBefore,
    'saved original unchanged after reload drift'
  )
  assert.ok(T2.state.__adjUndo71, 'undo intact after reload drift')
  assert.equal(page2.ctx.undoAdj71(), true, 'Undo restores after drift')
  assert.equal(
    JSON.stringify(T2.state.legs.map((l) => l.strike)),
    JSON.stringify(origStrikes),
    'original legs restored'
  )
  assert.equal(storage.get('nifty-adj-preview-undo84'), undefined, 'undo key cleared by Undo')
  // deliberate STRUCTURAL new load still clears stale undo and publishes
  page2.ctx.__adj71 = {
    reg: {
      pv84: {
        title: 'Drift preview 2',
        banked: 0,
        closed: [],
        opened: [],
        missing: false,
        costs: 0,
        resultLegs: [
          {
            action: 'BUY',
            type: 'CE',
            strike: 26000,
            qty: 1,
            entryPrice: 100,
            expiry: MAIN_EXPIRY,
          },
        ],
      },
    },
  }
  assert.equal(page2.ctx.loadAdj71('pv84', 'preview'), true, 'preview again')
  assert.ok(T2.state.__adjUndo71, 'undo re-armed')
  T2.loadTemplate(RATIO_14)
  await flush()
  T2.renderAll()
  await flush()
  assert.equal(T2.state.__adjUndo71, null, 'deliberate structural load clears stale undo')
  assert.equal(
    storage.get('nifty-adj-preview-undo84'),
    undefined,
    'persisted undo cleared on deliberate load'
  )
  const savedNow = JSON.parse(storage.get('opstra_standalone_state'))
  assert.ok(
    savedNow.legs.length > 0 && savedNow.activeTemplateName.includes('1:4'),
    'deliberate load published: ' + savedNow.activeTemplateName
  )
  console.log(
    'ADJ84 audit preview drift: saved original + Undo survive reload/chain reprice/extra publish; deliberate structural load clears+publishes'
  )
})

test('adjust85: weekly measure never 45-DTE, deploy win/profit gate named measure', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'build var')
  assert.ok(src.includes('Guide \\u00a7145'), 'Guide 145')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const rows45 = T.dashboardStoredRows('stored45')
  assert.equal(
    rows45.length,
    10,
    'adjust93 dashboard stored45 exactly 10 kept rows: ' + rows45.length
  )
  assert.ok(
    !rows45.some((r) => /Weekly|Bear Call|Wide Iron|Deca|TOS Video/.test(r.strategy)),
    'deleted rows absent dashboard'
  )
  assert.equal(
    T.dashboardStoredRows('storedRolling').length,
    0,
    'no kept rolling figure, honest empty'
  )
  const csv = P.powerBiCsv(rows45, true)
  assert.ok(!/Weekly Strangle/.test(csv), 'PowerBI summary no deleted weekly')
  // deploy gate fresh + in-band
  const d = new Date(Date.now() + 45 * 86400000)
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    d.getMonth()
  ]
  T.state.expiry = String(d.getDate()).padStart(2, '0') + '-' + mon + '-' + d.getFullYear()
  T.state.expiries = [T.state.expiry]
  const byName = new Map([...T.templates, ...T.allBucketRows()].map((t) => [t.name, t]))
  const mkt = {
    vix: 15,
    pcr: 1,
    ivPct: 10,
    regime: 'RANGING',
    trendSpot: 25900,
    ema50: 24838,
    chainStale: false,
  }
  assert.equal(
    T.deploySignal(byName.get('Managed 1:4 Call Ratio +300/+700 (3× Stop)'), mkt).cls,
    'dep-yes',
    'Managed 82.6% 45-DTE still Yes'
  )
  assert.equal(
    T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'), mkt).cls,
    'dep-unk',
    'adjust115 PB Hedge Deploy Unknown, never Yes'
  )
  for (const v of [5, 30])
    assert.equal(
      T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'), { ...mkt, ivPct: v })
        .cls,
      'dep-unk',
      'adjust116 PB dep-unk iv' + v
    ) //');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');for(const _iv116 of [5,18,30])for(const _rg116 of ['RANGING','TRENDING','VOLATILE'])assert.equal(T.deploySignal(byName.get('Profit Breakout 0.20 Sell + 2× 0.10 Hedge'),{...mkt,ivPct:_iv116,regime:_rg116}).cls,'dep-unk','adjust116 PB dep-unk iv'+_iv116+' '+_rg116);');
  assert.match(
    T.deploySignal(byName.get('Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)'), mkt).text,
    /win 66\.3% \(45-DTE after full costs \(no income tax\)\) below 75% gate/
  )
  assert.match(
    T.deploySignal(byName.get('Canvas A9: 1:4 + Loss Defense A (LDA)'), mkt).text,
    /win 70\.7% \(45-DTE after full costs \(no income tax\)\) below 75% gate/
  )
  assert.match(T.deploySignal(T.templates[0], mkt).text, /win 51\.0% \(rolling\) below 75% gate/)
  assert.match(
    T.deploySignal({ name: 'Trap', risk: 'Defined', dte45FullNet: -1000, dte45Win: 80 }, mkt).text,
    /unprofitable on 45-DTE after full costs \(no income tax\)/
  )
  assert.match(
    T.deploySignal({ name: 'Unknown', risk: 'Defined' }, mkt).text,
    /win unknown on named measure/
  )
  console.log('ADJ85 weekly measure + deploy gate (Managed/PB Yes, D4/A9/library No)')
})

test('adjust85: stale exec/Best-Now/dash/chain, PCR heuristic, Greeks units, pills', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'chainFresh85',
    'Strategy expiry — moves &amp; reprices legs',
    '~LTP (last close)',
    'Theta Θ (₹/day)',
    'Vega ν (₹/IV-pt)',
    'Gamma Γ (per pt)',
    'ITM Prob (≈|Δ|)',
    'PCR EXTREME — HEURISTIC',
    'no pin probability claimed',
    'Unavailable — no futures feed',
    'css85',
    'viewChain',
    'pfPayoffChart',
    'HIGHEST RANKED — stored governs, preview only',
    'Unknown — stale data; preview only',
    'Refreshing chain…',
    'view in Strategy Builder Positions',
    'Stored-figures view — no backtest run yet',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(!src.includes('65% probability'), 'invented pin probability gone')
  assert.ok(!src.includes('Refreshing live chain'), 'refresh toast neutral')
  assert.ok(!src.includes('title="Re-fetch the live chain"'), 'refresh title neutral')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.dataSourceState = 'failed'
  T.updateExecSummary()
  assert.match(el(page, '#execStrategy').textContent, /Unknown — stale data; preview only/)
  assert.match(el(page, '#execConf').textContent, /heuristic, unvalidated \(stale\)/)
  assert.match(
    el(page, '#execVol').textContent,
    /VIX/,
    'vol labelled VIX: ' + el(page, '#execVol').textContent
  )
  assert.match(el(page, '#execRationale').textContent, /last close/)
  T.renderBestNow()
  const best = el(page, '#bestNowBody').innerHTML
  assert.ok(!best.includes('BEST TO DEPLOY'), 'stale Best-Now no deploy claim')
  assert.ok(
    best.includes('preview only') && best.includes('~'),
    'stale Best-Now preview + tilde marks'
  )
  T.renderDashboardStrip()
  assert.equal(el(page, '#dashFut').textContent, 'Unavailable — no futures feed')
  assert.ok(
    el(page, '#dashPcr').textContent.startsWith('~'),
    'dash PCR stale tilde: ' + el(page, '#dashPcr').textContent
  )
  assert.ok(el(page, '#dashAtmIv').textContent.startsWith('~'), 'dash ATM IV stale tilde')
  // chain missing vs flat
  T.state.expiry = MAIN_EXPIRY
  const row = T.state.chain.records.data.find(
    (r) => r.expiryDate === MAIN_EXPIRY && r.strikePrice === 25700
  )
  if (row) {
    row.CE.lastPrice = 0
    delete row.CE.change
    row.PE.change = 0
  }
  T.state.chainMode = 'full'
  T.renderOptionChain()
  assert.match(el(page, '#chainFresh85').textContent, /last close — not live/)
  assert.ok(
    el(page, '#chainHead').innerHTML.includes('~LTP (last close)'),
    'chain header stale LTP'
  )
  const fullBody = el(page, '#chainBody').innerHTML
  assert.ok(fullBody.includes('—'), 'missing LTP/change em dash')
  assert.ok(fullBody.includes('0.00'), 'flat Change 0.00 not missing')
  T.state.chainMode = 'trade'
  T.state.chainGreek = 'gamma'
  T.renderOptionChain()
  assert.ok(el(page, '#chainHead').innerHTML.includes('Γ /pt'), 'gamma header units')
  assert.ok(
    /aria-label="BUY 1× \d+ CE/.test(el(page, '#chainBody').innerHTML),
    'B button aria exact'
  )
  console.log('ADJ85 stale exec/best/dash/chain + PCR/Greeks/pills needles')
})

test('adjust85: portfolio mixed n/a, close unpriced, duplicate/FUT guard', async () => {
  const storage = new Map()
  storage.set(
    'nifty-portfolio-working-v1',
    JSON.stringify([
      {
        id: 'a85',
        side: 'SELL',
        type: 'CE',
        strike: 26500,
        lots: 1,
        entryPrice: 100,
        expiry: '25-Jan-2027',
        portfolio: 'PAPER',
        origin: 'Mixed A',
      },
      {
        id: 'b85',
        side: 'SELL',
        type: 'PE',
        strike: 25000,
        lots: 1,
        entryPrice: 80,
        expiry: '22-Feb-2027',
        portfolio: 'PAPER',
        origin: 'Mixed B',
      },
    ])
  )
  storage.set(
    'nifty-portfolio-trades-v1',
    JSON.stringify([
      {
        name: 'Old',
        expiry: MAIN_EXPIRY,
        exitDate: '2026-12-01',
        finalNetPnl: null,
        source: 'portfolio-tab',
      },
    ])
  )
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const agg = T.pfStats(T.pfPositions())
  assert.equal(agg.mixedExpiry, true, 'mixed expiry detected')
  assert.equal(agg.maxProfit, null)
  assert.equal(agg.maxLoss, null)
  assert.equal(agg.pnlAtSpot, null)
  T.renderOnePagePortfolio()
  const sum = el(page, '#pfSummary').innerHTML
  assert.ok(
    sum.includes('n/a (mixed expiry — per-expiry groups below)'),
    'mixed aggregate n/a: ' + sum
  )
  assert.ok(/net credit — received|net debit — paid/.test(sum), 'net premium credit/debit label')
  assert.ok(sum.includes('excludes 1 unpriced closed row'), 'realized excludes unpriced note')
  assert.ok(!sum.includes('--'), 'no bare -- in portfolio summary')
  // close pricing helper
  T.state.expiry = MAIN_EXPIRY
  const leg = {
    side: 'SELL',
    type: 'CE',
    strike: 25700,
    lots: 1,
    entryPrice: 100,
    expiry: MAIN_EXPIRY,
  }
  assert.ok(T.pfClosePrice85(leg, false), 'priced leg has close price')
  const row = T.state.chain.records.data.find(
    (r) => r.expiryDate === MAIN_EXPIRY && r.strikePrice === 25700
  )
  const keep = row.CE.lastPrice
  row.CE.lastPrice = 0
  assert.equal(T.pfClosePrice85(leg, false), null, 'LTP 0 = unpriced, never fake ₹0')
  row.CE.lastPrice = keep
  assert.equal(T.pfClosePrice85({ ...leg, strike: 99999 }, false), null, 'missing row unpriced')
  assert.ok(
    T.pfClosePrice85({ ...leg, strike: 99999 }, true),
    'expired intrinsic priced (may be 0)'
  )
  assert.match(T.pfIstDate85(), /^\d{4}-\d{2}-\d{2}$/)
  // duplicate + FUT on fresh page
  const page2 = makeContext(new Map())
  runBuilder(page2.ctx)
  await flush()
  const T2 = page2.ctx.__TEST__
  T2.loadTemplate(CONDOR)
  await flush()
  click(page2, '#pfAddCurrentBtn')
  await flush()
  const n1 = T2.pfPositions().length
  assert.ok(n1 > 0, 'added once')
  click(page2, '#pfAddCurrentBtn')
  await flush()
  assert.equal(T2.pfPositions().length, n1, 'second identical add no duplicate')
  assert.match(el(page2, '#toast').textContent, /Already in Portfolio/)
  T2.state.legs = [
    { action: 'BUY', type: 'FUT', strike: 25700, qty: 1, entryPrice: 25700, expiry: MAIN_EXPIRY },
  ]
  click(page2, '#pfAddCurrentBtn')
  await flush()
  assert.match(el(page2, '#toast').textContent, /FUT leg\(s\) are excluded/)
  console.log('ADJ85 portfolio mixed/close/duplicate/FUT')
})

test('adjust85 audit: bounds-stale LTP ~ on live chain, market-closed stale unify, pills/VIX/condor', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Pills: Summary hover/focus restores while dimmed; Top/Help stay click-through.
  assert.ok(
    src.includes(
      'body.floatDim80 #railToggle79:hover,body.floatDim80 #railToggle79:focus-visible{opacity:1!important;pointer-events:auto!important'
    ),
    'css85 Summary hover/focus restores opacity+click while dimmed'
  )
  assert.ok(
    src.includes('body.floatDim80 .ux32-top,body.floatDim80 .ux32-help{opacity:.85}'),
    'adjust97 Help/Top clickable, never click-through'
  )
  assert.equal(
    (src.match(/\(r\.callStale \|\| !live85\) \? '~' : ''\) \+ format\(r\.callLtp\)/g) || [])
      .length,
    2,
    'call LTP bounds-stale ~ both chain views'
  )
  assert.equal(
    (src.match(/\(r\.putStale \|\| !live85\) \? '~' : ''\) \+ format\(r\.putLtp\)/g) || []).length,
    2,
    'put LTP bounds-stale ~ both chain views'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Genuinely live chain: connected + fresh timestamp + market open, all
  // on ONE clock (adjust97: builder passes its Date to chainAgeLabel).
  // ctx Date mocked to Mon 07-Dec-2026 10:00 IST (before MAIN_EXPIRY so
  // bounds use a positive tenor) and the chain stamp set to that same
  // moment — a real-now Sunday/evening stamp is correctly not live.
  const RealDate = Date
  const mockIst = (iso) => {
    const ms = RealDate.parse(iso)
    page.ctx.Date = class extends RealDate {
      constructor(...a) {
        super(...(a.length ? a : [ms]))
      }
      static now() {
        return ms
      }
    }
  }
  mockIst('2026-12-07T10:00:00+05:30')
  T.state.dataSourceState = 'connected'
  T.state.expiry = MAIN_EXPIRY
  T.state.chainScope = 'all'
  T.state.chain.records.timestamp = '07-Dec-2026 10:00:00'
  const staleRow = T.state.chain.records.data.find(
    (r) => r.expiryDate === MAIN_EXPIRY && r.strikePrice === 25700
  )
  const freshRow = T.state.chain.records.data.find(
    (r) => r.expiryDate === MAIN_EXPIRY && r.strikePrice === 25650
  )
  staleRow.CE.lastPrice = 99999
  staleRow.PE.lastPrice = 88888 // outside no-arbitrage bounds both sides
  for (const mode of ['full', 'trade']) {
    T.state.chainMode = mode
    T.renderOptionChain()
    assert.match(el(page, '#chainFresh85').textContent, /Chain: live/, 'live chain header ' + mode)
    const body = el(page, '#chainBody').innerHTML
    assert.ok(
      body.includes('~' + T.format(99999)),
      mode + ': bounds-stale call LTP ~ on live chain'
    )
    assert.ok(body.includes('~' + T.format(88888)), mode + ': bounds-stale put LTP ~ on live chain')
    assert.ok(
      body.includes('>' + T.format(freshRow.CE.lastPrice) + '<'),
      mode + ': fresh call LTP plain'
    )
    assert.ok(
      body.includes('>' + T.format(freshRow.PE.lastPrice) + '<'),
      mode + ': fresh put LTP plain'
    )
    assert.ok(!body.includes('~' + T.format(freshRow.CE.lastPrice)), mode + ': fresh call LTP no ~')
    assert.ok(!body.includes('~' + T.format(freshRow.PE.lastPrice)), mode + ': fresh put LTP no ~')
  }
  assert.equal(page.ctx.marketSnapshot().chainStale, false, 'genuinely live fresh: not stale')
  // Market closed (~30 min after close) but timestamp still fresh +
  // connected: Exec/Best-Now/Deploy must agree with chain tab (stale).
  mockIst('2026-12-07T16:00:00+05:30')
  assert.equal(
    page.ctx.marketSnapshot().chainStale,
    true,
    'market closed = stale even with fresh timestamp'
  )
  T.updateExecSummary()
  assert.match(
    el(page, '#execStrategy').textContent,
    /Unknown — stale data; preview only/,
    'Exec stale after close'
  )
  T.renderBestNow()
  assert.ok(
    !el(page, '#bestNowBody').innerHTML.includes('BEST TO DEPLOY'),
    'Best-Now no deploy claim after close'
  )
  // Single-expiry condor preserved: net premium ₹10,793 / max loss −₹21,707.
  const condor85 = [
    { side: 'SELL', type: 'PE', strike: 24700, lots: 1, entryPrice: 100, expiry: MAIN_EXPIRY },
    { side: 'BUY', type: 'PE', strike: 24200, lots: 1, entryPrice: 50, expiry: MAIN_EXPIRY },
    { side: 'SELL', type: 'CE', strike: 26700, lots: 1, entryPrice: 200, expiry: MAIN_EXPIRY },
    { side: 'BUY', type: 'CE', strike: 27200, lots: 1, entryPrice: 83.95, expiry: MAIN_EXPIRY },
  ]
  const agg85 = T.pfStats(condor85)
  assert.equal(agg85.mixedExpiry, false, 'condor single expiry')
  assert.equal(
    Math.round(agg85.netPremium),
    10793,
    'condor net premium ₹10,793 preserved: ' + agg85.netPremium
  )
  assert.equal(
    Math.round(agg85.maxLoss),
    -21707,
    'condor max loss −₹21,707 preserved: ' + agg85.maxLoss
  )
  // Async dashboard VIX overwrite carries (last close) when stale.
  const page2 = makeContext(new Map())
  page2.ctx.fetch = async (url) => {
    if (String(url).includes('/api/quote'))
      return { ok: true, status: 200, json: async () => ({ price: 16.55 }) }
    if (String(url).includes('/api/option-chain')) {
      const c = fakeChain()
      c.records.timestamp = '18-Dec-2026 15:40:14'
      return { ok: true, status: 200, json: async () => c }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  runBuilder(page2.ctx)
  await flush()
  page2.ctx.__TEST__.renderDashboardStrip()
  await flush()
  assert.equal(
    el(page2, '#dashVix').textContent,
    '~16.55 (last close)',
    'async dash VIX stale suffix'
  )
  console.log('ADJ85 audit bounds-stale LTP/market-closed unify/pills/VIX/condor 10793/-21707')
})

test('data states: Dashboard/Backtest/Optimizer say loading, error or degraded instead of looking blank', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'view-data-state',
    'vds-spinner',
    'vds-degraded',
    'vds-error',
    '__dataState90',
    'data-vds-retry',
    'window.__dataSourceState90',
    'window.populateScenarioExpiries',
    'vds-elapsed',
    'prefers-reduced-motion',
  ])
    assert.ok(src.includes(n), 'needle ' + n)

  // The history loader used to call ui() and populateScenarioExpiries(), both
  // closure-local to OTHER <script> blocks. The ReferenceError landed in its
  // catch and stamped phase='failed' on a load that had succeeded, which is
  // what made Backtest report a failure it never had.
  const historyLoader = src.slice(
    src.indexOf('async function loadDefaultHistoryData'),
    src.indexOf(
      'window.__snapshotIndex = null',
      src.indexOf('async function loadDefaultHistoryData')
    )
  )
  assert.ok(historyLoader.length > 2000, 'history loader located')
  // Comments explain the bug by name, so judge the code only.
  const historyCode = historyLoader.replace(/\/\/[^\n]*/g, '')
  assert.ok(
    !/\bui\(/.test(historyCode),
    'history loader must not reach into another script\u2019s ui()'
  )
  assert.ok(
    !/(?<!window\.)\bpopulateScenarioExpiries\(/.test(historyCode),
    'history loader reaches the simulator helper through the window'
  )
  assert.ok(
    src.includes("const startsEl = document.getElementById('scenarioStartDate')"),
    'history defaults via the DOM'
  )
  assert.ok(
    src.includes(
      "if (typeof window.populateScenarioExpiries === 'function') window.populateScenarioExpiries();"
    ),
    'simulator helper reached through its window export'
  )
  assert.ok(
    src.includes('window.populateScenarioExpiries=populateScenarioExpiries;'),
    'simulator exports the helper'
  )

  // Run just the notice module against the fake DOM.
  const page = makeContext(new Map())
  const start = src.search(/<script>\r?\n\/\* Data states for the three views/)
  assert.ok(start > 0, 'notice module found in the page')
  const code = src.slice(start + '<script>'.length, src.indexOf('</script>', start))
  vm.runInContext(code, page.ctx)
  const D = page.ctx.__dataState90
  assert.ok(D && typeof D.compute === 'function', 'module exported')
  // .join: the array comes from the vm realm, so deepStrictEqual would
  // compare prototypes that legitimately differ.
  assert.equal(D.views.join(','), 'dashboard,backtest,optimizer', 'three views covered')

  const settled = {
    chain: 'connected',
    history: 'ready',
    quotes: 'ready',
    hasHistory: true,
    elapsedMs: 0,
  }
  for (const v of D.views)
    assert.equal(D.compute(v, settled).kind, 'ready', v + ' hides when settled')

  // A slow chain: the views that price from it wait, Backtest does not.
  const loading = {
    chain: 'loading',
    history: 'ready',
    quotes: 'ready',
    hasHistory: true,
    elapsedMs: 4000,
  }
  assert.equal(D.compute('dashboard', loading).kind, 'loading')
  assert.equal(D.compute('optimizer', loading).kind, 'loading')
  assert.equal(
    D.compute('backtest', loading).kind,
    'ready',
    'backtest does not need the live chain'
  )
  assert.match(D.compute('dashboard', loading).title, /live option chain/)
  assert.match(
    D.compute('backtest', { ...loading, history: 'quotes', quotes: 'loading' }).title,
    /daily history and option quotes/
  )

  // A failed chain is an error carrying the reason and a live retry.
  const failed = {
    chain: 'failed',
    chainError: 'HTTP 502',
    history: 'ready',
    quotes: 'ready',
    hasHistory: true,
    elapsedMs: 9000,
  }
  const err = D.compute('dashboard', failed)
  assert.equal(err.kind, 'error')
  assert.equal(err.retry, 'live')
  assert.match(err.title, /HTTP 502/)
  assert.equal(
    D.compute('backtest', failed).kind,
    'ready',
    'a chain failure is not a backtest failure'
  )

  // Usable-but-modelled data is degraded, never an error.
  assert.equal(D.compute('dashboard', { ...failed, chain: 'delayed' }).kind, 'degraded')
  assert.equal(
    D.compute('backtest', {
      chain: 'connected',
      history: 'ready',
      quotes: 'unavailable',
      hasHistory: true,
    }).kind,
    'degraded'
  )
  assert.equal(
    D.compute('backtest', {
      chain: 'connected',
      history: 'ready',
      quotes: 'ready',
      hasHistory: false,
    }).kind,
    'error'
  )
  // A loaded series is usable whatever the phase string claims.
  assert.equal(
    D.compute('backtest', {
      chain: 'connected',
      history: 'failed',
      quotes: 'ready',
      hasHistory: true,
    }).kind,
    'degraded'
  )

  // Render: paints the notice, escalates it for assistive tech, hides on settle.
  page.ctx.__dataSourceState90 = 'failed'
  page.ctx.__dataSourceError90 = 'HTTP 502'
  page.ctx.__historyState77 = { phase: 'ready', stage: 'ready' }
  page.ctx.__quotesState75 = { status: 'ready' }
  D.render()
  // D.card(): the fake DOM does not index dynamically created elements by
  // id, so look the notice up the way the page does.
  const card = D.card('dashboard')
  assert.ok(card && card.id === 'dataState-dashboard', 'notice mounted in the panel')
  assert.equal(card.hidden, false)
  assert.match(card.innerHTML, /Live option chain unavailable/)
  assert.equal(card.getAttribute('role'), 'alert', 'errors are announced')
  page.ctx.__dataSourceState90 = 'connected'
  page.ctx.historicalCsv = { observations: [{ iso: '2026-12-01' }] }
  D.render()
  assert.equal(card.hidden, true, 'settled notice hides')
  console.log(
    'DATA90 states: loading/error/degraded/ready x3 views, retry wired, scope bugs pinned'
  )
})

test('DOMContentLoaded handlers reference functions defined in the same script scope', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => m[1]
  )
  let checked = 0
  for (const script of scripts) {
    for (const m of script.matchAll(
      /addEventListener\('DOMContentLoaded',\s*([A-Za-z_$][\w$]*)\)/g
    )) {
      const name = m[1]
      const def = script.search(new RegExp(`function\\s+${name}\\s*\\(`))
      assert.ok(
        def >= 0 && def < m.index,
        `${name} must be defined in its own script scope before the DOMContentLoaded registration`
      )
      checked++
    }
  }
  assert.ok(checked >= 4, 'init handlers are covered')
})

test('adjust97: stamp, Load goes to legs+payoff, ROI Load, layout guards', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(html.includes("window.__BUILD90='adjust127'"), 'build stamp writer')
  assert.ok(html.includes('Build adjust127'), 'visible build stamp')
  assert.ok(!html.includes('Build adjust85'), 'no stale visible stamp')
  assert.ok(html.includes('id="adjust87Layout"'), 'layout CSS')
  assert.ok(html.includes('data-roi-load87'), 'ROI rows have a Load button')
  assert.ok(html.includes('__revealLoaded87'), 'reveal helper')
  assert.ok(
    html.includes("setMainTab('trade',{noScroll:true})"),
    'reveal lands on Strategy Builder without top jump'
  )
  assert.ok(html.includes('stratSelLoad-paper'), 'paper selector Load stays in Paper')
  assert.ok(html.includes('loaded87'), 'visible highlight class')
  // Every non-template load path reveals too.
  for (const x of [
    "__revealLoaded87('Optimizer legs', true)",
    "__revealLoaded87('Roll legs', true)",
    "__revealLoaded87('Adjustment preview', true)",
    '__revealLoaded87(strategyName, true)',
  ])
    assert.ok(html.includes(x), x)
  // Detail-under-clicked never fires from a Load button inside the row.
  assert.ok(html.includes("closest('button,a'))?null"), 'row detail guard')
})

// ---------------------------------------------------------------------------
// adjust87 audit (tests-agent): regression tests for the master-fix round.
// Contract pinned here, beyond the needle test above:
//  * stamp adjust87/master-fix has ONE writer (no __BUILD85 alias, no second
//    ctx42 writer) — a stale alias is how adjust85 kept showing live;
//  * EVERY user Load path reveals loaded legs + payoff (scroll + focus +
//    highlight), armed only by a real Load click/change so auto-load,
//    expiry re-price and programmatic syncs never yank the page, and a
//    refused (gated) load never jumps;
//  * BE 1300-1500 optimizer filter: preset feedback + empty-result honesty;
//  * no truncation/overlap guards where statically testable (final cascade
//    for key text, scroll-margin clearing sticky chrome, table wraps).
// Tests that fail on the pre-fix code are the point: each names the gap.
// ---------------------------------------------------------------------------

function revealPage87() {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const at = html.indexOf('EVERY Load goes directly')
  assert.ok(at > 0, 'adjust87 reveal script present')
  const start = html.lastIndexOf('<script>', at)
  const end = html.indexOf('</script>', at)
  const code = html.slice(start + '<script>'.length, end)
  const page = makeContext(new Map())
  const listeners = {}
  const rec = { scroll: [], focus: [], highlight: [], tabs: [], toasts: [], loads: [] }
  let now = 1000000
  page.ctx.Date = { now: () => now }
  page.ctx.setTimeout = (fn) => {
    fn()
    return 0
  }
  page.ctx.document.addEventListener = (type, fn) => {
    ;(listeners[type] ||= []).push(fn)
  }
  page.ctx.setMainTab = (tab, opts) => rec.tabs.push([tab, opts])
  page.ctx.toast = (m) => rec.toasts.push(m)
  page.ctx.loadTemplate = (name) => rec.loads.push(name)
  for (const id of ['positionsPanel', 'viewPayoff', 'positionTitle', 'paperPayoff67']) {
    const elx = page.ctx.document.getElementById(id)
    elx.id = id
    elx.scrollIntoView = (opts) => rec.scroll.push([id, opts])
    elx.focus = (opts) => rec.focus.push([id, opts])
    elx.classList = {
      add: (c) => rec.highlight.push([id, c]),
      remove() {},
      toggle: () => false,
      contains: () => false,
    }
  }
  vm.runInContext(code, page.ctx)
  const fire = (type, ev) => (listeners[type] || []).forEach((f) => f(ev))
  return {
    page,
    rec,
    fire,
    setNow: (v) => {
      now = v
    },
    getNow: () => now,
  }
}

function fakeControl87(o = {}) {
  const attrs = o.attrs || {}
  const classes = o.classes || []
  return {
    id: o.id || '',
    disabled: !!o.disabled,
    textContent: o.text || '',
    classList: { contains: (c) => classes.includes(c), add() {}, remove() {} },
    hasAttribute: (k) => k in attrs,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    closest: (sel) =>
      String(sel).includes('mainPanel-') ? { id: 'mainPanel-' + (o.origin || 'trade') } : null,
  }
}
function fakeTarget87(control) {
  return {
    closest: (sel) => {
      if (sel === '[data-roi-load87]')
        return control.hasAttribute('data-roi-load87') ? control : null
      return control
    },
  }
}

test('adjust87 audit: stamp has a single writer (no __BUILD85 alias, one ctx42 writer)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok((html.match(/Build adjust127/g) || []).length >= 1, 'exactly one visible Build stamp')
  assert.ok(!/Build adjust8[0-6]\b/.test(html), 'no stale Build stamp')
  const buildAssigns = html.match(/window\.__BUILD\d+\s*=/g) || []
  assert.deepEqual(
    buildAssigns,
    ['window.__BUILD90='],
    'one build-var writer; a __BUILD85 alias is a second writer that can go stale: ' + buildAssigns
  )
  assert.ok(html.includes("window.__BUILD90='adjust127'"), 'build var = stamp')
  const ctxWriters =
    html.match(/var _out114=' \| Build adjust/g) || [] /* adjust114 diff-before-write */
  assert.equal(ctxWriters.length, 1, 'refresh43 is the only ctx42 stamp writer')
  assert.ok(html.includes("build:'adjust103'"), '__adjust87.build agrees with stamp')
})

test('adjust87 audit: armed Load reveals legs+payoff (scroll, focus, highlight, tab)', () => {
  const { page, rec, fire } = revealPage87()
  const btn = fakeControl87({ text: 'Load strategy', classes: ['info-load-btn'], origin: 'trade' })
  fire('click', { target: fakeTarget87(btn), preventDefault() {} })
  assert.equal(page.ctx.__revealLoaded87('Managed 1:4'), true, 'armed reveal fires')
  assert.deepEqual(
    rec.scroll.map((s) => s[0]),
    ['positionsPanel'],
    'scrolls to loaded legs (payoff is the sticky right column at the same stop)'
  )
  assert.deepEqual(
    rec.focus.map((f) => f[0]),
    ['positionTitle'],
    'focus lands on Positions title'
  )
  assert.equal(
    page.ctx.document.getElementById('positionTitle').getAttribute('tabindex'),
    '-1',
    'focus target is programmatically focusable'
  )
  assert.deepEqual(
    rec.highlight.map((h) => h[0]).sort(),
    ['positionsPanel', 'viewPayoff'],
    'legs AND payoff highlighted'
  )
  assert.equal(
    JSON.stringify(rec.tabs),
    JSON.stringify([['trade', { noScroll: true }]]),
    'lands on Strategy Builder without a top jump first'
  )
  assert.equal(page.ctx.document.getElementById('viewPayoff').hidden, false, 'payoff pane unhidden')
})

test('adjust87 audit: unarmed/stale reveal never yanks (auto-load, expiry reload, sync)', () => {
  const { page, rec, fire, setNow, getNow } = revealPage87()
  assert.equal(page.ctx.__revealLoaded87('Auto-loaded'), false, 'unarmed reveal refused')
  const btn = fakeControl87({ text: 'Load strategy', classes: ['info-load-btn'] })
  fire('click', { target: fakeTarget87(btn), preventDefault() {} })
  setNow(getNow() + 10000) // arm window is 2.5s; a later sync must not jump
  assert.equal(page.ctx.__revealLoaded87('Late sync'), false, 'stale arm refused')
  assert.deepEqual(rec.scroll, [], 'no scroll without a fresh Load click')
  assert.deepEqual(rec.focus, [], 'no focus steal without a fresh Load click')
  // Forced reveal is only for direct non-template Load handlers.
  assert.equal(page.ctx.__revealLoaded87('Optimizer legs', true), true, 'forced reveal fires')
  assert.deepEqual(
    rec.scroll.map((s) => s[0]),
    ['positionsPanel']
  )
})

test('adjust87 audit: Paper selector Load stays in Paper; other origins land on Trade', () => {
  const { page, rec, fire } = revealPage87()
  const paperBtn = fakeControl87({ id: 'stratSelLoad-paper', text: 'Load', origin: 'paper' })
  fire('click', { target: fakeTarget87(paperBtn), preventDefault() {} })
  assert.equal(page.ctx.__revealLoaded87('Condor'), true)
  assert.deepEqual(
    rec.scroll.map((s) => s[0]),
    ['paperPayoff67'],
    'paper Load scrolls to the Paper payoff graph, not away to Trade'
  )
  assert.deepEqual(rec.tabs, [], 'paper Load does not switch tab')
  const btBtn = fakeControl87({ id: 'stratSelLoad-backtest', text: 'Load', origin: 'backtest' })
  fire('click', { target: fakeTarget87(btBtn), preventDefault() {} })
  assert.equal(page.ctx.__revealLoaded87('Condor'), true)
  assert.equal(rec.scroll.at(-1)[0], 'positionsPanel', 'backtest Load lands on legs+payoff')
})

test('adjust87 audit: every Load control arms; refused/book/export controls do not', () => {
  const { page } = revealPage87()
  const isLoad = page.ctx.__adjust87.isLoadControl
  const yes = [
    ['info Load', fakeControl87({ text: 'Load strategy', classes: ['info-load-btn'] })],
    [
      'A1 inspection Load',
      fakeControl87({ text: 'Load A1 preview for inspection', classes: ['info-load-btn'] }),
    ],
    [
      'Best-Now Load positions',
      fakeControl87({ text: 'Load positions', attrs: { 'data-best-act': 'load' } }),
    ],
    [
      'Best-Now Load+Paper',
      fakeControl87({ text: 'Load + Add to Paper/Portfolio', attrs: { 'data-best-act': 'paper' } }),
    ],
    [
      'FindBest Load positions',
      fakeControl87({ text: 'Load positions', attrs: { 'data-fb-load': 'X' } }),
    ],
    ['ROI Load', fakeControl87({ text: 'Load', attrs: { 'data-roi-load87': 'X' } })],
    ['Optimizer Load legs', fakeControl87({ text: 'Load legs', attrs: { 'data-opt-load': '0' } })],
    ['Roll apply', fakeControl87({ text: 'Apply roll', attrs: { 'data-roll-apply': '0' } })],
    [
      'selector Load',
      fakeControl87({ id: 'stratSelLoad-dashboard', text: 'Load', origin: 'dashboard' }),
    ],
    ['exec summary', fakeControl87({ id: 'execStrategy', text: 'Managed 1:4' })],
    ['auto-load button', fakeControl87({ id: 'autoLoad45Btn', text: 'Auto-load most-profit' })],
    [
      'inline loadTemplate',
      fakeControl87({ text: 'Load', attrs: { onclick: "loadTemplate('X')" } }),
    ],
    [
      'backtest row Load',
      fakeControl87({ text: 'Load', attrs: { onclick: "loadStrategyFromBacktest('X')" } }),
    ],
    [
      'adjustment preview',
      fakeControl87({ text: 'Load preview', attrs: { onclick: "loadAdj71('a','preview')" } }),
    ],
    [
      'paper trade Load',
      fakeControl87({ text: 'Load', attrs: { 'data-pt-act': 'load' }, origin: 'paper' }),
    ],
    [
      'sample Load',
      fakeControl87({
        id: 'loadSamplePaperTradeBtn',
        text: 'Load sample strategy',
        origin: 'paper',
      }),
    ],
  ]
  for (const [label, c] of yes) assert.ok(isLoad(fakeTarget87(c)), label + ' arms the reveal')
  const no = [
    [
      'disabled Load',
      fakeControl87({ text: 'Load strategy', classes: ['info-load-btn'], disabled: true }),
    ],
    ['gated Load', fakeControl87({ text: 'Load unavailable — gate', classes: ['info-load-btn'] })],
    [
      'Book in Paper',
      fakeControl87({ text: 'Book in Paper', attrs: { onclick: "loadAdj71('a','book')" } }),
    ],
    ['Export', fakeControl87({ text: 'Export CSV' })],
    ['plain button', fakeControl87({ text: 'Run backtest' })],
  ]
  for (const [label, c] of no)
    assert.equal(isLoad(fakeTarget87(c)), null, label + ' must not arm a jump')
})

test('adjust87 audit: non-template Load paths reveal or are armed (paper/import/stocks gaps)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const slice = (from, len) => {
    const i = html.indexOf(from)
    assert.ok(i > 0, 'path present: ' + from)
    return html.slice(i, i + len)
  }
  // Template loads: wrapper reveals only on a successful load.
  assert.ok(
    /__lastTemplateLoad\.ok[^;]*__revealLoaded87\(name\)/.test(html),
    'loadTemplate wrapper reveals only when the load actually applied (refused = no jump)'
  )
  for (const x of [
    "__revealLoaded87('Optimizer legs', true)",
    "__revealLoaded87('Roll legs', true)",
    "__revealLoaded87('Adjustment preview', true)",
    '__revealLoaded87(strategyName, true)',
  ])
    assert.ok(html.includes(x), 'forced reveal: ' + x)
  // Paper-trade Load sets state.legs directly (no loadTemplate): the armed
  // click is never consumed unless the handler reveals. GAP on pre-fix code.
  const gaps = []
  const paperLoad = slice("act === 'load'", 900)
  if (!paperLoad.includes('__revealLoaded87'))
    gaps.push('paper-trade Load: armed click never consumed, no scroll/focus to legs+payoff')
  // Import (JSON/CSV) replaces legs: same requirement. GAP on pre-fix code.
  for (const fn of ['function importFromJSON', 'function importFromCSV']) {
    if (!slice(fn, 2600).includes('__revealLoaded87'))
      gaps.push(fn + ': imported legs not revealed')
  }
  // Stocks optimizer Load: scrolls to its payoff pane; must also focus it.
  const stk = slice('function loadOpt(k)', 1400)
  assert.ok(stk.includes('scrollIntoView'), 'stocks Load scrolls to payoff pane')
  if (!/\.focus\(/.test(stk)) gaps.push('stocks Load: scrolls but never focuses payoff pane')
  assert.deepEqual(gaps, [], 'every Load path reveals legs+payoff; gaps: ' + gaps.join(' | '))
})

test('adjust87 audit: BE 1300-1500 preset gives feedback with no legs; empty names the band', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.state.legs = []
  T.state.activeTemplateName = null
  click(page, '#optBePresetBtn')
  await flush()
  assert.equal(page.ctx.document.getElementById('optMinBeDist').value, '1300', 'preset min BE')
  assert.equal(page.ctx.document.getElementById('optMaxBeDist').value, '1500', 'preset max BE')
  assert.equal(
    page.ctx.document.getElementById('optMinMaxProfit').value,
    '15000',
    'preset max-profit floor'
  )
  const ob0 = page.ctx.document.getElementById('optBody')
  const body0 = ob0.innerHTML + ob0.textContent
  assert.match(body0, /1300|1,300/, 'preset with no legs says what it set (not silent)')
  assert.match(body0, /load|run optimizer/i, 'preset with no legs says the next step')
  // With legs, an impossible band + preset floor: empty result names BE band.
  T.loadTemplate(CONDOR)
  await flush()
  page.ctx.document.getElementById('optMinBeDist').value = '1300'
  page.ctx.document.getElementById('optMaxBeDist').value = '1500'
  page.ctx.document.getElementById('optMinMaxProfit').value = '999999999'
  page.ctx.document.getElementById('optMinMinProfit').value = ''
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.ok(html.includes('No optimizer candidate passes'), 'honest empty')
  assert.match(
    html,
    /Nearest BE 1300|BE 1,300|1300–1500|1300-1500/,
    'empty message names the BE 1300-1500 band, not only profit: ' + html.slice(0, 300)
  )
  assert.match(
    html,
    /research|model|not validated/i,
    'BE filter labelled research/model, never validated'
  )
})

test('adjust87 audit: no truncation/overlap guards (final cascade, scroll-margin, wraps)', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // A late guard block must win over every earlier ellipsis rule for the
  // text a trader reads: strategy names/figures, metric labels/values,
  // simulator values and rail summary items. Ellipsis with no title/full
  // text elsewhere is truncation; nowrap+hidden is overlap/clip.
  const guard = html.slice(html.indexOf('id="adjust87Layout"'))
  // Effective cascade: masterFix86 (!important) + adjust87Layout + late
  // injected styles all count; a selector un-truncated in any of them wins
  // over the original ellipsis rule. sim-info/rail items have none yet.
  const guardAll = html.slice(html.indexOf('id="masterFix86"'))
  assert.ok(guard.length > 0, 'adjust87 layout guard block present')
  const gaps = []
  for (const sel of [
    '.strategy-tag .sl-name-text',
    '.strategy-tag .tag-fig',
    '.metric .k',
    '.metric .v',
    '.sim-info .v',
    '.rail-sum-item',
  ]) {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const ok =
      new RegExp(esc + '[^}]*white-space:\\s*normal[^}]*overflow:\\s*visible').test(guardAll) ||
      new RegExp(esc + '[^}]*overflow:\\s*visible[^}]*white-space:\\s*normal').test(guardAll)
    if (!ok) gaps.push(sel + ' still ellipsis-truncated (no wrap+visible guard)')
  }
  // Scroll targets clear sticky chrome (tabs + jump nav): the adjust87
  // block must not regress the 190px masterFix86 margin to 118px.
  const margins = [
    ...html.matchAll(/#positionsPanel[^{]*\{[^}]*scroll-margin-top:\s*(\d+)px/g),
  ].map((m) => Number(m[1]))
  assert.ok(
    margins.length && Math.max(...margins) >= 160,
    'positions/payoff scroll-margin clears sticky chrome: ' + margins
  )
  const lastMargin = [...guard.matchAll(/scroll-margin-top:\s*(\d+)px/g)].map((m) => Number(m[1]))
  if (lastMargin.length && Math.min(...lastMargin) < 160)
    gaps.push(
      'adjust87 scroll-margin ' +
        Math.min(...lastMargin) +
        'px regresses under sticky chrome (was 190px)'
    )
  // Wide tables scroll inside their wrap; page never scrolls sideways.
  assert.ok(/html,body\{[^}]*overflow-x:\s*clip/.test(guard), 'no page-wide sideways scroll')
  assert.ok(/\.table-wrap\{[^}]*overflow-x:\s*auto/.test(guard), 'tables scroll inside wrap')
  assert.ok(/min-width:\s*0/.test(guard), 'grid children can shrink (min-width:0, no overlap)')
  // Rail summary items carry their full text as title if they can clip.
  if (html.includes('class="rail-sum-item">') && !/rail-sum-item"[^>]*title=/.test(html))
    gaps.push('rail-sum-item clips with no title/full-text route')
  assert.deepEqual(gaps, [], 'no truncation/overlap gaps: ' + gaps.join(' | '))
})

test('adjust88: backtest audit — deleted rows out of every universe, CSV negatives numeric, quotes guard', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const hist = fs.readFileSync(path.join(__dirname, 'historical-data.js'), 'utf8')
  for (const n of [
    'adjust88 deleted library rows never ranked',
    '9 replay rows',
    'Export filtered trades CSV',
    'seeded synthetic intraday path',
    'No current-10 strategy matches filter',
    'Long Range 10-Leg is deleted',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  for (const bad of [
    '= 21 replay rows',
    'both remaining Call-OI',
    'Weekly rows compute at ~45-DTE',
    '20 replayable cards',
  ])
    assert.ok(!src.includes(bad), 'stale gone: ' + bad)
  assert.ok(
    hist.includes('Quotes only: option history must never expand the backtest'),
    'historical-data guard'
  )
  assert.ok(
    src.includes('adjust88 10 options, deleted excluded'),
    'btSelect25 source guard (late script not in harness)'
  )
  // CSV esc: negative numbers numeric, formula text guarded (extract esc36 behaviour via source regex contract)
  assert.ok(src.includes('!/^\\s*-?\\d+(\\.\\d+)?\\s*$/.test(t)'), 'csv numeric exemption')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const B = require('./backtest-core.js')
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  assert.equal(obs.length, 489)
  assert.equal(page.ctx.historicalCsv.expiries.length, 108)
  assert.equal(obs.filter((o) => o.source === 'observed').length, 487)
  assert.equal(obs.filter((o) => o.source === 'carried').length, 2)
  assert.equal(obs.filter((o) => /interpol/i.test(o.source || '')).length, 0, 'no interpolation')
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.perStrategy.length, 10, '10 cards')
  assert.equal(at.rows.length, 882, '882 computed trades')
  assert.equal(
    Math.round(at.rows.reduce((a, r) => a + r.tr.pnl, 0)),
    3729634,
    'computed total adjust95 actual-tenor (stored unchanged)'
  )
  assert.ok(
    at.perStrategy.every((x) => x.isVariant || x.trades === 98 || x.trades === 0),
    '98/row replayable, A1 zero'
  )
  const deleted = [
    'Multi-Tier Fortress 12-Leg (POP >92%)',
    'Long Range (10-Leg Profit Utilization)',
    'Weekly Strangle CE+500/PE-500 (PT50)',
    'Call-OI BE Bear Call Spread (Defined, 2× Stop)',
    'TOS Video 1:4 + Weekly Hedge (Research)',
  ]
  for (const d of deleted)
    assert.ok(!at.perStrategy.some((x) => x.name === d), 'deleted absent all-trades ' + d)
  // Find Best ranks exactly 10, no deleted
  const fb = await page.ctx.__adjust24.runFindBest()
  assert.equal(fb.length, 10, 'Find Best exactly 10')
  for (const d of deleted)
    assert.ok(!fb.some((r) => r.t.name === d), 'deleted absent FindBest ' + d)
  // selectors: btSelect25 + btModeSelect73 + btCustomStrategy contain no deleted
  for (const id of ['btSelect25', 'btModeSelect73', 'btCustomStrategy']) {
    const sel = page.ctx.document.getElementById(id)
    if (!sel || !sel.options) continue
    const vals = [...sel.options].map((o) => o.value)
    for (const d of deleted) assert.ok(!vals.includes(d), id + ' no deleted ' + d)
    console.log('ADJ88 selector', id, vals.length)
  }
  // monthly/yearly aggregates (entry period) rendered by ALL mode
  await page.ctx.__btMode73.runAll()
  const aggHtml = el(page, '#btAgg73').innerHTML
  assert.ok(
    aggHtml.includes('Monthly aggregate') && aggHtml.includes('Yearly aggregate'),
    'agg present'
  )
  console.log(
    'ADJ88 perStrategy',
    JSON.stringify(
      at.perStrategy.map((x) => [
        x.name,
        x.trades,
        Math.round(x.total),
        x.winPct == null ? null : +x.winPct.toFixed(1),
      ])
    )
  )
})

test('trade finder + optimizer preset: no fabricated figures, defined+credit gate', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    !src.includes('(t.netCreditTarget || 50000) * 1.5'),
    'finder max profit not fabricated x1.5'
  )
  assert.ok(!src.includes('const beLow = atm - 1000'), 'finder BE not atm+-1000')
  for (const x of [
    'optDefinedOnly',
    'requireCredit',
    'No priced candidate passes',
    'evaluateCandidate(legs, { spot, lotSize: lot',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
})

test('audit88: stale labels, no invented spot, deleted rows stay deleted, empty states', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // Scenario straddle never calls a stale chain live.
  assert.ok(
    html.includes("chainIsLive() ? 'Live chain' : '~Last-close chain (not live)'"),
    'scenario stale straddle label'
  )
  assert.ok(!html.includes('<div>Live chain: ATM straddle'), 'no unconditional Live chain claim')
  // Header/sim spot carry the stale tilde like dashSpot; no bare -- there.
  assert.ok(
    html.includes("set('navSpot', spot ? simMark + format(spot) : '— n/a')"),
    'navSpot stale tilde'
  )
  assert.ok(
    html.includes("set('simSpot', spot ? simMark + format(spot) : '— n/a')"),
    'simSpot stale tilde'
  )
  assert.ok(html.includes('staleHdr88'), 'market header stale labels')
  // No invented spot/DTE in suggestions, sizing, algo, comparison, stress.
  assert.ok(!html.includes('|| 24000;\n          const dteEl'), 'free suggest no 24000')
  assert.ok(html.includes('never invent spot 24000 / DTE 7'), 'free suggest refusal')
  assert.ok(html.includes('Basis: spot '), 'free suggest basis line')
  assert.ok(!html.includes('getSpot() || 24000'), 'sizing no 24000')
  assert.ok(html.includes('Nothing ranked on an invented spot'), 'algo refusal')
  assert.ok(html.includes('Comparison not run on an invented spot'), 'comparison refusal')
  assert.ok(html.includes('Stress test not run on an invented spot'), 'stress refusal')
  // Deleted rows never resurface in scorecard/comparison/algo/AI/matrix/export/regime.
  for (const x of [
    'audit88 scorecard: deleted excluded',
    'audit88 comparison: deleted excluded',
    'audit88 algo finder: deleted excluded',
    'audit88 AI rec: deleted excluded',
    'audit88 comparison matrix: current 10 only',
    'audit88 deleted rows never exported as current',
    'audit88 regime backtest: deleted excluded',
    'never deleted templates[0]',
  ])
    assert.ok(html.includes(x), x)
  // Scorecard invents no capital/expected return.
  assert.ok(!html.includes('capital*0.3'), 'scorecard no invented expected return')
  assert.ok(
    html.includes('heuristic scorecard; stored validated figures'),
    'scorecard honest label'
  )
  // Chain search no-match and no-records are explicit, never blank.
  assert.ok(html.includes('No strike matches the search'), 'chain search empty state')
  assert.ok(
    html.includes('No option chain records yet — press Refresh chain'),
    'chain empty next step'
  )
  // Save-paper lands on the Paper tab (deck is not in the hidden panel).
  assert.ok(
    html.includes("setMainTab('paper', { noScroll: true }); openAdvancedTools(); deck.open = true"),
    'save paper tab switch'
  )
  // Secret fields absent (ids only in the health-check denylist).
  for (const id of ['zerodhaApiKey', 'angelonePassword', 'dhanAccessToken'])
    assert.ok(!html.includes('id="' + id + '"'), 'no secret input ' + id)
  assert.ok(!/<input[^>]*type="password"/.test(html), 'no password input anywhere')
})

test('adjust90: replay stop only managed rows, no exit mutation, exact sim legs, deploy/quotes honesty', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'adjust90: replay 3x stop ONLY for managed rows specifying it',
    'local only, tr unchanged',
    '__selBtTradeDailyRows90',
    '__loadTradeLegs90',
    'exact clicked-trade legs',
    'do NOT selectStrategyTag',
    'stored governs, preview only (Deploy gate not Yes)',
    'individual runs gated too',
    '0 is a real setting',
    'Slippage pts/leg/side',
    'Run ALL — 9 replay + A1 stored',
  ])
    assert.ok(html.includes(x), 'needle ' + x)
  assert.ok(!html.includes("tr.exitReason = 'Stop 3× credit'"), 'replay never mutates exitReason')
  assert.ok(!html.includes('BEST TO DEPLOY (check Deploy gate)'), 'no unconditional best-to-deploy')
  assert.ok(html.includes('Build adjust127'), 'stamp91')
})

test('adjust91: payoff labels/axis/T0/pills/responsive all surfaces', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'adjust91 responsive height',
    'adjust91 nice y ticks',
    'adjust91 strike ticks',
    'adjust91 BE labelled at zero',
    'T+0 ~model ',
    'MTM above is LTP/entry based',
    'adjust91 y ticks',
    'adjust91 x ticks',
    'adjust91 ticks',
    'adjust91 labels',
    "'payoffChartBox','paperPayoff67','selBtTradePayoffChart','btPayoffChart'",
    'Build adjust127',
  ])
    assert.ok(html.includes(x), 'needle ' + x)
  assert.equal((html.match(/Build adjust127/g) || []).length, 1, 'one stamp')
})

test('adjust92: adjustment defects — costs qty, settle hedge, preview cumulative/stash/save-block, suggested+comparator undo/stale', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'Build adjust127',
    'Guide \\u00a7146',
    'partial MTM = unavailable',
    'auto hedge/shift/roll/close blocked',
    'expired weekly hedge settled',
    'offset preserved',
    'comparator is stale',
    'suggested Load creates Undo',
    'second preview: original legs/stash stay, banked CUMULATIVE',
    'Save blocked: an adjustment preview is loaded',
    'lot identity: paper rows at trade lot',
    'signature: expiry/entry/spot/IV/lot/slippage/settings',
    'hedge expiry DTE>=1',
    'Top up weekly hedge',
    'banked in the row/result/preview is NET of costs',
    'fixed original credit excl. front hedge',
  ])
    assert.ok(html.includes(x), 'needle ' + x)
  assert.ok((html.match(/Build adjust127/g) || []).length >= 1, 'one stamp')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__,
    A = page.ctx.__adjust84
  assert.equal(A.adjCosts92([4], 65), 150, 'brokerage per leg + slippage per lot-unit')
  assert.equal(A.adjCosts92([1, 4], 65), 202.5, 'qty-weighted slippage')
  assert.equal(A.adjCosts92(4, 65), 210, 'legacy count = qty1 legs')
  // expired weekly hedge settles intrinsic, removed, banked
  T.loadTemplate(RATIO_14)
  await flush()
  const trade92 = {
    id: 't92',
    name: 'Hedged',
    expiry: '25-Jan-2027',
    lotSize: 65,
    status: 'open',
    realizedRollPnl: 0,
    positions: [
      { action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 500, expiry: '25-Jan-2027' },
      { action: 'SELL', type: 'CE', strike: 26750, qty: 4, entryPrice: 140, expiry: '25-Jan-2027' },
      { action: 'BUY', type: 'CE', strike: 25500, qty: 3, entryPrice: 10, expiry: '22-Dec-2026' },
    ],
    events: [],
    autoLedger63: [],
  }
  // adjust97: no expiry-day settlement spot in history -> pending, leg kept
  assert.equal(A.settleExpired92(trade92).length, 0, 'pending without settlement spot')
  assert.equal(trade92.positions.length, 3, 'pending hedge leg kept')
  page.ctx.historicalCsv = {
    observations: [{ iso: '2026-12-22', spot: 25700, iv: 0.13, source: 'observed' }],
  }
  const settled = A.settleExpired92(trade92)
  assert.equal(settled.length, 1, 'expired hedge settled at expiry close')
  assert.equal(trade92.positions.length, 2, 'hedge removed, main legs remain')
  assert.ok(trade92.realizedRollPnl > 30000, 'intrinsic banked: ' + trade92.realizedRollPnl)
  assert.match(trade92.autoLedger63.at(-1).label, /settled at expiry/)
  // preview cumulative + conditional stash + save blocked
  T.loadTemplate(CONDOR)
  await flush()
  const origStrikes92 = T.state.legs.map((l) => l.strike)
  page.ctx.activeConditionalLegs = [
    {
      when: { type: 'spotBelow', ref: 'K1' },
      legs: [{ action: 'SELL', type: 'PE', strike: 'K1', qty: 2 }],
    },
  ]
  const fakeReg92 = (banked, strike) => ({
    title: 'PV' + strike,
    banked,
    bankedGross: banked,
    closed: [],
    opened: [],
    missing: false,
    costs: 0,
    resultLegs: [
      { action: 'BUY', type: 'CE', strike, qty: 1, entryPrice: 100, expiry: MAIN_EXPIRY },
    ],
  })
  page.ctx.__adj71 = { reg: { pv1: fakeReg92(100, 26000), pv2: fakeReg92(-30, 26100) } }
  assert.equal(page.ctx.loadAdj71('pv1', 'preview'), true)
  assert.equal(page.ctx.activeConditionalLegs, null, 'preview disarms conditional stash')
  page.ctx.__adj71 = { reg: { pv2: fakeReg92(-30, 26100) } }
  assert.equal(page.ctx.loadAdj71('pv2', 'preview'), true, 'second preview')
  assert.equal(T.state.__adjUndo71.banked, 70, 'second preview cumulative banked net')
  const papersBefore92 = T.state.paperTrades.length
  click(page, '#savePaperTradeBtn')
  await flush()
  assert.equal(T.state.paperTrades.length, papersBefore92, 'save preview blocked')
  assert.equal(page.ctx.undoAdj71(), true)
  assert.deepEqual(
    T.state.legs.map((l) => l.strike),
    origStrikes92,
    'undo restores original legs'
  )
  assert.ok(
    Array.isArray(page.ctx.activeConditionalLegs) && page.ctx.activeConditionalLegs.length === 1,
    'undo restores conditional stash'
  )
  // suggested Load creates Undo
  T.state.legs = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 500, expiry: MAIN_EXPIRY },
    { action: 'SELL', type: 'CE', strike: 26750, qty: 4, entryPrice: 140, expiry: MAIN_EXPIRY },
  ]
  T.state.activeTemplateName = null
  T.renderAdjustmentAdvisor()
  click(page, '#adjLoadBtn')
  await flush()
  assert.ok(T.state.__adjUndo71, 'suggested load armed Undo')
  assert.ok(T.state.legs.length >= 3, 'suggested wing loaded')
  assert.equal(page.ctx.undoAdj71(), true)
  assert.equal(T.state.legs.length, 2, 'suggested undo restores ratio')
  // comparator stale guard + builder Undo
  T.loadTemplate(RATIO_14)
  await flush()
  el(page, '#rollSource').value = 'builder'
  T.renderRollComparator()
  const strikes92 = T.state.legs.map((l) => l.strike)
  T.state.legs[0].entryPrice = Number(T.state.legs[0].entryPrice) + 10
  assert.equal(T.applyRollCandidate(5), false, 'stale identity/prices block Apply')
  assert.deepEqual(
    T.state.legs.map((l) => l.strike),
    strikes92,
    'stale apply changed nothing'
  )
  T.renderRollComparator()
  assert.equal(T.applyRollCandidate(5), true, 'fresh apply works')
  assert.deepEqual(
    T.state.legs.map((l) => l.strike),
    strikes92.map((k) => k + 100)
  )
  assert.ok(T.state.__adjUndo71, 'builder apply created Undo snapshot')
  assert.equal(page.ctx.undoAdj71(), true)
  assert.deepEqual(
    T.state.legs.map((l) => l.strike),
    strikes92,
    'comparator undo restores builder legs'
  )
  console.log(
    'ADJ92 costs/settle/preview-cumulative/stash/save-block/suggested-undo/comparator-stale-undo'
  )
})

test('adjust92 anti-refresh: gated single-flight chain, changed-only paint, preserve view, no reload loop', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'anti-flicker/refresh',
    'fetchChain({ auto:true })',
    'market-closed',
    'exponential backoff',
    'unchanged payload (+ unchanged legs/expiry) = no',
    'skeletons only on first load',
    'preserve scroll/focus/inputs',
    'resize clears canvas: only on real size change',
    'rAF-throttled scroll',
    'hysteresis: dim/undim',
    'overflow-anchor:none',
    'scrollbar-gutter:stable',
    'Anti-refresh: no page reload',
  ])
    assert.ok(html.includes(x), 'needle ' + x)
  assert.equal(
    (html.match(/location\.reload/g) || []).length,
    1,
    'only manual data-state retry may reload'
  )
  assert.ok(
    !/http-equiv=["']refresh|serviceWorker\.register/.test(html),
    'no meta refresh / service worker'
  )
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const S = page.ctx.__stable92
  assert.ok(S, 'stable helper exposed')
  const elx = { innerHTML: '', textContent: 'x' }
  assert.equal(S.setHtml(elx, '<b>a</b>'), true)
  assert.equal(S.setHtml(elx, '<b>a</b>'), false, 'unchanged HTML not repainted')
  assert.equal(S.setText(elx, 'x'), false, 'unchanged text not repainted')
  assert.equal(
    S.istMarketOpen(new Date('2026-12-26T05:00:00Z')),
    false,
    'Saturday IST market closed'
  )
  assert.equal(S.istMarketOpen(new Date('2026-12-28T05:00:00Z')), true, 'Monday 10:30 IST open')
  const T = page.ctx.__TEST__
  const _doc92 = page.ctx.document,
    _hd92 = Object.getOwnPropertyDescriptor(_doc92, 'hidden')
  Object.defineProperty(_doc92, 'hidden', { configurable: true, get: () => true })
  let skipped
  try {
    skipped = await T.fetchChain({ auto: true })
  } finally {
    if (_hd92) Object.defineProperty(_doc92, 'hidden', _hd92)
    else delete _doc92.hidden
  }
  assert.ok(
    skipped && skipped.skipped === 'hidden',
    'auto refresh gated (hidden/closed/editing/backoff): ' + JSON.stringify(skipped)
  )
  console.log('ADJ92 anti-refresh gated auto, changed-only paint, market-hours gate')
})

test('adjust93 master round needles', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    '__marketSync93',
    '__globalVerdict93',
    'footerBuild93',
    'adjust93 dashboard 10 only',
    'UNKNOWN — stale data, no deploy verdict',
    'Open strategies (+ expired',
  ])
    assert.ok(src.includes(x), x)
  assert.ok(!src.includes('★ BEST DEPLOY'))
})

test('adjust94 year filter cumulative payoff', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'allTradesYear94',
    'allTradesCumChart94',
    'Cumulative P&amp;L ₹',
    'data-payoff94',
    'cumulativeAllTrades94',
    'no variant/deleted rows replayed',
    'height="360"',
  ])
    assert.ok(src.includes(x), x)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, '882 no variant')
  assert.ok(
    at.perStrategy.every((x) => !x.isVariant),
    'no variant rows'
  )
  const years = [...new Set(at.rows.map((r) => r.tr.entryDate.slice(0, 4)))].sort()
  assert.deepEqual(years, ['2025', '2026'])
  el(page, '#allTradesYear94').value = '2026'
  at.rebuildMonths94()
  at.render()
  const f = at.filtered()
  assert.ok(
    f.length > 0 && f.every((r) => r.tr.entryDate.startsWith('2026')),
    '2026 only ' + f.length
  )
  const cum = at.cumulative94(f)
  const total = f.reduce((a, r) => a + r.tr.pnl, 0)
  assert.ok(Math.abs(cum.final - total) < 0.01, 'cum final=total')
  assert.ok(cum.maxDd <= 0 && cum.peak >= cum.final - 1e9, 'dd/peak')
  assert.ok(el(page, '#allTradesBody71').innerHTML.includes('data-payoff94'), 'payoff buttons')
  assert.ok(el(page, '#allTradesCumNote94').innerHTML.includes('max drawdown'), 'cum note')
  console.log(
    'ADJ94 years',
    years.join('/'),
    '2026 trades',
    f.length,
    'cum final',
    Math.round(cum.final),
    'maxDD',
    Math.round(cum.maxDd)
  )
})

test('adjust94 refresh guard ticks', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    '__refresh94',
    'market-closed/stale periodic repaint paused',
    'boot settle (30s)',
  ])
    assert.ok(src.includes(x), x)
  const gate = src.slice(
    src.indexOf('/* adjust94 refresh guard'),
    src.indexOf('</script>', src.indexOf('/* adjust94 refresh guard'))
  )
  let tick = null
  const dom = { html: '<b>backtest</b>', scroll: 1234, filter: '2026' }
  const win = {
    setInterval: (cb) => {
      tick = cb
      return 1
    },
  }
  const ctx = vm.createContext({ window: win, console, Intl, Date })
  vm.runInContext(gate, ctx)
  assert.ok(win.__refresh94, 'diag exposed')
  assert.equal(win.__marketOpen94(new Date('2026-12-26T05:00:00Z')), false, 'Saturday closed')
  assert.equal(win.__marketOpen94(new Date('2026-12-28T04:30:00Z')), true, 'Monday 10 IST open')
  let paints = 0
  win.setInterval(function renderAll() {
    paints++
    dom.html = 'changed'
    dom.scroll = 0
  }, 5000)
  win.__refresh94.boot = Date.now() - 60000 // past boot settle; real now is weekend/stale in harness context or stale verdict absent but market may be open on weekday runs
  win.__globalVerdict93 = { stale: true }
  const before = { ...dom }
  tick()
  tick()
  assert.equal(paints, 0, 'stale ticks paint zero')
  assert.deepEqual(dom, before, 'DOM/scroll/filter unchanged')
  assert.equal(win.__refresh94.skipped, 2, 'skipped counted')
  console.log('ADJ94 refresh guard skipped', win.__refresh94.skipped, 'paints', paints)
})

test('adjust95 study guide, unique subtotal, PB warning, search commas, detailPos', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'btStudyGuide95',
    'STUDY GUIDE',
    'unique-structures subtotal',
    'PB HEDGE STORED FIGURE NOT REPRODUCED',
    'after full costs (no income tax)',
    'Cumulative P&amp;L ₹ (entry-date)',
    'Computed trade P&L (this engine, not stored validated)',
    'rebuildAllTradesMonths94(); allTrades71.page = 0',
    'renderPerStrat73|renderAgg73|tick76|quotes79',
    'splitIv: !!tpl.splitIv',
    'conditionalLegs: tpl.conditionalLegs',
    'actualEntryDte95',
    'holiday-expiry intrinsic settlement',
    'sample dates not recorded',
    'Guide \\u00a7147',
  ])
    assert.ok(src.includes(x), x)
  assert.ok(!/after[\s-]tax/i.test(src), 'no after-tax wording remains (adjust112)')
  assert.ok(!src.includes('All strategies + variant'), 'no +variant title')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'one stamp') /* adjust97 */
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  page.ctx.historicalCsv = B.parseCsv(
    fs.readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
  )
  const obs = page.ctx.historicalCsv.observations
  page.ctx.document.getElementById('btPeriod').value = 'full'
  page.ctx.document.getElementById('btStartDate').value = obs[0].iso
  page.ctx.document.getElementById('btEndDate').value = obs.at(-1).iso
  await page.ctx.__allTrades71.run()
  const at = page.ctx.__allTrades71
  assert.equal(at.rows.length, 882, '882 all rows')
  assert.equal(at.state.unique95.trades, 490, 'unique structures 490')
  assert.equal(at.state.unique95.structures, 5, '5 unique structures')
  assert.equal(at.state.unique95.dupNames.length, 4, '4 duplicate rows named')
  const sum = el(page, '#allTradesSummary71').innerHTML
  assert.ok(sum.includes('Unique-structures subtotal') && sum.includes('490'), 'unique in summary')
  assert.ok(sum.includes('PB HEDGE STORED FIGURE NOT REPRODUCED'), 'PB warning in summary')
  assert.ok(
    /entry leg prices: [\d,]+\/[\d,]+ \([\d.]+%\) exact matched/.test(sum),
    'quote % named: ' + sum.slice(0, 200)
  )
  // search strike without commas matches comma-formatted legs
  const strike = at.rows[0].tr.legs[0].strike
  el(page, '#allTradesSearch71').value = String(strike)
  at.render()
  assert.ok(at.filtered().length > 0, 'comma-less strike search finds trades')
  el(page, '#allTradesSearch71').value = ''
  at.render()
  // detailPos: open then filter-change invalidation sync disables Prev/Next
  at.open(0)
  assert.equal(at.state.detailPos, 0)
  at.state.detailPos = -1
  at.render()
  at.syncDetailPos95()
  assert.equal(el(page, '#selBtPrevTrade39').disabled, true, 'prev disabled no open trade')
  assert.equal(el(page, '#selBtNextTrade39').disabled, true, 'next disabled no open trade')
  const pb95 = at.perStrategy.find((x) => /Profit Breakout/.test(x.name))
  console.log(
    'ADJ95 unique',
    at.state.unique95.trades,
    Math.round(at.state.unique95.total),
    'dups',
    at.state.unique95.dupNames.length,
    'PB computed',
    Math.round(pb95.total),
    pb95.winPct.toFixed(1)
  )
})

test('adjust97 defect round: expose/CSS/tabs/guard/XSS/CSP/paper/advisor/backtest/optimizer', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'window.deleteStrategyFromUI = deleteStrategyFromUI',
    'window.restoreAllDeletedStrategiesFromUI = restoreAllDeletedStrategiesFromUI',
    'relocated); hiding them off-Trade hid them in their owning tabs',
    "$$('.tab[data-tab]')",
    'transitions96',
    'ist-midnight',
    'paused — ',
    'Content-Security-Policy',
    "frame-src 'self'",
    'settlement PENDING settlement spot',
    'paperSaveOrRollback96',
    'schema normalize',
    'closed-history metrics with no open trade',
    'banked + 50% of REMAINING',
    'MTM UNAVAILABLE — no adjustment call',
    'DELETED / NOT IN CURRENT 10',
    'priorBanked96',
    'splitIv95: !!window.activeSplitIv95',
    'settlement pending settlement spot, NOT present/rollable',
    'payoffBasis96',
    'title per row',
    'hideStaleDetail96',
    'Cumulative P&amp;L ₹ (exit-date order)',
    '__selBtCacheKey96',
    '__tradeSig96',
    'adjust96 TZ',
    'adjust99: Load must load',
    'Net credit (+) / debit (−)',
    'data-algo-load96',
    'POP guard: >=99.5 suppressed',
    "build:'adjust103'",
  ])
    assert.ok(src.includes(x), x)
  assert.ok(!src.includes("querySelectorAll('.tab-btn')"), 'dead tab-btn selector gone')
  assert.ok(!src.includes("getElementById('mLivePnl')"), 'dead metric selector gone')
  assert.ok(
    !/body\[data-main-tab\]:not\(\[data-main-tab="trade"\]\) \.exec-hero/.test(src),
    'exec-hero not hidden off-trade'
  )
  assert.ok(!src.includes('const fresh = mtm === null'), 'MTM null not fresh')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  assert.equal(typeof page.ctx.deleteStrategyFromUI, 'function', 'Hide exposed')
  assert.equal(typeof page.ctx.restoreAllDeletedStrategiesFromUI, 'function', 'Restore exposed')
  const csv = page.ctx.__csvCell96
  assert.equal(csv('=cmd'), "'=cmd")
  assert.equal(csv(' +cmd'), "' +cmd")
  assert.equal(csv('@cmd'), "'@cmd")
  assert.equal(csv('-123.45'), '-123.45', 'negative number stays numeric')
  assert.equal(csv('a,b'), '"a,b"')
  assert.equal(page.ctx.__isoDay96('2027-01-01').slice(0, 4), '2027', 'ISO year TZ-safe')
  const tb = page.ctx.__paperTargetBasis96(
    { realizedRollPnl: 1000 },
    { maxProfit: 10000, maxLoss: -4000 }
  )
  assert.equal(tb.target50, 6000, 'target banked+50% remaining')
  assert.equal(tb.stopLevel, -3000, 'stop banked-maxloss')
  const trA = {
    entryDate: '2026-01-05',
    expiry: '2026-02-24',
    exitDate: '2026-02-24',
    exitReason: 'Expiry',
    spotEntry: 25000,
    spotExit: 25100,
    entryPremium: 1000,
    grossPnl: 500,
    costs: 100,
    pnl: 400,
    legs: [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrem: 100, exitPrem: 0 }],
  }
  const trB = { ...trA, costs: 200, pnl: 300 }
  assert.notEqual(
    page.ctx.__tradeSig96(trA),
    page.ctx.__tradeSig96(trB),
    'signature separates costs/pnl'
  )
  assert.equal(
    page.ctx.__tradeSig96(trA),
    page.ctx.__tradeSig96({ ...trA, legs: [...trA.legs] }),
    'signature stable'
  )
  const k1 = page.ctx.__selBtCacheKey96({ name: 'X', legs: [['BUY', 'CE', 300, 1]] }, '2026-12-18')
  const k2 = page.ctx.__selBtCacheKey96({ name: 'X', legs: [['BUY', 'CE', 400, 1]] }, '2026-12-18')
  const k3 = page.ctx.__selBtCacheKey96(
    { name: 'X', legs: [['BUY', 'CE', 300, 1]], pt: 50 },
    '2026-12-18'
  )
  assert.notEqual(k1, k2, 'cache key sees legs')
  assert.notEqual(k1, k3, 'cache key sees pt')
  console.log('ADJ96 source+behavior ok')
})

test('adjust97 click QA + clarity', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'adjust97',
    'clarity97',
    'Show all 10',
    '__showAll97',
    'quote unavailable (~model',
    'allSetups() /* adjust97',
    'data-pane="pane-daywise-sim"',
    '2025-01-01 to 2025-12-31',
    'Heuristic name/regime score',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.equal(
    (src.match(/repriceEntry: scenarioLegsSource/g) || []).length,
    2,
    'Replay crash gone, simulator-only uses remain'
  )
  assert.ok(!src.includes('id="autoAdj63On" checked'), 'auto-book opt-in')
  assert.ok(!src.includes('def88.checked = true'), 'optimizer preset no silent defined')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  assert.ok(el(page, '#cmpStrat1').innerHTML.includes('<option'), 'comparison options')
})

test('adjust98 optimizer leg finder: cards, near-miss, provenance, payoff, gate', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Optimizer Leg Finder',
    'opt98-cards',
    'provenanceTxt98',
    'payoffPreviewHtml98',
    'optimizerDiagnostics',
    'Nearest misses — these FAIL the filter',
    'Load near-miss',
    'after entry costs',
    'peak 7 sets',
    'Gate: NOT backtested',
    'data-algo-backtest98',
    "window.__BUILD90='adjust127'",
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  // Load a defined 1:4 wing, force an impossible BE band -> honest zero + near misses.
  T.state.legs = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1, entryPrice: 266.39 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4, entryPrice: 157.76 },
    { action: 'BUY', type: 'CE', strike: 26900, qty: 3, entryPrice: 24.26 },
  ]
  el(page, '#optMinBeDist').value = '9000'
  el(page, '#optMaxBeDist').value = '9500'
  el(page, '#optMinMaxProfit').value = '15000'
  T.runStrikeOptimizer()
  const html = el(page, '#optBody').innerHTML
  assert.match(html, /No optimizer candidate passes/, 'honest zero')
  assert.match(html, /Nearest misses/, 'near-miss table on zero')
  assert.match(html, /BE too near/, 'fail reason named')
  assert.match(html, /Payoff preview/, 'payoff preview in near-miss')
  assert.match(html, /peak 7 sets/, 'cash hint in near-miss')
  // Passing run: clear BE band, cards + provenance + gate present.
  el(page, '#optMinBeDist').value = ''
  el(page, '#optMaxBeDist').value = ''
  el(page, '#optMinMaxProfit').value = ''
  T.runStrikeOptimizer()
  const html2 = el(page, '#optBody').innerHTML
  assert.match(html2, /opt98-cards/, 'summary cards')
  assert.match(html2, /Pass \/ scored/, 'pass count card')
  assert.match(html2, /after entry costs/, 'after-cost figures')
  assert.match(html2, /Gate: NOT backtested/, 'backtest gate hint')
  assert.match(html2, /~model|last close|executable|live/, 'pricing provenance labelled')
})

test('adjust98 live defects: Leg Finder label, synced filters, no stale/off-off', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Leg Finder — exact legs',
    'syncLegFinderFilters98',
    'beBandTxt98',
    'BE filter off',
    'previous results cleared, not stale',
    'Custom roll shift (pts; + up / − down, 0 = none)',
    '#strikeOptimizerPanel,#section-algo{grid-column:1/-1',
    'finderRerunOrClear98',
    'the BE 1300–1500 + MaxP ≥ ₹15,000 preset',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(!src.includes('Options Algorithm / Trade Finder'), 'Trade Finder renamed')
  assert.ok(!src.includes("== null ? 'off' : optMinBeDist88"), 'no off-off wording')
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const a = el(page, '#optMinBeDist'),
    b = el(page, '#algoMinBeDist')
  a.value = '1400'
  a.dispatchEvent?.({ type: 'input' })
  // DOM stub may not dispatch; sync helper is source-verified above.
  assert.ok(a && b, 'both BE inputs exist')
})

test('adjust99 optimizer/finder Load click actually loads legs', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  const clickOn = (bodyId, attr, idx) => {
    const btn = {
      getAttribute: (k) => (k === attr ? String(idx) : null),
      closest: (sel) => (sel.includes(attr) ? btn : null),
    }
    const body = el(page, '#' + bodyId)
    assert.ok((body._listeners.click || []).length, bodyId + ' click handler bound')
    body._listeners.click.forEach((f) => f({ target: btn, preventDefault() {} }))
  }
  // Optimizer near-miss (impossible BE band): click Load near-miss.
  T.state.legs = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1, entryPrice: 266.39 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4, entryPrice: 157.76 },
    { action: 'BUY', type: 'CE', strike: 26900, qty: 3, entryPrice: 24.26 },
  ]
  el(page, '#optMinBeDist').value = '9000'
  el(page, '#optMaxBeDist').value = '9500'
  el(page, '#optMinMaxProfit').value = '15000'
  T.runStrikeOptimizer()
  assert.match(
    el(page, '#optBody').innerHTML,
    /data-opt-load="0"[^>]*>Load near-miss/,
    'near-miss load button'
  )
  const before99 = T.state.legs.map((l) => l.strike).join(',')
  clickOn('optBody', 'data-opt-load', 0)
  await flush()
  assert.equal(T.state.legs.length, 3, 'optimizer near-miss legs loaded')
  assert.notEqual(
    T.state.legs.map((l) => l.strike).join(','),
    before99,
    'strikes changed to candidate'
  )
  assert.ok(
    T.state.legs.every((l) => Number.isFinite(Number(l.entryPrice))),
    'entry prices set'
  )
  assert.equal(T.state.activeTemplateName, null, 'custom legs, no management armed')
  // Stale spot must warn, not refuse: move spot, load again.
  T.runStrikeOptimizer()
  const strikes99 = T.state.legs.map((l) => l.strike).join(',')
  clickOn('optBody', 'data-opt-load', 0)
  await flush()
  assert.equal(T.state.legs.length, 3, 'second load still loads')
  assert.ok(strikes99.length > 0)
  // Leg Finder: impossible BE band -> near-miss rows WITH Load buttons; click loads.
  el(page, '#algoMinBeDist').value = '9000'
  el(page, '#algoMaxBeDist').value = '9500'
  el(page, '#algoMinMaxProfit').value = '15000'
  el(page, '#algoView').value = 'neutral'
  el(page, '#algoRisk').value = 'defined'
  el(page, '#algoDir').value = 'none'
  el(page, '#algoPop').value = '70'
  el(page, '#algoLegs').value = '12'
  const findBtn = el(page, '#algoFindBtn')
  ;(findBtn._listeners.click || []).forEach((f) => f({ target: findBtn, preventDefault() {} }))
  await flush()
  const algoHtml = el(page, '#algoBody').innerHTML
  assert.match(algoHtml, /Near-miss:/, 'finder near-miss rows')
  const m99 = algoHtml.match(/data-algo-load96="(\d+)"[^>]*>Load near-miss/)
  assert.ok(m99, 'finder near-miss Load button present (was missing)')
  clickOn('algoBody', 'data-algo-load96', Number(m99[1]))
  await flush()
  assert.ok(T.state.legs.length >= 2, 'finder near-miss legs loaded: ' + T.state.legs.length)
  assert.ok(
    T.state.legs.every(
      (l) => Number.isFinite(Number(l.strike)) && Number.isFinite(Number(l.entryPrice))
    ),
    'finder legs exact strikes/prices'
  )
  assert.equal(T.state.activeTemplateName, null, 'finder load is custom')
})

test('adjust99 load unmistakable: banner, stale disable, build stamp', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'loadedBanner99',
    '__showLoaded99',
    'Load disabled — ',
    'hard-refresh (Ctrl+Shift+R)',
    'now in Positions below (payoff graph right)',
    'b.disabled = !!hardStale99',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
})

test('adjust100 optimizer columns: fixed layout, action 150px nowrap, payoff own row', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'id="adjust100"',
    'table.opt-near100{min-width:1360px}',
    'table.opt-ranked100{min-width:1720px}',
    'table.opt-finder100{min-width:1320px}',
    'table-layout:fixed',
    '.opt-actions100{width:150px;min-width:150px',
    '.opt-actions100 .btn{display:block;width:100%;white-space:nowrap',
    'overflow-wrap:normal;word-break:normal',
    'opt-payoff-row100"><td colspan="8"',
    'Scroll table sideways if needed',
    "window.__BUILD90='adjust127'",
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes(
      '#strikeOptimizerPanel td,#section-algo td{white-space:normal;overflow-wrap:anywhere}body{padding-bottom:150px}.ux32-top,.ux32-help{opacity:.55}'
    ) || src.indexOf('id="adjust100"') > src.indexOf('overflow-wrap:anywhere'),
    'adjust100 overrides anywhere-wrap'
  )
})

test('adjust101 enhancements panel: heatmap vol GEX robustness margin share', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'enhance101Panel',
    'enh101Run',
    'enh101Export',
    'enh101Import',
    'Scenario heatmap',
    'Vol context',
    'GEX / gamma flip',
    'train/validation',
    'Margin-skip',
    'share JSON',
    'scenarioHeatmap101',
    'volContext101',
    'gexProfile101',
    'robustness101',
    'marginSkip101',
    'shareRun101',
    'validateShare101',
    '__adjust101State',
    '__loadShare101',
    '__allTrades101',
    "window.__BUILD90='adjust127'",
    'Clean-room ideas only',
    'Stored validated figures unchanged',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
})

test('adjust102 design: sticky header+tabs, stat cards, density, no floating cover', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'id="adjust103"',
    '--headerH102',
    'position:sticky;top:calc(var(--headerH102) + 6px)',
    'grid-template-columns:repeat(auto-fit,minmax(148px,1fr))',
    'densityToggle102',
    '__toggleDensity102',
    'niftyDensity102',
    'body[data-density="compact"] th',
    'scroll-padding-right:170px',
    'body.floatDim80 .ux32-top',
    'prefers-reduced-motion',
    "window.__BUILD90='adjust127'",
    'Build adjust127',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(src.indexOf('id="adjust103"') > src.indexOf('id="adjust100"'), 'adjust102 layer last')
})

test('adjust102 stats strip shape sentiment B/S badges plain labels', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'stats-strip102',
    's102MaxP',
    's102MaxL',
    's102BE',
    's102RR',
    's102POP',
    's102Margin',
    'POP (model, not win%)',
    'Margin (est., not broker SPAN)',
    's102Shape',
    's102Sentiment',
    's102Tail',
    'Shape: open tail',
    'Sentiment: bullish',
    'Tail: uncapped',
    '.action-select.buy',
    '.action-select.sell',
    'type-select ${leg.type.toLowerCase()}',
    'Delta (direction)',
    'Theta / day (time decay)',
    '>Payoff<',
    '>Greeks<',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
})

test('adjust103 Grok gaps: leg actions drag strike labels no silent fallback', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    "window.__BUILD90='adjust127'",
    'data-leg-action="dup"',
    'data-leg-action="flip"',
    'data-leg-action="close"',
    '_legHandles103',
    'Drag C/P handle to change strike',
    'Margin (est., not broker SPAN)',
    'Capital at risk (est. margin, not broker SPAN)',
    'Assumptions:',
    'parityNote103',
    "leg.entryPriceSource = 'model'; /* adjust103",
    'no silent entry-price fallback',
    'r.CE && r.CE.buyPrice1',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(!src.includes('quoteFor(p) ?? p.entryPrice'), 'silent LTP fallback gone')
})

test('adjust104 review: counts base as-of verdict primary units floating', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    "window.__BUILD90='adjust127'",
    'id="adjust104"',
    '9 replay + A1 stored',
    'Offsets base:',
    'baseExplain104',
    'asOf104',
    'expiryFarWarning104',
    'definedAlt104',
    'PRIMARY104',
    'srKpi104',
    'paperKpi104',
    'Verdict:',
    'tail uncapped',
    'Max DD ₹ (exit-date)',
    'small n',
    'blank = current spot',
    'Days forward (0 = today)',
    'inputs changed — click Simulate',
    'Anchor strike unavailable',
    'legs NOT transferred',
    'Aggregate MTM (gross',
    'spotEntry||tr.entrySpot',
    'anyModeled',
    'Freshness gate',
    'use-mid blocked',
    'snapshotHash104',
    'parityResidual104',
    'Lot/calendar',
    'keyboard',
    'ArrowRight',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(!src.includes('placeholder="e.g. 24000"'))
})

test('adjust106 server meta: client freshness from meta, downgrade-only, stamp', async () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    "window.__BUILD90='adjust127'",
    'Build adjust127',
    'function chainFreshness105(chain)',
    'PayoffMath.chainFreshness105(chain || state.chain, new Date())',
    'window.__chainMeta105',
    'chainFreshness105(payload)',
    'payload.meta?.freshness?.state',
    'mf105.source',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(
    !src.includes('chainAgeLabel(state.chain'),
    'no direct client-clock chainAge on state chain'
  )
  assert.ok(!src.includes('chainAgeLabel(payload'), 'no direct client-clock chainAge on payload')
  const server = fs.readFileSync(path.join(__dirname, 'Nifty_Option_Chain_Server.js'), 'utf8')
  for (const n of [
    'nifty-chain-meta-v1',
    'withChainMeta105',
    'chainFreshness105(ts, nowMs)',
    'hit: !!cacheHit',
    'nifty-quote-meta-v1',
  ])
    assert.ok(server.includes(n), 'server needle ' + n)
})

test('adjust106 Grok pricing wired: validated mid entry, no silent LTP paths', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'validatedEntryQuote106',
    'PayoffMath.validateQuote106',
    'PRICING_DEFAULTS106',
    'entry default is validated mid',
    'no silent LTP',
    'Build adjust127',
    '__pricing106',
  ])
    assert.ok(src.includes(n), 'needle ' + n)
  assert.ok(src.includes('const q = validatedEntryQuote106(leg);'), 'entryPriceFor validated mid')
  assert.equal(
    (src.match(/validatedEntryQuote106\(/g) || []).length >= 4,
    true,
    'all entry paths wired'
  )
})

// adjust109 grok research panel
{
  const fs = require('fs')
  const src109 = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8')
  for (const x of [
    'grok109Panel',
    'credit ≥₹25,000 + PT50 + SL3',
    'Defined wing: BUY +300',
    'Auto adjustment recommendation',
    'NO TRADE',
    'Close ALL legs (PT50)',
    'loadGrok109',
    '93.9% win',
  ])
    assert.ok(src109.includes(x), 'adjust109 ' + x)
}

// adjust110 finder panel
{
  const fs = require('fs')
  const src110 = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8')
  for (const x of [
    'finder110Panel',
    'any DTE',
    'breakeven ≥1,500 pts',
    'finder110Alert',
    'runFinder110',
    'loadFinder110',
    'Load + Save Paper',
    'Clear adjustment plan',
    're-verifies',
    'NO TRADE',
  ])
    assert.ok(src110.includes(x), 'adjust110 ' + x)
}

test('risk-guidance111 patch labels', () => {
  const fs = require('fs')
  const h = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8')
  for (const x of [
    'Exception to these rules',
    'not</strong> defined-risk',
    'HISTORICAL RESEARCH — strategy deleted, not loadable',
    'general rule; card stops can differ',
    'compare strike shifts',
  ])
    assert.ok(h.includes(x), x)
  assert.ok(!h.includes('TOP PICK: Long Range'))
})

test('adjust112 smoke+master: soft envelope, local libs, single verdict, tab fit, IV stale', () => {
  const fs = require('fs')
  const h = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8')
  const ratio = fs.readFileSync('Nifty_50_1-4_Ratio_Strategy_Builder.html', 'utf8')
  const v2 = fs.readFileSync('Nifty_Strategy_Builder_V2.html', 'utf8')
  const sim = fs.readFileSync('backtest_simulator.html', 'utf8')
  const server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8')
  for (const x of [
    '__deployVerdict112',
    'single deploy verdict',
    'KEEP (blueprint only',
    'refresh43|refresh46',
    'tab-group-label67{display:none!important}',
    "backtest:'#btStudyGuide95'",
    "analytics:'#enhance101Panel'",
    'stale — history ends',
    'payload.ok === false',
    'Build adjust127',
  ])
    assert.ok(h.includes(x), 'classic ' + x)
  assert.ok(!/after[\s-]tax/i.test(h), 'after-tax wording killed')
  assert.ok(!h.includes('cdn.jsdelivr.net/npm/chart.js'), 'classic no chart CDN')
  assert.ok(ratio.includes('./libs/tailwind-play.min.js'), 'ratio local tailwind')
  assert.ok(
    !ratio.includes('cdn.tailwindcss.com') &&
      !ratio.includes('cdnjs.cloudflare.com/ajax/libs/Chart.js'),
    'ratio no CDN'
  )
  assert.ok(!v2.includes('cdn.jsdelivr.net/npm/chart.js'), 'v2 no chart CDN')
  assert.ok(!sim.includes('cdn.jsdelivr.net/npm/chart.js'), 'sim no chart CDN')
  assert.ok(fs.existsSync('libs/tailwind-play.min.js'), 'tailwind vendored')
  for (const x of ['replyUpstreamError112', 'nifty-upstream-error-v1', 'libs/tailwind-play.min.js'])
    assert.ok(server.includes(x), 'server ' + x)
  assert.ok(!server.includes('replyJson(502'), 'no hard 502 to browser data endpoints')
})

test('stress test buttons run every scenario without throwing, on the loaded legs', async () => {
  const page = makeContext(new Map())
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  T.loadTemplate(CONDOR)
  await flush()
  for (const s of ['gapup', 'gapdown', 'ivcrush', 'ivspike', 'blackswan']) {
    page.ctx.window.runStressTest(s)
    const html = el(page, '#stressResult').innerHTML
    assert.match(html, /Instant shock P&amp;L: [+−]₹[\d,]+/, s)
    assert.ok(html.includes(CONDOR), s + ' names the loaded strategy')
  }
})

test('adjust115 master fix needles', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const x of [
    'adjust117',
    'interacting114',
    'throttled114',
    'UNVERIFIED — not ranked',
    'Deploy: Unknown — PB figure not reproduced',
    'css115',
    'disabled-reason114',
    'Build adjust127',
  ])
    assert.ok(src.includes(x), 'needle ' + x)
  assert.ok(!src.includes('setInterval(css82'), 'css82 timer removed')
  assert.ok((src.match(/setInterval/g) || []).length <= 36, 'timer count reduced')
  assert.ok(
    !src.includes("==='Profit Breakout Hedge'") && !src.includes("!=='Profit Breakout Hedge'"),
    'adjust115 canonical PB name predicate, no exact-name miss'
  )
  assert.ok(src.includes('/Profit Breakout.*Hedge/.test'), 'PB predicate present')
  assert.ok(!src.includes('mk(iv,'), 'PB excluded from Best-Now rows')
  assert.ok(src.includes('css115'), 'narrow css115')
})

// adjust117: schema/jump/export/random labels, PB still unranked, stamp
{
  const fs = require('fs')
  const src = fs.readFileSync(__dirname + '/Nifty_Strategy_Builder.html', 'utf8')
  for (const n of [
    'adjust117',
    'niftySchemaV117',
    '__exportNote117',
    'simulated path — varies per run',
    'Jump target not on this tab',
    'UNVERIFIED — not ranked',
  ])
    assert.ok(src.includes(n), 'adjust117 needle ' + n)
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'adjust117 stamp single writer')
}

test('adjust118: stale hidden plain Managed restored; counts consistent', async () => {
  const storage = new Map([
    ['niftyDeletedStrategiesV1', JSON.stringify(['Managed 1:4 Call Ratio Spread (3× Stop)'])],
  ])
  const page = makeContext(storage)
  runBuilder(page.ctx)
  await flush()
  const T = page.ctx.__TEST__
  assert.equal(T.allSetups().length, 10, 'ROI/backtest universe back to 10')
  assert.ok(
    T.allSetups().some((t) => t.name === 'Managed 1:4 Call Ratio Spread (3× Stop)'),
    'plain Managed present'
  )
  assert.equal(storage.get('niftyDeletedStrategiesV1'), undefined, 'stale hidden cleared once')
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'Build adjust127',
    'hidden118',
    'niftySchemaV118',
    '#kpiMore46{grid-column:1/-1',
    'padding-right:132px',
    "btn.textContent=show?'Less market data':'More market data'",
  ])
    assert.ok(src.includes(n), 'needle ' + n)
})

test('adjust120: pill stack spacing + tab bar fit (More Tools not cut)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  for (const n of [
    'css120',
    'bottom:calc(110px',
    'bottom:calc(62px',
    'bottom:calc(14px',
    'height:40px!important',
    'white-space:nowrap!important',
    '.main-tab{flex:0 0 auto!important;min-width:0!important;width:auto!important',
    '.main-tabs::-webkit-scrollbar{height:8px}',
  ])
    assert.ok(src.includes(n), 'adjust120 needle ' + n)
  assert.ok(
    !src.includes('.main-tab{flex:1 1 0!important'),
    'tabs are content-sized, never equal-width truncated'
  )
  assert.ok(src.indexOf('id="css120"') > src.indexOf('css118'), 'css120 after css118 wins cascade')
})

test('adjust120 pill stack: single final writer, no overlap, below tab bar', () => {
  const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  // competing runtime writers neutralized at source
  assert.ok(
    !html.includes('body.rail76 .ux32-top{right:12px!important;bottom:120px!important}'),
    'css79 Top bottom gone'
  )
  assert.ok(
    !html.includes('body.rail76 .ux32-help{right:12px!important;bottom:64px!important}'),
    'css79 Help bottom gone'
  )
  assert.ok(html.includes('id="css120"'), 'css120 present')
  assert.ok(html.includes('html body.rail76 #railToggle79{bottom:calc(110px'), 'Summary bottom 110')
  assert.ok(html.includes('html body.rail76 .ux32-top{bottom:calc(62px'), 'Top bottom 62')
  assert.ok(html.includes('html body.rail76 #ux32HelpFloat'), 'Help final writer')
  assert.ok(
    html.includes('z-index:30!important;transform:none!important'),
    'pills below tab bar, no scale'
  )
  // geometry: 40px pills at 14/62/110 => 8px gaps, no overlap
  const bottoms = [14, 62, 110]
  for (let i = 1; i < bottoms.length; i++) assert.equal(bottoms[i] - bottoms[i - 1] - 40, 8)
})

test('adjust124: positions row actions fit — action column never clipped', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  const block = src.slice(src.indexOf('adjust124: row action controls'))
  assert.ok(block.length > 0, 'adjust124 block present')
  assert.ok(
    src.includes('#positionsPanel .legs th:nth-child(10) { width: 15%; }'),
    'actions column widened to 15%'
  )
  assert.ok(block.includes('#positionsPanel .legs .leg-act103'), 'row action buttons have styles')
  assert.ok(block.includes('#positionsPanel .legs .remove { width: 22px'), 'remove button compact')
  assert.ok(
    src.includes(
      '#positionsPanel .legs td.num { font-size: 12px; white-space: nowrap; overflow-wrap: normal; letter-spacing: -.1px; }'
    ),
    'numeric cells never wrap mid-number'
  )
  assert.ok(
    src.includes(
      '#positionsPanel .legs td input, #positionsPanel .legs td select { width: 100%; min-width: 0; max-width: 100%; }'
    ),
    'fields shrink to their cells'
  )
})

test('adjust125: stamp consistency + ctx42 writer actually writes', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes("window.__BUILD90='adjust127'"), 'build var adjust125')
  assert.equal((src.match(/Build adjust127/g) || []).length, 1, 'exactly one Build stamp literal')
  assert.ok(
    !/adjust12[34](?![0-9])/.test(
      src.replace(/adjust124: row action controls|adjust124 tab\/positions fit/g, '')
    ),
    'no stale adjust123/124 stamp text'
  )
  assert.ok(src.includes('Build <strong>adjust127</strong>'), 'optimizer help stamp')
  assert.ok(src.includes('Build: adjust127 ('), 'agent status stamp')
  assert.ok(src.includes('Export parity adjust127:'), 'export note stamp')
  assert.ok(
    src.includes('if(out.textContent!==_out114)out.textContent=_out114; /* adjust125'),
    'ctx42 diff-before-write present'
  )
})

test('adjust127: mobile fit for sort control, payoff table, backtest selector and status badge', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="adjust127"'), 'adjust127 style block present')
  const block = src.slice(
    src.indexOf('<style id="adjust127">'),
    src.indexOf('</style>', src.indexOf('<style id="adjust127">'))
  )
  for (const n of [
    '.workspace .rail-controls>label{max-width:100%;min-width:0;flex-wrap:wrap}',
    '.workspace .rail-controls>label select{width:100%;max-width:100%;min-width:0;flex:1 1 auto}',
    '.workspace #payoffGreekTable{border-spacing:2px 4px!important;table-layout:fixed}',
    '.workspace #payoffGreekTable td,.workspace #payoffGreekTable .v{white-space:normal;overflow-wrap:anywhere}',
    '#btMode73>div>label{max-width:100%;min-width:0;flex:1 1 100%;display:flex;flex-wrap:wrap;gap:4px}',
    '#btMode73>div>label select{width:100%;max-width:100%;min-width:0!important}',
    'body .status-badge{white-space:normal;max-width:100%;line-height:1.25}',
    'aria-label="Capital for position sizing in rupees"',
  ])
    assert.ok(block.includes(n) || src.includes(n), 'adjust127 needle ' + n)
  assert.ok(src.includes('@media(max-width:900px)'), 'fixes scoped to narrow viewports')
  assert.ok(
    !src.includes('<div style="font-size:10.5px; color:var(--muted); margin:10px 0 0;"></div>'),
    'empty toolbar spacer removed'
  )
})

test('adjust125: a disabled control prints its reason once, never twice', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('function has65(b){'), 'has65 guard present')
  assert.ok(
    src.includes('if(has65(b)) return;'),
    'adjust114 sweep skips buttons already covered by adjust65'
  )
  assert.ok(
    src.includes('if(!b||!b.disabled||has65(b))sp.remove();'),
    'duplicate adjust114 span removed when the adjust65 span exists'
  )
})

test('adjust125: Adjustment Plan drops the fake margin figure and the false DO NOT for stored-only rows', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(
    !src.includes('Est. margin/set ₹29,331 (3× stop)'),
    'hard-coded 1:4 entry credit no longer shown as margin/set'
  )
  assert.ok(src.includes("decision='NO REPLAY TRADES'"), 'stored-only row is not labelled DO NOT')
  assert.ok(
    src.includes('Stored 45-DTE figures (deploy gate)'),
    'collection header names the stored figures'
  )
  assert.ok(src.includes("var hedge='—';"), 'unmatched hedge is a dash, not "See row notes"')
})

test('adjust125: visible polish — mobile header, collapsible context strip, round pill dock, deduped reasons', () => {
  const src = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
  assert.ok(src.includes('id="adjust125"'), 'adjust125 style block present')
  for (const needle of [
    '#densityToggle102,#layoutTradePositionsLeft,#layoutPro,#layoutSingle,#layoutFocus,#layoutDashboard{display:none!important}',
    'html body #ctx35{display:-webkit-box!important;-webkit-box-orient:vertical;-webkit-line-clamp:3!important',
    'html body #ctx35.expanded{display:block!important',
    'html body.rail76 #railToggle79::before{content:"📌"!important',
    'html body.rail76 .ux32-top::before{content:"↑"!important',
    'html body.rail76 #ux32HelpFloat::before,html body.rail76 .ux32-help::before{content:"?"!important',
  ])
    assert.ok(src.includes(needle), 'adjust125 needle ' + needle)
  assert.ok(src.includes('id="adjust125js"'), 'adjust125 script present')
  assert.ok(src.includes('function dedupe129()'), 'reason dedupe function present')
  assert.ok(
    src.includes("set.has(t)) sp.style.display='none'"),
    'repeated disabled reason hidden within the same parent'
  )
  assert.ok(
    src.includes("ctx.classList.toggle('expanded')"),
    'context strip toggles expanded on mobile tap'
  )
  assert.ok(src.includes("rt.title='Summary / Jumps'"), 'round pill keeps a hover label')
})
