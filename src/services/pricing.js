'use strict';

const PayoffMath = require('../../payoff-math.js');

/**
 * Pricing / Greeks / POP service layer.
 * Thin wrapper around payoff-math.js so engines can scale independently.
 */
const pricingService = {
  optionGreeks: (type, spot, strike, years, vol, rate = 0.065) =>
    PayoffMath.optionGreeks(type, spot, strike, years, vol, rate),

  portfolioGreeks: (legs, spot, years, vol, rate = 0.065, lotSize = 1) =>
    PayoffMath.portfolioGreeks(legs, spot, years, vol, rate, lotSize),

  optionModelPrice: (type, spot, strike, years, vol, rate = 0.065) =>
    PayoffMath.optionModelPrice(type, spot, strike, years, vol, rate),

  impliedVolatility: (type, spot, strike, years, target, rate = 0.065) =>
    PayoffMath.impliedVolatility(type, spot, strike, years, target, rate),

  payoffAt: (legs, spot, lotSize) => PayoffMath.payoffAt(legs, spot, lotSize),

  computeBreakevens: (values) => PayoffMath.computeBreakevens(values),

  estimatePop: (breakevens, spot, years, vol, payoffFn) =>
    PayoffMath.estimatePop(breakevens, spot, years, vol, payoffFn),

  computePayoffStats: (opts) => PayoffMath.computePayoffStats(opts),

  expectedMove: (spot, vol, years) => PayoffMath.expectedMove(spot, vol, years),

  probabilityOfTouch: (spot, strike, years, vol, rate = 0.065) =>
    PayoffMath.probabilityOfTouch(spot, strike, years, vol, rate),

  computeStrategyCosts: (legs, lotSize = 65, premiums = null) =>
    PayoffMath.computeStrategyCosts(legs, lotSize, premiums),

  estimateMargin: (legs, spot, lotSize = 65) =>
    PayoffMath.estimateMargin(legs, spot, lotSize),

  validateStrategy: (legs, spot, lotSize = 65) =>
    PayoffMath.validateStrategy(legs, spot, lotSize),

  normalCdf: PayoffMath.normalCdf,
  normalInv: PayoffMath.normalInv
};

module.exports = pricingService;
module.exports.pricingService = pricingService;
