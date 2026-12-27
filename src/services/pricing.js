'use strict';

const PayoffMath = require('../../payoff-math.js');

/**
 * Pricing / Greeks / POP service layer.
 * Thin wrapper around payoff-math.js so engines can scale independently.
 *
 * No rate or lot-size defaults live here: an omitted argument is passed
 * through as undefined so PayoffMath applies its single source of truth
 * (CONFIG.RISK_FREE_RATE / CONFIG.LOT_SIZE). Hardcoding copies here would
 * silently diverge the day CONFIG is revised (e.g. an NSE lot-size change).
 * Explicit values — including explicit nulls from API callers — are passed
 * through unchanged for PayoffMath to validate.
 */
const pricingService = {
  optionGreeks: (type, spot, strike, years, vol, rate) =>
    PayoffMath.optionGreeks(type, spot, strike, years, vol, rate),

  portfolioGreeks: (legs, spot, years, vol, rate, lotSize) =>
    PayoffMath.portfolioGreeks(legs, spot, years, vol, rate, lotSize),

  optionModelPrice: (type, spot, strike, years, vol, rate) =>
    PayoffMath.optionModelPrice(type, spot, strike, years, vol, rate),

  impliedVolatility: (type, spot, strike, years, target, rate) =>
    PayoffMath.impliedVolatility(type, spot, strike, years, target, rate),

  payoffAt: (legs, spot, lotSize) => PayoffMath.payoffAt(legs, spot, lotSize),

  computeBreakevens: (values) => PayoffMath.computeBreakevens(values),

  estimatePop: (breakevens, spot, years, vol, payoffFn) =>
    PayoffMath.estimatePop(breakevens, spot, years, vol, payoffFn),

  computePayoffStats: (opts) => PayoffMath.computePayoffStats(opts),

  expectedMove: (spot, vol, years) => PayoffMath.expectedMove(spot, vol, years),

  probabilityOfTouch: (spot, strike, years, vol, rate) =>
    PayoffMath.probabilityOfTouch(spot, strike, years, vol, rate),

  computeStrategyCosts: (legs, lotSize, premiums, options) =>
    PayoffMath.computeStrategyCosts(legs, lotSize, premiums, options),

  estimateMargin: (legs, spot, lotSize) =>
    PayoffMath.estimateMargin(legs, spot, lotSize),

  validateStrategy: (legs, spot, lotSize) =>
    PayoffMath.validateStrategy(legs, spot, lotSize),

  normalCdf: PayoffMath.normalCdf,
  normalInv: PayoffMath.normalInv
};

module.exports = pricingService;
module.exports.pricingService = pricingService;
