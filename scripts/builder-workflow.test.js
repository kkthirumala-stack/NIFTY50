'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
const path = require('node:path');
const { chromium } = require('playwright');

async function getAvailablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer() {
  const port = await getAvailablePort();
  const serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'Nifty_Option_Chain_Server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  serverProcess.stderr.on('data', (chunk) => { stderr += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) { ready = true; break; }
    } catch (_) {}
    await sleep(100);
  }
  if (!ready) {
    serverProcess.kill();
    throw new Error(`Builder test server failed to start: ${stderr}`);
  }
  return { serverProcess, baseUrl };
}

test('classic builder loads static strategies without NSE, keeps payoff/advisor aligned, and exercises optimizer, save/load and backtest', async () => {
  const { serverProcess, baseUrl } = await startServer();
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(120000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !/ERR_NAME_NOT_RESOLVED|net::ERR_FAILED|status of 502|status of 503/.test(message.text())) {
        pageErrors.push(message.text());
      }
    });

    // Deterministically exercise the offline/model path. The application must
    // still construct ordinary static strategies, but must not call estimates
    // live executable quotes.
    await page.addInitScript(() => {
      localStorage.removeItem('nifty-paper-strategies-v1');
      // Skip the optional 610k-row option-history file; daily CSV remains
      // the real historical universe for this model-priced backtest test.
      window.__quotesSkip76 = true;
      localStorage.setItem('niftyLayoutV1', 'trade-positions-left');
      localStorage.setItem('niftyLayoutV3migrated', '1');
    });
    await page.route('**/api/option-chain**', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'deterministic test: NSE unavailable' })
    }));
    await page.route('**/api/quote**', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'deterministic test: quote provider unavailable' })
    }));

    const response = await page.goto(`${baseUrl}/classic`, { waitUntil: 'load', timeout: 60000 });
    assert.ok(response && response.ok(), 'classic builder should serve successfully');
    await page.waitForFunction(() =>
      typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function' &&
      typeof window.loadTemplate === 'function' &&
      typeof window.setLayout === 'function',
    null, { timeout: 45000 });

    const loadAudit = await page.evaluate(() => {
      const rows = window.__NIFTY_STRATEGY_CATALOGUE();
      const offlineLoadable = rows.filter((row) =>
        row.loaderKind === 'static' && Array.isArray(row.legs) && row.legs.length > 0
      );
      const failures = [];
      const animation = document.getElementById('payoffAnimToggle');
      if (animation) animation.checked = false;

      for (const row of offlineLoadable) {
        try {
          window.loadTemplate(row.name);
          const actualLegs = document.querySelectorAll('#legsBody tr').length;
          const title = document.getElementById('positionTitle')?.textContent || '';
          if (actualLegs !== row.legs.length) {
            failures.push(row.name + ': expected ' + row.legs.length + ' position rows, got ' + actualLegs);
          }
          if (!title.includes(row.name)) failures.push(row.name + ': Positions header did not update');
          if (document.getElementById('payoffChartBox')?.hidden) failures.push(row.name + ': payoff chart remained hidden');
          if (!document.getElementById('adjBody')?.textContent.trim()) failures.push(row.name + ': adjustment advisor is empty');
          if (!document.querySelector('#rollBody table tbody tr')) failures.push(row.name + ': roll/adjustment comparator has no actionable rows');
          const kpi = document.getElementById('btKpiStrip');
          if (!kpi || kpi.style.display === 'none') failures.push(row.name + ': backtest KPI strip did not update');
          const analysisError = document.getElementById('analysisError');
          if (analysisError && !analysisError.hidden) failures.push(row.name + ': analysis render error: ' + analysisError.textContent);
        } catch (error) {
          failures.push(row.name + ': threw ' + error.message);
        }
      }
      return {
        catalogueCount: rows.length,
        offlineLoadableCount: offlineLoadable.length,
        failures,
        optimizerCandidate: offlineLoadable.find((row) => row.legs.length >= 2 && row.legs.length <= 4)?.name || null
      };
    });
    assert.ok(loadAudit.catalogueCount > 0, 'runtime strategy catalogue should be populated');
    assert.ok(loadAudit.offlineLoadableCount > 0, 'at least one static strategy should be offline-loadable');
    assert.deepEqual(loadAudit.failures, [], 'every offline-loadable strategy should populate positions, payoff and advisor');
    console.log(`Builder workflow audit: ${loadAudit.offlineLoadableCount} offline-loadable static strategies passed out of ${loadAudit.catalogueCount} runtime catalogue entries.`);

    // The right-side payoff panel must stay to the right of the positions
    // panel in the requested Trade Left layout; adjustment guidance sits below
    // the payoff chart rather than overlapping it.
    await page.evaluate(() => window.setLayout('trade-positions-left'));
    const geometry = await page.evaluate(() => {
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width, height:r.height };
      };
      const css = (el) => el ? (() => { const s=getComputedStyle(el); return {display:s.display, position:s.position, gridColumn:s.gridColumn, gridRow:s.gridRow, width:s.width, transform:s.transform}; })() : null;
      const pos = document.getElementById('positionsPanel');
      const chart = document.getElementById('payoffChartBox');
      const advisor = document.getElementById('adjBody');
      const workspace = document.getElementById('mainPanel-trade');
      const rail = workspace?.querySelector('.rail');
      const street = workspace?.querySelector('.street');
      const viewPayoff = document.getElementById('viewPayoff');
      return {
        layout: document.body.getAttribute('data-layout'),
        viewportWidth: window.innerWidth,
        positions: rect(pos), chart: rect(chart), advisor: rect(advisor),
        workspace: rect(workspace), rail: rect(rail), street: rect(street), viewPayoff: rect(viewPayoff),
        payoffInsideStreet: !!street?.contains(viewPayoff),
        positionsCss: css(pos), chartCss: css(chart), workspaceCss: css(workspace), streetCss: css(street), payoffCss: css(viewPayoff),
        canvasWidth: document.getElementById('payoffChart')?.width ?? 0,
        canvasHeight: document.getElementById('payoffChart')?.height ?? 0
      };
    });
    assert.equal(geometry.layout, 'trade-positions-left');
    assert.ok(geometry.positions?.right !== null && geometry.chart?.left !== null && geometry.positions.right <= geometry.chart.left + 2,
      'positions should be on the left and payoff chart on the right: ' + JSON.stringify(geometry));
    assert.ok(geometry.chart.left < geometry.viewportWidth * 0.5,
      'desktop Trade Left should use a true two-column workbench, not leave an unused middle column: ' + JSON.stringify(geometry));
    assert.ok(geometry.payoffInsideStreet, 'payoff pane must live inside the right-hand analysis column: ' + JSON.stringify(geometry));
    assert.ok(Math.abs(geometry.positions.top - geometry.viewPayoff.top) < 40,
      'positions panel and right-hand payoff panel should start on the same aligned workbench row: ' + JSON.stringify(geometry));
    assert.ok(geometry.rail?.height <= 320,
      'strategy picker should be compact and scroll internally above the trade row: ' + JSON.stringify(geometry));
    assert.ok(geometry.canvasWidth > 0 && geometry.canvasHeight > 0, 'payoff canvas should be sized after strategy load');
    assert.ok(geometry.advisor?.top !== null && geometry.advisor.top >= geometry.chart.bottom,
      'adjustment advisor should be below the payoff graph: ' + JSON.stringify(geometry));

    // Exercise the optimizer with a compact strategy and a small strike grid.
    assert.ok(loadAudit.optimizerCandidate, 'a compact static strategy is needed for optimizer integration coverage');
    await page.evaluate((name) => {
      window.loadTemplate(name);
      const range = document.getElementById('optRange');
      if (range) range.value = '250';
      let details = document.getElementById('optRunBtn')?.closest('details');
      while (details) { details.open = true; details = details.parentElement?.closest('details') || null; }
      document.getElementById('optRunBtn')?.click();
    }, loadAudit.optimizerCandidate);
    await page.waitForFunction(() => {
      const body = document.getElementById('optBody');
      return !!body && !!body.querySelector('table tbody tr');
    }, null, { timeout: 60000 });
    const optimizerRows = await page.locator('#optBody table tbody tr').count();
    assert.ok(optimizerRows > 0, 'optimizer should return scored strike candidates');

    // Save then reload the exact builder legs; this must repaint both the
    // left positions table and the right payoff graph.
    const savedLegCount = await page.locator('#legsBody tr').count();
    await page.evaluate(() => {
      // Paper Trade Deck controls live in a collapsible/secondary panel;
      // trigger the real handlers without requiring the panel to be opened
      // just to test persistence behavior.
      document.getElementById('savePaperStrategyBtn')?.click();
      const select = document.getElementById('savedPaperStrategiesSelect');
      if (!select) throw new Error('saved strategy selector missing');
      select.value = '-1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      select.value = '0';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction((count) =>
      document.querySelectorAll('#legsBody tr').length === count &&
      !document.getElementById('payoffChartBox')?.hidden,
    savedLegCount, { timeout: 30000 });
    assert.equal(await page.locator('#legsBody tr').count(), savedLegCount, 'saved strategy reload should restore every leg');

    // Verify the same workspace stacks cleanly on a phone-sized viewport.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      if (typeof window.setMainTab === 'function') window.setMainTab('trade');
      window.setLayout('trade-positions-left');
    });
    const mobileGeometry = await page.evaluate(() => {
      const rect = (id) => {
        const el = document.getElementById(id);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width };
      };
      return {
        width: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        rail: rect('mainPanel-trade') && (() => { const r=document.querySelector('#mainPanel-trade .rail')?.getBoundingClientRect(); return r ? {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height} : null; })(),
        positions: rect('positionsPanel'),
        street: rect('viewPayoff'),
        chart: rect('payoffChartBox'),
        advisor: rect('adjBody')
      };
    });
    assert.ok(mobileGeometry.rail && mobileGeometry.positions && mobileGeometry.chart && mobileGeometry.street,
      'mobile Trade Left should keep strategy picker, positions and payoff panels present');
    assert.ok(mobileGeometry.rail.top < mobileGeometry.positions.top && mobileGeometry.rail.height <= 280,
      'mobile strategy picker should stay compact above the positions panel: ' + JSON.stringify(mobileGeometry));
    assert.ok(mobileGeometry.positions.left >= -1 && mobileGeometry.positions.right <= mobileGeometry.width + 1,
      'mobile positions panel must fit the viewport: ' + JSON.stringify(mobileGeometry));
    assert.ok(mobileGeometry.chart.left >= -1 && mobileGeometry.chart.right <= mobileGeometry.width + 1,
      'mobile payoff graph must fit the viewport: ' + JSON.stringify(mobileGeometry));
    assert.ok(mobileGeometry.street.top >= mobileGeometry.positions.bottom - 1,
      'mobile payoff panel should stack below positions: ' + JSON.stringify(mobileGeometry));
    assert.ok(mobileGeometry.scrollWidth <= mobileGeometry.width + 2,
      'mobile builder must not create horizontal page overflow: ' + JSON.stringify(mobileGeometry));

    // Run one strategy through the actual expiry-backtest button using a
    // short sampled window, rather than only unit-testing the math module.
    await page.evaluate(async (name) => {
      // Wait for the app's daily spot/IV history stage only. The optional
      // option-quote enhancement was skipped before page scripts started.
      window.__quotesSkip76 = true;
      if (window.historyLoadPromise) await window.historyLoadPromise;
      const observations = window.historicalCsv?.observations || [];
      const period = document.getElementById('btPeriod');
      const speed = document.getElementById('btSpeedMode');
      const start = document.getElementById('btStartDate');
      const end = document.getElementById('btEndDate');
      if (period) period.value = observations.length > 100 ? 'custom' : '5y';
      if (speed) speed.value = 'sample5';
      if (observations.length > 100) {
        if (start) start.value = observations[Math.max(0, observations.length - 220)].iso;
        if (end) end.value = observations[observations.length - 1].iso;
      }
      const entry = document.getElementById('btEntryDte');
      const exit = document.getElementById('btExitDte');
      if (entry) entry.value = '45';
      if (exit) exit.value = '0';
      window.backtestStrategy(name);
    }, loadAudit.optimizerCandidate);

    await page.waitForFunction(() => {
      const status = document.getElementById('backtestStatus')?.textContent || '';
      const progress = document.getElementById('btProgressWrap');
      const rows = document.querySelectorAll('#btResultsBody tr').length;
      const terminalNoTrade = /No trades with sufficient data|No eligible expiry dates/.test(status);
      const failed = /Backtest error/.test(status);
      const running = /Generating historical scenario data|Processing \d+\//.test(status);
      return failed || terminalNoTrade || rows > 0 && progress?.style.display === 'none' || !!status && !running && progress?.style.display === 'none';
    }, null, { timeout: 150000 });
    const backtest = await page.evaluate(() => ({
      status: document.getElementById('backtestStatus')?.textContent || '',
      rows: document.querySelectorAll('#btResultsBody tr').length,
      historyRows: window.historicalCsv?.observations?.length || 0,
      historyLabel: document.getElementById('btHistoricalStatus')?.textContent || ''
    }));
    assert.doesNotMatch(backtest.status, /Backtest error/i, 'backtest should not throw: ' + backtest.status);
    assert.ok(backtest.rows > 0, 'backtest should produce a results row; status=' + backtest.status + ', historyRows=' + backtest.historyRows);
    assert.match(backtest.historyLabel, /skipped by choice|model prices/i, 'model-priced backtest must disclose quote-history omission: ' + backtest.historyLabel);
    console.log(`Backtest integration: ${backtest.rows} result row(s), ${backtest.historyRows} daily observations; ${backtest.historyLabel}`);

    assert.deepEqual(pageErrors, [], 'builder workflow should not emit uncaught browser errors');
  } finally {
    if (browser) await browser.close();
    serverProcess.kill();
  }
});
