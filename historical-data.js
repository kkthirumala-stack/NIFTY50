'use strict'

;(function (root) {
  let historyPromise

  // The file is gzip on disk. A server that sets Content-Encoding has already
  // unpacked it; static hosts such as GitHub Pages deliver the raw gzip bytes.
  async function readCsv(response) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
    const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new Response(unzipped).text()
  }

  // About 640,000 rows. Parsing them in one go froze the page for seconds, so
  // parse roughly 1 MB at a time and let the browser breathe in between. Slices
  // end where the date changes because parseCsv picks one observation per date.
  async function parseInSlices(text) {
    const headerEnd = text.indexOf('\n') + 1
    const header = text.slice(0, headerEnd)
    const dateAt = (i) => text.slice(i, text.indexOf(',', i))
    const optionQuotes = {}
    const observations = []
    const expiries = new Set()
    for (let start = headerEnd; start < text.length;) {
      let end = text.indexOf('\n', start + 1000000) + 1
      if (end === 0) end = text.length
      const date = end < text.length ? dateAt(text.lastIndexOf('\n', end - 2) + 1) : ''
      while (end < text.length && dateAt(end) === date) {
        const next = text.indexOf('\n', end) + 1
        end = next === 0 ? text.length : next
      }
      const part = root.BacktestCore.parseCsv(header + text.slice(start, end))
      Object.assign(optionQuotes, part.optionQuotes)
      observations.push(...part.observations)
      part.expiries.forEach((expiry) => expiries.add(expiry))
      start = end
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return { observations, expiries: [...expiries], optionQuotes }
  }

  root.loadNiftyOptionHistory = function loadNiftyOptionHistory() {
    if (!historyPromise) {
      historyPromise = fetch('history/nifty-option-history.csv.gz')
        .then((response) => {
          if (!response.ok) throw new Error(`NSE option history returned HTTP ${response.status}.`)
          return readCsv(response)
        })
        .then(parseInSlices)
        .then((optionHistory) => {
          if (!Object.keys(optionHistory.optionQuotes).length) {
            throw new Error('NSE option history contains no traded contract closes.')
          }
          // Quotes only: option history must never expand the backtest
          // universe, so observations and expiries stay the daily-CSV ones.
          const primary = root.historicalCsv
          if (primary && primary.observations && primary.observations.length) {
            const optionQuotes = optionHistory.optionQuotes
            // The page's own quotes win, except that a 0 never replaces a price.
            for (const [key, value] of Object.entries(primary.optionQuotes || {})) {
              if (!(key in optionQuotes) || value > 0) optionQuotes[key] = value
            }
            root.historicalCsv = {
              observations: primary.observations,
              expiries: primary.expiries,
              optionQuotes,
            }
          } else root.historicalCsv = root.BacktestCore.mergeHistoricalData(primary, optionHistory)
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
