// Regression tests for V2 terminal defects 11-17 (live-verified 12 Dec).
// Pure helpers are extracted from the marked block in the V2 page and run
// against the real payoff-math; wiring that only exists in the DOM is
// covered by source assertions (same spirit as builder-dom.test.js).
// Run: node --test v2-fix.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PM = require('./payoff-math.js');

const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder_V2.html'), 'utf8');
const start = html.indexOf('// v2-fix-helpers:start');
const end = html.indexOf('// v2-fix-helpers:end');
assert.ok(start > 0 && end > start, 'helpers block present');
const ctx = { PayoffMath: PM, console };
vm.createContext(ctx);
vm.runInContext(html.slice(start, end) + `
;globalThis.__h = { clampDaysPassed, priceMark, anyModelPrice, formatRupee,
  formatPopPercent, nakedTailInfo, evaluateLegsCore, displayMargin,
  suggestionMatchesView };`, ctx);
const H = ctx.__h;

const SPOT = 25698.9, IV = 0.151, DTE = 10, LOT = 65, ATM = 25700;
const priced = (legs) => legs.map(l => ({
  ...l,
  price: Number(PM.optionModelPrice(l.type, SPOT, l.strike, DTE / 365, IV).toFixed(2)),
  priceSource: 'model',
}));
const mathLegs = (legs) => legs.map(l => ({
  action: l.side, strike: l.strike, type: l.type, qty: l.qty, entryPrice: l.price,
}));
const condor = priced([
  { side: 'BUY', strike: ATM - 800, type: 'PE', qty: 1 },
  { side: 'SELL', strike: ATM - 400, type: 'PE', qty: 1 },
  { side: 'SELL', strike: ATM + 400, type: 'CE', qty: 1 },
  { side: 'BUY', strike: ATM + 800, type: 'CE', qty: 1 },
]);

test('11: Days Passed capped at DTE; headline stats use live spot/IV/DTE', () => {
  assert.equal(H.clampDaysPassed(30, 10), 10);
  assert.equal(H.clampDaysPassed(3, 10), 3);
  assert.equal(H.clampDaysPassed(-2, 10), 0);
  // Headline path in updateAnalytics must not read the what-if sliders.
  assert.match(html, /computePayoffStats\(\{ legs: mathLegs, lotSize: LOT, spot: SPOT, years: BASE_DTE \/ 365, vol: BASE_IV \}\)/);
  assert.match(html, /portfolioGreeks\(mathLegs, SPOT,/);
  assert.match(html, /getOneSigmaRange\(SPOT, BASE_IV, BASE_DTE\)/);
  assert.doesNotMatch(html, /spot: simSpot/);
  assert.doesNotMatch(html, /getOneSigmaRange\(simSpot/);
  assert.match(html, /id="whatIfReadout"/);
  assert.match(html, /What-if only \(model ~\)/);
});

test('12: risk banner derives naked qty from actual legs', () => {
  const ratio14 = H.nakedTailInfo([
    { side: 'BUY', strike: ATM + 300, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 800, type: 'CE', qty: 4 },
  ]);
  assert.equal(ratio14.show, true);
  assert.match(ratio14.text, /1:4 CE ratio — 3x naked/);

  const ratio12 = H.nakedTailInfo([
    { side: 'BUY', strike: ATM + 100, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 2 },
  ]);
  assert.match(ratio12.text, /1:2 CE ratio — 1x naked/);
  assert.doesNotMatch(ratio12.text, /1:4|3x/);

  const straddle = H.nakedTailInfo([
    { side: 'SELL', strike: ATM, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM, type: 'PE', qty: 1 },
  ]);
  assert.match(straddle.text, /1x naked short CE/);
  assert.match(straddle.text, /1x naked short PE/);
  assert.doesNotMatch(straddle.text, /1:4|3x/);

  assert.equal(H.nakedTailInfo(condor).show, false);
  assert.doesNotMatch(html, /Unhedged 1:4 Ratio Tail Risk/);
});

test('13: canvases contained in fixed-height chart boxes; resize on view switch', () => {
  assert.match(html, /\.chart-box \{ position: relative; width: 100%; overflow: hidden; \}/);
  assert.match(html, /<div class="chart-box" style="height:290px;"><canvas id="payoffCanvas">/);
  assert.match(html, /<div class="chart-box" style="height:180px;"><canvas id="payoff-\$\{idx\}">/);
  assert.doesNotMatch(html, /<canvas id="payoff-\$\{idx\}" height=/);
  assert.match(html, /portfolioCharts\.forEach\(c => \{ try \{ c\.resize\(\)/);
  assert.match(html, /requestAnimationFrame\(\(\) => \{ updateAnalytics\(\); if \(chart\)/);
});

test('14: model prices marked ~, provenance never dropped', () => {
  assert.equal(H.priceMark('model'), '~');
  assert.equal(H.priceMark('intrinsic'), '~');
  assert.equal(H.priceMark(undefined), '~'); // unknown fails safe
  assert.equal(H.priceMark('live'), '');
  assert.equal(H.priceMark('manual'), '');
  assert.equal(H.anyModelPrice(condor), true);
  // Chain, OI panel, legs table and playbook all render through priceMark.
  assert.match(html, /priceMark\(ceQ\.source\)/);
  assert.match(html, /priceMark\(peQ\.source\)/);
  assert.match(html, /oiOverrideTableBody/);
  assert.match(html, /priceMark\(l\.priceSource\)/);
  assert.match(html, /priceMark\(wingLeg\.priceSource\)/);
  assert.match(html, /priceMark\(l\.currentSource\)/);
  // No provenance-dropping bare-price helper remains.
  assert.doesNotMatch(html, /function getQuote\(/);
});

test('15: ranked-card POP/max P&L agree with analysis for identical legs', () => {
  const cases = [
    condor,
    priced([ // 1:2 call ratio
      { side: 'BUY', strike: ATM + 100, type: 'CE', qty: 1 },
      { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 2 },
    ]),
    priced([ // short straddle
      { side: 'SELL', strike: ATM, type: 'CE', qty: 1 },
      { side: 'SELL', strike: ATM, type: 'PE', qty: 1 },
    ]),
    priced([ // long straddle (single-path POP, was hardcoded 50% on cards)
      { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
      { side: 'BUY', strike: ATM, type: 'PE', qty: 1 },
    ]),
  ];
  for (const legs of cases) {
    const card = H.evaluateLegsCore(legs, { spot: SPOT, iv: IV, dte: DTE, lotSize: LOT }, PM);
    const analysis = PM.computePayoffStats({
      legs: mathLegs(legs), lotSize: LOT, spot: SPOT, years: DTE / 365, vol: IV,
    });
    assert.ok(Math.abs(card.pop * 100 - analysis.pop) < 1e-9,
      `card POP ${card.pop * 100} != analysis POP ${analysis.pop}`);
    assert.equal(card.maxProfit, analysis.maxProfit === null ? 'Unlimited' : Math.round(analysis.maxProfit));
    assert.equal(card.maxLoss, analysis.maxLoss === null ? 'Unlimited' : Math.round(analysis.maxLoss));
  }
  // Loading a card uses the exact ranked legs, not a reprice.
  assert.match(html, /activeLegs = cand\.legs\.map\(l => \(\{ \.\.\.l \}\)\)/);
});

test('16: suggest numbers formatted; suggestion must match selected view', () => {
  assert.equal(H.formatRupee(10658.145500000001), '₹10,658');
  assert.equal(H.formatRupee(null), '—');
  assert.equal(H.formatPopPercent(null), '—'); // never "—%"
  assert.equal(H.formatPopPercent(58.94), '58.9%');

  const bullLegs = [
    { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM + 300, type: 'CE', qty: 1 },
  ];
  assert.equal(H.suggestionMatchesView('neutral', 'Bull Call Spread', bullLegs, 0.3), false);
  assert.equal(H.suggestionMatchesView('neutral', 'Iron Condor', condor, 0.01), true);
  assert.equal(H.suggestionMatchesView('bullish', 'Bull Call Spread', bullLegs, 0.3), true);
  assert.equal(H.suggestionMatchesView('bearish', 'Bull Call Spread', bullLegs, 0.3), false);
  assert.equal(H.suggestionMatchesView('volatile', 'Long ATM Straddle', [
    { side: 'BUY', strike: ATM, type: 'CE', qty: 1 },
    { side: 'BUY', strike: ATM, type: 'PE', qty: 1 },
  ], 0), true);
  // Page computes POP/max-risk locally and substitutes on mismatch.
  assert.match(html, /suggestionMatchesView\(view, name, legs, netDelta\)/);
  assert.match(html, /formatPopPercent\(stats\.pop\)/);
  assert.doesNotMatch(html, /rec\.pop \|\| '—'/);
  assert.doesNotMatch(html, /rec\.maxRisk/);
});

test('17: legend, DTE label, light-theme card, condor margin > max loss', () => {
  assert.match(html, /legend: \{ position: 'bottom'/);
  assert.match(html, /id="dteLabel" style="white-space:nowrap;"/);
  assert.match(html, /body\.light \.leaderboard-card\.selected \{ background: #dbeafe/);

  const stats = PM.computePayoffStats({
    legs: mathLegs(condor), lotSize: LOT, spot: SPOT, years: DTE / 365, vol: IV,
  });
  const margin = H.displayMargin(mathLegs(condor), SPOT, LOT, PM);
  assert.ok(margin.exposure > 0, 'exposure component present');
  assert.ok(margin.total > Math.abs(stats.maxLoss),
    `margin ${margin.total} must exceed max loss ${Math.abs(stats.maxLoss)}`);
  assert.equal(margin.total, margin.span + margin.exposure);
  assert.match(html, /Est\. Margin \(est\.\)/);

  // Naked book already carries exposure in payoff-math: no double count.
  const strangle = mathLegs(priced([
    { side: 'SELL', strike: ATM + 500, type: 'CE', qty: 1 },
    { side: 'SELL', strike: ATM - 500, type: 'PE', qty: 1 },
  ]));
  assert.equal(
    H.displayMargin(strangle, SPOT, LOT, PM).total,
    PM.estimateMargin(strangle, SPOT, LOT).totalMargin);
});
