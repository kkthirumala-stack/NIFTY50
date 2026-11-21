// Pure payoff / option-pricing math extracted from the Nifty Strategy Builder
// UI script so it can be unit-tested without a DOM.
//
// Loaded two ways:
//   1. <script src="payoff-math.js"> in the browser -> publishes window.PayoffMath
//   2. require('./payoff-math.js') in Node          -> exports the same object

(function (root, factory) {
  const api = factory();
  root.PayoffMath = api;
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : Function('return this')(), () => {
  'use strict';

  // Abramowitz & Stegun 7.1.26 rational approximation of erf.
  function normalCdf(val) {
    const sign = val < 0 ? -1 : 1;
    const x = Math.abs(val) / Math.sqrt(2);
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return 0.5 * (1 + sign * erf);
  }

  // Black-Scholes price; returns intrinsic value at expiry (years <= 0)
  // and null when the inputs cannot produce a finite price.
  function optionModelPrice(type, spot, strike, years, vol) {
    if (years <= 0) return type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
    if (spot <= 0 || strike <= 0 || vol <= 0) return null;
    const rate = 0.065;
    const sigmaTime = vol * Math.sqrt(years);
    const d1 = (Math.log(spot / strike) + (rate + vol * vol / 2) * years) / sigmaTime;
    const d2 = d1 - sigmaTime;
    const discountedStrike = strike * Math.exp(-rate * years);
    const price = type === 'CE'
      ? spot * normalCdf(d1) - discountedStrike * normalCdf(d2)
      : discountedStrike * normalCdf(-d2) - spot * normalCdf(-d1);
    return Number.isFinite(price) ? Math.max(0, price) : null;
  }

  // Expiry P/L of a leg list at a given spot. Legs with no usable entry
  // price contribute nothing, matching the UI behaviour.
  function payoffAt(legs, spot, lotSize) {
    return legs.reduce((sum, leg) => {
      const entry = Number(leg.entryPrice);
      if (leg.entryPrice === null || leg.entryPrice === undefined
        || !Number.isFinite(entry) || entry < 0) return sum;
      const strike = Number(leg.strike);
      const qty = Number(leg.qty) * lotSize;
      const intrinsic = leg.type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
      const diff = leg.action === 'BUY' ? intrinsic - entry : entry - intrinsic;
      return sum + diff * qty;
    }, 0);
  }

  // Slope of the payoff for spot above the highest strike (calls only).
  // Unpriced legs are excluded, matching payoffAt's treatment of those legs.
  function rightSlopeOf(legs, lotSize) {
    return legs.reduce((slope, leg) => {
      const entry = Number(leg.entryPrice);
      if (leg.entryPrice === null || leg.entryPrice === undefined
        || !Number.isFinite(entry) || entry < 0 || leg.type !== 'CE') return slope;
      return slope + (leg.action === 'BUY' ? 1 : -1) * Number(leg.qty) * lotSize;
    }, 0);
  }

  // Extract zero-crossing breakevens from a sampled payoff curve. `values`
  // must be an ordered list of {spot, pnl} pairs. Returns exact breakevens
  // where pnl === 0 and linearly interpolated crossings where the sign flips
  // between consecutive samples.
  function computeBreakevens(values) {
    const breakevens = [];
    values.forEach((point, index) => {
      if (point.pnl === 0) breakevens.push(point.spot);
      if (index > 0) {
        const prev = values[index - 1];
        if ((point.pnl > 0 && prev.pnl < 0) || (point.pnl < 0 && prev.pnl > 0)) {
          const cross = prev.spot - prev.pnl * (point.spot - prev.spot) / (point.pnl - prev.pnl);
          breakevens.push(Math.round(cross));
        }
      }
    });
    return breakevens;
  }

  // Estimate probability of profit across all intervals separated by the
  // breakevens. `payoffFn` classifies each interval as profitable or not.
  // Returns a clamped percentage in [0.1, 99.9], or null without valid inputs.
  function estimatePop(breakevens, spot, years, vol, payoffFn) {
    if (!(spot > 0) || !(vol > 0) || !breakevens.length || typeof payoffFn !== 'function') return null;
    const stdDev = spot * vol * Math.sqrt(Math.max(0.001, years));
    if (!Number.isFinite(stdDev) || stdDev <= 0) return null;

    const points = Array.from(new Set(breakevens.filter(Number.isFinite)))
      .sort((a, b) => a - b);
    if (!points.length) return null;

    let profitableProbability = 0;
    for (let index = 0; index <= points.length; index += 1) {
      const low = index === 0 ? -Infinity : points[index - 1];
      const high = index === points.length ? Infinity : points[index];
      const probe = low === -Infinity
        ? high - Math.max(stdDev, 1)
        : high === Infinity
          ? low + Math.max(stdDev, 1)
          : (low + high) / 2;
      if (payoffFn(probe) <= 0) continue;

      const lowerProbability = low === -Infinity ? 0 : normalCdf((low - spot) / stdDev);
      const upperProbability = high === Infinity ? 1 : normalCdf((high - spot) / stdDev);
      profitableProbability += Math.max(0, upperProbability - lowerProbability) * 100;
    }

    return Math.min(99.9, Math.max(0.1, profitableProbability));
  }

  // Pure version of the UI's getPayoffStats(). Returns null metrics when no
  // leg has an entry price; otherwise samples the payoff at every strike,
  // interpolates breakevens, handles the infinite right tail, and estimates
  // POP from a lognormal-ish normal distribution around the spot.
  function computePayoffStats({ legs, lotSize, spot, years, vol = 0.15, payoffFn }) {
    const payoff = payoffFn || ((s) => payoffAt(legs, s, lotSize));
    const hasPrice = legs.some((leg) => {
      const entry = Number(leg.entryPrice);
      return leg.entryPrice !== null && leg.entryPrice !== undefined
        && Number.isFinite(entry) && entry >= 0;
    });
    if (!legs.length || !hasPrice) {
      return { maxProfit: null, maxLoss: null, breakevens: [], pop: null };
    }

    const pricedLegs = legs.filter((leg) => {
      const entry = Number(leg.entryPrice);
      return leg.entryPrice !== null && leg.entryPrice !== undefined
        && Number.isFinite(entry) && entry >= 0;
    });
    const breakpoints = Array.from(new Set([0, ...pricedLegs.map((leg) => Number(leg.strike))]))
      .filter((s) => s >= 0 && Number.isFinite(s))
      .sort((a, b) => a - b);
    const values = breakpoints.map((s) => ({ spot: s, pnl: payoff(s) }));
    const slope = rightSlopeOf(pricedLegs, lotSize);

    let min = Math.min(...values.map((p) => p.pnl));
    let max = Math.max(...values.map((p) => p.pnl));
    const breakevens = computeBreakevens(values);

    const last = values[values.length - 1];
    if (Math.abs(slope) > 1e-8) {
      if (slope > 0) max = Infinity;
      else min = -Infinity;
      if (last.pnl !== 0) {
        const cross = last.spot - last.pnl / slope;
        if (cross > last.spot) breakevens.push(Math.round(cross));
      }
    }

    const pop = estimatePop(breakevens, spot, years, vol, payoff);

    return {
      maxProfit: max,
      maxLoss: min,
      breakevens: Array.from(new Set(breakevens)).sort((a, b) => a - b),
      pop
    };
  }

  return {
    normalCdf,
    optionModelPrice,
    payoffAt,
    rightSlopeOf,
    computeBreakevens,
    estimatePop,
    computePayoffStats
  };
});
