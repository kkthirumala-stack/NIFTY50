'use strict';

(function (root) {
  let historyPromise;

  root.loadNiftyOptionHistory = function loadNiftyOptionHistory() {
    // A model-priced run can skip the optional contract-history download
    // entirely. If the user chooses to skip while a download is already in
    // flight, the second guard below prevents late data from mutating the
    // daily spot/IV backtest universe.
    if (root.__quotesSkip76) {
      return Promise.resolve({ dates: 0, quotes: 0, firstDate: '', lastDate: '', skipped: true });
    }
    if (!historyPromise) {
      historyPromise = fetch('history/nifty-option-history.csv.gz')
        .then(response => {
          if (!response.ok) throw new Error(`NSE option history returned HTTP ${response.status}.`);
          return response.text();
        })
        .then(text => {
          const optionHistory = root.BacktestCore.parseCsv(text);
          if (!Object.keys(optionHistory.optionQuotes || {}).length) {
            throw new Error('NSE option history contains no traded contract closes.');
          }
          if (root.__quotesSkip76) {
            return {
              dates: optionHistory.observations.length,
              quotes: Object.keys(optionHistory.optionQuotes).length,
              firstDate: optionHistory.observations[0].iso,
              lastDate: optionHistory.observations.at(-1).iso,
              skipped: true
            };
          }
          root.historicalCsv = root.BacktestCore.mergeHistoricalData(root.historicalCsv, optionHistory);
          return {
            dates: optionHistory.observations.length,
            quotes: Object.keys(optionHistory.optionQuotes).length,
            firstDate: optionHistory.observations[0].iso,
            lastDate: optionHistory.observations.at(-1).iso
          };
        })
        .catch(error => {
          historyPromise = null;
          throw error;
        });
    }
    return historyPromise;
  };
})(window);
