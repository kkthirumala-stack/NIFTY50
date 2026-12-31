'use strict'

;(function (root) {
  let historyPromise

  root.loadNiftyOptionHistory = function loadNiftyOptionHistory() {
    if (!historyPromise) {
      historyPromise = fetch('history/nifty-option-history.csv.gz')
        .then((response) => {
          if (!response.ok) throw new Error(`NSE option history returned HTTP ${response.status}.`)
          return response.text()
        })
        .then((text) => {
          const optionHistory = root.BacktestCore.parseCsv(text)
          if (!Object.keys(optionHistory.optionQuotes || {}).length) {
            throw new Error('NSE option history contains no traded contract closes.')
          }
          // adjust88 quotes-only guard at the source: option history must
          // never expand the backtest universe (observations/expiries stay
          // the daily-CSV ones) on ANY page using this loader, incl. the
          // standalone simulator which had no restore guard.
          const primary88 = root.historicalCsv
          const merged88 = root.BacktestCore.mergeHistoricalData(primary88, optionHistory)
          root.historicalCsv =
            primary88 && primary88.observations && primary88.observations.length
              ? { ...merged88, observations: primary88.observations, expiries: primary88.expiries }
              : merged88
          return {
            dates: optionHistory.observations.length,
            quotes: Object.keys(optionHistory.optionQuotes).length,
            firstDate: optionHistory.observations[0].iso,
            lastDate: optionHistory.observations.at(-1).iso,
          }
        })
        .catch((error) => {
          historyPromise = null
          throw error
        })
    }
    return historyPromise
  }
})(window)
