'use strict'

const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  const port = await getAvailablePort()
  const server = spawn(
    process.execPath,
    [path.join(__dirname, '..', 'Nifty_Option_Chain_Server.js')],
    {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  )
  let serverStderr = ''
  server.stderr.on('data', (chunk) => {
    serverStderr += chunk
  })
  const baseUrl = `http://127.0.0.1:${port}`
  let ready = false
  let browser
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-live-strategy-audit-'))

  try {
    for (let i = 0; i < 80; i++) {
      if (server.exitCode !== null || server.signalCode !== null) break
      try {
        const response = await fetch(`${baseUrl}/health`)
        if (response.ok) {
          ready = true
          break
        }
      } catch (_) {
        /* server is still starting */
      }
      await sleep(100)
    }
    if (!ready) throw new Error(`App server failed to start: ${serverStderr}`)

    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`${baseUrl}/classic`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForFunction(
      () => typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function',
      null,
      { timeout: 30000 }
    )

    const mainCatalogue = await page.evaluate(() => window.__NIFTY_STRATEGY_CATALOGUE())
    if (!Array.isArray(mainCatalogue) || mainCatalogue.length === 0) {
      throw new Error(
        'Main builder strategy catalogue was empty; refusing to audit the stale snapshot instead.'
      )
    }

    const ratioPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    ratioPage.on('pageerror', (error) => pageErrors.push(error.message))
    await ratioPage.goto(`${baseUrl}/ratio`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await ratioPage.waitForFunction(
      () => typeof window.__NIFTY_BUILD_RATIO_AUDIT_CATALOGUE === 'function',
      null,
      { timeout: 30000 }
    )
    const ratioCatalogue = await ratioPage.evaluate(() =>
      window.__NIFTY_BUILD_RATIO_AUDIT_CATALOGUE()
    )
    if (!Array.isArray(ratioCatalogue) || ratioCatalogue.length === 0) {
      throw new Error('Ratio builder strategy catalogue was empty.')
    }

    if (pageErrors.length) {
      throw new Error('Strategy catalogue page raised JavaScript errors: ' + pageErrors.join(' | '))
    }

    const catalogue = [...mainCatalogue, ...ratioCatalogue]
    const jsonPath = path.join(tempDir, 'runtime-strategies.json')
    fs.writeFileSync(jsonPath, JSON.stringify(catalogue, null, 2))
    console.log(
      `Extracted ${mainCatalogue.length} main-builder and ${ratioCatalogue.length} ratio-builder strategies.`
    )

    const audit = spawnSync(
      process.execPath,
      [path.join(__dirname, 'audit-templates.js'), jsonPath],
      { encoding: 'utf8', env: process.env }
    )

    if (audit.stdout) process.stdout.write(audit.stdout)
    if (audit.stderr) process.stderr.write(audit.stderr)
    if (audit.error) throw audit.error
    process.exitCode = audit.status === null ? 1 : audit.status
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.kill()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('Live strategy audit failed:', error)
  process.exitCode = 1
})
