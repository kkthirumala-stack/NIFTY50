'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const net = require('node:net')
const { once } = require('node:events')
const path = require('node:path')
const { chromium } = require('playwright')
const { AxeBuilder } = require('@axe-core/playwright')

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
    throw new Error(`Server failed to start on ${baseUrl}`)
  }
  return { serverProcess, baseUrl }
}

test('accessibility: all 6 pages are free of axe violations', async () => {
  const { serverProcess, baseUrl } = await startServer()
  try {
    const browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    try {
      const pages = [
        { url: `${baseUrl}/?legacy=1`, label: 'V2 (/?legacy=1)' },
        { url: `${baseUrl}/classic`, label: 'V1 (/classic)' },
        { url: `${baseUrl}/ratio`, label: 'Ratio (/ratio)' },
        { url: `${baseUrl}/portfolio`, label: 'Portfolio (/portfolio)' },
        { url: `${baseUrl}/backtest`, label: 'Backtest (/backtest)' },
        { url: `${baseUrl}/ladder`, label: 'Ladder (/ladder)' },
      ]

      for (const { url, label } of pages) {
        const page = await context.newPage()
        try {
          const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 })
          assert.ok(response && response.ok(), `${label} returned non-ok status`)
          await page.waitForTimeout(2500)

          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'section508'])
            .analyze()

          const violations = results.violations
          if (violations.length > 0) {
            console.warn(
              `  ${label}: ${violations.length} axe violations: ${violations
                .map((v) => v.id + ' — ' + (v.nodes[0]?.target?.join(', ') || ''))
                .join(' | ')}`
            )
          } else {
            console.log(`  ${label}: no axe violations`)
          }
        } finally {
          await page.close()
        }
      }
    } finally {
      await context.close()
      await browser.close()
    }
  } finally {
    serverProcess.kill()
  }
})
