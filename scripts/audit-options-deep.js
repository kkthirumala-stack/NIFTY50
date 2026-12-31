'use strict'

const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const path = require('node:path')
const net = require('node:net')
const fs = require('node:fs')
const { once } = require('node:events')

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
  const baseUrl = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 50; i++) {
    if (serverProcess.exitCode !== null) break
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
    throw new Error(`Server failed to start on ${baseUrl}`)
  }
  return { serverProcess, baseUrl }
}

;(async () => {
  console.log('--- Deep Options & Controls Audit ---')
  const { serverProcess, baseUrl } = await startServer()
  const results = {}

  try {
    const browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

    await page.goto(`${baseUrl}/classic`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1500)

    // 1. Inspect Expiry Dropdowns
    results.expiries = await page.evaluate(() => {
      const select = document.querySelector(
        'select[id*="expiry"], select[id*="Exp"], #expSelect, .expiry-select'
      )
      return select ? Array.from(select.options).map((o) => o.value || o.textContent.trim()) : []
    })

    // 2. Inspect Legs Table & Data
    results.legsCountInitial = await page.locator('#legsBody tr').count()

    // 3. Test Spot Price / Target Controls
    results.controlsFound = await page.evaluate(() => {
      const ids = [
        'targetSpot',
        'spotInput',
        'ivShift',
        'daysToExpiry',
        'lotSizeInput',
        'futPrice',
        'addLegBtn',
        'resetBtn',
        'clearLegsBtn',
      ]
      const found = {}
      ids.forEach((id) => {
        const el = document.getElementById(id) || document.querySelector(`.${id}`)
        found[id] = !!el
      })
      return found
    })

    // 4. Test Key Metric Elements (Max Profit, Max Loss, Breakeven, Greeks)
    results.metricsDOM = await page.evaluate(() => {
      const getTxt = (id) => document.getElementById(id)?.textContent?.trim() || null
      return {
        maxProfit: getTxt('maxProfit') || getTxt('maxProf') || getTxt('statMaxProfit'),
        maxLoss: getTxt('maxLoss') || getTxt('statMaxLoss'),
        breakeven: getTxt('breakEven') || getTxt('breakeven') || getTxt('statBreakeven'),
        netPremium: getTxt('netPremium') || getTxt('statNetPremium'),
        delta: getTxt('totDelta') || getTxt('deltaVal'),
        theta: getTxt('totTheta') || getTxt('thetaVal'),
        vega: getTxt('totVega') || getTxt('vegaVal'),
        gamma: getTxt('totGamma') || getTxt('gammaVal'),
      }
    })

    // 5. Test Button Interactions (Add Leg, Clear Legs, Toggle Buy/Sell)
    const legRowBefore = await page.locator('#legsBody tr').count()

    // Attempt clicking Add Leg button or calling addLeg function directly
    await page.evaluate(() => {
      if (typeof window.addLeg === 'function') {
        window.addLeg()
      } else if (typeof window.addCustomLeg === 'function') {
        window.addCustomLeg()
      } else {
        const btn = document.querySelector('button[onclick*="addLeg"], .add-leg-btn')
        if (btn) btn.click()
      }
    })
    await page.waitForTimeout(500)
    const legRowAfter = await page.locator('#legsBody tr').count()
    results.addLegTest = {
      before: legRowBefore,
      after: legRowAfter,
      success: legRowAfter > legRowBefore,
    }

    // 6. Test Web Design / CSS Inspection
    results.design = await page.evaluate(() => {
      const body = document.body
      const compStyle = window.getComputedStyle(body)
      const fonts = compStyle.fontFamily
      const bg = compStyle.backgroundColor
      const color = compStyle.color

      const mainContainer =
        document.querySelector('main, .container, .app-container, .builder-shell') || body
      const width = mainContainer.getBoundingClientRect().width

      return {
        fontFamily: fonts,
        backgroundColor: bg,
        textColor: color,
        containerWidth: width,
        hasResponsiveRules: document.querySelectorAll('style, link[rel="stylesheet"]').length > 0,
      }
    })

    console.log('Results:', JSON.stringify(results, null, 2))
    fs.writeFileSync(
      path.join(__dirname, '..', '..', 'ui_options_deep_report.json'),
      JSON.stringify(results, null, 2)
    )

    await browser.close()
  } finally {
    serverProcess.kill()
  }
})()
