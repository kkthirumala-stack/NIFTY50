const { chromium } = require('playwright')
const fs = require('fs')

;(async () => {
  const pages = ['Nifty_Strategy_Builder.html', 'Nifty_Portfolio.html', 'backtest_simulator.html']
  const outDir = 'scripts/qa-screens'
  fs.mkdirSync(outDir, { recursive: true })
  const browser = await chromium.launch({ headless: true })
  const ctx = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
  })
  for (const p of pages) {
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push('console.error: ' + m.text())
    })
    await page
      .goto('http://127.0.0.1:8765/' + p, { waitUntil: 'networkidle', timeout: 30000 })
      .catch((e) => console.log('goto err', p, e.message))
    await page.waitForTimeout(1500)
    // Count visible buttons and check for clipping/overflow
    const btnReport = await page.evaluate(() => {
      const out = []
      const btns = [...document.querySelectorAll('button')]
      for (const b of btns) {
        if (b.offsetParent === null) continue
        const r = b.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        out.push({
          txt: (b.textContent || '').trim().slice(0, 32),
          w: Math.round(r.width),
          h: Math.round(r.height),
          x: Math.round(r.x),
          y: Math.round(r.y),
        })
      }
      // detect any element extending past viewport width
      const overflow = []
      for (const el of document.querySelectorAll('body *')) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.right > window.innerWidth + 1) {
          overflow.push(
            (
              el.tagName +
              '.' +
              (el.className && el.className.baseVal !== undefined
                ? ''
                : String(el.className || '').split(' ')[0])
            ).slice(0, 40)
          )
          if (overflow.length > 8) break
        }
      }
      return { count: out.length, buttons: out, overflow: [...new Set(overflow)] }
    })
    console.log('=== ' + p + ' ===')
    console.log('  visible buttons:', btnReport.count)
    console.log(
      '  viewport overflow:',
      btnReport.overflow.length ? btnReport.overflow.join(' | ') : 'none'
    )
    if (errors.length) console.log('  errors:', errors.slice(0, 5).join(' | '))
    else console.log('  errors: none')
    await page.screenshot({ path: outDir + '/' + p + '.png', fullPage: false })
    await page.close()
  }
  await browser.close()
  console.log('Done.')
})()
