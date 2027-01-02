'use strict'
// Browser regression tests for the static Pages build with no API behind it:
// the situation every visitor is in when the live feed is down.
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright')

const ROOT = path.join(__dirname, '..')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' }
const nseDate = (iso) => {
  const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
  const [y, m, d] = iso.split('-')
  return `${d}-${months[m - 1]}-${y}`
}

let site, server, browser, url, snapshot

test.before(async () => {
  site = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-pages-'))
  execFileSync(process.execPath, [path.join(__dirname, 'build-pages.js'), site], {
    env: { ...process.env, NIFTY_API_ORIGIN: '', PAGES_COMPRESS: '0' },
    stdio: 'ignore',
  })
  // Pin the snapshot dates to today so the test does not expire with the data.
  const day = (n) => new Date(Date.now() + 5.5 * 3600000 + n * 86400000).toISOString().slice(0, 10)
  const dates = JSON.parse(fs.readFileSync(path.join(ROOT, 'snapshots', 'index.json'), 'utf8'))
  snapshot = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'snapshots', `${dates.at(-1)}.json`), 'utf8')
  )
  snapshot = { ...snapshot, date: day(0), expiry: day(5) }
  fs.writeFileSync(path.join(site, 'snapshots', 'index.json'), JSON.stringify([snapshot.date]))
  fs.writeFileSync(path.join(site, 'snapshots', `${snapshot.date}.json`), JSON.stringify(snapshot))

  server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'index.html'
    fs.readFile(path.join(site, rel), (err, body) => {
      res.writeHead(err ? 404 : 200, { 'content-type': TYPES[path.extname(rel)] || 'text/plain' })
      res.end(err ? '' : body)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${server.address().port}/`
  browser = await chromium.launch()
})

test.after(async () => {
  if (browser) await browser.close()
  if (server) server.close()
  if (site) fs.rmSync(site, { recursive: true, force: true })
})

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height } })
  page.pageErrors = []
  page.on('pageerror', (e) => page.pageErrors.push(e.message))
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(
    () => /\d/.test(document.getElementById('dashSpot')?.textContent || ''),
    null,
    { timeout: 30000 }
  )
  await page.waitForFunction(
    () => /\d{4}-\d{2}-\d{2}/.test(document.getElementById('asOfHist104')?.textContent || ''),
    null,
    { timeout: 30000 }
  )
  return page
}

test('API down: shows the saved NSE snapshot, never invented prices or a live label', async () => {
  const page = await open(1440, 900)
  const ui = await page.evaluate(() => {
    const text = (id) => document.getElementById(id)?.textContent || ''
    return {
      spot: text('dashSpot'),
      status: text('status'),
      chip: text('mktStatusChip'),
      pcr: text('dashPcr'),
      asOf: text('asOf104'),
      hash: text('snapshotHash104'),
      expiry: document.getElementById('expirySelect').value,
      body: document.body.innerText,
      source: window.__adjust101State().chainSource,
    }
  })
  assert.equal(ui.source, 'snapshot')
  assert.equal(Number(ui.spot.replace(/[^\d.]/g, '')), snapshot.spot)
  assert.doesNotMatch(ui.spot, /sim/)
  assert.equal(ui.expiry, nseDate(snapshot.expiry))
  assert.match(ui.status, /not live/)
  assert.match(ui.chip, /not live/)
  assert.doesNotMatch(ui.pcr, /\d/, 'snapshots have no OI, so no PCR may be shown')
  assert.doesNotMatch(ui.asOf, /Loading|Checking/, 'as-of card must follow the data')
  assert.match(ui.hash, /^snap104-[0-9a-f]+$/)
  assert.doesNotMatch(ui.body, /rank #\d+ · DEPLOY ·/, 'no bare DEPLOY beside a closed gate')
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('API down: a ~45 DTE strategy still loads, priced by the model', async () => {
  const page = await open(1440, 900)
  const legs = await page.evaluate(async () => {
    const select = document.getElementById('expirySelect')
    const far = [...select.options].find((o) => /\((3[89]|4\d|5[0-2]) DTE\)/.test(o.textContent))
    select.value = far.value
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const row = window.__NIFTY_STRATEGY_CATALOGUE().find((t) => /\+300\/\+700/.test(t.name))
    window.loadTemplate(row.name)
    await new Promise((resolve) => setTimeout(resolve, 3000))
    return window.__adjust101State().legs.map((l) => ({ ...l, wanted: far.value }))
  })
  assert.ok(legs.length >= 2)
  for (const leg of legs) {
    assert.ok(leg.entryPrice > 0, JSON.stringify(leg))
    assert.equal(leg.entryPriceSource, 'model')
  }
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

for (const [width, height] of [
  [1440, 900],
  [1025, 900],
  [390, 844],
]) {
  test(`status strip never paints over the start bar at ${width}px`, async () => {
    const page = await open(width, height)
    const measure = () =>
      page.evaluate(() => {
        const strip = document.getElementById('ctx35')
        const bar = document.getElementById('ux32Bar').getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(strip)
        return {
          clipped: getComputedStyle(strip).overflowY === 'hidden',
          stripBottom: strip.getBoundingClientRect().bottom,
          textBottom: range.getBoundingClientRect().bottom,
          barTop: bar.top,
        }
      })
    const closed = await measure()
    assert.ok(closed.clipped && closed.stripBottom <= closed.barTop, JSON.stringify(closed))
    // The button hides itself whenever the live status text fits, so check and
    // click in one step; separate calls can straddle a text update.
    const expanded = await page.evaluate(() => {
      const toggle = document.getElementById('ctxToggle131')
      if (toggle.hidden) return false
      toggle.click()
      return document.getElementById('ctx35').classList.contains('expanded')
    })
    if (expanded) {
      const opened = await measure()
      assert.ok(opened.textBottom <= opened.barTop, JSON.stringify(opened))
    }
    await page.close()
  })
}

test('Start here step 3 opens Backtest from Beginner mode', async () => {
  const page = await open(1440, 900)
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'beginner')
  await page.click('#ux32Bt')
  await page.waitForFunction(
    () => document.getElementById('mainTab-backtest')?.getAttribute('aria-selected') === 'true'
  )
  assert.equal(await page.locator('#ux33BeginnerBlock').isVisible(), false)
  await page.close()
})

test('loading one optimizer result keeps its price and leaves the others usable', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => {
    window.setUserMode('advanced')
    window.setMainTab('optimizer')
  })
  await page.fill('#optMinCredit', '1000')
  await page.press('#optMinCredit', 'Tab') // leaving the box applies it and redraws the table
  await page.selectOption('#optRatio', '2,3,4,5')
  await page.waitForSelector('#optBody [data-opt-load="1"]')
  const credit = (text) => /[+]₹([\d,]+)/.exec(text)[1]
  const row = await page.innerText('#optBody tr:has([data-opt-load="1"])')
  await page.click('#optBody [data-opt-load="1"]')
  await page.waitForTimeout(1000)
  const after = await page.evaluate(() => ({
    off: [...document.querySelectorAll('#optBody [data-opt-load]')].filter((b) => b.disabled)
      .length,
    legs: document.querySelectorAll('#legsBody tr').length,
    money: document.querySelector('#viewPayoff .payoff-layout').textContent,
  }))
  assert.equal(after.off, 0, 'the other results can still be loaded')
  assert.equal(after.legs, 2)
  const box = page.locator('#loadedBanner99')
  assert.equal(await box.isVisible(), true)
  await page.evaluate(() => document.querySelector('[data-strike-control="shift:50"]').click())
  assert.equal(await box.isVisible(), false, 'no box with the strikes as they were')
  assert.ok(after.money.includes(credit(row)), `${credit(row)} in the position`)
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('Free Suggestions opens its section from Beginner mode and shows rounded prices', async () => {
  const ai = require('../src/services/ai')
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const page = await open(width, height)
    await page.route('**/api/free-recommendation', (route) => {
      const { view, capPerLot, spot, dte } = route.request().postDataJSON()
      route.fulfill({ json: ai.freeRecommend({ view, capital: capPerLot, spot, dte }) })
    })
    await page.evaluate(() => {
      window.setUserMode('beginner')
      document.getElementById('freeSuggestionsBtn').click()
    })
    await page.waitForSelector('#freeSuggestList li', { state: 'visible', timeout: 10000 })
    const neutral = await page.innerText('#freeSuggestList')
    assert.match(neutral, /Iron Condor/)
    assert.doesNotMatch(neutral, /\.\d{3}/, 'no long decimals')
    await page.waitForTimeout(700) // the tab's first-visit opener runs after 350 ms
    await page.selectOption('#freeSuggestView', 'volatile')
    await page.waitForFunction(() =>
      /Long Strangle/.test(document.getElementById('freeSuggestList').innerText)
    )
    assert.match(await page.innerText('#freeSuggestList'), /MAX PROFIT\s+Unlimited/)
    assert.deepEqual(page.pageErrors, [])
    await page.close()
  }
})

test('header Add Leg opens the leg form, and a huge lot size cannot freeze the page', async () => {
  const page = await open(1440, 900)
  await page.click('#addLegBtn')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'chainStrikeSelect')
  await page.evaluate(() => {
    window.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
    const lot = document.getElementById('lotSize')
    lot.value = '999999999'
    lot.dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('real option history loads from the .gz a static host serves', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__quotesState75?.status === 'ready', null, {
    timeout: 60000,
  })
  assert.ok((await page.evaluate(() => window.__quotesState75.count)) > 600000)
  await page.close()
})

test('risk metrics read Indian-grouped amounts and compute correctly', async () => {
  const page = await open(1440, 900)
  const read = (text) =>
    page.evaluate((t) => {
      const { parse, metrics } = window.__riskMetrics131
      const parsed = parse(t)
      return { ...parsed, metrics: parsed.values.length ? metrics(parsed.values) : null }
    }, text)
  const values = async (text) => (await read(text)).values
  assert.deepEqual(await values('1,25,000 -500, 2000,-1500 abc'), [125000, -500, 2000, -1500])
  assert.deepEqual(await values('1000,-500,2000'), [1000, -500, 2000])
  assert.deepEqual(await values('1000, -500, 2000, −1500, 500'), [1000, -500, 2000, -1500, 500])
  assert.deepEqual(await values(''), [])
  const { metrics } = await read('1000 -500 2000 -1500 500')
  assert.deepEqual(
    [metrics.total, metrics.win, metrics.pf, metrics.dd, metrics.var95],
    [1500, 60, 1.75, 1500, -1500]
  )
  await page.close()
})

for (const [width, height, gutter] of [
  [1440, 900, 18],
  [390, 844, 10],
]) {
  test(`every tab keeps its gutter and fits the screen at ${width}px`, async () => {
    const page = await open(width, height)
    await page.evaluate(() => window.setUserMode('advanced'))
    const tabs = await page.$$eval('.main-tab', (els) => els.map((e) => e.dataset.mainTab))
    assert.equal(tabs.length, 13)
    for (const tab of tabs.filter((t) => t !== 'trade')) {
      const box = await page.evaluate((t) => {
        window.setMainTab(t)
        const lefts = [...document.getElementById(`mainPanel-${t}`).children]
          .filter((e) => e.offsetParent && e.offsetHeight > 4)
          .map((e) => e.getBoundingClientRect().left)
        const root = document.documentElement
        return { left: Math.min(...lefts), over: root.scrollWidth - root.clientWidth }
      }, tab)
      assert.ok(box.left >= gutter - 1, `${tab}: content starts at ${box.left}px`)
      assert.ok(box.over <= 0, `${tab}: ${box.over}px wider than the screen`)
    }
    await page.close()
  })
}

for (const [width, height] of [
  [1440, 900],
  [1025, 768],
  [390, 844],
]) {
  test(`every section of every tab fits in two screens at ${width}px`, async () => {
    const page = await open(width, height)
    await page.evaluate(() => {
      window.setUserMode('advanced')
      window.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
    })
    await page.waitForFunction(
      () =>
        window.__layout132?.tabs.trade &&
        window.__layout132.tabs.stocks &&
        window.__layout132.tabs.more
    )
    const tabs = await page.$$eval('.main-tab', (els) => els.map((e) => e.dataset.mainTab))
    for (const tab of tabs) {
      await page.evaluate((t) => window.setMainTab(t), tab)
      const count = await page.evaluate((t) => window.__layout132.tabs[t]?.pages.length || 1, tab)
      for (let i = 0; i < count; i++) {
        const seen = await page.evaluate(
          async ([t, n]) => {
            const { tabs: all, show, fit } = window.__layout132
            if (all[t]) show(t, n, true)
            await new Promise((done) => setTimeout(done, 250))
            fit()
            const root = document.documentElement
            const panel = document.getElementById(`mainPanel-${t}`)
            const nav = all[t]?.nav
            const active = nav
              ? all[t].pages.filter((p) => p.button.getAttribute('aria-selected') === 'true')
              : []
            return {
              name: all[t]?.pages[n].name || t,
              height: root.scrollHeight,
              over: root.scrollWidth - root.clientWidth,
              shown: panel.offsetHeight,
              active: active.length,
              navAbove:
                !nav ||
                !all[t].pages[n].items[0].offsetParent ||
                nav.getBoundingClientRect().top <=
                  all[t].pages[n].items[0].getBoundingClientRect().top,
            }
          },
          [tab, i]
        )
        const at = `${tab} / ${seen.name}`
        assert.ok(seen.height <= 2 * height, `${at}: ${seen.height}px is more than two screens`)
        assert.ok(seen.over <= 0, `${at}: ${seen.over}px wider than the screen`)
        assert.ok(seen.shown > 60, `${at}: empty`)
        assert.ok(seen.navAbove, `${at}: section buttons sit below the content`)
        if (count > 1) assert.equal(seen.active, 1, `${at}: one active section`)
      }
    }
    assert.deepEqual(page.pageErrors, [])
    await page.close()
  })
}

test('a link into a hidden section opens that section', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => window.setUserMode('advanced'))
  await page.waitForFunction(
    () => window.__layout132?.tabs.trade && window.__layout132.tabs.optimizer
  )
  for (const id of ['allTrades71', 'roiRank68', 'adjustmentAdvisorPanel', 'positionsPanel']) {
    const visible = await page.evaluate((x) => {
      window.setMainTab('trade')
      const el = document.getElementById(x)
      el.scrollIntoView()
      return el.offsetParent !== null
    }, id)
    assert.ok(visible, id)
  }
  const opened = await page.evaluate(async () => {
    window.setMainTab('optimizer')
    const d = document.getElementById('section-algo')
    d.scrollIntoView()
    await new Promise((done) => setTimeout(done, 100))
    return d.open && d.offsetParent !== null
  })
  assert.ok(opened)
  await page.close()
})

for (const [width, height] of [
  [1912, 912],
  [390, 844],
]) {
  test(`each section button shows only its own panels at ${width}px`, async () => {
    const page = await open(width, height)
    await page.evaluate(() => window.setUserMode('advanced'))
    await page.waitForFunction(() => window.__layout132?.tabs.trade && window.__layout132.tabs.more)
    // Loading from a tab's own dropdown un-hides the simulator pane, which
    // used to sit under every Strategy Builder section.
    await page.evaluate(() => {
      window.setMainTab('backtest')
      const bar = document.getElementById('stratSel-backtest')
      const pick = bar.querySelector('select')
      pick.value = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
      pick.dispatchEvent(new Event('change', { bubbles: true }))
      ;[...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Load').click()
    })
    await page.waitForFunction(() => !document.getElementById('viewBacktest').hidden)
    const problems = await page.evaluate(async () => {
      const bad = []
      const { tabs } = window.__layout132
      const wait = (ms) => new Promise((done) => setTimeout(done, ms))
      // Twice: opening one section must not leave its panels in the next.
      for (let round = 0; round < 2; round++)
        for (const tab of Object.keys(tabs)) {
          window.setMainTab(tab)
          await wait(80)
          for (const p of tabs[tab].pages) {
            if (p.button.hidden) continue
            p.button.click()
            await wait(120)
            const at = `${tab} / ${p.name}`
            if (document.body.dataset.mainTab !== tab) bad.push(`${at}: jumped to another tab`)
            if (p.button.getAttribute('aria-selected') !== 'true') bad.push(`${at}: not selected`)
            if (!p.items.some((e) => e.offsetParent && e.offsetHeight > 20))
              bad.push(`${at}: empty`)
            const mine = new Set(p.items)
            const root = tabs[tab].pages[0].items[0].parentNode
            for (const e of root.children) {
              const shared = /strat-selector-bar|sub132|jumpNav|view-data-state/.test(e.className)
              const heading = tab === 'chain' || (tab === 'stocks' && /^(H2|P)$/.test(e.tagName))
              if (e.offsetParent && e.offsetHeight > 4 && !mine.has(e) && !shared && !heading)
                bad.push(`${at}: also shows ${e.id || e.className || e.tagName}`)
            }
          }
        }
      return [...new Set(bad)]
    })
    assert.deepEqual(problems, [])
    assert.deepEqual(page.pageErrors, [])
    await page.close()
  })
}

test('Open Day-by-Day Backtest shows the simulator', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__layout132?.tabs.trade)
  await page.evaluate(() => {
    window.loadTemplate('Managed 1:4 Call Ratio +300/+700 (3× Stop)')
    window.openDayWiseBacktest()
  })
  await page.waitForFunction(() => document.getElementById('viewBacktest').offsetHeight > 200)
  assert.equal(await page.locator('#selectedBtPanel').isVisible(), false)
  await page.close()
})

test('loading a strategy does not pull you back after you change tab', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__layout132?.tabs.trade)
  const load = (then) =>
    page.evaluate(async (next) => {
      window.setUserMode('advanced')
      window.setMainTab('backtest')
      const bar = document.getElementById('stratSel-backtest')
      bar.querySelector('select').value = 'Managed 1:4 Call Ratio +300/+700 (3× Stop)'
      ;[...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Load').click()
      if (next) window.setMainTab(next)
      await new Promise((done) => setTimeout(done, 1500))
      return document.body.dataset.mainTab
    }, then)
  assert.equal(await load('chain'), 'chain')
  assert.equal(await load(null), 'trade', 'without a tab change, the loaded trade is shown')
  await page.close()
})

test('real-price check: the calm-market gate follows the price history', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => window.historyLoadPromise)
  await page.waitForFunction(() =>
    /20-day volatility/.test(document.getElementById('gate134')?.textContent || '')
  )
  const result = await page.evaluate(() => {
    const { volatility, gate } = window.__real134
    const text = () => document.getElementById('gate134').textContent
    const real = window.historicalCsv
    const flat = Array.from({ length: 21 }, (_, i) => ({ iso: 'x', spot: 25000 + (i % 2) * 50 }))
    const wild = Array.from({ length: 21 }, (_, i) => ({ iso: 'x', spot: 25000 + (i % 2) * 500 }))
    const out = { short: volatility(flat.slice(1)), flat: volatility(flat) }
    window.historicalCsv = { ...real, observations: flat }
    gate()
    out.calm = text()
    window.historicalCsv = { ...real, observations: wild }
    gate()
    out.rough = text()
    window.historicalCsv = real
    gate()
    return out
  })
  assert.equal(result.short, null)
  assert.ok(Math.abs(result.flat - Math.log(25050 / 25000) * Math.sqrt(252)) < 1e-9)
  assert.match(result.calm, /^Calm: .*buy 1 CE 25,300, sell 4 CE 25,700, buy 3 CE 26,500/)
  assert.match(result.rough, /^Not calm: no entry/)
  assert.doesNotMatch(result.rough, /buy 1 CE/)
  await page.close()
})

test('trade signal: takes, skips, adds one paper trade and buys back at breakeven', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__rule135 && window.__layout132?.tabs.trade)
  const out = await page.evaluate(() => {
    const { check, pick, ratio, render } = window.__rule135
    const shape = ['Standard', 300, 700, 4]
    const r = {
      // The 13 Nov 2026 example, real closes.
      ok: check(shape, 25144.3, 401.2, 241.8, 65),
      wide: check(shape, 23151, 560, 455, 65).why,
      debit: check(shape, 25000, 400, 90, 65).why,
      pick: pick(
        ['26-Jan-2027', '02-Feb-2027', '23-Feb-2027', '30-Mar-2027'],
        (e) => ({ 26: 18, 2: 25, 23: 46, 30: 81 })[parseInt(e, 10)]
      ),
    }
    // Live, 3:20 pm in India, 46 days to go.
    const real = window.__ruleApi135
    const RealDate = Date
    const fixed = RealDate.parse('2027-01-08T09:50:00Z')
    window.Date = class extends RealDate {
      constructor(...a) {
        super(...(a.length ? a : [fixed]))
      }
      static now() {
        return fixed
      }
    }
    const trades = []
    let spot = 25144.3
    window.__ruleApi135 = {
      ...real,
      spot: () => spot,
      lot: () => 65,
      live: () => true,
      expiries: () => ['23-Feb-2027'],
      dte: () => 46,
      need() {},
      toast() {},
      price: (k) => ({ price: window.TradeOptimizer.call(25144.3, k, 46 / 365, 0.125) }),
      depth: (k) => ({ bid: 99.9, ask: 100, volume: k }),
      closes: () => Array.from({ length: 300 }, (_, i) => 25000 + 200 * Math.sin(i * 1.7)),
      trades: () => trades,
      paper: (c, expiry) =>
        trades.push({
          id: trades.length,
          name: `Breakeven rule 1:${c.n}`,
          status: 'open',
          expiry,
          positions: [
            { action: 'BUY', type: 'CE', qty: 1, strike: c.k1, entryPrice: c.prices[0] },
            { action: 'SELL', type: 'CE', qty: c.n, strike: c.k2, entryPrice: c.prices[1] },
          ],
        }),
      buyBack: (id) => (trades[id].positions[1].qty = 1),
    }
    render()
    r.signal = document.getElementById('best138').textContent
    r.proof = document.getElementById('proof138').textContent
    r.sets = document.getElementById('sets138').textContent
    r.before = trades.length
    document.getElementById('auto135').click()
    render()
    r.added = trades.length
    r.even = ratio(trades[0]).even
    r.sold = trades[0].positions[1].qty
    spot = r.even - 1
    render()
    r.waiting = trades[0].positions[1].qty
    spot = r.even + 1
    render()
    r.bought = trades[0].positions[1].qty
    document.getElementById('auto135').click()
    window.__ruleApi135 = real
    window.Date = RealDate
    render()
    return r
  })
  assert.equal(Math.round(out.ok.even), 26172)
  assert.equal((out.ok.gap * 100).toFixed(1), '4.1')
  assert.equal(Math.round(out.ok.premium), 36790)
  assert.equal(Math.round(out.ok.best), 62790)
  assert.equal(out.ok.why, '')
  assert.match(out.wide, /more than 5%/)
  assert.match(out.debit, /no net premium/)
  assert.equal(out.pick, '23-Feb-2027')
  assert.match(out.signal, /^Best position nowRule met/)
  assert.match(out.proof, /of 132 trades.*% of 2,000/)
  assert.match(out.sets, /set/)
  assert.equal(out.before, 0, 'nothing is added until the box is ticked')
  assert.equal(out.added, 1, 'one trade per expiry')
  assert.equal(out.waiting, out.sold, 'nothing is bought back below breakeven')
  assert.equal(out.bought, 1)
  await page.close()
})

test('trade signal: buying back banks the loss and the optimizer preset runs', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__ruleApi135?.spot() > 0 && window.__rule135)
  const out = await page.evaluate(() => {
    const a = window.__ruleApi135
    const atm = Math.floor(a.spot() / 50 + 0.5) * 50
    const expiry = a.expiries().at(-1)
    a.paper({ name: 'Standard', k1: atm + 300, k2: atm + 700, n: 4, even: 1, gap: 0.04 }, expiry)
    const t = a.trades()[0]
    const sold = t.positions[1]
    const now = a.price(sold.strike, expiry).price
    sold.entryPrice = now - 100
    a.buyBack(t.id)
    window.__rule135.render()
    document.getElementById('optRule135').click()
    return {
      qty: sold.qty,
      banked: t.realizedRollPnl,
      again: a.buyBack(t.id),
      low: Number(document.getElementById('optMinBeDist').value) / a.spot(),
      high: Number(document.getElementById('optMaxBeDist').value) / a.spot(),
      result: document.getElementById('optBody').textContent,
    }
  })
  assert.equal(out.qty, 1)
  assert.ok(out.banked < -19000 && out.banked > -20500, String(out.banked))
  assert.equal(out.again, false, 'a second buy-back does nothing')
  assert.ok(Math.abs(out.low - 0.035) < 1e-3 && Math.abs(out.high - 0.05) < 1e-3)
  assert.match(out.result, /strike sets|No optimizer candidate/)
  await page.close()
})

for (const [name, side] of Object.entries({
  'Hedged 1:4': {
    id: 'hedged140',
    type: 'CE',
    way: 1,
    wing: 800,
    button: 'optHedgedBtn',
    grid: /buy one fewer 800 above those/,
    what: 'calls',
  },
  'Put 1:4': {
    id: 'put141',
    type: 'PE',
    way: -1,
    wing: 900,
    button: 'optPutBtn',
    grid: /buy one fewer 900 below those/,
    what: 'puts',
  },
}))
  test(`${name}: its page, paper trade, buy-back and leg finder option`, async () => {
    for (const width of [1440, 390]) {
      const page = await open(width, 900)
      await page.waitForFunction(() => window.__ruleApi135?.spot() > 0 && window.__rule135)
      await page.evaluate((name) => {
        window.setUserMode('advanced')
        window.setMainTab('trade')
        ;[...document.querySelectorAll('.sub132 button')]
          .find((b) => b.textContent === name)
          .click()
      }, name)
      await page.waitForSelector(`#${side.id} svg`, { timeout: 30000 })
      const out = await page.evaluate((side) => {
        const a = window.__ruleApi135
        const s = window.__rule135.signal()
        const c = window.__rule135.hedge({ spot: a.spot(), expiry: s.expiry }, side.type)
        const text = [...document.querySelectorAll(`#${side.id} svg text`)].map((e) => {
          const r = e.getBoundingClientRect()
          return [r.left, r.right, r.height]
        })
        const box = document.querySelector(`#${side.id} svg`).getBoundingClientRect()
        return {
          wide: document.documentElement.scrollWidth <= window.innerWidth,
          ends: [
            c.at(side.way > 0 ? 0 : 1e6),
            c.at(c.k2),
            c.at(c.even),
            c.at(side.way > 0 ? 1e6 : 0),
            c.at(c.k3),
          ],
          want: [c.premium, c.best, 0, -c.maxLoss, -c.maxLoss],
          inside: text.every(([l, r]) => l >= box.left - 1 && r <= box.right + 1),
          small: Math.min(...text.map((t) => t[2])),
          rows: document.querySelectorAll(`#${side.id} tbody tr`).length,
        }
      }, side)
      assert.ok(out.wide, 'no sideways scroll at ' + width)
      out.ends.forEach((v, i) => assert.ok(Math.abs(v - out.want[i]) < 1e-6, `payoff point ${i}`))
      assert.ok(out.inside, 'graph labels stay inside the graph at ' + width)
      assert.ok(out.small >= 9.5, 'graph labels are readable at ' + width + ': ' + out.small)
      assert.equal(out.rows, 3)

      await page.click(`[data-hpaper140="${side.type}"]`)
      const trade = await page.evaluate(() => {
        const a = window.__ruleApi135
        const t = a.trades()[0]
        const before = t.positions.map((p) => [p.action, p.qty])
        const r = window.__rule135.ratio(t)
        a.buyBack(t.id)
        return {
          before,
          what: r.what,
          wing: Math.abs(r.wing - r.sold),
          after: t.positions.map((p) => [p.action, p.qty]),
        }
      })
      assert.deepEqual(trade.before, [
        ['BUY', 1],
        ['SELL', 4],
        ['BUY', 3],
      ])
      assert.equal(trade.wing, side.wing)
      assert.equal(trade.what, side.what)
      assert.deepEqual(
        trade.after.filter((p) => p[1]),
        [
          ['BUY', 1],
          ['SELL', 1],
        ]
      )

      await page.click(`[data-hload140="${side.type}"]`)
      await page.waitForFunction(() => window.__ruleApi135.legs().length === 3, null, {
        timeout: 20000,
      })
      assert.match(
        await page.textContent('#ruleStrip135'),
        side.way > 0 ? /before the hedge|adjust/i : /Breakeven rule \(puts\)/
      )
      // The advisor follows the tested rule, not a generic stop.
      assert.match(
        await page.evaluate(() => document.getElementById('mainPanel-trade').textContent),
        new RegExp(`buy back 3 of the 4 sold ${side.what} and sell the 3 far ones`)
      )
      await page.evaluate((id) => {
        window.setMainTab('optimizer')
        document.getElementById(id).click()
      }, side.button)
      const found = await page.evaluate(() => document.getElementById('optBody').textContent)
      assert.ok(side.grid.test(found) || /No optimizer candidate/.test(found))
      assert.doesNotMatch(found, /Unlimited loss/i)
      await page.close()
    }
  })

test('the rule is judged on closing prices when the market is shut', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__rule135?.signal()?.expiry)
  const out = await page.evaluate(() => {
    const a = window.__ruleApi135
    const rule = window.__rule135
    const expiry = rule.signal().expiry
    const atm = Math.floor(a.spot() / 50 + 0.5) * 50
    const text = (id) =>
      (id === 'hnow' ? document.querySelector('[data-hnow140="CE"]') : document.getElementById(id))
        .textContent
    // good quotes for the three strikes, in the entry window
    a.live = () => false
    a.dte = (e) => (e === expiry ? 45 : 10)
    a.price = (k) => ({
      price: { 300: 490, 700: 317, 1500: 117 }[k - atm] || Math.max(5, 600 - (k - atm) * 0.4),
    })
    a.depth = (k) => ({ bid: a.price(k).price - 0.5, ask: a.price(k).price + 0.5, volume: 10 })
    a.closed = () => '2027-01-01'
    rule.render()
    const met = text('hnow')
    a.closed = () => null
    rule.render()
    const old = text('hnow')
    // an open trade: a close at breakeven counts even if NIFTY is lower now
    a.paper(rule.hedge({ spot: a.spot(), expiry }), expiry)
    const t = a.trades()[0]
    t.entryDate = '2026-12-28'
    const even = rule.ratio(t).even
    a.closesAfter = () => [
      ['2026-12-29', even - 1],
      ['2026-12-30', even + 5],
      ['2026-12-31', even - 50],
    ]
    rule.render()
    const over = text('alerts135')
    a.closesAfter = () => []
    rule.render()
    return { met, old, over, none: text('alerts135') }
  })
  assert.match(out.met, /Rule met at close/)
  assert.match(out.met, /Checked on Fri,? 1 Jan closing prices/)
  assert.match(out.met, /Check again at the open/)
  assert.match(out.old, /Wait/)
  assert.match(out.old, /not the latest closing prices/)
  assert.match(out.over, /NIFTY closed at [\d,]+ on Wed,? 30 Dec, at or above breakeven/)
  assert.match(
    out.over,
    /buy back 3 of the 4 sold calls and sell the 3 bought at .* when the market opens/
  )
  assert.match(out.none, /nothing to do/)
  await page.close()
})

test('loaded position shows the breakeven rule, and the finder offers only positions in range', async () => {
  const page = await open(1440, 900)
  await page.waitForFunction(() => window.__ruleApi135?.spot() > 0 && window.__rule135)
  const out = await page.evaluate(() => {
    const a = window.__ruleApi135
    const atm = Math.floor(a.spot() / 50 + 0.5) * 50
    const expiry = window.__rule135.pick(a.expiries(), a.dte) || a.expiries().at(-1)
    const text = () => document.querySelector('#ruleStrip135>div').textContent
    a.load({ k1: atm + 300, k2: atm + 700, n: 4 }, expiry, true)
    const ratio = text()
    a.load({ k1: atm + 300, k2: atm + 700, n: 1 }, expiry, true)
    const spread = text()
    const real = a.price
    a.price = (k) => ({ price: Math.max(5, 420 - (k - atm) * 0.42) })
    const found = window.__rule135.find({ spot: a.spot(), expiry }, 'premium')
    a.price = real
    return { ratio, spread, found }
  })
  assert.match(out.ratio, /^Breakeven rule: (take|wait|skip|adjust)\./)
  assert.match(out.spread, /does not apply/)
  assert.ok(out.found.seen >= out.found.fit)
  for (const r of out.found.rows) {
    assert.ok(r.gap >= 0.035 && r.gap <= 0.05, String(r.gap))
    assert.ok(Math.abs(r.premium - r.n * (r.credit / r.n) * 65) < 1)
  }
  const sorted = out.found.rows.map((r) => r.premium)
  assert.deepEqual(
    sorted,
    [...sorted].sort((x, y) => y - x)
  )
  await page.close()
})

test('every backtest runs on NSE closes and equals its strategy card', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  // The cards cover the main price file; days added later are not part of them.
  await page.route('**/options-index.json', (route) => route.fulfill({ status: 404, body: '' }))
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__quotesState75?.status === 'ready', null, {
    timeout: 60000,
  })
  const rows = await page.evaluate(async () => {
    window.setUserMode('advanced')
    await window.__allTrades71.run()
    return window.__allTrades71.perStrategy.map((x) => {
      const card = window.allBucketRows().find((y) => y.name === x.name)
      return {
        name: x.name,
        got: [x.trades, Math.round(x.total), Math.round(x.worst)],
        card: [card.dte45Trades, card.dte45FullNet, card.dte45Worst],
      }
    })
  })
  assert.equal(rows.length, 9)
  for (const r of rows)
    r.got.forEach((value, i) => assert.ok(Math.abs(value - r.card[i]) <= 1, JSON.stringify(r)))

  await page.evaluate(() => {
    window.setMainTab('backtest')
    document.getElementById('simPlayBtn').click()
  })
  await page.waitForFunction(
    () => /option closes real/.test(document.getElementById('backtestStatus').textContent),
    null,
    { timeout: 60000 }
  )
  const status = await page.textContent('#backtestStatus')
  assert.match(status, /mixed 0, modeled 0/)
  await page.close()
})

test('one click on a strategy loads the monthly expiry, its legs and the payoff graph', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => window.setUserMode('advanced'))
  const cards = page.locator('#strategyListItems .strategy-tag')
  const tops = await cards.evaluateAll((e) =>
    e.map((x) => Math.round(x.getBoundingClientRect().top))
  )
  assert.equal(new Set(tops).size, 1, 'all strategies in one row')
  assert.equal(tops.length, 9)
  await cards.filter({ hasText: '+300/+700' }).click()
  await page.waitForFunction(() => document.querySelectorAll('#legsBody tr').length === 2, null, {
    timeout: 20000,
  })
  const at = (id) => page.locator(id).boundingBox()
  const [list, legs, graph] = [
    await at('#strategyListItems'),
    await at('#positionsPanel'),
    await at('#payoffChart'),
  ]
  assert.ok(legs.y > list.y && graph.y > list.y, 'both under the strategies')
  assert.ok(graph.x >= legs.x + legs.width, 'graph to the right of the positions')
  await cards.filter({ hasText: '+300/+700' }).getByRole('button', { name: 'Details' }).click()
  assert.match(await page.textContent('#strategyInfoPanel'), /3,84,172/)
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('quick strike controls keep every price, and width and hedge move the right legs', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => window.setUserMode('advanced'))
  const press = async (control) => {
    await page.click(`[data-strike-control="${control}"]`)
    await page.waitForTimeout(400)
    return page.evaluate(() => ({
      strikes: [...document.querySelectorAll('#legsBody .strike-select')].map((e) => +e.value),
      entries: [...document.querySelectorAll('#legsBody .entry-price-input')].map((e) => +e.value),
      profit: document.getElementById('mMaxProfit').textContent,
      rule: document.getElementById('ruleStrip135').textContent,
      note: document.getElementById('adjustmentBanner').style.display,
    }))
  }
  const load = async (name) => {
    await page.evaluate((n) => window.loadTemplate(n), name)
    await page.waitForTimeout(800)
    return page.$$eval('#legsBody .strike-select', (all) => all.map((e) => +e.value))
  }
  const [low, high] = await load('Managed 1:4 Call Ratio Spread (3× Stop)')
  for (const [control, want] of [
    ['shift:50', [low + 50, high + 50]],
    ['shift:-50', [low, high]],
    ['width:50', [low, high + 50]],
    ['width:-50', [low, high]],
    ['hedge:50', [low, high]], // nothing bought beyond the sold calls
  ]) {
    const got = await press(control)
    assert.deepEqual(got.strikes, want, control)
    assert.ok(
      got.entries.every((v) => v > 0),
      `${control}: ${got.entries}`
    )
    assert.match(got.profit, /₹[\d,]+/, control)
    assert.match(got.rule, /Breakeven rule: /, control)
    if (control !== 'hedge:50') assert.equal(got.note, 'none', 'the old strategy note is gone')
  }
  const wing = await load('Smooth Profile 1:4 Call Ratio Spread + CE Wing (+1500)')
  const closer = await press('hedge:-50')
  assert.deepEqual(closer.strikes, [wing[0], wing[1], wing[2] - 50])
  assert.ok(closer.entries.every((v) => v > 0))
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('sections fill themselves with the right data when opened', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => {
    window.setUserMode('advanced')
    window.loadTemplate('Managed 1:4 Call Ratio Spread (3× Stop)')
  })
  await page.waitForFunction(() => {
    const legs = window.__ruleApi135?.legs() || []
    return legs.length === 2 && legs.every((l) => l.entryPrice > 0)
  })
  await page.waitForTimeout(1000)
  await page.click('#savePaperTradeBtn')
  await page.waitForFunction(() => window.__ruleApi135.trades().length === 1)
  // Opens a section; with a pattern, waits for that text (a busy machine fills it late).
  const section = async (tab, name, want) => {
    await page.evaluate((t) => window.setMainTab(t), tab)
    await page.waitForTimeout(300)
    await page.click(`#mainPanel-${tab} .sub132 button:text-is("${name}")`)
    if (want)
      await page
        .waitForFunction(
          ([t, source, flags]) =>
            new RegExp(source, flags).test(document.getElementById(`mainPanel-${t}`).innerText),
          [tab, want.source, want.flags],
          { timeout: 10000 }
        )
        .catch(() => {}) // the check below reports what was shown
    else await page.waitForTimeout(500)
    return page.evaluate((t) => document.getElementById(`mainPanel-${t}`).innerText, tab)
  }
  const shows = async (tab, name, want) => assert.match(await section(tab, name, want), want)
  // Paper pages show the saved paper trade, not the backtest.
  await shows('paper', 'Summary', /Open trades\s+1\s/i)
  await shows('paper', 'Ledger', /Managed 1:4.*\s+BUY 1 × \d+ CE @ [\d.]+, SELL 4 ×/)
  // Bought for a debit here, so a stop at 3 times the credit does not exist: never "safe".
  await shows(
    'paper',
    'Bots',
    /Stop Loss Protector\s+NO STOP|stop level -₹[\d,]+ \(3× the credit\)/i
  )
  await shows('scenario', 'Stress test', /NIFTY opens 5% up\s+[\d,]+\s+[\d.]+%\s+-₹/)
  await shows('scenario', 'Margin', /Total with 15% spare\s+₹/)
  await shows('analytics', 'Volatility surface', /\(ATM\)/)
  const oi = await section('analytics', 'OI and PCR', /Max Pain/)
  assert.match(oi, /Max Pain/)
  assert.doesNotMatch(oi, /Mean Reversion Bot/)
  assert.doesNotMatch(await section('analytics', 'Export and compare'), /Live NSE Feed/)
  // Periods use the strategy's own trades on NSE closes, and add up to its backtest.
  await section('backtest', 'Walk-forward')
  await page.click('#section-walkfwd button:text-is("Run")')
  await page.waitForSelector('#wfResult table', { timeout: 60000 })
  const periods = await page.evaluate(() => {
    const own = window.lastBacktestResults.allTrades.filter(
      (x) => x.strategy === 'Managed 1:4 Call Ratio Spread (3× Stop)'
    )
    const rows = [...document.querySelectorAll('#wfResult tbody tr')].map((r) =>
      Number(r.cells[1].textContent)
    )
    return { rows, trades: own.length }
  })
  assert.equal(periods.rows.length, 3)
  assert.equal(
    periods.rows.reduce((x, y) => x + y, 0),
    periods.trades
  )
  await section('more', 'Scorecards')
  await page.selectOption('#scorecardStrat', 'Long Range 1:4 Call Ratio Spread')
  await page.click('#section-scorecards button:text-is("Show Card")')
  assert.match(await page.innerText('#scorecardResult'), /High: loss is unlimited/)
  await page.evaluate(() => window.setMainTab('portfolio'))
  await page.waitForTimeout(500)
  const sums = await page.innerText('#pfSummary')
  assert.match(sums, /P&L now:\s+~?-?₹/)
  assert.match(sums, /Margin \(estimate\):\s+₹/)
  assert.deepEqual(page.pageErrors, [])
  await page.close()
})

test('graph and position rows come first, notes and figures below, no inner scrollbars', async () => {
  for (const [width, height] of [
    [1883, 873],
    [390, 844],
  ]) {
    const page = await open(width, height)
    await page.evaluate(() => {
      window.setUserMode('intermediate')
      const cards = [...document.querySelectorAll('#strategyListItems .strategy-tag')]
      cards.find((e) => /Smooth Profile/.test(e.textContent)).click()
    })
    await page.waitForTimeout(3000)
    const show = (name) =>
      page.evaluate((text) => {
        const tab = [...document.querySelectorAll('.trade132 button')].find(
          (b) => b.textContent === text
        )
        if (tab) tab.click()
      }, name)
    const look = (id) =>
      page.evaluate((panel) => {
        const root = document.getElementById(panel)
        const top = (s) => {
          const e = root.querySelector(s)
          return e && e.offsetParent ? e.getBoundingClientRect().top : null
        }
        return {
          tops: [
            '.table-wrap',
            '.heading-actions',
            '#strikeControls',
            '.payoff-layout',
            '.stats-strip102',
          ].map(top),
          scrolls: [root, ...root.children].some(
            (e) =>
              e.scrollHeight > e.clientHeight + 4 &&
              /auto|scroll/.test(getComputedStyle(e).overflowY)
          ),
        }
      }, id)
    await show('Positions')
    await page.waitForTimeout(500)
    const positions = await look('positionsPanel')
    const [rows, buttons, strikes] = positions.tops
    assert.ok(rows && rows < buttons && buttons < strikes, `${width}: ${positions.tops}`)
    assert.equal(positions.scrolls, false, `${width}: positions`)
    await show('Payoff')
    await page.waitForTimeout(500)
    const payoff = await look('viewPayoff')
    assert.ok(payoff.tops[3] && payoff.tops[3] < payoff.tops[4], `${width}: ${payoff.tops}`)
    assert.equal(payoff.scrolls, false, `${width}: payoff`)
    await page.close()
  }
})

test('the payoff panel is still when nothing changes', async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => window.setUserMode('advanced'))
  await page.waitForTimeout(4000)
  const changes = await page.evaluate(async () => {
    let n = 0
    const watch = new MutationObserver((m) => (n += m.length))
    const on = { subtree: true, attributes: true, childList: true }
    watch.observe(document.getElementById('viewPayoff'), on)
    await new Promise((done) => setTimeout(done, 3000))
    return n
  })
  assert.ok(changes < 60, changes + ' changes in 3 seconds')
  await page.close()
})
