'use strict';

const BacktestCore = require('../../backtest-core.js');

/**
 * Backtesting / Strategy / Monte Carlo service layer.
 * Thin wrapper around backtest-core.js so engines can scale independently.
 */
const backtestService = {
  isoDay: BacktestCore.isoDay,
  parseCsv: BacktestCore.parseCsv,
  historicalTrade: BacktestCore.historicalTrade,
  spotOnOrBefore: BacktestCore.spotOnOrBefore,
  spotAtDate: BacktestCore.spotAtDate,
  scenario: BacktestCore.scenario,
  monteCarlo: BacktestCore.monteCarlo,
  monteCarloSummary: BacktestCore.monteCarloSummary,
  price: BacktestCore.price,
  defaultRange: BacktestCore.defaultRange,

  /**
   * Run a day-wise historical backtest scenario.
   * @param {object} config { legs, start, end, startSpot, vol, lotSize, slippage, ... }
   * @returns {{rows: Array, totals: object}}
   */
  runScenario: (config) => BacktestCore.scenario(config),

  /**
   * Run Monte Carlo synthetic paths.
   * @param {object} config same as runScenario
   * @param {number} count number of paths (default 20)
   * @returns {{count, wins, mean, worst, best}}
   */
  runMonteCarlo: (config, count = 20) => BacktestCore.monteCarlo(config, count)
};

module.exports = backtestService;
module.exports.backtestService = backtestService;