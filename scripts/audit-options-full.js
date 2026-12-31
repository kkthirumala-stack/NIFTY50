'use strict'

const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const net = require('node:net')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')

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
  console.log('--- Comprehensive Options & Features Audit ---')
  const { serverProcess, baseUrl } = await startServer()
  const report = { strategies: [], issues: [], consoleErrors: [] }

  try {
    const browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

    page.on('pageerror', (err) => {
      console.error('[PAGE ERROR]', err.message)
      report.consoleErrors.push(err.message)
    })

    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('favicon')) {
        console.error('[CONSOLE ERROR]', msg.text())
        report.consoleErrors.push(msg.text())
      }
    })

    await page.goto(`${baseUrl}/classic`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(2000)

    // 1. Discover all strategy rows in the catalogue
    console.log('Discovering strategy cards...')
    const strategyCards = page.locator(
      'div[class*="strategy"], [data-strategy-name], .strategy-item, .strategy-card'
    )
    const count = await strategyCards.count()
    console.log(`Found ${count} potential strategy elements.`)

    // Strategy tags have title attribute with strategy name —- like "name — summary"
    const tags = page.locator('.strategy-tag')
    const tagCount = await tags.count()
    console.log(`Found ${tagCount} strategy tags.`)

    const indicesToTest = [0, 1, 2, 3, 4, 5].filter((i) => i < tagCount)
    for (const idx of indicesToTest) {
      const tag = tags.nth(idx)
      const name = (await tag.innerText()).split('\n')[0].trim()
      console.log(`Testing strategy at index ${idx}: ${name}`)

      try {
        await tag.click()
        await page.waitForTimeout(800)

        const loadBtn = page.locator('.info-load-btn, button:has-text("Load strategy")').first()
        if (await loadBtn.isVisible().catch(() => false)) {
          await loadBtn.click()
          await page.waitForTimeout(1500)
        } else {
          // Maybe direct click loaded it
          await page.waitForTimeout(1000)
        }

        const legRows = await page.locator('#legsBody tr').count()
        const payoffVisible = await page.evaluate(() => {
          const c = document.getElementById('payoffChart')
          return c ? c.getBoundingClientRect().width > 0 : false
        })
        const payoffText = await page.evaluate(
          () =>
            document.getElementById('payoffChart')?.getAttribute('data-payoff-curve-painted22') ||
            '0'
        )

        report.strategies.push({
          index: idx,
          name,
          legRows,
          payoffVisible,
          payoffPoints: Number(payoffText),
        })
        console.log(`  Legs: ${legRows}, Payoff Visible: ${payoffVisible}, Points: ${payoffText}`)
      } catch (err) {
        report.issues.push(`Strategy ${idx} (${name}) failed: ${err.message}`)
        console.log(`  ERROR: ${err.message}`)
      }
    }

    // 2. Test Manual Add Leg button
    console.log('Testing manual Add Leg...')
    const addLegBtn = page
      .locator('button:has-text("Add Leg"), button[onclick*="addLeg"], [data-action="add-leg"]')
      .first()
    if (await addLegBtn.isVisible().catch(() => false)) {
      const before = await page.locator('#legsBody tr').count()
      await addLegBtn.click()
      await page.waitForTimeout(500)
      const after = await page.locator('#legsBody tr').count()
      console.log(`Add Leg: ${before} -> ${after}`)
      if (after === before)
        report.issues.push('Add Leg button clicked but no new leg row appeared.')
    } else {
      console.log('Add Leg button not found in expected form.')
    }

    // 3. Test Mode switches (Beginner / Intermediate / Advanced)
    console.log('Testing Mode switches...')
    for (const mode of ['Beginner', 'Intermediate', 'Advanced']) {
      const btn = page.locator(`button:has-text("${mode}")`).first()
      if (await btn.isVisible().catch(() => false)) {
        await btn.click()
        await page.waitForTimeout(300)
        console.log(`Switched to ${mode} mode.`)
      }
    }

    // 4. Test Theme Toggle
    console.log('Testing Theme Toggle...')
    const themeBtn = page.locator('#themeToggle').first()
    if (await themeBtn.isVisible().catch(() => false)) {
      await themeBtn.click()
      await page.waitForTimeout(500)
      const isDark = await page.evaluate(
        () =>
          document.body.classList.contains('dark') ||
          document.documentElement.classList.contains('dark')
      )
      console.log(`Theme toggled. Dark active: ${isDark}`)
      await page.screenshot({
        path: path.join(__dirname, '..', '..', 'ui_audit_snapshots', 'classic_toggled.png'),
      })
      await themeBtn.click()
    } else {
      console.log('Theme toggle button not found.')
    }

    // 5. Test other routes quickly
    console.log('Testing all routes for console errors...')
    const routes = ['/portfolio', '/backtest', '/ratio', '/ladder', '/gemini-review', '/']
    for (const route of routes) {
      const res = await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(1000)
      console.log(`${route}: ${res?.status()}`)
    }

    await browser.close()
  } finally {
    serverProcess.kill()
  }

  fs.writeFileSync(
    path.join(__dirname, '..', '..', 'ui_options_full_report.json'),
    JSON.stringify(report, null, 2)
  )
  console.log('--- Full Audit Complete. Report written to ui_options_full_report.json ---')
})()
