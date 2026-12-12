'use strict';
// enhance2 Phase A S1 fixes on the ratio / ladder / portfolio pages.
// These pages have no DOM harness; tests are targeted source assertions
// plus inline-script syntax checks and the ladder floor arithmetic
// replicated from the page's own default legs (the badge logic itself is
// asserted in source: both tails tested).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

function inlineScriptsOk(html) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m, n = 0;
  while ((m = re.exec(html))) { n++; new Function(m[1]); } // throws on syntax error
  return n;
}

test('enhance2: all pages inline scripts parse; r = 6.5% everywhere', () => {
  for (const f of ['Nifty_Strategy_Builder.html', 'Nifty_Strategy_Builder_V2.html',
    'Nifty_50_1-4_Ratio_Strategy_Builder.html', 'Nifty_Ladder_Simulator.html', 'Nifty_Portfolio.html']) {
    assert.ok(inlineScriptsOk(read(f)) >= 1, f);
  }
  assert.match(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /riskFree: 0\.065/);
  assert.match(read('Nifty_Ladder_Simulator.html'), /RISK_FREE_RATE = 0\.065/);
  assert.doesNotMatch(read('Nifty_50_1-4_Ratio_Strategy_Builder.html'), /riskFree: 0\.07/);
  assert.doesNotMatch(read('Nifty_Ladder_Simulator.html'), /RISK_FREE_RATE = 0\.07/);
});

test('enhance2 R-1/R-2/R-3: ratio page honesty labels', () => {
  const s = read('Nifty_50_1-4_Ratio_Strategy_Builder.html');
  assert.doesNotMatch(s, /VERIFIED 2025/);
  assert.match(s, /hardcoded sample, not verified history/i);
  assert.match(s, /16 of its 52 spots disagree/);
  assert.match(s, /not<\/strong> the validated 1:4/);
  assert.match(s, /\+₹9,63,327 at 84\.8% win \(45-DTE after-tax, 92 trades\)/);
  assert.match(s, /not comparable/);
  // OI: default off, model-labelled datasets.
  assert.match(s, /id="toggleOiBars" class=/);
  assert.doesNotMatch(s, /id="toggleOiBars" checked/);
  assert.match(s, /Illustrative Call OI — model, not market data/);
  assert.match(s, /Illustrative Put OI — model, not market data/);
  assert.doesNotMatch(s, /2026 Full Year/);
  assert.doesNotMatch(s, /Worst Drawdown/);
});

test('enhance2 R-6: ladder badge tests both tails; defaults are not zero-loss', () => {
  const s = read('Nifty_Ladder_Simulator.html');
  assert.match(s, /downsideFloor >= 0 && tailPnl >= 0/);
  assert.match(s, /Not Zero-Loss/);
  assert.doesNotMatch(s, /Zero-Loss Threshold Met/);
  // Default legs from the page: baseline +26200@369.05, −4×26700@185,
  // smoothing +26500@245, +26900@135, +27100@90, lot 65.
  const legs = [
    { dir: 1, lots: 1, strike: 26200, price: 369.05 },
    { dir: 1, lots: 1, strike: 26500, price: 245 },
    { dir: -1, lots: 4, strike: 26700, price: 185 },
    { dir: 1, lots: 1, strike: 26900, price: 135 },
    { dir: 1, lots: 1, strike: 27100, price: 90 }
  ];
  const expiry = (spot) => legs.reduce((a, l) => a + l.dir * l.lots * 65 * (Math.max(0, spot - l.strike) - l.price), 0);
  assert.equal(Math.round(expiry(0)), -6438, 'downside floor at defaults');
  assert.ok(expiry(28100) >= 0, 'capped tail non-negative at defaults');
});

test('enhance2 R-11/R-12: portfolio strip, clear and export are tab-scoped', () => {
  const s = read('Nifty_Portfolio.html');
  assert.match(s, /const open = visibleList\(\);\s*\n\s*const openPnl = livePnlFor\(open\);/);
  assert.doesNotMatch(s, /const open = visiblePositions\(\);\s*\n\s*const openPnl/);
  assert.match(s, /tabClosed = closedTrades\.filter/);
  assert.match(s, /unpriced excl\./);
  assert.match(s, /const scoped = visibleList\(\);/);
  assert.match(s, /position\.expiry \|\| state\.expiry/);
  assert.match(s, /Other tabs are untouched/);
  assert.doesNotMatch(s, /state\.positions = \[\];\s*\n\s*renderAll\(\);\s*\n\s*\}\);/);
});

test('enhance2 R-13: V2 margin guard removed (no double-count)', () => {
  const s = read('Nifty_Strategy_Builder_V2.html');
  const fn = s.slice(s.indexOf('function displayMargin'), s.indexOf('function suggestionMatchesView'));
  assert.match(fn, /addedExposure: 0/);
  assert.doesNotMatch(fn, /exposure === 0/);
});
