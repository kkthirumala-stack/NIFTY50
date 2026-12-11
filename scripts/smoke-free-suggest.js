const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:8765/Nifty_Strategy_Builder.html', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
  await page.waitForTimeout(2000);

  const btn = await page.$('#freeSuggestionsBtn');
  console.log('freeSuggestionsBtn found:', !!btn);

  if (btn) {
    await btn.click();
    await page.waitForTimeout(1500);
  }

  const panel = await page.$('#freeSuggestPanel');
  console.log('freeSuggestPanel found:', !!panel);
  if (panel) {
    const display = await panel.evaluate((el) => getComputedStyle(el).display);
    console.log('panel display:', display);
  }

  const list = await page.$('#freeSuggestList');
  if (list) {
    const content = await list.evaluate((el) => el.innerHTML);
    console.log('list has content:', content.length > 20);
    console.log('list snippet:', content.substring(0, 150).replace(/\n/g, ' '));
  }

  // Also test view change
  const viewSelect = await page.$('#freeSuggestView');
  if (viewSelect) {
    await viewSelect.selectOption('bearish');
    await page.waitForTimeout(1500);
    const list2 = await page.$('#freeSuggestList');
    if (list2) {
      const c2 = await list2.evaluate((el) => el.innerHTML);
      const hasBear = /bear/i.test(c2);
      console.log('after bearish change, list has "bear":', hasBear);
    }
  }

  console.log('page errors:', errors.length ? errors : 'none');
  await browser.close();
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});