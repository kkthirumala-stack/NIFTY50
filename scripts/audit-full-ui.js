'use strict'

const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const path = require('node:path')
const net = require('node:net')
const fs = require('node:fs')
const { once } = require('node:events')

const SCREENSHOT_DIR = path.join(__dirname, '..', '..', 'ui_audit_snapshots')
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
}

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
  console.log('--- Starting Full UI & Options Audit ---')
  const { serverProcess, baseUrl } = await startServer()
  const report = {
    pagesTested: [],
    templatesTested: [],
    themeCheck: {},
    responsiveCheck: {},
    consoleErrors: [],
    pageErrors: [],
    functionalIssues: [],
  }

  try {
    const browser = await chromium.launch({ headless: true })

    // 1. Audit Desktop Classic Page (1440x900)
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    page.on('pageerror', (err) => {
      console.error('[PAGE ERROR]', err.message)
      report.pageErrors.push(err.message)
    })

    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('favicon')) {
        console.error('[CONSOLE ERROR]', msg.text())
        report.consoleErrors.push(msg.text())
      }
    })

    console.log(`Navigating to ${baseUrl}/classic ...`)
    await page.goto(`${baseUrl}/classic`, { waitUntil: 'networkidle', timeout: 30000 })
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'classic_desktop_initial.png'),
      fullPage: true,
    })

    // Check title & key elements
    const title = await page.title()
    console.log(`Page Title: ${title}`)

    // Verify main components exist on Classic
    const checks = [
      { name: 'Header/Navbar', selector: 'header, .topnav, nav, .header' },
      {
        name: 'Strategy Catalogue / Tags',
        selector: '.strategy-tag, .tcard, [data-strategy-name]',
      },
      { name: 'Legs Table / Basket', selector: '#legsBody, .legs-table, #legsTable' },
      { name: 'Payoff Chart Canvas', selector: '#payoffChart, canvas' },
      {
        name: 'Greeks & Risk Summary',
        selector: '#greekTable, .stat-grid, .greeks-container, #statsBox',
      },
      {
        name: 'Day-by-day Backtest / Simulator',
        selector: '#btRunBtn, #runBtBtn, [onclick*="runBacktest"], #simRunBtn',
      },
    ]

    for (const check of checks) {
      const count = await page.locator(check.selector).count()
      const visible =
        count > 0 &&
        (await page
          .locator(check.selector)
          .first()
          .isVisible()
          .catch(() => false))
      report.pagesTested.push({ component: check.name, found: count, visible })
      console.log(`Component '${check.name}': count=${count}, visible=${visible}`)
    }

    // Test Theme Toggle
    console.log('Testing Theme Toggle...')
    const themeBtn = page.locator('#themeToggleBtn, .theme-btn, [onclick*="toggleTheme"]').first()
    if (await themeBtn.isVisible().catch(() => false)) {
      await themeBtn.click()
      await page.waitForTimeout(500)
      const isLight = await page.evaluate(() => document.body.classList.contains('light'))
      report.themeCheck = { toggleFound: true, lightModeActive: isLight }
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'classic_light_mode.png') })
      await themeBtn.click() // revert
      await page.waitForTimeout(500)
    } else {
      report.themeCheck = { toggleFound: false }
    }

    // Test Strategy Templates loading
    console.log('Testing Strategy Template Selection...')
    const strategyTags = page.locator('.strategy-tag, [data-strategy-name]')
    const tagCount = await strategyTags.count()
    console.log(`Found ${tagCount} strategy template options.`)

    const sampleIndices = [0, Math.floor(tagCount / 2), tagCount - 1].filter(
      (i) => i >= 0 && i < tagCount
    )
    for (const idx of sampleIndices) {
      const tag = strategyTags.nth(idx)
      const name = (await tag.innerText()).split('\n')[0].trim()
      try {
        await tag.click()
        await page.waitForTimeout(800)

        // Try clicking load button if drawer pops up
        const loadBtn = page.locator('.info-load-btn, button:has-text("Load strategy")').first()
        if (await loadBtn.isVisible().catch(() => false)) {
          await loadBtn.click()
          await page.waitForTimeout(800)
        }

        const legRows = await page.locator('#legsBody tr, .leg-row').count()
        const payoffPainted = await page.evaluate(() => {
          const chart = document.getElementById('payoffChart')
          return chart
            ? chart.dataset.payoffCurveReady22 === 'true' ||
                chart.getBoundingClientRect().height > 0
            : false
        })

        report.templatesTested.push({ name, legsLoaded: legRows, payoffRendered: payoffPainted })
        console.log(`Template '${name}': legs=${legRows}, payoffRendered=${payoffPainted}`)
      } catch (err) {
        report.functionalIssues.push(`Failed clicking template index ${idx}: ${err.message}`)
      }
    }

    // Test Manual Leg Addition
    console.log('Testing Manual Leg Addition...')
    const addLegBtn = page
      .locator('#addLegBtn, button:has-text("Add Leg"), [onclick*="addLeg"]')
      .first()
    if (await addLegBtn.isVisible().catch(() => false)) {
      const initialLegs = await page.locator('#legsBody tr').count()
      await addLegBtn.click()
      await page.waitForTimeout(500)
      const newLegs = await page.locator('#legsBody tr').count()
      console.log(`Manual Add Leg: initial=${initialLegs}, after click=${newLegs}`)
      if (newLegs <= initialLegs) {
        report.functionalIssues.push('Add Leg button clicked but leg count did not increase.')
      }
    }

    // Test Responsive Layouts (Mobile 375x812 & Tablet 768x1024)
    console.log('Testing Mobile Layout (375x812)...')
    const mobilePage = await browser.newPage({ viewport: { width: 375, height: 812 } })
    await mobilePage.goto(`${baseUrl}/classic`, { waitUntil: 'domcontentloaded' })
    await mobilePage.waitForTimeout(1000)
    await mobilePage.screenshot({
      path: path.join(SCREENSHOT_DIR, 'classic_mobile_375.png'),
      fullPage: true,
    })

    const overflowX = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    )
    report.responsiveCheck.mobileOverflow = overflowX
    console.log(`Mobile horizontal scroll overflow: ${overflowX}`)

    console.log('Testing Tablet Layout (768x1024)...')
    const tabletPage = await browser.newPage({ viewport: { width: 768, height: 1024 } })
    await tabletPage.goto(`${baseUrl}/classic`, { waitUntil: 'domcontentloaded' })
    await tabletPage.waitForTimeout(1000)
    await tabletPage.screenshot({
      path: path.join(SCREENSHOT_DIR, 'classic_tablet_768.png'),
      fullPage: true,
    })

    // 2. Audit Other Pages (/portfolio, /backtest, /ratio, /ladder)
    const routes = [
      { path: '/portfolio', name: 'Portfolio Workbench' },
      { path: '/backtest', name: 'Backtest Simulator' },
      { path: '/ratio', name: 'Ratio Strategy Builder' },
      { path: '/ladder', name: 'Ladder Simulator' },
    ]

    for (const route of routes) {
      console.log(`Testing route ${route.path}...`)
      const rPage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      const res = await rPage.goto(`${baseUrl}${route.path}`, { waitUntil: 'domcontentloaded' })
      const status = res ? res.status() : 0
      await rPage.waitForTimeout(1000)
      const filename = `${route.name.toLowerCase().replace(/\s+/g, '_')}.png`
      await rPage.screenshot({ path: path.join(SCREENSHOT_DIR, filename), fullPage: true })
      report.pagesTested.push({ route: route.path, name: route.name, status })
      await rPage.close()
    }

    await browser.close()
  } finally {
    serverProcess.kill()
  }

  // Write out JSON report
  fs.writeFileSync(
    path.join(__dirname, '..', '..', 'ui_audit_report.json'),
    JSON.stringify(report, null, 2)
  )
  console.log('--- Audit Complete. Report written to ui_audit_report.json ---')
})()
