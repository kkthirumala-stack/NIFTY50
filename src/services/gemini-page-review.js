'use strict';

const { PAGE_LABELS, reviewScreenshots } = require('../../gemini-layout-review');

const PAGE_ROUTES = Object.freeze([
  { label: PAGE_LABELS[0], route: '/' },
  { label: PAGE_LABELS[1], route: '/portfolio' },
  { label: PAGE_LABELS[2], route: '/backtest' }
]);
const VIEWPORT = Object.freeze({ width: 1440, height: 1000 });

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const error = new Error('The Gemini layout review was cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

async function captureScreenshots(baseUrl, browserType, signal) {
  if (!browserType || typeof browserType.launch !== 'function') {
    throw new Error('Playwright Chromium is unavailable.');
  }

  const browser = await browserType.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1
    });
    try {
      const screenshots = [];
      for (const pageInfo of PAGE_ROUTES) {
        throwIfAborted(signal);
        const page = await context.newPage();
        try {
          await page.goto(`${baseUrl}${pageInfo.route}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30_000
          });
          await page.evaluate(() => document.fonts ? document.fonts.ready : undefined);
          await page.waitForTimeout(300);
          const image = await page.screenshot({ type: 'png', animations: 'disabled' });
          screenshots.push({
            label: pageInfo.label,
            mimeType: 'image/png',
            data: image.toString('base64')
          });
        } finally {
          await page.close();
        }
      }
      return screenshots;
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function reviewAppLayout({ apiKey, baseUrl, browserType, fetchImpl, signal }) {
  const screenshots = await captureScreenshots(baseUrl, browserType, signal);
  throwIfAborted(signal);
  return reviewScreenshots(apiKey, screenshots, { fetchImpl, signal });
}

module.exports = { captureScreenshots, reviewAppLayout };
