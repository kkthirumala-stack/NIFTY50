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

  // Inverse standard normal CDF (probit) via Acklam's rational approximation.
  // Accurate to ~1e-9 relative error; used by the IV solver and POP tails.
  function normalInv(p) {
    if (!Number.isFinite(p) || p <= 0 || p >= 1) return NaN;
    const a = [
      -3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
      1.383577518672690e+03, -3.066479806614716e+03, 2.506628277459239e+03
    ];
    const b = [
      -5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
      6.680131188771972e+03, -1.328068155288572e+04
    ];
    const c = [
      -7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
      -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00
    ];
    const d = [
      7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
      3.754408661907416e+00
    ];
    const pLow = 0.02425, pHigh = 1 - pLow;
    let q, r, x;
    if (p < pLow) {
      q = Math.sqrt(-2 * Math.log(p));
      x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
        / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    } else if (p <= pHigh) {
      q = p - 0.5;
      r = q * q;
      x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
        / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    } else {
      q = Math.sqrt(-2 * Math.log(1 - p));
      x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
        / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    return x;
  }

  // Black-Scholes Greeks for a single option. Returns {delta, gamma, theta, vega, rho}.
  // theta is per-year; vega/rho are per 1.0 (100%) vol/rate change.
  function optionGreeks(type, spot, strike, years, vol, rate = 0.065) {
    const g = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
    if (years <= 0 || !Number.isFinite(spot) || !Number.isFinite(strike)
      || spot <= 0 || strike <= 0 || !Number.isFinite(vol) || vol <= 0) return g;
    const sigmaTime = vol * Math.sqrt(years);
    const d1 = (Math.log(spot / strike) + (rate + vol * vol / 2) * years) / sigmaTime;
    const d2 = d1 - sigmaTime;
    const discountedStrike = strike * Math.exp(-rate * years);
    const pdfD1 = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI);
    const isCall = type === 'CE';
    g.gamma = pdfD1 / (spot * sigmaTime);
    g.vega = spot * pdfD1 * Math.sqrt(years) / 100;
    if (isCall) {
      g.delta = normalCdf(d1);
      g.theta = (-(spot * pdfD1 * vol) / (2 * Math.sqrt(years))
        - rate * discountedStrike * normalCdf(d2)) / 365;
      g.rho = strike * years * Math.exp(-rate * years) * normalCdf(d2) / 100;
    } else {
      g.delta = normalCdf(d1) - 1;
      g.theta = (-(spot * pdfD1 * vol) / (2 * Math.sqrt(years))
        + rate * discountedStrike * normalCdf(-d2)) / 365;
      g.rho = -strike * years * Math.exp(-rate * years) * normalCdf(-d2) / 100;
    }
    return g;
  }

  // Portfolio Greeks: qty-weighted sum over priced legs (qty in lots, lotSize multiplier).
  function portfolioGreeks(legs, spot, years, vol, rate = 0.065, lotSize = 1) {
    const agg = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
    if (!Array.isArray(legs) || !legs.length) return agg;
    legs.forEach((leg) => {
      const qty = Number(leg.qty) * Number(lotSize || 1);
      if (!Number.isFinite(qty) || qty === 0) return;
      const g = optionGreeks(leg.type, spot, Number(leg.strike), years, vol, rate);
      const sign = leg.action === 'BUY' ? 1 : -1;
      agg.delta += sign * g.delta * qty;
      agg.gamma += sign * g.gamma * qty;
      agg.theta += sign * g.theta * qty;
      agg.vega += sign * g.vega * qty;
      agg.rho += sign * g.rho * qty;
    });
    return agg;
  }

  // Implied volatility solver (bisection on vega-bracketed price). Returns null
  // when no vol in [volMin, volMax] reproduces `target`, or when inputs are invalid.
  function impliedVolatility(type, spot, strike, years, target, rate = 0.065,
    volMin = 1e-4, volMax = 5, tol = 1e-6, maxIter = 100) {
    if (!Number.isFinite(target) || target < 0 || years <= 0) return null;
    if (!Number.isFinite(spot) || !Number.isFinite(strike) || spot <= 0 || strike <= 0) return null;
    const intrinsic = type === 'CE' ? Math.max(spot - strike * Math.exp(-rate * years), 0)
      : Math.max(strike * Math.exp(-rate * years) - spot, 0);
    if (target < intrinsic - 1e-9) return null; // below intrinsic: no positive IV
    let lo = volMin, hi = volMax;
    let priceLo = optionModelPrice(type, spot, strike, years, lo, rate);
    let priceHi = optionModelPrice(type, spot, strike, years, hi, rate);
    if (priceLo === null || priceHi === null) return null;
    if (target > priceHi + 1e-9) return null; // target above max price at volMax
    for (let i = 0; i < maxIter; i++) {
      const mid = (lo + hi) / 2;
      const priceMid = optionModelPrice(type, spot, strike, years, mid, rate);
      if (priceMid === null) return null;
      if (Math.abs(priceMid - target) < tol) return mid;
      if (priceMid < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Black-Scholes price; returns intrinsic value at expiry (years <= 0)
  // and null when the inputs cannot produce a finite price. `rate` defaults
  // to 0.065 (6.5%) but is configurable; `vol === 0` prices deterministically.
  function optionModelPrice(type, spot, strike, years, vol, rate = 0.065) {
    if (years <= 0) {
      if (!Number.isFinite(spot) || !Number.isFinite(strike)) return null;
      return type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
    }
    if (!Number.isFinite(spot) || !Number.isFinite(strike) || spot <= 0 || strike <= 0) return null;
    if (!Number.isFinite(rate) || rate < -1 || rate > 1) return null;
    if (vol === 0) {
      const discountedStrike = strike * Math.exp(-rate * years);
      return type === 'CE'
        ? Math.max(spot - discountedStrike, 0)
        : Math.max(discountedStrike - spot, 0);
    }
    if (!Number.isFinite(vol) || vol <= 0) return null;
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
    if (!Number.isFinite(spot) || !Number.isFinite(lotSize)) return 0;
    return legs.reduce((sum, leg) => {
      const entry = Number(leg.entryPrice);
      if (leg.entryPrice === null || leg.entryPrice === undefined
        || !Number.isFinite(entry)) return sum;
      const qty = Number(leg.qty);
      if (!Number.isFinite(qty) || qty === 0) return sum;
      const strike = Number(leg.strike);
      if (!Number.isFinite(strike)) return sum;
      const intrinsic = leg.type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
      const diff = leg.action === 'BUY' ? intrinsic - entry : entry - intrinsic;
      return sum + diff * qty * lotSize;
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
          breakevens.push(cross);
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
  // POP from a normal (zero-drift) distribution around the spot.
  function computePayoffStats({ legs, lotSize, spot, years, vol = 0.15, rate = 0.065, payoffFn }) {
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
        if (cross > last.spot) breakevens.push(cross);
      }
    }

    const pop = estimatePop(breakevens, spot, years, vol, payoff);

    // Clamp non-finite extrema so callers/UI can serialize them safely.
    const maxProfit = Number.isFinite(max) ? max : null;
    const maxLoss = Number.isFinite(min) ? min : null;

    return {
      maxProfit,
      maxLoss,
      breakevens: Array.from(new Set(breakevens)).sort((a, b) => a - b),
      pop,
      slope
    };
  }

  return {
    normalCdf,
    normalInv,
    optionModelPrice,
    optionGreeks,
    portfolioGreeks,
    impliedVolatility,
    payoffAt,
    rightSlopeOf,
    computeBreakevens,
    estimatePop,
    computePayoffStats
  };
});
