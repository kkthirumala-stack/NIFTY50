'use strict';

(function (root) {
  let historyPromise;

  root.loadNiftyOptionHistory = function loadNiftyOptionHistory() {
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
