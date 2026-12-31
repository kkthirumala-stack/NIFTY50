'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const net = require('node:net')
const { once } = require('node:events')
const path = require('node:path')
const { chromium } = require('playwright')

async function getAvailablePort() {
  const listener = net.createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  listener.close()
  await once(listener, 'close')
  return port
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startServer() {
  const port = await getAvailablePort()
  const serverProcess = spawn(
    process.execPath,
    [path.join(__dirname, '..', 'Nifty_Option_Chain_Server.js')],
    {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  )
  let serverStderr = ''
  serverProcess.stderr.on('data', (chunk) => {
    serverStderr += chunk
  })
  const baseUrl = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 50; i++) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) break
    try {
      const res = await fetch(`${baseUrl}/health`)
      if (res.ok) {
        ready = true
        break
      }
    } catch (_) {}
    await sleep(100)
  }
  if (!ready) {
    serverProcess.kill()
    throw new Error(`Server failed to start on ${baseUrl}: ${serverStderr}`)
  }
  return { serverProcess, baseUrl }
}

test('all served pages load without JS errors and render sigma ranges', async () => {
  const { serverProcess, baseUrl } = await startServer()
  try {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

      const pagesToCheck = [
        { url: `${baseUrl}/?legacy=1`, label: 'V2 (/?legacy=1)', sigmaId: 'msRange' },
        { url: `${baseUrl}/classic`, label: 'V1 (/classic)', sigmaId: 'dashRange' },
        { url: `${baseUrl}/ratio`, label: 'Ratio (/ratio)', sigmaId: 'oneSdBadge' },
        { url: `${baseUrl}/portfolio`, label: 'Portfolio (/portfolio)', sigmaId: null },
        { url: `${baseUrl}/backtest`, label: 'Backtest (/backtest)', sigmaId: null },
        { url: `${baseUrl}/ladder`, label: 'Ladder (/ladder)', sigmaId: null },
        { url: `${baseUrl}/gemini-review`, label: 'Gemini review (/gemini-review)', sigmaId: null },
      ]

      for (const { url, label, sigmaId } of pagesToCheck) {
        const errors = []
        page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
        // adjust112: upstream failures use a soft 200 envelope and all
        // libraries are vendored locally, so ANY console error (incl.
        // 502 / DNS) is a real failure now. Only favicon noise is ignored.
        page.on('console', (msg) => {
          const fromFavicon =
            /favicon/i.test(msg.location()?.url || '') || /favicon/i.test(msg.text())
          const redundantMetaCspWarning =
            /Content Security Policy.*delivered via a <meta> element outside the document's <head>/i.test(
              msg.text()
            )
          if (msg.type() === 'error' && !fromFavicon && !redundantMetaCspWarning) {
            errors.push('console: ' + msg.text())
          }
        })

        const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 })
        assert.ok(response && response.ok(), `${label} returned non-ok status`)
        // The local server sends the authoritative CSP as an HTTP response
        // header. Keep the header assertion and ignore only Chromium's warning
        // about the redundant document meta policy on route transitions.
        const cspHeader = response.headers()['content-security-policy'] || ''
        assert.match(
          cspHeader,
          /default-src 'self'/i,
          `${label}: missing HTTP Content-Security-Policy header`
        )
        await page.waitForTimeout(3000)

        assert.equal(errors.length, 0, `${label} had JS errors: ${errors.join(' | ')}`)

        if (sigmaId) {
          const sigmaText = await page.evaluate((id) => {
            const el = document.getElementById(id)
            return el ? el.textContent : null
          }, sigmaId)
          assert.ok(sigmaText, `${label}: #${sigmaId} element missing`)
          assert.ok(!/NaN/i.test(sigmaText), `${label}: #${sigmaId} shows NaN: ${sigmaText}`)
          assert.ok(
            /\d/.test(sigmaText) || /\b(?:n\/?a|unavailable|no spot|no iv)\b/i.test(sigmaText),
            `${label}: #${sigmaId} must show a numeric range or an explicit unavailable state: ${sigmaText}`
          )
        }

        // Remove listeners for next page so errors don't accumulate.
        page.removeAllListeners('pageerror')
        page.removeAllListeners('console')
      }

      // The ratio page computes its structures from current market settings.
      // Verify its live risk classifier: short puts are bounded at spot zero,
      // while an uncovered short call has an unbounded upside loss.
      await page.goto(`${baseUrl}/ratio`, { waitUntil: 'load', timeout: 60000 })
      await page.waitForFunction(
        () => typeof window.__NIFTY_RATIO_STRATEGY_CATALOGUE === 'function',
        null,
        { timeout: 30000 }
      )
      const ratioCatalogue = await page.evaluate(() => window.__NIFTY_RATIO_STRATEGY_CATALOGUE())
      assert.equal(
        ratioCatalogue.length,
        6,
        'ratio builder should expose two core and four downside structures'
      )
      const putFront = ratioCatalogue.find((item) => /Put Front Ratio/.test(item.name))
      const callFront = ratioCatalogue.find((item) => /Call Front Ratio/.test(item.name))
      const putBack = ratioCatalogue.find((item) => /ITM-Anchor Put Back Ratio/.test(item.name))
      assert.ok(putFront, 'put front ratio should be present')
      assert.ok(callFront, 'call front ratio should be present')
      assert.ok(putBack, 'put back ratio should be present')
      assert.equal(putFront.risk, 'Defined', 'short-put loss is bounded at spot zero')
      assert.equal(putBack.risk, 'Defined', 'put back ratio should have bounded loss')
      assert.equal(callFront.risk, 'Unlimited', 'uncovered short-call tail remains unlimited risk')

      // Reconcile the ratio-builder fee calculator against a hand calculation.
      // The live KPI is entry-only; historical P&L must charge both entry and exit.
      const ratioFees = await page.evaluate(() => {
        const legs = [
          { side: 'BUY', qty: 1, premium: 100 },
          { side: 'SELL', qty: 2, premium: 50 },
        ]
        return {
          entryOnly: window.__NIFTY_RATIO_CHARGES_AUDIT(legs, 65),
          roundTrip: window.__NIFTY_RATIO_CHARGES_AUDIT(legs, 65, [120, 40]),
          label: document.getElementById('estChargesDisplay').previousElementSibling.textContent,
        }
      })
      assert.equal(
        ratioFees.entryOnly,
        63,
        'entry-side taxes and fees should reconcile to the hand calculation'
      )
      assert.equal(
        ratioFees.roundTrip,
        127,
        'backtest fees must include both entry and exit turnover and orders'
      )
      assert.match(
        ratioFees.label,
        /Entry Fees/i,
        'the live KPI must not imply entry-only fees are round-trip costs'
      )

      // Exercise all 8 generated calendar variants (30D/45D × wing/no-wing).
      // The live audit must expose their actual legs and two separate expiries;
      // static single-expiry payoff tuples are not sufficient evidence.
      const ratioAudit = await page.evaluate(() => window.__NIFTY_BUILD_RATIO_AUDIT_CATALOGUE())
      const calendarRows = ratioAudit.filter((item) => item.dynamicKind === 'multi-expiry')
      assert.equal(calendarRows.length, 8, 'all 8 calendar-long variants should be identified')
      for (const item of calendarRows) {
        assert.ok(
          Array.isArray(item.runtimeLegs) && item.runtimeLegs.length >= 2,
          item.name + ': generated calendar legs must be available to the audit'
        )
        const expiries = [...new Set(item.runtimeLegs.map((leg) => leg.expiryDte))].sort(
          (a, b) => a - b
        )
        assert.equal(
          expiries.length,
          2,
          item.name + ': calendar should contain exactly two distinct expiry DTEs'
        )
        assert.ok(
          expiries.every((dte) => Number.isFinite(dte) && dte > 0),
          item.name + ': expiry DTEs must be finite and positive'
        )
        assert.equal(
          expiries[0],
          item.days,
          item.name + ': short legs should use the selected front expiry'
        )
        assert.equal(
          expiries[1],
          item.days + 15,
          item.name + ': long hedge should be 15 DTE beyond the front cycle'
        )
        assert.ok(
          item.runtimeLegs.every(
            (leg) =>
              ['BUY', 'SELL'].includes(leg.side) &&
              ['CE', 'PE'].includes(leg.type) &&
              Number.isFinite(leg.strike) &&
              Number.isInteger(leg.qty) &&
              leg.qty > 0 &&
              Number.isFinite(leg.premium) &&
              leg.premium > 0
          ),
          item.name + ': every generated leg needs valid side/type/strike/qty/model premium'
        )
      }
      const fortyFiveDayCalendars = calendarRows.filter((item) => /45D/.test(item.name))
      assert.equal(fortyFiveDayCalendars.length, 4, 'four 45D calendar variants should be audited')
      assert.ok(
        fortyFiveDayCalendars.every((item) =>
          item.runtimeLegs.some((leg) => leg.expiry === '60D Cycle' && leg.expiryDte === 60)
        ),
        '45D calendars must price and retain their long hedge at 60 DTE, not fall back to 45 DTE'
      )

      // A short-put ratio is bounded at spot zero, but the loss can be much
      // larger than the old 80%-of-spot scan showed. Compare the UI's max loss
      // against an independent spot-zero calculation from the displayed legs.
      const putTail = await page.evaluate(() => {
        document.getElementById('select30dBtn').click()
        document.getElementById('ratioModeSelect').value = 'FRONT'
        document.getElementById('beWidenerSelect').value = 'STANDARD'
        document.getElementById('autoTailWingToggle').checked = false
        window.buildTwoStrategies(true)
        window.selectStrategy('core', 1)
        const lot = Number(document.getElementById('lotSizeInput').value)
        const legs = [...document.querySelectorAll('#legsTableBody tr')].map((row) => {
          const cells = row.querySelectorAll('td')
          return {
            side: cells[0].querySelector('button').textContent.trim(),
            qty: Number(cells[1].querySelector('input').value),
            strike: Number(cells[3].querySelector('input').value),
            type: cells[4].querySelector('select').value,
            premium: Number(cells[5].querySelector('input').value),
          }
        })
        const pnlAtZero = legs.reduce((sum, leg) => {
          const intrinsic = leg.type === 'PE' ? leg.strike : 0
          return sum + (leg.side === 'BUY' ? 1 : -1) * (intrinsic - leg.premium) * leg.qty * lot
        }, 0)
        const lossText = document.getElementById('kpiMaxLoss').textContent
        const lossMatch = lossText.match(/-₹([0-9,]+(?:[.][0-9]+)?)/)
        const displayedLoss = lossMatch ? -Number(lossMatch[1].replace(/,/g, '')) : NaN
        return {
          legs,
          pnlAtZero,
          displayedLoss,
          label: lossText,
          title: document.getElementById('activeStrategyTitle').textContent,
        }
      })
      assert.match(
        putTail.title,
        /Put Front Ratio/i,
        'the downside front-ratio strategy must be selected'
      )
      assert.equal(putTail.legs.length, 2, 'standard put front ratio should load both legs')
      assert.ok(
        Number.isFinite(putTail.displayedLoss),
        'put max loss should be a finite displayed value, not Unlimited'
      )
      assert.ok(
        Math.abs(putTail.displayedLoss - Math.round(putTail.pnlAtZero)) <= 2,
        `displayed max loss must include the true spot-zero put tail (displayed=${putTail.displayedLoss}, spotZero=${putTail.pnlAtZero}, label=${putTail.label}, legs=${JSON.stringify(putTail.legs)})`
      )

      // Calendar legs must never be passed through the single-expiry historical
      // simulator. It lacks per-expiry historical option marks and must say so.
      const calendarUi = await page.evaluate(() => {
        document.getElementById('ratioModeSelect').value = 'FRONT'
        document.getElementById('beWidenerSelect').value = 'CALENDAR_LONG'
        document.getElementById('autoTailWingToggle').checked = false
        window.buildTwoStrategies(true)
        window.selectStrategy('core', 0)
        return {
          expiries: [
            ...new Set(
              [...document.querySelectorAll('#legsTableBody tr')].map(
                (row) => row.querySelectorAll('td')[2].querySelector('select').value
              )
            ),
          ],
          primaryExpiryOptions: [...document.querySelectorAll('#expirySelect option')].map(
            (option) => option.value
          ),
          legExpiryOptions: [
            ...document.querySelector('#legsTableBody tr td:nth-child(3) select').options,
          ].map((option) => option.value),
          badge: document.getElementById('btDatasetBadge').textContent,
          comparison: document.getElementById('cmp30dSummary').textContent,
          maxLossCaption: document.getElementById('kpiMaxLoss').previousElementSibling.textContent,
          backtestMessage: document.getElementById('backtestTableBody').textContent,
          leaderboardMessage: document.getElementById('allStrategiesLeaderboardBody').textContent,
        }
      })
      assert.equal(
        calendarUi.expiries.length,
        2,
        'calendar strategy must retain two distinct expiries'
      )
      assert.ok(
        !calendarUi.primaryExpiryOptions.includes('60D Cycle'),
        '60D hedge must not masquerade as a supported primary backtest cycle'
      )
      assert.ok(
        calendarUi.legExpiryOptions.includes('60D Cycle'),
        '60D hedge must remain selectable on individual legs'
      )
      assert.match(
        calendarUi.maxLossCaption,
        /Max Loss @ Front Expiry/i,
        'calendar risk metric must disclose that it is only a front-expiry mark'
      )
      assert.match(calendarUi.badge, /NOT TESTED.*MULTI-EXPIRY/i)
      assert.match(calendarUi.comparison, /Not tested.*multi-expiry/i)
      assert.match(calendarUi.backtestMessage, /historical dataset lacks per-expiry option marks/i)
      assert.match(calendarUi.leaderboardMessage, /multi-expiry.*excluded/i)

      await page.goto(`${baseUrl}/classic`, { waitUntil: 'load', timeout: 60000 })
      await page.waitForFunction(
        () => typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function',
        null,
        { timeout: 30000 }
      )
      const mainCatalogue = await page.evaluate(() => window.__NIFTY_STRATEGY_CATALOGUE())
      const regimeStrategy = mainCatalogue.find((item) =>
        /Canvas A1: Regime-Gated EM 1:4 Ratio/.test(item.name)
      )
      assert.ok(
        regimeStrategy,
        'regime-gated Canvas A1 strategy should be in the runtime catalogue'
      )
      assert.equal(regimeStrategy.dynamicKind, 'regime-gated')
      assert.equal(regimeStrategy.risk, 'Unlimited')

      // Canvas A1 has no fixed legs. On a stale daily series its generated legs
      // are inspection-only and must not be mistaken for a validated live entry.
      // Read it 30 days from now so staleness never depends on the last data update.
      await page.waitForFunction(
        () =>
          window.historicalCsv &&
          Array.isArray(window.historicalCsv.observations) &&
          window.historicalCsv.observations.length > 200,
        null,
        { timeout: 30000 }
      )
      const a1Preview = await page.evaluate(() => {
        const RealDate = Date
        const later = RealDate.now() + 30 * 86400000
        window.Date = class extends RealDate {
          constructor(...args) {
            super(...(args.length ? args : [later]))
          }
          static now() {
            return later
          }
        }
        try {
          return window.canvasA1Preview50()
        } finally {
          window.Date = RealDate
        }
      })
      assert.ok(
        a1Preview && !a1Preview.error,
        'Canvas A1 should produce a guarded inspection preview'
      )
      assert.equal(
        a1Preview.stale,
        true,
        'daily history 30+ days old should be recognized as stale'
      )
      assert.equal(
        a1Preview.inspectionOnly,
        true,
        'stale Canvas regime must never be presented as deployable'
      )
      assert.match(a1Preview.reason, /stale/i)
      assert.equal(
        a1Preview.legsSpec.length,
        2,
        'inspection preview should still expose its hypothetical legs'
      )

      // Offline regression: a failed NSE request must not block a normal
      // fixed-strike strategy from loading as an explicitly model-priced
      // preview. Loading must update positions, payoff, adjustment advice,
      // optimizer and the Backtest leg hand-off together.
      const offlinePage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      // No saved snapshot either, so the page has no quotes of any kind.
      await offlinePage.route('**/snapshots/index.json', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
      )
      await offlinePage.route('**/api/option-chain*', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            upstreamStatus: 502,
            stale: true,
            error: 'NSE unavailable (test fixture)',
          }),
        })
      )
      await offlinePage.goto(`${baseUrl}/classic`, { waitUntil: 'load', timeout: 60000 })
      await offlinePage.waitForFunction(
        () => typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function',
        null,
        { timeout: 30000 }
      )
      await offlinePage.waitForFunction(
        () => document.querySelectorAll('#expirySelect option').length > 1,
        null,
        { timeout: 20000 }
      )
      const offlineChoice = await offlinePage.evaluate(() => {
        const catalogue = window.__NIFTY_STRATEGY_CATALOGUE()
        const select = document.getElementById('stratSelSelect-backtest')
        const allowed = new Set([...(select?.options || [])].map((o) => o.value))
        // Only strategies the strategy list actually paints have a clickable
        // row: the global top-5 filter hides every setup outside the top five
        // by row P&L, so a catalogue-only pick can point at a strategy with no
        // row in the DOM and the row click below would time out. Rows are
        // matched on their title attribute (which holds the catalogue name)
        // because the visible label is rewritten once market data loads.
        const rowTitles = [...document.querySelectorAll('.strategy-tag')].map(
          (row) => row.getAttribute('title') || ''
        )
        const hasRenderedRow = (name) => rowTitles.some((title) => title.startsWith(`${name} —`))
        const item = catalogue.find(
          (t) =>
            Array.isArray(t.legs) &&
            t.legs.length &&
            !t.dynamicKind &&
            !/OI|PCR|Max Pain|VIX|Canvas|IV-Rank|Call-OI/i.test(t.name) &&
            !/["\\]/.test(t.name) &&
            allowed.has(t.name) &&
            hasRenderedRow(t.name)
        )
        return item ? { name: item.name, legCount: item.legs.length } : null
      })
      assert.ok(
        offlineChoice,
        'offline builder should expose a loadable fixed-leg strategy with a rendered row'
      )
      // Exercise the same visible strategy-row -> Load button path as a user,
      // rather than bypassing it with a direct global function call.
      const strategyRow = offlinePage
        .locator(`.strategy-tag[title^="${offlineChoice.name} —"]`)
        .first()
      await strategyRow.click()
      const loadButton = offlinePage
        .locator('.info-load-btn')
        .filter({ hasText: 'Load strategy' })
        .first()
      await loadButton.waitFor({ state: 'visible', timeout: 10000 })
      await loadButton.click()
      await offlinePage.waitForFunction(
        (name) => window.__lastTemplateLoad?.name === name && window.__lastTemplateLoad.ok === true,
        offlineChoice.name,
        { timeout: 10000 }
      )
      const loadedPreview = await offlinePage.evaluate(() => ({
        attempt: window.__lastTemplateLoad,
        title: document.getElementById('positionTitle')?.textContent || '',
        rows: document.querySelectorAll('#legsBody tr').length,
        payoffVisible: document.getElementById('payoffChartBox')?.hidden === false,
        payoffWidth: document.getElementById('payoffChart')?.getBoundingClientRect().width || 0,
        curveReady: !!document.getElementById('payoffChart')?.dataset.payoffCurveReady22,
        curvePoints: Number(
          document.getElementById('payoffChart')?.dataset.payoffCurvePainted22 || 0
        ),
        adjustment: document.getElementById('adjBody')?.textContent || '',
        pageWidth: document.documentElement.scrollWidth,
      }))
      assert.equal(
        loadedPreview.attempt.modelOnly,
        true,
        'offline load must be labelled as model-only'
      )
      assert.ok(
        loadedPreview.title.includes(offlineChoice.name),
        'loaded strategy name should appear in Positions'
      )
      assert.equal(
        loadedPreview.rows,
        offlineChoice.legCount,
        'all strategy legs should appear in Positions'
      )
      assert.ok(
        loadedPreview.payoffVisible && loadedPreview.payoffWidth > 0,
        'payoff graph should render after load'
      )
      assert.ok(
        loadedPreview.curveReady && loadedPreview.curvePoints >= 2,
        'actual finite payoff curve must be stroked; axes/text alone do not count'
      )
      assert.ok(
        loadedPreview.adjustment.length > 80,
        'adjustment advisor should refresh after load'
      )
      assert.ok(loadedPreview.pageWidth <= 1442, 'desktop builder should not overflow horizontally')

      await offlinePage.evaluate(() => {
        const panel = document.getElementById('strikeOptimizerPanel')
        if (panel) panel.open = true
        document.getElementById('optRunBtn')?.click()
      })
      await offlinePage.waitForFunction(
        () => {
          const text = document.getElementById('optBody')?.textContent || ''
          return text.length > 100 && !/with a live spot/i.test(text)
        },
        null,
        { timeout: 20000 }
      )
      const optimizerResult = await offlinePage.locator('#optBody').innerText()
      assert.ok(
        optimizerResult.length > 100 && !/with a live spot/i.test(optimizerResult),
        'optimizer should score candidates using the model-preview spot'
      )

      const backtestHandoff = await offlinePage.evaluate((name) => {
        const select = document.getElementById('stratSelSelect-backtest')
        const button = document.getElementById('stratSelLoad-backtest')
        if (!select || !button || ![...(select.options || [])].some((o) => o.value === name))
          return false
        select.value = name
        button.click()
        return true
      }, offlineChoice.name)
      assert.ok(backtestHandoff, 'Backtest strategy selector should be available')
      await offlinePage.waitForFunction(
        () => {
          const text = document.getElementById('btLegsSourceLine')?.textContent || ''
          return /Loaded:|exact Builder legs/i.test(text) && !/No legs loaded/i.test(text)
        },
        null,
        { timeout: 15000 }
      )
      const backtestState = await offlinePage.evaluate(() => ({
        title: document.getElementById('btActiveStrategyTitle')?.textContent || '',
        badge: document.getElementById('btActiveStrategyBadge')?.textContent || '',
        source: document.getElementById('btLegsSourceLine')?.textContent || '',
      }))
      assert.ok(
        backtestState.title.includes(offlineChoice.name),
        'Backtest should receive the selected strategy'
      )
      assert.match(
        backtestState.badge,
        new RegExp(String(offlineChoice.legCount)),
        'Backtest should receive the complete leg count'
      )
      assert.match(
        backtestState.source,
        /Loaded:|exact Builder legs/i,
        'Backtest should identify the loaded source'
      )
      await offlinePage.close()
    } finally {
      await browser.close()
    }
  } finally {
    serverProcess.kill()
  }
})
