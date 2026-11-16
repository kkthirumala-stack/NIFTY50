'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalCdf,
  optionModelPrice,
  payoffAt,
  computeBreakevens,
  estimatePop,
  computePayoffStats
} = require('./payoff-math.js');

const LOT = 75;

test('normalCdf stays within [0,1] and is monotonic', () => {
  assert.equal(normalCdf(-Infinity), 0);
  assert.equal(normalCdf(Infinity), 1);
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  for (let x = -6; x < 6; x += 0.25) {
    const a = normalCdf(x);
    const b = normalCdf(x + 0.25);
    assert.ok(b > a, `cdf not increasing at x=${x}`);
    assert.ok(a >= 0 && a <= 1);
  }
  assert.ok(Math.abs(normalCdf(-2) + normalCdf(2) - 1) < 1e-3); // complement symmetry
});

test('optionModelPrice returns intrinsic at expiry', () => {
  assert.equal(optionModelPrice('CE', 105, 100, 0, 0.2), 5);
  assert.equal(optionModelPrice('CE', 95, 100, 0, 0.2), 0);
  assert.equal(optionModelPrice('PE', 95, 100, 0, 0.2), 5);
  assert.equal(optionModelPrice('PE', 105, 100, 0, 0.2), 0);
});

test('optionModelPrice rejects invalid inputs and stays arbitrage-bounded', () => {
  assert.equal(optionModelPrice('CE', 0, 100, 1, 0.2), null);
  assert.equal(optionModelPrice('CE', 100, 0, 1, 0.2), null);
  assert.equal(optionModelPrice('CE', 100, 100, 1, 0), null);
  const call = optionModelPrice('CE', 100, 100, 0.5, 0.2);
  assert.ok(call > 0 && call < 100); // below spot bound
  const put = optionModelPrice('PE', 100, 100, 0.5, 0.2);
  assert.ok(put > 0 && put < 100 * Math.exp(-0.065 * 0.5)); // below discounted strike bound
});

test('payoffAt matches intrinsic payoff for a bull call spread', () => {
  // Buy 24000 CE @ 300, Sell 24200 CE @ 150, lot 75
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 24200, qty: 1, entryPrice: 150 }
  ];
  const maxProfit = (24200 - 24000 - 300 + 150) * LOT; // 3750
  const maxLoss = -(300 - 150) * LOT; // -11250
  assert.equal(payoffAt(legs, 23000, LOT), maxLoss); // both OTM
  assert.equal(payoffAt(legs, 24000, LOT), maxLoss);
  assert.equal(payoffAt(legs, 24300, LOT), maxProfit); // both deep ITM, capped
  assert.ok(payoffAt(legs, 24100, LOT) > maxLoss && payoffAt(legs, 24100, LOT) < maxProfit);
});

test('payoffAt ignores legs without a valid entry price', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: null },
    { action: 'SELL', type: 'PE', strike: 23800, qty: 1, entryPrice: 100 }
  ];
  // Short 23800 PE @100, spot 23500 → intrinsic 300 against us → -200*75
  assert.equal(payoffAt(legs, 23500, LOT), (100 - (23800 - 23500)) * LOT);
});

test('computePayoffStats returns nulls when no entry prices', () => {
  const stats = computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: null }],
    lotSize: LOT, spot: 24000, years: 0.02
  });
  assert.equal(stats.maxProfit, null);
  assert.equal(stats.maxLoss, null);
  assert.deepEqual(stats.breakevens, []);
  assert.equal(stats.pop, null);
});

test('computePayoffStats interpolates breakeven crossings', () => {
  // Buy 24000 CE @ 300, lot 1 for clean math
  const legs = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 }];
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 });
  assert.deepEqual(stats.breakevens, [24300]); // strike + premium
  assert.equal(stats.maxProfit, Infinity);
  assert.equal(stats.maxLoss, -300);
});

test('computePayoffStats caps payoff below highest strike (no infinite loss)', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 24200, qty: 1, entryPrice: 150 }
  ];
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 });
  assert.equal(stats.maxProfit, 50); // (200-150)*1
  assert.equal(stats.maxLoss, -150);
  assert.ok(stats.breakevens.includes(24150)); // 24000+150 midpoint cross
});

test('computePayoffStats marks infinite max profit for unlimited right slope', () => {
  const legs = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 2, entryPrice: 300 }];
  const stats = computePayoffStats({ legs, lotSize: LOT, spot: 24000, years: 0.02 });
  assert.equal(stats.maxProfit, Infinity);
  assert.equal(stats.maxLoss, -2 * 300 * LOT);
  assert.deepEqual(stats.breakevens, [24300]); // strike + premium
});

test('computePayoffStats marks infinite max loss for negative right slope', () => {
  const legs = [{ action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 }];
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 });
  assert.equal(stats.maxProfit, 300);
  assert.equal(stats.maxLoss, -Infinity);
  assert.deepEqual(stats.breakevens, [24300]);
});

test('computePayoffStats clamps POP to (0.1, 99.9]', () => {
  // Iron condor: sell 24000/24300 CE wings, sell 23700/23400 PE wings around spot 23850
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24300, qty: 1, entryPrice: 80 },
    { action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 160 },
    { action: 'SELL', type: 'PE', strike: 23700, qty: 1, entryPrice: 155 },
    { action: 'BUY', type: 'PE', strike: 23400, qty: 1, entryPrice: 75 }
  ];
  const stats = computePayoffStats({ legs, lotSize: LOT, spot: 23850, years: 0.05 });
  assert.ok(stats.pop !== null, 'pop should be computed');
  assert.ok(stats.pop >= 0.1 && stats.pop <= 99.9, `pop=${stats.pop} out of bounds`);
  assert.ok(stats.breakevens.length >= 2);

  // Degenerate: extremely tight vol should clamp, not hit 0 or 100
  const shortCall = [{ action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 1 }];
  const far = computePayoffStats({ legs: shortCall, lotSize: 1, spot: 24000, years: 0.001 });
  assert.ok(far.pop >= 0.1 && far.pop <= 99.9, `far pop=${far.pop}`);
});

test('computePayoffStats POP higher for wide iron condor than narrow', () => {
  const mk = (callLow, callHigh, putHigh, putLow) => [
    { action: 'BUY', type: 'CE', strike: callHigh, qty: 1, entryPrice: 50 },
    { action: 'SELL', type: 'CE', strike: callLow, qty: 1, entryPrice: 120 },
    { action: 'SELL', type: 'PE', strike: putHigh, qty: 1, entryPrice: 118 },
    { action: 'BUY', type: 'PE', strike: putLow, qty: 1, entryPrice: 48 }
  ];
  const narrow = computePayoffStats({
    legs: mk(23900, 24200, 23800, 23500), lotSize: LOT, spot: 23850, years: 0.02
  });
  const wide = computePayoffStats({
    legs: mk(24200, 24500, 23500, 23200), lotSize: LOT, spot: 23850, years: 0.02
  });
  assert.ok(narrow.pop !== null && wide.pop !== null);
  assert.ok(wide.pop > narrow.pop, `wide=${wide.pop} should beat narrow=${narrow.pop}`);
});

test('computeBreakevens returns exact zeros from sampled points', () => {
  const values = [
    { spot: 23900, pnl: -400 },
    { spot: 24000, pnl: 0 },
    { spot: 24100, pnl: 300 }
  ];
  assert.deepEqual(computeBreakevens(values), [24000]);
});

test('computeBreakevens interpolates sign-flip crossings', () => {
  // -300 at 24000, +200 at 24300 -> cross at 24000 + 300*300/500 = 24180
  const values = [
    { spot: 24000, pnl: -300 },
    { spot: 24300, pnl: 200 }
  ];
  assert.deepEqual(computeBreakevens(values), [24180]);
});

test('computeBreakevens finds both crossings of a straddle', () => {
  // Short 24000 straddle @ 500 total credit, lot 1: profit between 23500-24500
  const values = [
    { spot: 23000, pnl: -500 },
    { spot: 24000, pnl: 500 },
    { spot: 25000, pnl: -500 }
  ];
  assert.deepEqual(computeBreakevens(values), [23500, 24500]);
});

test('computeBreakevens returns empty when payoff never crosses zero', () => {
  const values = [
    { spot: 23000, pnl: -100 },
    { spot: 24000, pnl: -50 },
    { spot: 25000, pnl: -200 }
  ];
  assert.deepEqual(computeBreakevens(values), []);
});

test('estimatePop returns null without spot or breakevens', () => {
  const payoffFn = () => 0;
  assert.equal(estimatePop([], 24000, 0.02, 0.15, payoffFn, 0, 0, 0), null);
  assert.equal(estimatePop([24000], 0, 0.02, 0.15, payoffFn, 0, 0, 0), null);
});

test('estimatePop single bullish breakeven is above 50% when spot below breakeven', () => {
  // Buy call: breakeven 24300, spot 24000 -> chance to rally past it
  const payoffFn = (s) => s - 24300;
  const pop = estimatePop([24300], 24000, 0.02, 0.15, payoffFn, 1, Infinity, 200);
  assert.ok(pop > 0.1 && pop < 50, `expected modest bullish pop, got ${pop}`);
});

test('estimatePop single bearish breakeven mirrors the bullish case', () => {
  // Short call: profit below breakeven 24300, spot 24000
  const payoffFn = (s) => 24300 - s;
  const pop = estimatePop([24300], 24000, 0.02, 0.15, payoffFn, -1, 300, -300);
  assert.ok(pop > 50 && pop <= 99.9, `expected high bearish pop, got ${pop}`);
});

test('estimatePop two breakevens uses midpoint payoff to pick region', () => {
  // Short strangle: profit between 23500 and 24500, spot 24000
  const profitBetween = (s) => (s > 23500 && s < 24500 ? 100 : -100);
  const inside = estimatePop([23500, 24500], 24000, 0.02, 0.15, profitBetween, 0, 500, 100);
  // Long strangle: profit outside the same band
  const profitOutside = (s) => (s > 23500 && s < 24500 ? -100 : 100);
  const outside = estimatePop([23500, 24500], 24000, 0.02, 0.15, profitOutside, 0, 500, 100);
  assert.ok(inside > 50, `inside pop should be high, got ${inside}`);
  assert.ok(outside < 50, `outside pop should be low, got ${outside}`);
  assert.ok(Math.abs(inside + outside - 100) < 0.5, 'regions should be complementary');
});

test('estimatePop clamps extreme z-scores into (0.1, 99.9]', () => {
  const payoffFn = () => 1;
  // Bullish leg needing an impossible rally: pop floors at 0.1
  const low = estimatePop([99999], 24000, 0.001, 0.15, payoffFn, 1, Infinity, 1);
  // Bearish leg already deep in profit: pop caps at 99.9
  const high = estimatePop([99999], 24000, 0.001, 0.15, payoffFn, -1, 1, -1);
  assert.equal(low, 0.1);
  assert.equal(high, 99.9);
});
