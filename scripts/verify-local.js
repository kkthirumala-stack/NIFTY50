'use strict'

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const { once } = require('node:events')
const path = require('node:path')
const { chromium } = require('playwright')

// Pick a free ephemeral port the same way Nifty_Option_Chain_Server.test.js
// does, so the script never collides with anything already listening.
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

async function main() {
  const snapshotDir = path.resolve(
    process.env.NIFTY_SNAPSHOT_DIR || path.join(__dirname, '..', 'artifacts', 'page-snapshots')
  )
  fs.mkdirSync(snapshotDir, { recursive: true })
  console.log(`Page snapshots will be saved to ${snapshotDir}`)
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

  // Wait for server to become ready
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
    process.exitCode = 1
    throw new Error(`Server failed to start on ${baseUrl}: ${serverStderr}`)
  }

  console.log(`Server started on ${baseUrl}`)
  const browser = await chromium.launch()

  // Always tear down the browser and the spawned server, whatever happens —
  // a timeout or throw must not leak a node.exe holding the port.
  const results = []
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

    const pagesToCheck = [
      { url: `${baseUrl}/`, label: 'V2 (/)' },
      { url: `${baseUrl}/classic`, label: 'Classic (/classic)' },
      { url: `${baseUrl}/ratio`, label: 'Ratio (/ratio)' },
      { url: `${baseUrl}/portfolio`, label: 'Portfolio (/portfolio)' },
      { url: `${baseUrl}/backtest`, label: 'Backtest (/backtest)' },
      { url: `${baseUrl}/ladder`, label: 'Ladder (/ladder)' },
      { url: `${baseUrl}/gemini-review`, label: 'Gemini review (/gemini-review)' },
    ]

    for (const { url, label } of pagesToCheck) {
      // Collect JS errors for THIS page only. A single page-level listener
      // registered once and never removed would accumulate across pages and
      // double-count later failures; scoping it per page keeps counts exact.
      const errors = []
      const onPageError = (e) => errors.push('pageerror: ' + e.message)
      const onConsole = (msg) => {
        if (msg.type() !== 'error') return
        const message = msg.text()
        // The local server already enforces CSP with an HTTP response header.
        // Chromium also reports an inert duplicate meta policy from injected page fragments;
        // it is not a page runtime failure and cannot weaken the response-header policy.
        if (
          /Content Security Policy .* delivered via a <meta> element outside the document's <head>/i.test(
            message
          )
        )
          return
        errors.push('console: ' + message)
      }
      const onPageErrorBound = page.on.bind(page)
      onPageErrorBound('pageerror', onPageError)
      page.on('console', onConsole)

      const started = Date.now()
      console.log(`Checking ${label}...`)
      let failed = false
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
        await page.waitForTimeout(1200)
        if (label === 'Classic (/classic)') {
          // Exercise a real fixed-leg strategy load deterministically. The
          // selector UI is populated asynchronously and is not the source of
          // truth; use the public runtime catalogue + loadTemplate API, as the
          // dedicated integration suite does. Force the documented offline
          // path so an external NSE response cannot make this smoke test flaky.
          // Leave the app's shared option-chain API untouched: a route installed
          // here would leak into subsequent page smoke tests.
          await page.waitForFunction(
            () => typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function',
            null,
            { timeout: 20000 }
          )
          await page.waitForFunction(
            () => document.querySelectorAll('#expirySelect option').length > 1,
            null,
            { timeout: 20000 }
          )
          const choice = await page.evaluate(() => {
            const catalogue = window.__NIFTY_STRATEGY_CATALOGUE()
            const select = document.getElementById('stratSelSelect-backtest')
            const allowed = new Set([...(select?.options || [])].map((o) => o.value))
            const item = catalogue.find(
              (t) =>
                Array.isArray(t.legs) &&
                t.legs.length &&
                !t.dynamicKind &&
                !/OI|PCR|Max Pain|VIX|Canvas|IV-Rank|Call-OI/i.test(t.name) &&
                allowed.has(t.name)
            )
            return item ? { name: item.name, legCount: item.legs.length } : null
          })
          if (!choice) {
            errors.push(
              'classic strategy-load regression: no fixed-leg strategy is available in the runtime catalogue'
            )
          } else {
            await page.evaluate((name) => window.loadTemplate(name), choice.name)
            const loaded = await page
              .waitForFunction(
                (name) =>
                  window.__lastTemplateLoad?.name === name && window.__lastTemplateLoad.ok === true,
                choice.name,
                { timeout: 10000 }
              )
              .then(() => true)
              .catch(() => false)
            if (!loaded)
              errors.push(
                'classic strategy-load regression: loadTemplate did not complete for ' + choice.name
              )
            else {
              // Reproduce the hidden/zero-width first-paint case, then reveal
              // the chart and demand a genuine payoff-curve-ready marker.
              // A few text pixels on the canvas are not a successful graph.
              await page.evaluate(() => {
                const box = document.getElementById('payoffChartBox')
                if (!box) return
                box.style.display = 'none'
                window.redrawTabCharts?.('trade')
                box.style.display = ''
                window.redrawTabCharts?.('trade')
              })
              await page
                .waitForFunction(
                  () => {
                    const c = document.getElementById('payoffChart')
                    return !!(c && c.dataset.payoffCurveReady22)
                  },
                  null,
                  { timeout: 5000 }
                )
                .catch(() => false)
              await page.waitForTimeout(150)
              const payoffState = await page.evaluate(() => {
                const box = document.getElementById('payoffChartBox')
                const canvas = document.getElementById('payoffChart')
                if (!box || !canvas) return { exists: false }
                const ctx = canvas.getContext('2d')
                let painted = false
                try {
                  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
                  for (let i = 3; i < pixels.length; i += 4) {
                    if (pixels[i] > 0) {
                      painted = true
                      break
                    }
                  }
                } catch (_) {}
                return {
                  exists: true,
                  visible: !box.hidden && box.getBoundingClientRect().width >= 120,
                  width: canvas.width,
                  height: canvas.height,
                  painted,
                  curveReady: !!canvas.dataset.payoffCurveReady22,
                  loadedLegs: document.querySelectorAll('#legsBody tr').length,
                }
              })
              if (
                !payoffState.exists ||
                !payoffState.visible ||
                payoffState.width < 120 ||
                payoffState.height < 160 ||
                !payoffState.painted ||
                !payoffState.curveReady ||
                payoffState.loadedLegs !== choice.legCount
              ) {
                errors.push(
                  'classic strategy-load payoff regression: ' + JSON.stringify(payoffState)
                )
              }
            }
          }
        }
        if (label === 'Classic (/classic)') {
          // Exercise the actual Paper Trade Deck workflow after the fixed-leg
          // strategy/payoff check above. This is paper-only; no broker/order API
          // is called. A fresh browser context keeps localStorage isolated.
          const paperReady = await page.evaluate(() => {
            const deck = document.getElementById('paperTradeDeck')
            if (deck) deck.open = true
            const button = document.getElementById('startPaperBtn')
            return {
              exists: !!button,
              disabled: !!button?.disabled,
              strategy: window.__lastTemplateLoad?.name || '',
            }
          })
          if (!paperReady.exists || paperReady.disabled || !paperReady.strategy) {
            errors.push(
              'paper-trading regression: Start Paper Trade is unavailable after loading a valid strategy: ' +
                JSON.stringify(paperReady)
            )
          } else {
            await page.locator('#startPaperBtn').evaluate((button) => button.click())
            const paperStarted = await page
              .waitForFunction(
                (name) => {
                  const rows = [...document.querySelectorAll('#paperTradesListBody tr[data-trade]')]
                  return rows.some(
                    (row) =>
                      row.textContent.includes(name) && row.textContent.includes('MONITORING')
                  )
                },
                paperReady.strategy,
                { timeout: 5000 }
              )
              .then(() => true)
              .catch(() => false)
            if (!paperStarted) {
              const paperState = await page.evaluate(() => ({
                status: document.getElementById('paperStatus')?.textContent || '',
                rows: document.getElementById('paperTradesListBody')?.innerText || '',
                payoff: document.getElementById('paperPayoffMeta67')?.textContent || '',
              }))
              errors.push(
                'paper-trading regression: starting a trade did not create/monitor a saved paper trade: ' +
                  JSON.stringify(paperState)
              )
            } else {
              // Close the test trade through the deck action and confirm the
              // persisted row transitions to Closed. This is still paper-only.
              page.once('dialog', (dialog) => dialog.accept())
              const closeButton = page
                .locator('#paperTradesListBody tr[data-trade] button[data-pt-act="close"]')
                .first()
              await closeButton.evaluate((button) => button.click())
              const paperClosed = await page
                .waitForFunction(
                  (name) => {
                    const row = [
                      ...document.querySelectorAll('#paperTradesListBody tr[data-trade]'),
                    ].find((item) => item.textContent.includes(name))
                    return !!(row && /\bClosed\b/.test(row.textContent))
                  },
                  paperReady.strategy,
                  { timeout: 5000 }
                )
                .then(() => true)
                .catch(() => false)
              if (!paperClosed) {
                const paperState = await page.evaluate(() => ({
                  status: document.getElementById('paperStatus')?.textContent || '',
                  rows: document.getElementById('paperTradesListBody')?.innerText || '',
                }))
                errors.push(
                  'paper-trading regression: Close Trade did not mark the paper trade closed: ' +
                    JSON.stringify(paperState)
                )
              }
            }
          }
        }
        if (label === 'Backtest (/backtest)') {
          // The standalone simulator must load observed history and produce
          // a real day-wise result table/KPI strip when its Run button is used.
          const history = await page.evaluate(async () => {
            try {
              if (window.historyLoadPromise) await window.historyLoadPromise
              return {
                failed: !!window.historyLoadFailed,
                observations: window.historicalCsv?.observations?.length || 0,
                message: window.historyStatusText || '',
              }
            } catch (error) {
              return { failed: true, observations: 0, message: error.message }
            }
          })
          if (history.failed || history.observations < 2) {
            errors.push(
              'backtest regression: historical data did not load: ' + JSON.stringify(history)
            )
          } else {
            await page.locator('#runDayWiseBtBtn').evaluate((button) => button.click())
            const backtestReady = await page
              .waitForFunction(
                () => {
                  const strip = document.getElementById('btKpiStrip')
                  const rows = document.querySelectorAll('#dayWiseBtTableBody tr')
                  return !!(strip && getComputedStyle(strip).display !== 'none' && rows.length > 1)
                },
                null,
                { timeout: 20000 }
              )
              .then(() => true)
              .catch(() => false)
            if (!backtestReady) {
              const backtestState = await page.evaluate(() => ({
                status: document.getElementById('scenarioStatus')?.textContent || '',
                kpis: document.getElementById('btKpiCards')?.innerText || '',
                rows: document.querySelectorAll('#dayWiseBtTableBody tr').length,
                historyFailed: !!window.historyLoadFailed,
              }))
              errors.push(
                'backtest regression: Run Full Simulation did not render historical results: ' +
                  JSON.stringify(backtestState)
              )
            }
          }
        }
        const snapshotName = label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
        await page.screenshot({
          path: path.join(snapshotDir, `${snapshotName}--desktop.png`),
          fullPage: true,
          animations: 'disabled',
        })
        // Check tablet and narrow mobile breakpoints used by common devices. A
        // horizontally scrollable data table is fine; the document itself
        // must not become wider than the viewport.
        for (const width of [768, 390, 320]) {
          await page.setViewportSize({ width, height: 844 })
          await page.waitForTimeout(100)
          const layout = await page.evaluate(() => {
            const viewport = document.documentElement.clientWidth
            const documentWidth = Math.max(
              document.documentElement.scrollWidth,
              document.body?.scrollWidth || 0
            )
            const describe = (el) => {
              const rect = el.getBoundingClientRect()
              return {
                tag: el.tagName.toLowerCase(),
                id: el.id || '',
                className: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                width: Math.round(rect.width),
                clientWidth: el.clientWidth,
                scrollWidth: el.scrollWidth,
                overflowX: getComputedStyle(el).overflowX,
              }
            }
            const offenders = [...document.querySelectorAll('body *')]
              .map(describe)
              .filter((el) => el.right > viewport + 2 && el.width > 0)
              .sort((a, b) => b.right - a.right)
              .slice(0, 6)
            const table = document.querySelector('#backtestTableBody')?.closest('table')
            const parents = []
            for (let el = table?.parentElement; el && parents.length < 6; el = el.parentElement)
              parents.push(describe(el))
            return { viewport, document: documentWidth, offenders, parents }
          })
          if (layout.document > layout.viewport + 2) {
            errors.push(
              `layout overflow at ${width}px: document ${layout.document}px vs viewport ${layout.viewport}px; offenders=${JSON.stringify(layout.offenders)}`
            )
          }
          if (width === 768 || width === 390) {
            const device = width === 768 ? 'tablet' : 'mobile'
            await page.screenshot({
              path: path.join(snapshotDir, `${snapshotName}--${device}.png`),
              fullPage: true,
              animations: 'disabled',
            })
          }
        }
        await page.setViewportSize({ width: 1440, height: 900 })
      } catch (err) {
        failed = true
        errors.push(`navigation: ${err.message.split('\n')[0]}`)
      } finally {
        // Remove this page's listeners so the next page starts clean.
        page.off('pageerror', onPageError)
        page.off('console', onConsole)
      }

      const elapsed = ((Date.now() - started) / 1000).toFixed(1)
      let title = ''
      try {
        title = await page.title()
      } catch (_) {
        /* page may be dead after a failed goto */
      }

      console.log(`  ${failed ? '✗' : '✓'} Title: "${title}"`)
      console.log(`  ${failed ? '✗' : '✓'} JS Errors: ${errors.length} (${elapsed}s)`)
      if (errors.length) {
        for (const e of errors.slice(0, 10)) console.log(`    ${e}`)
        if (errors.length > 10) console.log(`    …and ${errors.length - 10} more`)
      }
      results.push({ label, errors, failed, elapsed })
    }

    console.log('\n=== LOCAL VERIFICATION SUMMARY ===')
    for (const r of results) {
      console.log(
        `  ${r.failed || r.errors.length ? '✗' : '✓'} ${r.label} — ${r.errors.length} JS error(s), ${r.elapsed}s`
      )
    }
    const totalErrors = results.reduce((n, r) => n + r.errors.length, 0)
    const failedPages = results.filter((r) => r.failed).length
    fs.writeFileSync(
      path.join(snapshotDir, 'verification-summary.json'),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          pages: results.map((r) => ({
            label: r.label,
            errors: r.errors,
            failed: r.failed,
            elapsedSeconds: Number(r.elapsed),
          })),
        },
        null,
        2
      )
    )
    console.log(`Snapshots: ${results.length * 3} viewport captures | Directory: ${snapshotDir}`)
    console.log(
      `Pages: ${results.length} | Failed loads: ${failedPages} | Total JS Errors: ${totalErrors}`
    )
    if (totalErrors > 0 || failedPages > 0) {
      process.exitCode = 1
    } else {
      console.log('ALL LOCAL PAGES PASSED VERIFICATION WITH ZERO JS ERRORS!')
    }
  } finally {
    await browser.close().catch(() => {})
    serverProcess.kill()
  }
}

main().catch((err) => {
  console.error('Verification failed:', err)
  process.exit(1)
})
