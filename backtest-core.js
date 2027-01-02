'use strict'

;(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./payoff-math.js'))
  } else {
    root.BacktestCore = factory(root.PayoffMath)
  }
})(globalThis, (math) => {
  const DAY = 86_400_000

  function isoDay(value) {
    const text = String(value || '').trim()
    const months = [
      'jan',
      'feb',
      'mar',
      'apr',
      'may',
      'jun',
      'jul',
      'aug',
      'sep',
      'oct',
      'nov',
      'dec',
    ]
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(text)
    const local = /^(\d{1,2})[-./](\d{1,2}|[a-z]{3})[-./](\d{4})$/i.exec(text)
    const parts = iso
      ? iso.slice(1, 4)
      : local && [
          local[3],
          /^\d+$/.test(local[2]) ? local[2] : months.indexOf(local[2].toLowerCase()) + 1,
          local[1],
        ]
    if (!parts) return ''
    const key = `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`
    const date = new Date(`${key}T00:00:00Z`)
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === key ? key : ''
  }

  function shiftDay(iso, days) {
    return new Date(Date.parse(iso) + days * DAY).toISOString().slice(0, 10)
  }

  function defaultRange(now = new Date()) {
    let end = now.toISOString().slice(0, 10)
    while ([0, 6].includes(new Date(end).getUTCDay())) end = shiftDay(end, -1)
    return { start: shiftDay(end, -30), end }
  }

  // adjust59: daily IV marks can be unreliable even when spot is real.
  // The CSV IV is the FRONT-expiry ATM IV duplicated across expiries, so
  // on a weekly expiry day it can collapse (1-Dec-2026 mean 0.57%,
  // 15-Dec-2026 mean 1.65%, CE 3.07 / PE 0.23) or one side can collapse
  // (3-Aug-2026 CE 2.84% vs PE 17.60%). Marking a 45-DTE leg at that IV
  // invents a huge one-day MTM swing and can fire a stop / profit target
  // / adjustment that never traded. Raw IV stays on the observation for
  // disclosure; marking engines must use markIv/markCeIv/markPeIv, which
  // carry the last RELIABLE IV forward (labelled, never interpolated
  // between closes) and fall back only before the first reliable row.
  function ivIssue59(o) {
    if (!o || !o.hasIv) return 'missing IV'
    const ce = Number(o.ceIv),
      pe = Number(o.peIv),
      mean = Number(o.iv)
    if (!Number.isFinite(mean) || mean <= 0) return 'missing IV'
    if (mean < 0.05) return 'collapsed expiry-day IV'
    if (mean > 1.5) return 'implausible IV'
    if (Number.isFinite(ce) && Number.isFinite(pe) && ce > 0 && pe > 0) {
      const lo = Math.min(ce, pe),
        hi = Math.max(ce, pe)
      if (lo < 0.03 || hi / lo > 3) return 'one-sided IV collapse'
    }
    return ''
  }
  function annotateMarkIv(observations, fallbackIv = math.CONFIG.DEFAULT_IV) {
    // adjust93 (M4): clone — annotating must not mutate the caller's
    // observation objects (a shared series gained markIv fields and a
    // second call with a different fallback silently rewrote them).
    const list = [...(observations || [])]
      .map((o) => ({ ...o }))
      .sort((a, b) => String(a.iso).localeCompare(String(b.iso)))
    const reliable = []
    const median59 = (vals) => {
      const a = [...vals].sort((x, y) => x - y)
      return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2
    }
    for (const o of list) {
      const issue = ivIssue59(o)
      o.ivReliable = !issue
      o.ivIssue = issue
      if (!issue) {
        reliable.push(o)
        o.markIv = o.iv
        o.markCeIv = o.ceIv
        o.markPeIv = o.peIv
        o.markIvIso = o.iso
        o.markIvSource = 'observed'
      } else if (reliable.length) {
        // Median of the last 5 reliable IVs, not the last one alone:
        // the day before a collapse is usually an expiry-eve spike
        // (14-Dec-2026 18.66% -> 15-Dec collapse -> 16-Dec 13.63%;
        // median-of-5 = 13.91%). Past data only, no interpolation.
        const win = reliable.slice(-5)
        o.markIv = median59(win.map((x) => x.iv))
        o.markCeIv = median59(win.map((x) => x.ceIv))
        o.markPeIv = median59(win.map((x) => x.peIv))
        o.markIvIso = win[win.length - 1].iso
        o.markIvSource = 'carried-reliable-median5'
      } else {
        o.markIv = fallbackIv
        o.markCeIv = fallbackIv
        o.markPeIv = fallbackIv
        o.markIvIso = ''
        o.markIvSource = 'fallback'
      }
    }
    return list
  }
  // adjust59: a stored option close outside no-arbitrage bounds is a
  // stale/untraded print, not a mark: below intrinsic (by more than a
  // tick) or above the underlying/strike cap. Reject it so the caller
  // falls back to the labelled model price instead of booking phantom P&L.
  // adjust93 (H1): bounds are DISCOUNTED — a PE can legitimately trade
  // far below undiscounted intrinsic (26000PE, spot 24000, 1y: floor
  // ~364, not 2000) and its cap is K*e^-rT, not K. `years` is time to
  // the quote's expiry; omitted/invalid years = expiry-day bounds.
  function quotePlausible59(type, strike, value, spot, years, rate = math.CONFIG.RISK_FREE_RATE) {
    const v = value === null || value === undefined || value === '' ? NaN : Number(value)
    if (!Number.isFinite(v) || v < 0 || (type !== 'CE' && type !== 'PE')) return false
    if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) return false // adjust123: missing spot cannot validate a quote
    const y = Number.isFinite(Number(years)) && Number(years) > 0 ? Number(years) : 0
    const r = Number.isFinite(Number(rate)) ? Number(rate) : math.CONFIG.RISK_FREE_RATE
    const discK = strike * Math.exp(-r * y)
    const lower = type === 'CE' ? Math.max(0, spot - discK) : Math.max(0, discK - spot)
    const cap = type === 'CE' ? spot : discK
    const tol = Math.max(0.1, lower * 0.005)
    return v >= lower - tol && v <= cap + tol
  }
  const yearsBetween93 = (fromIso, toIso) => {
    const a = Date.parse(fromIso),
      b = Date.parse(toIso)
    return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, (b - a) / DAY / 365) : 0
  }

  // everyClose keeps all positive closes, as in the official NSE file;
  // optionQuoteAt still screens each one when a model-based engine reads it.
  function parseCsv(text, fallbackIv = math.CONFIG.DEFAULT_IV, { everyClose = false } = {}) {
    const records = []
    let record = [],
      value = '',
      quoted = false
    const input = String(text).replace(/^\uFEFF/, '')
    const flush = () => {
      record.push(value.trim())
      if (record.some(Boolean)) records.push(record)
      record = []
      value = ''
    }
    for (let i = 0; i < input.length; i++) {
      const c = input[i]
      if (c === '"') {
        if (quoted && input[i + 1] === '"') {
          value += '"'
          i++
        } else quoted = !quoted
      } else if (!quoted && c === ',') {
        record.push(value.trim())
        value = ''
      } else if (!quoted && (c === '\n' || c === '\r')) {
        if (c === '\r' && input[i + 1] === '\n') i++
        flush()
      } else {
        value += c
      }
    }
    if (quoted) throw new Error('parseCsv: the CSV has an unclosed quotation mark.')
    flush()

    const header = (records.shift() || []).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''))
    const col = (...names) =>
      names.map((name) => header.indexOf(name)).find((index) => index >= 0) ?? -1
    const dateCol = col('tradedate', 'tradedt', 'observationdate', 'date', 'timestamp', 'datetime')
    const expiryCol = col('expiry', 'expirydate', 'expirydt', 'expiration')
    const spotCol = col(
      'spot',
      'spotprice',
      'underlying',
      'underlyingvalue',
      'underlyingprice',
      'indexclose'
    )
    const ivColMain = col('iv', 'atmiv', 'impliedvolatility')
    const ivColCe = col('ceiv', 'calliv', 'ceimpliedvolatility')
    const ivColPe = col('peiv', 'putiv', 'peimpliedvolatility')
    const ivCols = [ivColMain, ivColCe, ivColPe]
    const sourceCol = col('source', 'datasource', 'spotsource') // adjust93 header is normalised lowercase — 'spotSource' never matched (dead)
    const strikeCol = col('strike', 'strikeprice')
    const typeCol = col('optiontype', 'instrumenttype', 'type')
    const closeCol = col('close', 'closingprice', 'settleprice', 'ltp', 'lastprice')
    if (dateCol < 0 || spotCol < 0)
      throw new Error(
        'parseCsv: CSV requires an observation Date and a NIFTY Spot column. Expiry and IV are optional.'
      )

    const observations = new Map(),
      expiries = new Set(),
      optionQuotes = {}
    const atmDistByIso = new Map()
    for (const row of records) {
      const iso = isoDay(row[dateCol])
      const spot = Number((row[spotCol] || '').replace(/,/g, ''))
      if (!iso || !Number.isFinite(spot) || spot <= 0) continue
      const expiry = isoDay(row[expiryCol])
      if (expiry) expiries.add(expiry)
      const iv = ivCols
        .map((i) => {
          const raw = Number((row[i] || '').replace(/%$/, ''))
          return Number.isFinite(raw) && raw > 0 ? (raw >= 1 ? raw / 100 : raw) : NaN // percent or decimal form
        })
        .find((n) => Number.isFinite(n) && n > 0 && n <= 5)
      const parseIvCol = (ci, isCePe) => {
        if (ci < 0) return NaN
        const raw = Number((row[ci] || '').replace(/%$/, ''))
        if (!Number.isFinite(raw) || raw <= 0 || raw > 500) return NaN
        return isCePe ? raw / 100 : raw >= 1 ? raw / 100 : raw // ceiv/peiv are percents: expiry-day 0.23 = 0.23%
      }
      const ceIvRaw = parseIvCol(ivColCe, true),
        peIvRaw = parseIvCol(ivColPe, true),
        mainIvRaw = parseIvCol(ivColMain, false)
      const ceIv = Number.isFinite(ceIvRaw)
        ? ceIvRaw
        : Number.isFinite(mainIvRaw)
          ? mainIvRaw
          : null
      const peIv = Number.isFinite(peIvRaw) ? peIvRaw : ceIv
      const atmIv = ceIv && peIv ? (ceIv + peIv) / 2 : ceIv || iv
      const srcRaw = sourceCol >= 0 ? (row[sourceCol] || '').trim().toLowerCase() : ''
      const src = srcRaw || 'unknown' // adjust93 (M6): no source column = unknown provenance, never invented observed/interpolated
      const previous = observations.get(iso)
      // IV provenance: for multi-strike chain CSVs the first row of a date is
      // usually a far strike whose IV carries skew. Keep replacing the day's
      // observation while rows get closer to ATM (and always upgrade a
      // no-IV observation when an IV-bearing row appears).
      const rowStrike = strikeCol >= 0 ? Number((row[strikeCol] || '').replace(/,/g, '')) : NaN
      const atmDist = Number.isFinite(rowStrike) ? Math.abs(rowStrike - spot) : 0
      if (
        !previous ||
        (!previous.hasIv && atmIv) ||
        (atmIv && atmDist < (atmDistByIso.get(iso) ?? Infinity))
      ) {
        atmDistByIso.set(iso, atmDist)
        observations.set(iso, {
          iso,
          spot,
          iv: atmIv || fallbackIv,
          ceIv: ceIv || atmIv || fallbackIv,
          peIv: peIv || atmIv || fallbackIv,
          hasIv: Boolean(atmIv),
          source: src,
        })
      }

      const strike = Number((row[strikeCol] || '').replace(/,/g, ''))
      const rawType = String(row[typeCol] || '')
        .trim()
        .toUpperCase()
      const type =
        rawType === 'CE' || rawType === 'CALL'
          ? 'CE'
          : rawType === 'PE' || rawType === 'PUT'
            ? 'PE'
            : ''
      const close = Number((row[closeCol] || '').replace(/,/g, ''))
      if (
        expiry &&
        type &&
        Number.isFinite(strike) &&
        strike > 0 &&
        Number.isFinite(close) &&
        close >= 0
      ) {
        // A stale 0 close on an in-the-money leg is missing data, not a real
        // free option: never let it overwrite/be stored as an observed quote.
        if (
          everyClose
            ? close > 0
            : quotePlausible59(type, strike, close, spot, yearsBetween93(iso, expiry))
        ) {
          optionQuotes[`${iso}|${expiry}|${type}|${strike}`] = close
        }
      }
    }
    if (!observations.size)
      throw new Error(
        'parseCsv: no valid dated NIFTY spot observations were found. Check the CSV dates and prices.'
      )
    const obsList = annotateMarkIv([...observations.values()], fallbackIv)
    const result = { observations: obsList, expiries: dedupeWeeklyExpiries([...expiries], obsList) }
    if (Object.keys(optionQuotes).length) result.optionQuotes = optionQuotes
    return result
  }

  // One trade per weekly expiry cycle. Holiday-shifted expiries appear
  // twice in merged data: the actual settlement day (e.g. Mon 09-Nov-2026,
  // Tue was a holiday) and the scheduled Tuesday from older rows. Both
  // settle at the same close, so keeping both double-counts one trade
  // (same entry, same exit, same P&L). Cluster expiries <=3 days apart
  // and keep one: the scheduled weekday (Thu pre-Sep-2025, Tue after)
  // when it is a trading observation, else the observation day, else
  // the earliest.
  function dedupeWeeklyExpiries(expiries, observations) {
    const obs = new Set((observations || []).map((o) => o && o.iso).filter(Boolean))
    const list = [...new Set((expiries || []).map(isoDay).filter(Boolean))].sort()
    const out = []
    let anchor43 = null
    for (const iso of list) {
      const prev = out[out.length - 1]
      // adjust43: cluster anchored to FIRST date; chaining vs retained
      // date collapsed distinct cycles spanning >3 days into one.
      if (prev && anchor43 && (Date.parse(iso) - Date.parse(anchor43)) / DAY <= 3) {
        const schedDay = prev < '2025-09-01' ? 4 : 2
        const score = (x) =>
          new Date(x + 'T00:00:00Z').getUTCDay() === schedDay && obs.has(x) ? 2 : obs.has(x) ? 1 : 0
        if (score(iso) > score(prev)) out[out.length - 1] = iso
        continue
      }
      out.push(iso)
      anchor43 = iso
    }
    return out
  }

  function mergeHistoricalData(primary, additional) {
    if (!primary || !additional) return primary || additional
    const observations = new Map()
    for (const observation of additional.observations || [])
      observations.set(observation.iso, observation)
    for (const observation of primary.observations || []) {
      const previous = observations.get(observation.iso)
      let merged93 =
        previous && !observation.hasIv && previous.hasIv
          ? {
              ...observation,
              iv: previous.iv,
              ceIv: previous.ceIv,
              peIv: previous.peIv,
              hasIv: true,
            }
          : { ...observation }
      if (
        previous &&
        (!merged93.source || merged93.source === 'unknown') &&
        previous.source &&
        previous.source !== 'unknown'
      )
        merged93.source = previous.source // adjust93 M6
      observations.set(observation.iso, merged93) // primary wins on spot, known provenance wins on source
    }
    const optionQuotes = { ...(additional.optionQuotes || {}) }
    // Primary source wins, except a stale 0 never overwrites a positive quote.
    for (const [key, value] of Object.entries(primary.optionQuotes || {})) {
      if (!(key in optionQuotes) || value > 0) optionQuotes[key] = value
    }
    const mergedObs = annotateMarkIv([...observations.values()])
    return {
      observations: mergedObs,
      expiries: dedupeWeeklyExpiries(
        [...(primary.expiries || []), ...(additional.expiries || [])],
        mergedObs
      ),
      optionQuotes,
    }
  }

  function spotOnOrBefore(series, target, maxAgeDays = 4) {
    let low = 0,
      high = series.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (series[mid].iso <= target) low = mid + 1
      else high = mid
    }
    const spot = series[low - 1]
    return spot && (Date.parse(target) - Date.parse(spot.iso)) / DAY <= maxAgeDays ? spot : null
  }

  function spotAtDate(series, target) {
    if (!series || !series.length) return null
    let low = 0,
      high = series.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (series[mid].iso <= target) low = mid + 1
      else high = mid
    }
    const prev = series[low - 1]
    const next = series[low]
    // Exact match: the real observation for that date.
    if (prev && prev.iso === target) return prev
    // Before the series: NO observation exists yet. Returning the first
    // (future) observation would leak future prices into earlier dates, so
    // callers fall back to simulated marks from their own startSpot.
    if (!prev) return null
    // After the series: flat carry-forward of the last observation.
    if (!next) return prev
    // Inside the series with no observation for this date (a market holiday):
    // NO interpolation. Return null so callers fall back to spotOnOrBefore —
    // the previous trading day's close, labelled 'carried-forward'. A
    // straight line between two closes invents a price path that never
    // existed; a holiday's mark is the last real close.
    return null
  }

  // adjust93 (M2) decision: an exit target AFTER the last observation
  // is incomplete — full stop. The adjust95 provisional exception
  // (expiry = next weekday after last close settles at that close,
  // e.g. last Fri / expiry Mon) is removed: Monday may be a trading
  // day whose data simply has not arrived. A holiday expiry settles
  // at the previous close only when a LATER observation proves the
  // expiry day was a holiday (exit target <= last observation).
  const exitIncomplete93 = (series, exitTargetIso) => {
    if (!series || !series.length || !exitTargetIso) return false
    return exitTargetIso > series[series.length - 1].iso
  }

  function historicalTrade(series, expiry, entryDte, exitDte) {
    const date = isoDay(expiry)
    if (!date || exitDte >= entryDte) return null
    const entry = spotOnOrBefore(series, shiftDay(date, -entryDte))
    // A holiday expiry settles at the previous close (NSE's rule), so the
    // exit lookup always allows up to 4 days back. The old
    // `exitDte === 0 ? 0 : 4` demanded an exact observation on the expiry
    // day itself and skipped the 6 holiday expiries (86 vs 92 trades).
    const exit = spotOnOrBefore(series, shiftDay(date, -exitDte), 4)
    if (exitIncomplete93(series, shiftDay(date, -exitDte))) return null // M2: exit must be <= last obs
    return entry && exit && entry.iso < exit.iso ? { entry, exit } : null
  }

  // That day's close of the contract, else a price from its traded neighbours.
  function marketPriceAt(quotes, iso, expiry, type, strike, spot) {
    const own = optionQuoteAt(quotes, iso, expiry, type, strike, spot)
    if (own !== null || !quotes || quotes instanceof Map || iso >= expiry) return own
    const near = realMark(quotes, iso, expiry, type, Number(strike), Number(spot))
    return near && Number.isFinite(near.price) ? near.price : null
  }

  function optionQuoteAt(quotes, iso, expiry, type, strike, spot, years) {
    if (!quotes || !iso || !expiry) return null
    const key = `${iso}|${expiry}|${type}|${strike}`
    const raw = quotes instanceof Map ? quotes.get(key) : quotes[key]
    const value = raw === null || raw === undefined || raw === '' ? null : Number(raw)
    const y = years === undefined ? yearsBetween93(iso, expiry) : years
    return value !== null && quotePlausible59(type, Number(strike), value, Number(spot), y)
      ? value
      : null
  }

  // ---- real-price replay (build137) ----
  // Every price is the official NSE close of that contract on that day. A strike
  // that did not trade is priced from the volatility of its nearest traded
  // neighbours on the same day and expiry. No neighbours: no price, no trade.
  function realMark(quotes, iso, expiry, type, strike, spot) {
    if (iso >= expiry) {
      const value = type === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
      return { price: value, source: 'settlement' }
    }
    const close = (k) => {
      const v = Number(quotes[`${iso}|${expiry}|${type}|${k}`])
      return v > 0 ? v : null
    }
    const own = close(strike)
    if (own !== null) return { price: own, source: 'close' }
    const years = (Date.parse(expiry) - Date.parse(iso)) / DAY / 365
    const volatility = (k, value) => {
      let low = 0.01,
        high = 3
      const at = (v) => math.optionModelPrice(type, spot, k, years, v)
      if (!(at(low) + 0.05 < value && value < at(high))) return null
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2
        if (at(mid) > value) high = mid
        else low = mid
      }
      return low
    }
    const nearest = (step) => {
      for (let i = 1, found = 0; i <= 100 && found < 3; i++) {
        const k = strike + step * i * 50
        if (k <= 0) break
        const value = close(k)
        if (value === null) continue
        found += 1
        const vol = volatility(k, value)
        if (vol !== null) return [k, vol]
      }
      return null
    }
    const below = nearest(-1),
      above = nearest(1)
    if (!below && !above) return null
    const vol =
      below && above
        ? below[1] + ((above[1] - below[1]) * (strike - below[0])) / (above[0] - below[0])
        : (below || above)[1]
    return { price: math.optionModelPrice(type, spot, strike, years, vol), source: 'neighbours' }
  }

  // Trading days, contracts and prices of the option history, ready to replay.
  function realHistory(observations, quotes, until = '9999') {
    const spot = new Map()
    for (const o of observations) if (o.iso <= until) spot.set(o.iso, o.spot)
    const traded = new Set()
    for (const key in quotes) traded.add(key.slice(0, 21))
    const days = [...spot.keys()].sort()
    // A contract that traded on its own expiry day really settled then.
    const expiries = [...new Set([...traded].map((k) => k.slice(11)))]
      .filter((e) => e <= until && spot.has(e) && traded.has(`${e}|${e}`))
      .sort()
    const last = {}
    for (const e of expiries) last[e.slice(0, 7)] = e
    const monthly = Object.values(last).filter((e) => Number(e.slice(8)) >= 22)
    return { days, spot, traded, quotes, expiries, monthly, first: days[0], last: days.at(-1) }
  }

  // Is this option further from the money than that one? Calls go up, puts down.
  const beyond = (leg, than) => (leg.type === 'PE' ? -1 : 1) * (leg.strike - than.strike) > 0
  // Breakeven of 1 option bought and n sold further out, with any bought beyond them.
  // legs: { action, type, strike, qty, entry }
  function ratioBreakeven(legs) {
    const sold = legs.find((l) => l.action === 'SELL')
    const near = legs.find((l) => l.action === 'BUY' && beyond(sold, l))
    const credit = legs.reduce((n, l) => n + (l.action === 'BUY' ? -1 : 1) * l.entry * l.qty, 0)
    const away = (credit + Math.abs(sold.strike - near.strike)) / (sold.qty - 1)
    return { credit, at: sold.strike + (sold.type === 'PE' ? -away : away) }
  }
  // A net credit, and a breakeven, before any hedge, this far from the spot price?
  function ratioInRange(legs, spot, [low, high]) {
    const sold = legs.find((l) => l.action === 'SELL')
    const { credit, at } = ratioBreakeven(legs.filter((l) => !beyond(l, sold)))
    const gap = (sold.type === 'PE' ? -1 : 1) * (at / spot - 1)
    return credit > 0 && ratioBreakeven(legs).credit > 0 && gap >= low && gap <= high
  }

  const grid50 = (x) => Math.floor(x / 50 + 0.5) * 50

  function realTrade(real, spec) {
    const { expiry, legs, entryDte = 45, exitDte = 0, lotSize = 65, brokerage = 20 } = spec
    const slippage = spec.slippage ?? 1
    // Weekly contracts are listed about five weeks ahead, so long trades use monthlies.
    if (!(entryDte >= 38 ? real.monthly : real.expiries).includes(expiry)) return null
    const onOrBefore = (target) => {
      let i = real.days.length - 1
      while (i >= 0 && real.days[i] > target) i--
      return i
    }
    const target = shiftDay(expiry, -entryDte)
    const start = onOrBefore(target)
    const entry = real.days[start]
    if (!entry || (Date.parse(target) - Date.parse(entry)) / DAY > 4) return null
    if (!real.traded.has(`${entry}|${expiry}`)) return null
    const mark = (iso, type, strike) =>
      realMark(real.quotes, iso, expiry, type, strike, real.spot.get(iso))
    const atm = grid50(real.spot.get(entry))
    const book = legs.map(([action, type, offset, qty]) => {
      const strike = grid50(atm + Number(offset))
      const m = mark(entry, type, strike)
      return { action, type, strike, qty: Number(qty), entry: m && m.price, source: m && m.source }
    })
    if (book.some((l) => l.entry === null)) return null
    const sign = (l) => (l.action === 'BUY' ? 1 : -1)
    // Judged before the hedge: a hedge moves breakeven closer.
    if (spec.evenRange && !ratioInRange(book, real.spot.get(entry), spec.evenRange)) return null
    let even = spec.buyBack ? ratioBreakeven(book).at : null
    const down = book[0].type === 'PE'
    if (spec.buyBack) {
      // The calls bought back, and the hedge sold with them, are lines of their own.
      const i = book.findIndex((l) => l.action === 'SELL')
      const sold = book[i]
      book.splice(i, 1, { ...sold, qty: 1 }, { ...sold, qty: sold.qty - 1, early: true })
      book.forEach((l) => {
        if (l.action === 'BUY' && beyond(l, sold)) l.early = true
      })
    }
    // One order for lines with the same strike and side.
    const legsOf = (lines) =>
      lines.reduce((out, l) => {
        const same = out.find(
          (o) => o.strike === l.strike && o.type === l.type && o.action === l.action
        )
        if (same) same.qty += l.qty
        else out.push({ ...l })
        return out
      }, [])
    const flip = (l, value) => ({ ...l, action: l.action === 'BUY' ? 'SELL' : 'BUY', entry: value })
    const cost = (orders, iso) =>
      orders.length
        ? math.computeStrategyCosts(
            orders,
            lotSize,
            orders.map((l) => l.entry),
            { brokerage, asOf: iso }
          ).totals.total +
          orders.reduce(
            (n, l) => n + Math.min(slippage, Math.max(0.05, l.entry / 2)) * l.qty * lotSize,
            0
          )
        : 0
    const orders0 = spec.buyBack ? legsOf(book) : book
    let paid = cost(orders0, entry)
    const credit = Math.abs(book.reduce((n, l) => n + sign(l) * l.entry * l.qty, 0)) * lotSize
    const stop = spec.stopLossPct ? (credit * spec.stopLossPct) / 100 : Infinity
    const goal = spec.pt ? (credit * spec.pt) / 100 : Infinity
    const k1 = book.find((l) => l.action === 'BUY' && l.type === 'CE')?.strike
    const k2 = book.find((l) => l.action === 'SELL' && l.type === 'CE')?.strike
    let rule = (spec.conditionalLegs || [])[0] || null
    let addedOn = null
    let boughtBackOn = null
    const expectedMove = (iso) => {
      const at = grid50(real.spot.get(iso))
      const ends = ['CE', 'PE'].map((type) => mark(iso, type, at))
      return ends.every(Boolean) ? (ends[0].price + ends[1].price) / 0.8 : null
    }
    const leave = exitDte > 0 ? real.days[onOrBefore(shiftDay(expiry, -exitDte))] : expiry
    const daily = [
      { iso: entry, spot: real.spot.get(entry), prices: book.map((l) => l.entry), gross: 0 },
    ]
    for (let i = start + 1; i < real.days.length; i++) {
      const iso = real.days[i],
        spot = real.spot.get(iso)
      const marks = book.map((l) => mark(iso, l.type, l.strike))
      if (marks.some((m) => m === null)) continue
      const prices = marks.map((m, j) => book[j].closed ?? m.price)
      const gross =
        book.reduce((n, l, j) => n + sign(l) * (prices[j] - l.entry) * l.qty, 0) * lotSize
      daily.push({ iso, spot, prices, gross })
      const reason =
        iso >= expiry
          ? 'Expiry'
          : gross <= -stop
            ? `Stop ${spec.stopLossPct / 100}× credit`
            : gross >= goal
              ? `PT${spec.pt}% of credit`
              : iso >= leave
                ? `${exitDte}-DTE exit`
                : null
      if (reason) {
        const left = book
          .map((l, j) => flip(l, prices[j]))
          .filter((l) => l.closed === undefined && !(iso >= expiry && l.entry === 0))
        const orders = spec.buyBack ? legsOf(left) : left
        const costs = paid + cost(orders, iso)
        return {
          expiry,
          entry,
          exit: iso,
          reason,
          book,
          prices,
          credit,
          gross,
          costs,
          pnl: gross - costs,
          daily,
          addedOn,
          ...(spec.buyBack ? { boughtBackOn } : {}),
        }
      }
      if (even !== null && (down ? spot <= even : spot >= even)) {
        const now = book.filter((l) => l.early)
        paid += cost(
          now.map((l) => flip(l, prices[book.indexOf(l)])),
          iso
        )
        now.forEach((l) => (l.closed = prices[book.indexOf(l)]))
        boughtBackOn = iso
        even = null
      }
      if (!rule) continue
      const w = rule.when || {},
        left = (Date.parse(expiry) - Date.parse(iso)) / DAY
      const fires =
        left > (w.minDte || 0) &&
        (w.type === 'spotBelow' ? spot < k1 : spot > k1 && spot < k2) &&
        (rule.minIvr == null || (spec.ivRank ? spec.ivRank(iso) : 0) > rule.minIvr)
      if (!fires) continue
      const move = expectedMove(iso)
      const added = rule.legs.map((l) => {
        const m = /^(K1|K2|spot)(?:([+-]\d+(?:\.\d+)?)(EM)?)?$/.exec(String(l.strike))
        const from = m[1] === 'K1' ? k1 : m[1] === 'K2' ? k2 : spot
        if (m[3] && !move) return null
        const strike = grid50(from + Number(m[2] || 0) * (m[3] ? move : 1))
        const at = mark(iso, l.type, strike)
        return (
          at && {
            action: l.action,
            type: l.type,
            strike,
            qty: l.qty,
            entry: at.price,
            source: at.source,
            addedOn: iso,
          }
        )
      })
      if (added.some((l) => !l)) continue
      paid += cost(added, iso)
      book.push(...added)
      addedOn = iso
      rule = null
    }
    return null
  }

  /**
   * Build a quotes map from daily chain snapshots (see
   * scripts/capture-chain-snapshot.js): each snapshot is
   * { date, expiry, strikes: [{ strike, ceLtp, ceIv, peLtp, peIv }] }.
   * Accepts one snapshot object or an array of them. Returns a plain
   * object keyed `${iso}|${expiry}|${type}|${strike}` -> LTP, the same
   * shape parseCsv produces as optionQuotes and optionQuoteAt reads.
   * Strikes with a missing/non-finite LTP are skipped (the simulator
   * then falls back to the Black-Scholes model price for that leg).
   * The per-strike IVs are stored in the snapshot files for future
   * per-strike IV work; scenario() prices from the series IV today.
   */
  function quotesFromSnapshots(snapshots) {
    const list = Array.isArray(snapshots) ? snapshots : snapshots ? [snapshots] : []
    const quotes = {}
    for (const snap of list) {
      if (!snap || !Array.isArray(snap.strikes)) continue
      const snapIso93 = isoDay(snap.date),
        snapExp93 = isoDay(snap.expiry)
      if (!snapIso93 || !snapExp93) continue
      for (const row of snap.strikes) {
        const strike = Number(row && row.strike)
        if (!Number.isFinite(strike) || strike <= 0) continue
        // Number(null) is 0 — a missing LTP must stay missing, not become a
        // 0 quote (0 itself is a legitimate LTP for a worthless option).
        const toLtp = (v) => (v === null || v === undefined || v === '' ? null : Number(v))
        const ce = toLtp(row.ceLtp),
          pe = toLtp(row.peLtp)
        // A 0 LTP on a leg that has intrinsic value is a stale quote (the
        // snapshot captured that strike before it traded) — never store it
        // as a real mark; the simulator then falls back to the model price.
        // (4 Dec 2026: 25 CE + 25 PE stored as 0, incl. deep-ITM CE 22050.)
        // A 0 on a worthless (zero-intrinsic) leg is a legitimate LTP.
        const spot = Number(snap.spot)
        const yrs93 = yearsBetween93(snapIso93, snapExp93)
        if (
          Number.isFinite(spot) && spot > 0
            ? quotePlausible59('CE', strike, ce, spot, yrs93)
            : Number.isFinite(ce) && ce > 0
        )
          quotes[`${snapIso93}|${snapExp93}|CE|${strike}`] = ce
        if (
          Number.isFinite(spot) && spot > 0
            ? quotePlausible59('PE', strike, pe, spot, yrs93)
            : Number.isFinite(pe) && pe > 0
        )
          quotes[`${snapIso93}|${snapExp93}|PE|${strike}`] = pe
      }
    }
    return quotes
  }

  // splitVols (round 10): when given as { ce, pe }, CE legs price at the
  // CE IV and PE legs at the PE IV instead of every leg at the single vol
  // (the ATM mean IV). That is the check-boost-concentration Path C
  // pricing; without it, pricing is the single-vol (mean-IV) price.
  // Adjust19: legExpiries (effective ISO expiry per leg, front = scenario
  // end, later legs offset by their calendar gap) — a double calendar's
  // long legs price/quote at their OWN tenor, never the front tenor.
  function resolveTerms(
    legs,
    startSpot,
    years,
    vol,
    rate,
    repriceEntry = false,
    quotes,
    entryIso,
    expiry,
    splitVols = null,
    legExpiries = null
  ) {
    return legs.map((leg, legIdx) => {
      const { action, type } = leg
      const strike = Number(leg.strike),
        qty = Number(leg.qty)
      if (
        !['BUY', 'SELL'].includes(action) ||
        !['CE', 'PE'].includes(type) ||
        !(Number.isFinite(strike) && strike > 0) ||
        !(Number.isInteger(qty) && qty > 0)
      ) {
        throw new Error(
          'scenario: every leg needs a valid side, option type, positive strike and whole-number quantity.'
        )
      }
      const premium = Number(leg.entryPrice)
      const observed =
        !repriceEntry &&
        leg.entryPrice != null &&
        leg.entryPrice !== '' &&
        Number.isFinite(premium) &&
        premium >= 0
      const legExpiry = (legExpiries && legExpiries[legIdx]) || expiry
      const legYears =
        legExpiry && entryIso
          ? Math.max(0, (Date.parse(legExpiry) - Date.parse(entryIso)) / DAY / 365)
          : years
      const quote = repriceEntry
        ? marketPriceAt(quotes, entryIso, legExpiry, type, strike, startSpot)
        : null
      const legVol = splitVols ? (type === 'CE' ? splitVols.ce : splitVols.pe) : vol
      return {
        action,
        type,
        strike,
        qty,
        expiry: legExpiry,
        entryPrice:
          quote ?? (observed ? premium : price(type, startSpot, strike, legYears, legVol, rate)),
        entryPriceSource: quote != null ? 'historical' : observed ? 'entry' : 'model',
      } // adjust93 supplied entry is not a model price
    })
  }

  const price = (type, spot, strike, years, vol, rate = math.CONFIG.RISK_FREE_RATE) => {
    // adjust93 (H1+M3): invalid inputs price as null, never a fabricated
    // intrinsic/tick number. The pre-expiry floor is the DISCOUNTED
    // intrinsic (CE max(S-Ke^-rT,0), PE max(Ke^-rT-S,0)) — the old
    // undiscounted floor overstated a 1y ITM PE by ~650 pts vs BS.
    // At expiry exact intrinsic (worthless = 0, no tick floor — it
    // cash-settles); before expiry never below the ₹0.05 tick.
    if (
      (type !== 'CE' && type !== 'PE') ||
      !Number.isFinite(spot) ||
      spot <= 0 ||
      !Number.isFinite(strike) ||
      strike <= 0 ||
      !Number.isFinite(years) ||
      years < 0 ||
      !Number.isFinite(rate) ||
      rate < -1 ||
      rate > 1
    )
      return null
    if (years === 0) return type === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
    if (!Number.isFinite(vol) || vol < 0) return null
    const px93 = math.optionModelPrice(type, spot, strike, years, vol, rate)
    if (px93 === null || !Number.isFinite(px93)) return null
    const discK93 = strike * Math.exp(-rate * years)
    const floor93 = type === 'CE' ? Math.max(0, spot - discK93) : Math.max(0, discK93 - spot)
    return Math.max(floor93, px93, 0.05)
  }

  function scenario({
    legs,
    start,
    end,
    startSpot,
    vol,
    lotSize,
    slippage,
    brokerage = 20,
    rate = math.CONFIG.RISK_FREE_RATE,
    drift = 0,
    sample,
    series,
    quotes,
    repriceEntry = false,
    stopLossPct = 0,
    profitTargetPct = 0,
    fullCosts = false,
    conditionalLegs = null,
    splitIv = false,
    adjustments = null,
  }) {
    // Work exclusively with ISO dates after accepting the supported input formats.
    // Comparing the original strings makes DD/MM/YYYY inputs compare incorrectly.
    start = isoDay(start)
    end = isoDay(end)
    if (!start || !end || start >= end)
      throw new Error('scenario: choose an end date after the start date.')
    const days = (Date.parse(end) - Date.parse(start)) / DAY
    if (days > 366)
      throw new Error('scenario: choose a scenario of no more than 366 calendar days.')

    // If historical series is provided, automatically pull startSpot and vol from series on start date
    let entryObs = null
    if (series && Array.isArray(series) && series.length) {
      series = annotateMarkIv(series, vol) // adjust93 clone: use annotated copy
      entryObs = spotOnOrBefore(series, start)
      if (entryObs) {
        startSpot = entryObs.spot
        if (entryObs.markIv > 0) vol = entryObs.markIv
        repriceEntry = true
      }
    }

    if (
      ![startSpot, vol, lotSize].every((n) => Number.isFinite(n) && n > 0) ||
      !Number.isInteger(lotSize) ||
      ![slippage, brokerage].every((n) => Number.isFinite(n) && n >= 0)
    ) {
      throw new Error(
        'scenario: enter a positive spot, IV and whole lot size, and nonnegative trading costs.'
      )
    }
    if (
      ![stopLossPct, profitTargetPct].every((n) => Number.isFinite(Number(n)) && Number(n) >= 0)
    ) {
      throw new Error('scenario: enter nonnegative stop-loss and profit-target percentages.')
    }
    if (!Number.isFinite(rate) || rate < -1 || rate > 1) {
      throw new Error('scenario: enter a valid risk-free rate (unpriced legs cannot be costed).')
    }
    if (!legs.length) throw new Error('scenario: load a strategy with at least one option leg.')
    const dates = []
    for (let i = 0; i <= days; i++) {
      const iso = shiftDay(start, i)
      const weekday = new Date(iso).getUTCDay()
      if (weekday > 0 && weekday < 6) dates.push(iso)
    }
    if (dates.length < 2 || dates.at(-1) !== end)
      throw new Error('scenario: choose at least two weekdays and a weekday expiry date.')
    // Entry is priced at the ACTUAL pricing observation's time-to-expiry
    // (entryIso: Friday's close for a Saturday start, i.e. 46/365 for a
    // Tuesday expiry 45 days after the intended Saturday entry). This matches
    // historicalTrades/rollingTrades, which price at entryObs tenor — one
    // trade must not carry two different entry premiums in two engines.
    // Day-0 (next trading day) then honestly shows the weekend move plus
    // decay from the priced tenor to the first mark's tenor.
    const entryIso = entryObs ? entryObs.iso : dates[0]
    // splitIv (round 10): with a series, entry CE legs price at the entry
    // observation's CE IV and PE legs at its PE IV; without a series there
    // are no per-side IVs, so splitVols stays null and entry pricing falls
    // back to the single vol (the mean-IV price).
    const splitVols =
      splitIv &&
      entryObs &&
      Number.isFinite(entryObs.markCeIv) &&
      Number.isFinite(entryObs.markPeIv)
        ? { ce: entryObs.markCeIv, pe: entryObs.markPeIv }
        : null
    // Adjust19 per-leg expiry: leg.expiry may be ISO or DD-Mon-YYYY.
    // The earliest leg expiry is the front (= scenario end); every other
    // leg keeps its calendar gap after the front, so a back-dated
    // double calendar (front end, long legs +25-40d) marks correctly
    // even though the builder legs carry future expiry strings.
    const parsedLegExpiries = legs.map((leg) => isoDay(leg && leg.expiry) || null)
    const frontLegExpiry = parsedLegExpiries.filter(Boolean).sort()[0] || null
    const mainLegExpiry93 = parsedLegExpiries.filter(Boolean).sort().at(-1) || null
    // adjust93 (H2): anchor depends on structure. A front-expiry BUY
    // hedge over a main-expiry structure anchors the MAIN expiry to
    // `end` and the hedge before it; anchoring the front (hedge) to
    // end pushed the main legs weeks past the scenario end. A true
    // calendar (front SHORT, or long-calendar front buy matching a
    // back sell at the same type/strike with no main buy that type)
    // anchors the FRONT to end, far legs after it.
    let anchorExpiry93 = frontLegExpiry
    if (frontLegExpiry && mainLegExpiry93 && frontLegExpiry < mainLegExpiry93) {
      const frontLegs93 = legs.filter((l, i) => parsedLegExpiries[i] === frontLegExpiry)
      const mainLegs93 = legs.filter((l, i) => parsedLegExpiries[i] === mainLegExpiry93)
      const frontAllBuy93 = frontLegs93.length > 0 && frontLegs93.every((l) => l.action === 'BUY')
      const mainHasSell93 = mainLegs93.some((l) => l.action === 'SELL')
      const longCalendar93 =
        frontAllBuy93 &&
        frontLegs93.every(
          (fl) =>
            mainLegs93.some(
              (ml) =>
                ml.action === 'SELL' &&
                ml.type === fl.type &&
                Number(ml.strike) === Number(fl.strike)
            ) && !mainLegs93.some((ml) => ml.action === 'BUY' && ml.type === fl.type)
        )
      if (frontAllBuy93 && mainHasSell93 && !longCalendar93) anchorExpiry93 = mainLegExpiry93
    }
    const legExpiries = parsedLegExpiries.map((iso) =>
      iso && anchorExpiry93
        ? shiftDay(end, Math.round((Date.parse(iso) - Date.parse(anchorExpiry93)) / DAY))
        : end
    )
    const terms = resolveTerms(
      legs,
      startSpot,
      (Date.parse(end) - Date.parse(entryIso)) / DAY / 365,
      vol,
      rate,
      repriceEntry,
      quotes,
      entryIso,
      end,
      splitVols,
      legExpiries
    )
    const slipCost = (legList) => legList.reduce((n, leg) => n + slippage * lotSize * leg.qty, 0)
    // fullCosts: brokerage + STT + exchange + SEBI + stamp + GST via the shared FEES table, on entry AND on exit.
    // adjust96: price() returns null for unpriceable legs (invalid
    // spot/IV/rate); computeStrategyCosts now throws on a null premium.
    // Name the real defect here instead of surfacing that opaque throw
    // (or, with fullCosts off, silently costing an unpriced leg).
    const costToOpen = (legList, asOf = entryIso) => {
      if (
        legList.some(
          (t) =>
            t.entryPrice === null ||
            t.entryPrice === undefined ||
            !Number.isFinite(Number(t.entryPrice)) ||
            Number(t.entryPrice) < 0
        )
      ) {
        throw new Error(
          'scenario: a leg could not be priced (unpriced) — check spot, IV and expiry inputs; no costs or P&L were computed for it.'
        )
      }
      return fullCosts
        ? math.computeStrategyCosts(
            legList,
            lotSize,
            legList.map((t) => t.entryPrice),
            { brokerage, asOf }
          ).totals.total + slipCost(legList)
        : legList.reduce((n, leg) => n + brokerage + slippage * lotSize * leg.qty, 0)
    }
    let entryCost = costToOpen(terms)
    const premiumRef = Math.abs(
      terms.reduce(
        (sum, leg) => sum + leg.entryPrice * leg.qty * lotSize * (leg.action === 'BUY' ? 1 : -1),
        0
      )
    )
    const stopThreshold = (premiumRef * (Number(stopLossPct) || 0)) / 100
    const profitThreshold = (premiumRef * (Number(profitTargetPct) || 0)) / 100
    // conditionalLegs: legs added mid-trade when a spot condition fires
    // (round 9: the defensive put spread of the 1:4 managed variants;
    // round 10: the Canvas keepers LDA / Boost).
    // K1/K2 are the strikes of the first BUY CE / first SELL CE in the
    // initial terms — the same anchors the test-14 harness used. Strike
    // refs resolve as 'K1', 'K1-500', 'K2' (any K1/K2 +/- offset), a plain
    // number = absolute strike, or an EM-relative ref — 'K1-0.5EM',
    // 'spot-1.0EM', 'spot-1.5EM' (any K1/K2/spot +/- <coef>EM). Static refs
    // resolve once at setup; EM refs resolve at the trigger day from that
    // day's spot, IV and DTE, snapped to the 50-pt grid (nearStrike, the
    // harness's rounding), with EM = spot x IV x sqrt(DTE/365) — the
    // Canvas calculate_expected_move. Under splitIv the EM IV is the
    // day's CE IV (check-boost-concentration Path C); otherwise it is the
    // day's ATM (mean) IV. EM refs cannot be used for a when bound (the
    // bound is a fixed strike) — that throws at setup.
    // when.type is 'spotBetween' (low < spot < high, strict, bounds are
    // static refs) or 'spotBelow' (spot < ref, strict, ref is a static
    // ref); both take minDte (strict dte > minDte). A spec may also carry
    // minIvr (strict IVR > minIvr, the IB min-max IV Rank over the
    // trailing 252 trading days, expanding from the start of the series
    // passed in — the harness recipe, test-canvas-agent.js:188-194).
    // STAGE (shared per trade — the Canvas else-if ordering): stage
    // starts at 0; specs are evaluated in array order each day, and ANY
    // spec firing sets stage = 1. A spec whose when declares stageLt /
    // stageEq only fires while the shared stage satisfies it — so an LDA
    // spec (stageLt: 1) listed before a Boost spec (stageEq: 0) makes the
    // two mutually exclusive per trade, exactly as in the Canvas (LDB
    // first, LDA second, Boost third, each returning on fire). A spec
    // with no stage condition is gated only by its own once/fired, not by
    // the stage. Stage does NOT impose one-adjustment-per-day on
    // unguarded specs — the keepers each carry a single spec, so that
    // distinction is untestable here.
    // The stop/profit thresholds above stay FIXED on the original
    // premiumRef — they are computed once from the initial terms and
    // never recomputed after legs are added (the harness found dynamic
    // credit costs ₹1.57L on the same rule set).
    // A malformed spec throws here, at setup, rather than being ignored.
    const nearStrike = (x) => Math.round(x / 50) * 50
    const k1Leg = terms.find((l) => l.action === 'BUY' && l.type === 'CE')
    const k2Leg = terms.find((l) => l.action === 'SELL' && l.type === 'CE')
    const k1Strike = k1Leg && k1Leg.strike
    const k2Strike = k2Leg && k2Leg.strike
    const parseStrikeRef = (ref) => {
      if (typeof ref === 'number' && Number.isFinite(ref) && ref > 0)
        return { kind: 'static', value: ref }
      if (typeof ref === 'string') {
        const s = ref.trim()
        const em = /^(K[12]|spot)([+-])(\d+(?:\.\d+)?)EM$/.exec(s)
        if (em)
          return { kind: 'em', base: em[1], sign: em[2] === '-' ? -1 : 1, coef: Number(em[3]) }
        const m = /^K([12])([+-]\d+(?:\.\d+)?)?$/.exec(s)
        if (m) {
          const base = m[1] === '1' ? k1Strike : k2Strike
          if (!Number.isFinite(base))
            throw new Error(
              `conditionalLegs strike ref '${ref}' needs a ${m[1] === '1' ? 'BUY' : 'SELL'} CE leg in the initial terms.`
            )
          return { kind: 'static', value: base + (m[2] ? Number(m[2]) : 0) }
        }
        const num = Number(s)
        if (Number.isFinite(num) && num > 0) return { kind: 'static', value: num }
      }
      throw new Error(
        `conditionalLegs: unresolvable strike ref ${JSON.stringify(ref)} — use 'K1', 'K2', 'K1-500', 'K1-0.5EM', 'spot-1.0EM' or a plain strike number.`
      )
    }
    const resolveStrikeRef = (ref) => {
      const parsed = parseStrikeRef(ref)
      if (parsed.kind !== 'static')
        throw new Error(
          `conditionalLegs: strike ref ${JSON.stringify(ref)} is EM-relative and can only resolve at the trigger day — it cannot be used for a when bound.`
        )
      return parsed.value
    }
    const resolveEmRef = (parsed, spot, em) => {
      const base = parsed.base === 'spot' ? spot : parsed.base === 'K1' ? k1Strike : k2Strike
      if (!Number.isFinite(base))
        throw new Error(
          `conditionalLegs: EM strike ref '${parsed.base}' needs a ${parsed.base === 'K1' ? 'BUY' : 'SELL'} CE leg in the initial terms.`
        )
      return nearStrike(base + parsed.sign * parsed.coef * em)
    }
    // IVR per observation (harness test-canvas-agent.js:188-194): min-max
    // ((cur-low)/(high-low) x 100) over the trailing 252 trading days,
    // expanding from the start of the series passed in; 50.0 when the
    // window is flat. IVs carry forward from the last valid observation
    // (the harness ivSeries); every observation in the current CSV
    // carries an IV, so no carry-forward fires today. scenarioConfig
    // passes the FULL observation list, so the window is the same
    // 252-day window the harness uses. A shorter series passed in
    // shrinks the window the same expanding way — scenario() has no
    // other history to draw on.
    const needsIvr = (conditionalLegs || []).some(
      (spec) => spec && typeof spec === 'object' && spec.minIvr != null
    )
    let ivrByIso = null
    if (needsIvr) {
      if (!series || !Array.isArray(series) || !series.length)
        throw new Error(
          'conditionalLegs with minIvr needs a historical series — IVR cannot be computed without IV history.'
        )
      ivrByIso = new Map()
      const ivSeries = []
      let lastIv = null
      for (const o of series) {
        if (o && o.ivReliable !== false && Number.isFinite(o.iv) && o.iv > 0) lastIv = o.iv // adjust59: collapsed IV must not distort IV Rank
        ivSeries.push(lastIv)
      }
      for (let i = 0; i < series.length; i++) {
        const wlo = Math.max(0, i - 251)
        const win = ivSeries.slice(wlo, i + 1).filter((v) => v != null)
        if (!win.length) {
          ivrByIso.set(series[i].iso, null)
          continue
        }
        const loIv = Math.min(...win),
          hiIv = Math.max(...win),
          cur = ivSeries[i]
        ivrByIso.set(series[i].iso, hiIv > loIv ? ((cur - loIv) / (hiIv - loIv)) * 100 : 50.0)
      }
    }
    const conditionalSpecs = (conditionalLegs || []).map((spec, si) => {
      if (!spec || typeof spec !== 'object')
        throw new Error(`conditionalLegs[${si}] must be an object.`)
      const when = spec.when || {}
      if (when.type !== 'spotBetween' && when.type !== 'spotBelow')
        throw new Error(
          `conditionalLegs[${si}]: unknown when.type ${JSON.stringify(when.type)} — only 'spotBetween' and 'spotBelow' are supported.`
        )
      const low = when.type === 'spotBetween' ? resolveStrikeRef(when.low) : null
      const high = when.type === 'spotBetween' ? resolveStrikeRef(when.high) : null
      const ref = when.type === 'spotBelow' ? resolveStrikeRef(when.ref) : null
      const minDte = when.minDte == null ? 0 : Number(when.minDte)
      if (!Number.isFinite(minDte) || minDte < 0)
        throw new Error(`conditionalLegs[${si}]: minDte must be a nonnegative number.`)
      const stageLt = when.stageLt == null ? null : Number(when.stageLt)
      const stageEq = when.stageEq == null ? null : Number(when.stageEq)
      if (
        (stageLt != null && !Number.isFinite(stageLt)) ||
        (stageEq != null && !Number.isFinite(stageEq))
      )
        throw new Error(`conditionalLegs[${si}]: stageLt/stageEq must be numbers.`)
      const minIvr = spec.minIvr == null ? null : Number(spec.minIvr)
      if (minIvr != null && !Number.isFinite(minIvr))
        throw new Error(`conditionalLegs[${si}]: minIvr must be a number.`)
      if (!Array.isArray(spec.legs) || !spec.legs.length)
        throw new Error(`conditionalLegs[${si}] needs a non-empty legs array.`)
      const specLegs = spec.legs.map((leg, li) => {
        if (!leg || !['BUY', 'SELL'].includes(leg.action) || !['CE', 'PE'].includes(leg.type))
          throw new Error(
            `conditionalLegs[${si}].legs[${li}]: every leg needs a valid side (BUY/SELL) and option type (CE/PE).`
          )
        const qty = Number(leg.qty)
        if (!Number.isInteger(qty) || qty <= 0)
          throw new Error(
            `conditionalLegs[${si}].legs[${li}]: qty must be a positive whole number.`
          )
        return { action: leg.action, type: leg.type, strikeRef: parseStrikeRef(leg.strike), qty }
      })
      return {
        once: spec.once !== false,
        type: when.type,
        minDte,
        low,
        high,
        ref,
        stageLt,
        stageEq,
        minIvr,
        legs: specLegs,
        fired: false,
      }
    })
    // adjust61: manual adjustment trades executed INSIDE the simulation,
    // like the Option School video (weekly hedge roll, shift the bought
    // call up after a fall, book profit). Each adjustment is a booked
    // trade at that day's close marks: closing legs realise P&L into
    // bankedGross and leave the position, opening legs enter at that
    // day's mark with their own expiry (a weekly hedge expires before
    // the monthly legs and cash-settles). This replaces the old ±50
    // scenario reprice, which reset to Day 0 and never booked anything.
    // A malformed adjustment throws at setup, never silently ignored.
    const adjLeg = (leg, where) => {
      if (!leg || !['BUY', 'SELL'].includes(leg.action) || !['CE', 'PE'].includes(leg.type))
        throw new Error(
          `adjustments ${where}: every leg needs a valid side (BUY/SELL) and option type (CE/PE).`
        )
      const strike = Number(leg.strike),
        qty = Number(leg.qty == null ? 1 : leg.qty)
      if (!Number.isFinite(strike) || strike <= 0)
        throw new Error(`adjustments ${where}: strike must be positive.`)
      if (!Number.isInteger(qty) || qty <= 0)
        throw new Error(`adjustments ${where}: qty must be a positive whole number.`)
      const expiry = leg.expiry ? isoDay(leg.expiry) : null
      if (leg.expiry && !expiry)
        throw new Error(`adjustments ${where}: expiry must be a valid date.`)
      return { action: leg.action, type: leg.type, strike, qty, expiry }
    }
    const adjustmentSpecs = (adjustments || []).map((spec, si) => {
      if (!spec || typeof spec !== 'object')
        throw new Error(`adjustments[${si}] must be an object.`)
      const iso = isoDay(spec.iso)
      if (!iso) throw new Error(`adjustments[${si}]: iso must be a valid date.`)
      if (iso < dates[0] || iso > end)
        throw new Error(
          `adjustments[${si}]: ${iso} is outside the simulation window ${dates[0]}..${end}.`
        )
      const close = (spec.close || []).map((l, li) => adjLeg(l, `[${si}].close[${li}]`))
      const open = (spec.open || []).map((l, li) => adjLeg(l, `[${si}].open[${li}]`))
      if (!spec.closeAll && !close.length && !open.length)
        throw new Error(`adjustments[${si}] needs close legs, open legs, or closeAll.`)
      return {
        iso,
        label: String(spec.label || 'Adjustment'),
        close,
        open,
        closeAll: !!spec.closeAll,
        done: false,
      }
    })
    let bankedGross = 0 // realised gross P&L from closed/settled legs
    const adjustmentLedger = []
    // adjust92: weekly-hedge cash settlement, callable on the SL/PT/
    // close-all break path too (previously settlement sat after the
    // break, so an SL on hedge-expiry day left terms/ledger unbanked).
    const settleExpired92 = (iso, spotNow) => {
      const settled = []
      for (let ti = terms.length - 1; ti >= 0; ti--) {
        const t = terms[ti]
        const tExpiry = t.expiry || end
        if (tExpiry <= iso && tExpiry < end) {
          // adjust93 (M8): settle at the expiry-day spot — the last row
          // on/before expiry (holiday expiry = previous close) — not at
          // a later row's spot when expiry fell on a weekend/holiday
          // gap with no row of its own.
          const expiryRow93 = [...rows].reverse().find((r) => r.iso <= tExpiry)
          const settleSpot93 = tExpiry === iso ? spotNow : expiryRow93 ? expiryRow93.spot : spotNow
          const intrinsic =
            t.type === 'CE'
              ? Math.max(0, settleSpot93 - t.strike)
              : Math.max(0, t.strike - settleSpot93)
          const sign = t.action === 'BUY' ? 1 : -1
          const realised = (intrinsic - t.entryPrice) * sign * t.qty * lotSize
          bankedGross += realised
          const entry92 = {
            iso,
            scheduledIso: tExpiry,
            label: `Weekly hedge settled at expiry ${tExpiry}`,
            spot: settleSpot93,
            closed: [
              {
                action: t.action === 'BUY' ? 'SELL' : 'BUY',
                type: t.type,
                strike: t.strike,
                qty: t.qty,
                expiry: tExpiry,
                price: intrinsic,
                priceSource: 'settlement',
                entryPrice: t.entryPrice,
                realisedGross: realised,
              },
            ],
            opened: [],
            realisedGross: realised,
            costs: 0,
            netCash: sign * intrinsic * t.qty * lotSize,
            bankedGross,
            settled: true,
          }
          adjustmentLedger.push(entry92)
          settled.push(entry92)
          terms.splice(ti, 1)
        }
      }
      return settled
    }
    // adjust93 (M8): patch a row after settlement so banked/ledger and
    // cum P&L agree on THIS row. Delta corrects a weekend/holiday-gap
    // expiry whose row mark used a later spot than settlement spot.
    const patchSettlementRow93 = (row, settled) => {
      if (!settled.length) return 0
      let delta93 = 0
      for (const entry of settled) {
        const cl = entry.closed[0]
        const mark93 = (row.legsData || []).find(
          (l) => l.type === cl.type && l.strike === cl.strike && (l.expiry || end) === cl.expiry
        )
        if (mark93) delta93 += entry.realisedGross - mark93.pnl
      }
      row.bankedGrossPnl = bankedGross
      row.adjustmentsToday = (row.adjustmentsToday || []).concat(settled)
      row.settledToday92 = settled
      if (delta93) {
        row.cumGrossPnl += delta93
        row.cumNetPnl += delta93
        row.dailyGrossPnl += delta93
        row.dailyNetPnl += delta93
      }
      return delta93
    }
    let stage = 0 // shared adjustment stage for this trade (see comment above)
    let spot = startSpot,
      prevSpot = startSpot,
      prevNet = 0,
      prevGross = 0,
      peak = 0,
      maxDrawdown = 0
    const rows = []
    for (let i = 0; i < dates.length; i++) {
      const iso = dates[i]
      let dayVol = vol,
        dayCeIv = vol,
        dayPeIv = vol
      let dayObs = null
      let isHistorical = false
      let spotSource = 'simulated'
      // adjust59: with a historical series, only an exact observed
      // trading day may fire SL/PT/conditional adjustments. A holiday
      // carried-forward mark (previous spot, one less DTE) or a stale /
      // simulated fallback mark is display-only — exiting on it books a
      // trade on a day the market never opened. Without a series the
      // run is an explicit simulation, so its marks may trigger.
      let triggerEligible59 = !(series && Array.isArray(series) && series.length)
      const randSample = typeof sample === 'function' ? sample : () => 0
      if (series && Array.isArray(series) && series.length) {
        const histObs = spotAtDate(series, iso) || spotOnOrBefore(series, iso)
        if (histObs) {
          dayObs = histObs
          spot = histObs.spot
          if (histObs.markIv > 0) dayVol = histObs.markIv
          if (splitIv) {
            if (Number.isFinite(histObs.markCeIv)) dayCeIv = histObs.markCeIv
            if (Number.isFinite(histObs.markPeIv)) dayPeIv = histObs.markPeIv
          }
          triggerEligible59 = histObs.iso === iso
          isHistorical = true
          // Be explicit about provenance. spotAtDate returns the stored
          // observation on an exact match (its .source is 'observed' from
          // the CSV, 'carried' when the row's IVs were carried from the
          // previous close (e.g. 4 Dec 2026), or absent for a directly
          // supplied series, which counts as an observation). A date
          // inside the series with no row is a market holiday: the mark
          // carries the previous close forward ('carried-forward'), never
          // a straight-line interpolation.
          spotSource =
            histObs.iso === iso
              ? ['interpolated', 'carried', 'unknown'].includes(histObs.source)
                ? histObs.source
                : 'observed'
              : 'carried-forward' // adjust93 unknown provenance stays unknown (M6); dead backfilled branch removed
        } else if (i) {
          const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365
          spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * randSample())
        }
      } else if (i) {
        const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365
        spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * randSample())
      }
      const dte = (Date.parse(end) - Date.parse(iso)) / DAY
      const years = dte / 365
      // adjust61: execute today's adjustment trades at today's close
      // marks BEFORE marking the row, so the stepped day already shows
      // the new legs (entered at today's mark, P&L 0) and the banked
      // realised P&L. Only on an exact observed trading day when a
      // series is loaded (adjust59 rule) — an adjustment dated on a
      // holiday is carried to the next observed day and labelled.
      const todaysAdjustments = []
      if (adjustmentSpecs.length && triggerEligible59) {
        const markOf = (type, strike, expiryIso) => {
          const legDte = Math.max(0, Math.round((Date.parse(expiryIso) - Date.parse(iso)) / DAY))
          const q = marketPriceAt(quotes, iso, expiryIso, type, strike, spot)
          const mv = splitIv ? (type === 'CE' ? dayCeIv : dayPeIv) : dayVol
          const px123 = q ?? price(type, spot, strike, legDte / 365, mv, rate)
          if (px123 === null || !Number.isFinite(px123))
            throw new Error('scenario: adjustment leg could not be priced (unpriced).')
          return { price: px123, source: q != null ? 'historical' : 'model' }
        }
        for (const spec of adjustmentSpecs) {
          if (spec.done || spec.iso > iso) continue
          spec.done = true
          const entry = {
            iso,
            scheduledIso: spec.iso,
            label: spec.label,
            spot,
            closed: [],
            opened: [],
            realisedGross: 0,
            costs: 0,
            netCash: 0,
          }
          const closeList = spec.closeAll
            ? terms.map((t) => ({
                action: t.action,
                type: t.type,
                strike: t.strike,
                qty: t.qty,
                expiry: t.expiry || end,
              }))
            : spec.close
          for (const cl of closeList) {
            const idx = terms.findIndex(
              (t) =>
                t.action === cl.action &&
                t.type === cl.type &&
                t.strike === cl.strike &&
                (cl.expiry == null || (t.expiry || end) === cl.expiry)
            )
            if (idx < 0)
              throw new Error(
                `adjustment "${spec.label}" on ${iso}: no open ${cl.action} ${cl.qty}x ${cl.type} ${cl.strike} leg to close.`
              )
            const term = terms[idx]
            // adjust92: partial close is exact — closing more than the
            // open qty is an error, never a silent clamp to term.qty.
            if (cl.qty > term.qty)
              throw new Error(
                `adjustment "${spec.label}" on ${iso}: partial-close qty ${cl.qty} exceeds open ${term.action} ${term.qty}x ${term.type} ${term.strike} leg — reduce the close qty (no silent clamp).`
              )
            const closeQty = cl.qty
            const m = markOf(term.type, term.strike, term.expiry || end)
            const sign = term.action === 'BUY' ? 1 : -1
            const realised = (m.price - term.entryPrice) * sign * closeQty * lotSize
            bankedGross += realised
            entry.realisedGross += realised
            // Cash: closing a BUY sells it (+), closing a SELL buys it back (-).
            entry.netCash += sign * m.price * closeQty * lotSize
            const closingLeg = {
              action: term.action === 'BUY' ? 'SELL' : 'BUY',
              type: term.type,
              strike: term.strike,
              qty: closeQty,
              entryPrice: m.price,
            }
            const c = costToOpen([closingLeg], iso)
            entryCost += c
            entry.costs += c
            entry.closed.push({
              action: closingLeg.action,
              type: term.type,
              strike: term.strike,
              qty: closeQty,
              expiry: term.expiry || end,
              price: m.price,
              priceSource: m.source,
              entryPrice: term.entryPrice,
              realisedGross: realised,
            })
            if (closeQty >= term.qty) terms.splice(idx, 1)
            else term.qty -= closeQty
          }
          for (const ol of spec.open) {
            const expiryIso = ol.expiry || end
            if (expiryIso < iso)
              throw new Error(
                `adjustment "${spec.label}" on ${iso}: opening leg expiry ${expiryIso} is before the adjustment date.`
              )
            const m = markOf(ol.type, ol.strike, expiryIso)
            const sign = ol.action === 'BUY' ? 1 : -1
            entry.netCash -= sign * m.price * ol.qty * lotSize
            const newTerm = {
              action: ol.action,
              type: ol.type,
              strike: ol.strike,
              qty: ol.qty,
              expiry: expiryIso,
              entryPrice: m.price,
              entryPriceSource: m.source,
              addedOn: iso,
              adjustment: spec.label,
            }
            const c = costToOpen([newTerm], iso)
            entryCost += c
            entry.costs += c
            terms.push(newTerm)
            entry.opened.push({
              action: ol.action,
              type: ol.type,
              strike: ol.strike,
              qty: ol.qty,
              expiry: expiryIso,
              price: m.price,
              priceSource: m.source,
            })
          }
          entry.bankedGross = bankedGross
          entry.openLegsAfter = terms.map((t) => ({
            action: t.action,
            type: t.type,
            strike: t.strike,
            qty: t.qty,
            expiry: t.expiry || end,
            entryPrice: t.entryPrice,
          }))
          adjustmentLedger.push(entry)
          todaysAdjustments.push(entry)
        }
      }
      const legsData = terms.map((leg) => {
        // Adjust19: each leg marks at its OWN expiry tenor (calendar long
        // legs still carry time value when the front expires / at the
        // 21-DTE exit); quote key and Greeks use the same per-leg expiry.
        const legExpiry = leg.expiry || end
        const legDte = Math.round((Date.parse(legExpiry) - Date.parse(iso)) / DAY)
        const legYears = Math.max(0, legDte / 365)
        const quote = marketPriceAt(quotes, iso, legExpiry, leg.type, leg.strike, spot)
        // splitIv: CE legs mark at the day's CE IV, PE legs at the day's
        // PE IV; otherwise every leg marks at the ATM (mean) IV.
        const legVol = splitIv ? (leg.type === 'CE' ? dayCeIv : dayPeIv) : dayVol
        const currentPrice = quote ?? price(leg.type, spot, leg.strike, legYears, legVol, rate)
        if (currentPrice === null || !Number.isFinite(currentPrice))
          throw new Error('scenario: a leg could not be priced (unpriced) — check spot/IV inputs.') // adjust123: null must not coerce to 0 profit
        const g = math.optionGreeks(leg.type, spot, leg.strike, legYears, legVol, rate)
        const sign = leg.action === 'BUY' ? 1 : -1
        const units = sign * leg.qty * lotSize
        return {
          ...leg,
          dte: legDte,
          currentPrice,
          priceSource: quote != null ? 'historical' : 'model',
          pnl: (currentPrice - leg.entryPrice) * units,
          delta: g.delta * sign * leg.qty,
          gamma: g.gamma * units,
          theta: g.theta * units,
          vega: g.vega * units,
        }
      })
      let cumGrossPnl = bankedGross + legsData.reduce((n, leg) => n + leg.pnl, 0) // adjust61: banked realised + open marks
      // Cost of closing everything at this day's marks. Legs expiring worthless need no closing order.
      let exitCost = 0
      if (fullCosts) {
        const closing = legsData
          .filter(
            (l) =>
              !(
                (l.dte != null ? l.dte : dte) <= 0 &&
                (l.currentPrice === 0 || (l.expiry && l.expiry < end))
              )
          ) // adjust93 expired hedge (dte<0 after weekend expiry) cash-settles, no closing order
          .map((l) => ({
            action: l.action === 'BUY' ? 'SELL' : 'BUY',
            type: l.type,
            strike: l.strike,
            qty: l.qty,
            entryPrice: l.currentPrice,
          }))
        exitCost = closing.length
          ? math.computeStrategyCosts(
              closing,
              lotSize,
              closing.map((l) => l.entryPrice),
              { brokerage, asOf: iso }
            ).totals.total + slipCost(closing)
          : 0
      }
      let cumNetPnl = cumGrossPnl - entryCost - exitCost
      // Quote provenance for this day's option marks: 'real' when every leg
      // priced off a captured chain snapshot (or an imported option-close
      // column), 'model' when every leg is a Black-Scholes price, 'mixed'
      // when only some legs have a real LTP (e.g. a strike outside the
      // snapshot's range, or a date with no snapshot yet). The UI shows
      // this next to the spot source in the Trade Execution Log.
      const realMarks = legsData.filter((leg) => leg.priceSource === 'historical').length
      const quoteSource =
        realMarks === 0 ? 'model' : realMarks === legsData.length ? 'real' : 'mixed'
      const row = {
        day: i + 1,
        iso,
        date: iso,
        spot,
        startSpot,
        dayChg: spot - prevSpot,
        dte,
        years,
        vol: dayVol,
        rate,
        lotSize,
        isHistorical,
        spotSource,
        quoteSource,
        exitCost,
        obsIso: dayObs ? dayObs.iso : '',
        ivReliable: dayObs ? !!dayObs.ivReliable : null,
        ivIssue: dayObs ? dayObs.ivIssue || '' : '',
        markIvSource: dayObs ? dayObs.markIvSource || '' : 'simulated',
        markIvIso: dayObs ? dayObs.markIvIso || '' : '',
        triggerEligible: triggerEligible59,
        legsData,
        bankedGrossPnl: bankedGross,
        adjustmentsToday: todaysAdjustments,
        portVal: legsData.reduce(
          (n, leg) => n + leg.currentPrice * leg.qty * lotSize * (leg.action === 'BUY' ? 1 : -1),
          0
        ),
        dayFriction: i ? 0 : entryCost,
        cumGrossPnl,
        cumNetPnl,
        dailyGrossPnl: cumGrossPnl - prevGross,
        dailyNetPnl: cumNetPnl - prevNet,
        netDelta: legsData.reduce((n, leg) => n + leg.delta * lotSize, 0),
        netGamma: legsData.reduce((n, leg) => n + leg.gamma, 0),
        netTheta: legsData.reduce((n, leg) => n + leg.theta, 0),
        netVega: legsData.reduce((n, leg) => n + leg.vega, 0),
      }
      peak = Math.max(peak, cumNetPnl)
      maxDrawdown = Math.max(maxDrawdown, peak - cumNetPnl)
      let closeReason = null
      if (todaysAdjustments.length && terms.length === 0) closeReason = 'ADJ_CLOSE'
      else if (triggerEligible59 && stopThreshold > 0 && cumGrossPnl <= -stopThreshold)
        closeReason = 'SL'
      else if (triggerEligible59 && profitThreshold > 0 && cumGrossPnl >= profitThreshold)
        closeReason = 'PT'
      if (closeReason) {
        // adjust92 SL/PT/close-all settlement bookkeeping: bank any
        // front leg expiring today before breaking (row cum P&L already
        // includes its intrinsic mark, so totals stay continuous).
        patchSettlementRow93(row, settleExpired92(iso, spot))
        row.closedEarly = true
        row.closeReason = closeReason
        row.closeDay = i
        rows.push(row)
        break
      }
      // Conditional legs: evaluated AFTER the SL/PT close check for the
      // day (hard stop first, then leg addition — the harness order),
      // from the FIRST observation day (i = 0, the Monday convention).
      // dates[0] is the first WEEKDAY on/after start, so when start is
      // a Saturday (every 45-DTE entry here) dates[0] is the Monday
      // after entry: entry is priced at Friday's close, and Monday is
      // the first live mark — a real trading day whose spot, IV and
      // cumGrossPnl are already in the row above. Skipping it (the old
      // i > 0 convention) made the first evaluation the Tuesday and
      // diverged from the Canvas harness, whose firstEvalIdx is the
      // first weekday strictly after the entry date. Stops, profit
      // targets and conditional legs therefore all evaluate from i = 0.
      // On firing, each added leg is entered at THAT day's mark (quote if
      // one exists for that iso/expiry/type/strike, else the same BS model
      // price the row uses, at the leg's own side IV under splitIv), its
      // entry cost is charged immediately, and it joins the open legs
      // from the NEXT day onward — its P&L on the trigger day itself is
      // zero (entered at that day's close). The trigger day's net P&L is
      // then recomputed below so the friction lands on the trigger day,
      // not retroactively on the next day's dailyNetPnl. Added legs then
      // participate in every later day's legsData, gross/net P&L and exit
      // costs, and are marked addedOn in the returned terms. Firing sets
      // the shared stage to 1 (see the stage comment at the spec setup).
      if (conditionalSpecs.length && triggerEligible59) {
        const entryCostBefore = entryCost
        for (const spec of conditionalSpecs) {
          if (spec.once && spec.fired) continue
          if (spec.stageLt != null && !(stage < spec.stageLt)) continue
          if (spec.stageEq != null && !(stage === spec.stageEq)) continue
          const inRange =
            spec.type === 'spotBelow' ? spot < spec.ref : spot > spec.low && spot < spec.high
          if (!(inRange && dte > spec.minDte)) continue
          if (spec.minIvr != null) {
            const ivr = dayObs ? ivrByIso.get(dayObs.iso) : null
            if (!(ivr != null && ivr > spec.minIvr)) continue
          }
          const em = spot * (splitIv ? dayCeIv : dayVol) * Math.sqrt(Math.max(dte, 1) / 365)
          const added = spec.legs.map((leg) => {
            const strike =
              leg.strikeRef.kind === 'static'
                ? leg.strikeRef.value
                : resolveEmRef(leg.strikeRef, spot, em)
            const quote = marketPriceAt(quotes, iso, end, leg.type, strike, spot)
            const markVol = splitIv ? (leg.type === 'CE' ? dayCeIv : dayPeIv) : dayVol
            const mark = quote ?? price(leg.type, spot, strike, years, markVol, rate)
            if (mark === null || !Number.isFinite(mark))
              throw new Error('scenario: conditional leg could not be priced (unpriced).')
            return {
              action: leg.action,
              type: leg.type,
              strike,
              qty: leg.qty,
              expiry: end,
              entryPrice: mark,
              entryPriceSource: quote != null ? 'historical' : 'model',
              addedOn: iso,
            }
          })
          entryCost += costToOpen(added, iso)
          terms.push(...added)
          spec.fired = true
          stage = 1
          row.conditionalFired = (row.conditionalFired || []).concat([
            {
              iso,
              legs: added.map((l) => ({
                action: l.action,
                type: l.type,
                strike: l.strike,
                qty: l.qty,
                entryPrice: l.entryPrice,
              })),
            },
          ])
        }
        if (entryCost !== entryCostBefore) {
          cumNetPnl = cumGrossPnl - entryCost - exitCost
          row.cumNetPnl = cumNetPnl
          row.dailyNetPnl = cumNetPnl - prevNet
          row.dayFriction = (row.dayFriction || 0) + (entryCost - entryCostBefore)
          peak = Math.max(peak, cumNetPnl)
          maxDrawdown = Math.max(maxDrawdown, peak - cumNetPnl)
        }
      }
      // adjust61/92: legs expiring today cash-settle (see settleExpired92).
      // adjust93 (M8): patch the row like the SL/PT path does — banked
      // P&L and the settlement ledger entry belong on THIS row, not
      // silently only in the next row's banked figure.
      const delta93 = patchSettlementRow93(row, settleExpired92(iso, spot))
      cumGrossPnl += delta93
      cumNetPnl += delta93
      rows.push(row)
      prevNet = cumNetPnl
      prevGross = cumGrossPnl
      prevSpot = spot
    }
    // adjust92: an adjustment dated on a holiday/weekend executes on the
    // next observed day (scheduledIso labelled in the ledger); if no
    // observed day remains in the window (or the run closed first) it is
    // an explicit error, never silently dropped.
    const undone92 = adjustmentSpecs.filter((spec) => !spec.done)
    if (undone92.length)
      throw new Error(
        `adjustment "${undone92[0].label}" scheduled ${undone92[0].iso} never executed — no observed trading day on/after that date inside the simulation window (holiday/weekend at window end, or the run closed first). Move it to an observed day.`
      )
    const historicalMarks = rows.reduce(
      (total, row) => total + row.legsData.filter((leg) => leg.priceSource === 'historical').length,
      0
    )
    return {
      rows,
      entryCost,
      maxDrawdown,
      dates: dates.slice(0, rows.length),
      terms,
      historicalMarks,
      adjustmentLedger,
      bankedGrossPnl: bankedGross,
    }
  }

  function monteCarlo(config, count = 20) {
    if (!Number.isInteger(count) || count < 1)
      throw new Error('monteCarlo: path count must be a positive whole number.')
    // Seeded PRNG (mulberry32) by default so runs are reproducible; a custom
    // config.sample still wins (tests inject deterministic samplers).
    let seedState = (Number.isFinite(config.seed) ? Math.floor(config.seed) : 123456789) >>> 0
    const rng = () => {
      seedState = (seedState + 0x6d2b79f5) >>> 0
      let t = seedState
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const gaussian = () => {
      let u = 0,
        v = 0
      while (!u) u = rng()
      while (!v) v = rng()
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
    }
    // A loaded historical series would pin every path to the same observed prices, so strip it here.
    const cfg = {
      ...config,
      series: undefined,
      quotes: undefined,
      sample: typeof config.sample === 'function' ? config.sample : gaussian,
    }
    const results = Array.from({ length: count }, () => scenario(cfg).rows.at(-1).cumNetPnl)
    return {
      count,
      wins: results.filter((pnl) => pnl > 0).length,
      mean: results.reduce((total, pnl) => total + pnl, 0) / count,
      worst: Math.min(...results),
      best: Math.max(...results),
    }
  }

  function monteCarloSummary(config, count = 20) {
    const result = monteCarlo(config, count)
    const money = new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    })
    return `${result.count} synthetic paths · ${result.wins} profitable · Mean ${money.format(result.mean)} · Range ${money.format(result.worst)} to ${money.format(result.best)}`
  }

  /**
   * Run a fixed strategy (short_straddle | iron_condor | bull_call_spread | short_put)
   * over every weekly expiry in the parsed CSV.
   * Returns [{date, netPnl, grossPnl, entryCost, quoteSource}] sorted by date.
   * Matching observed entry closes are used; missing contracts are model-priced.
   */
  function historicalTrades(
    hist,
    { strategy = 'short_straddle', lotSize = 65, brokerage = 20, slippage = 0.5, step = 50 } = {}
  ) {
    if (!['short_straddle', 'iron_condor', 'bull_call_spread', 'short_put'].includes(strategy))
      throw new Error('historicalTrades: unknown strategy: ' + strategy)
    const { expiries } = hist
    const observations = annotateMarkIv(hist.observations || [])
    if (!expiries || !expiries.length) return []
    const r = 0.065,
      results = []
    for (const exp of expiries) {
      const eDate = new Date(exp + 'T00:00:00Z')
      // entry: 7 calendar days before expiry (the previous Tuesday)
      const entryDateMs = eDate.getTime() - 7 * 86400000
      const entryIso = new Date(entryDateMs).toISOString().slice(0, 10)
      // Entry: latest observation on/before the entry date, at most 4 days
      // back (the old unbounded reduce could fall back weeks). Settlement:
      // a holiday expiry settles at the previous close (NSE's rule), so the
      // settle lookup also allows up to 4 days back instead of demanding an
      // exact observation on the expiry day.
      const entryObs = spotOnOrBefore(observations, entryIso, 4)
      const settleObs = spotOnOrBefore(observations, exp, 4)
      if (!entryObs || !settleObs || exitIncomplete93(observations, exp)) continue // adjust93 M2
      const sp = entryObs.spot,
        ss = settleObs.spot,
        iv = entryObs.markIv || entryObs.iv || 0.15,
        T = Math.max(1, (Date.parse(isoDay(exp)) - Date.parse(entryObs.iso)) / DAY) / 365
      const atm = Math.round(sp / step) * step
      // Use the shared Black-Scholes price (math.optionModelPrice via the
      // outer price() helper). The old local price() used N(x) =
      // 0.5*(1+erf(x)) instead of 0.5*(1+erf(x/sqrt(2))), which overstated
      // ATM 7-DTE option prices by ~40% (e.g. CE 257 vs the correct 183)
      // and inflated every historicalTrades total by the same factor.
      let historicalEntryQuotes = 0
      const priceAt = (type, K) => {
        const quote = optionQuoteAt(hist.optionQuotes, entryObs.iso, exp, type, K, sp)
        if (quote !== null) {
          historicalEntryQuotes += 1
          return quote
        }
        return price(type, sp, K, T, iv, r)
      }
      const effLotSize = math.lotSizeForExpiryDate(exp, lotSize)
      let legsDef, credit, payoff
      if (strategy === 'short_straddle') {
        const ceP = priceAt('CE', atm),
          peP = priceAt('PE', atm)
        credit = (ceP + peP) * effLotSize
        payoff = (Math.max(0, ss - atm) + Math.max(0, atm - ss)) * effLotSize
        legsDef = [
          { action: 'SELL', type: 'CE', strike: atm, qty: 1, entryPrice: ceP },
          { action: 'SELL', type: 'PE', strike: atm, qty: 1, entryPrice: peP },
        ]
      } else if (strategy === 'iron_condor') {
        const sc = atm + 400,
          bc = atm + 800,
          sp_ = atm - 400,
          bp = atm - 800
        const scP = priceAt('CE', sc),
          bcP = priceAt('CE', bc),
          spP = priceAt('PE', sp_),
          bpP = priceAt('PE', bp)
        credit = (scP - bcP + spP - bpP) * effLotSize
        payoff =
          (Math.max(0, ss - sc) -
            Math.max(0, ss - bc) +
            (Math.max(0, sp_ - ss) - Math.max(0, bp - ss))) *
          effLotSize
        legsDef = [
          { action: 'SELL', type: 'CE', strike: sc, qty: 1, entryPrice: scP },
          { action: 'BUY', type: 'CE', strike: bc, qty: 1, entryPrice: bcP },
          { action: 'SELL', type: 'PE', strike: sp_, qty: 1, entryPrice: spP },
          { action: 'BUY', type: 'PE', strike: bp, qty: 1, entryPrice: bpP },
        ]
      } else if (strategy === 'bull_call_spread') {
        const bc2 = atm,
          sc2 = atm + 200
        const bcP = priceAt('CE', bc2),
          scP = priceAt('CE', sc2)
        credit = -(bcP - scP) * effLotSize // debit, neg credit
        payoff = (Math.max(0, ss - bc2) - Math.max(0, ss - sc2)) * effLotSize
        legsDef = [
          { action: 'BUY', type: 'CE', strike: bc2, qty: 1, entryPrice: bcP },
          { action: 'SELL', type: 'CE', strike: sc2, qty: 1, entryPrice: scP },
        ]
      } else {
        // short_put
        const peP = priceAt('PE', atm)
        credit = peP * effLotSize
        payoff = Math.max(0, atm - ss) * effLotSize
        legsDef = [{ action: 'SELL', type: 'PE', strike: atm, qty: 1, entryPrice: peP }]
      }
      if (legsDef.some((l) => l.entryPrice === null || !Number.isFinite(l.entryPrice))) continue // adjust96 unpriced leg: skip this expiry, never cost it as 0 / throw
      const legs = legsDef.length
      // Full statutory costs via the shared engine: entry legs as traded, plus
      // flipped closing legs at settlement premiums (worthless expiry legs
      // need no closing order). Slippage is per qty per side actually traded.
      const settleOf = (l) =>
        l.type === 'CE' ? Math.max(0, ss - l.strike) : Math.max(0, l.strike - ss)
      const closingLegs = legsDef
        .filter((l) => settleOf(l) > 0)
        .map((l) => ({
          action: l.action === 'BUY' ? 'SELL' : 'BUY',
          type: l.type,
          strike: l.strike,
          qty: l.qty,
          entryPrice: settleOf(l),
        }))
      const slipFor = (list) => list.reduce((n, l) => n + l.qty, 0) * slippage * effLotSize
      const costs =
        math.computeStrategyCosts(
          legsDef,
          effLotSize,
          legsDef.map((l) => l.entryPrice),
          { brokerage, asOf: entryObs.iso }
        ).totals.total +
        (closingLegs.length
          ? math.computeStrategyCosts(
              closingLegs,
              effLotSize,
              closingLegs.map((l) => l.entryPrice),
              { brokerage, asOf: settleObs.iso }
            ).totals.total
          : 0) +
        slipFor(legsDef) +
        slipFor(closingLegs)
      // Short (credit) strategies: net = credit - payoff. Long (debit)
      // strategies such as bull_call_spread: credit is a negative debit,
      // so net = payoff + credit. Using credit - payoff for a debit spread
      // made it lose on every trade (0/96 wins) regardless of the market.
      const grossPnl = strategy === 'bull_call_spread' ? payoff + credit : credit - payoff
      results.push({
        date: entryObs.iso,
        expiry: exp,
        grossPnl,
        entryCost: costs,
        netPnl: grossPnl - costs,
        quoteSource:
          historicalEntryQuotes === 0 ? 'model' : historicalEntryQuotes === legs ? 'real' : 'mixed',
      })
    }
    return results.sort((a, b) => a.date.localeCompare(b.date))
  }

  /**
   * Rolling weekly backtest for ANY template: enter 7 days before every
   * weekly expiry in the parsed CSV, hold to expiry, re-enter next week.
   * legs: [[action, type, offsetFromAtm, qty], ...] (offsets in points).
   * Returns per-trade {date, expiry, grossPnl, entryCost, netPnl} plus
   * summary {trades, wins, winRate, totalNet, avgNet, best, worst, maxDrawdown}.
   * Entry prices use matching observed closes when available, otherwise
   * Black-Scholes at entry IV; settlement is intrinsic at expiry spot.
   */
  function rollingTrades(
    hist,
    templateLegs,
    { lotSize = 65, brokerage = 20, slippage = 0.5, step = 50 } = {}
  ) {
    const { expiries } = hist
    const observations = annotateMarkIv(hist.observations || [])
    if (!expiries || !expiries.length || !Array.isArray(templateLegs) || !templateLegs.length)
      return {
        trades: [],
        wins: 0,
        winRate: 0,
        totalNet: 0,
        avgNet: 0,
        best: 0,
        worst: 0,
        maxDrawdown: 0,
      }
    const r = 0.065,
      trades = []
    for (const exp of expiries) {
      const eDate = new Date(exp + 'T00:00:00Z')
      const entryIso = new Date(eDate.getTime() - 7 * 86400000).toISOString().slice(0, 10)
      // Entry and settlement: same 4-day bound as historicalTrades — the
      // old unbounded entry reduce could fall back weeks, and the exact
      // settle match skipped the 6 holiday expiries (NSE settles those at
      // the previous close).
      const entryObs = spotOnOrBefore(observations, entryIso, 4)
      const settleObs = spotOnOrBefore(observations, exp, 4)
      if (!entryObs || !settleObs || exitIncomplete93(observations, exp)) continue // adjust93 M2
      const sp = entryObs.spot,
        ss = settleObs.spot,
        iv = entryObs.markIv || entryObs.iv || 0.15,
        T = Math.max(1, (Date.parse(isoDay(exp)) - Date.parse(entryObs.iso)) / DAY) / 365
      const effLotSize = math.lotSizeForExpiryDate(exp, lotSize)
      const atm = Math.round(sp / step) * step
      const legs = templateLegs.map((l) => {
        const [action, type, off, qty] = l
        return { action, type, strike: atm + Number(off || 0), qty: Number(qty) || 1 }
      })
      let credit = 0,
        payoff = 0
      let historicalEntryQuotes = 0
      const entryPremiums = [],
        settlePremiums = []
      legs.forEach((l) => {
        const quote = optionQuoteAt(hist.optionQuotes, entryObs.iso, exp, l.type, l.strike, sp)
        const entry = quote === null ? price(l.type, sp, l.strike, T, iv, r) : quote
        if (quote !== null) historicalEntryQuotes += 1
        const settle = l.type === 'CE' ? Math.max(0, ss - l.strike) : Math.max(0, l.strike - ss)
        entryPremiums.push(entry)
        settlePremiums.push(settle)
        credit += (l.action === 'SELL' ? entry : -entry) * l.qty * effLotSize
        payoff += (l.action === 'SELL' ? -settle : settle) * l.qty * effLotSize
      })
      // credit is net premium received (negative = debit paid); payoff is
      // net settlement value received. Net = credit + payoff for all.
      const grossPnl = credit + payoff
      if (entryPremiums.some((v) => v === null || !Number.isFinite(v))) continue // adjust96 unpriced leg: skip, never throw in computeStrategyCosts
      const closingLegs = legs
        .map((l, i) => ({
          action: l.action === 'BUY' ? 'SELL' : 'BUY',
          type: l.type,
          strike: l.strike,
          qty: l.qty,
          entryPrice: settlePremiums[i],
        }))
        .filter((l) => l.entryPrice > 0)
      const slipFor = (list) => list.reduce((n, l) => n + l.qty, 0) * slippage * effLotSize
      const costs =
        math.computeStrategyCosts(legs, effLotSize, entryPremiums, {
          brokerage,
          asOf: entryObs.iso,
        }).totals.total +
        (closingLegs.length
          ? math.computeStrategyCosts(
              closingLegs,
              effLotSize,
              closingLegs.map((l) => l.entryPrice),
              { brokerage, asOf: settleObs.iso }
            ).totals.total
          : 0) +
        slipFor(legs) +
        slipFor(closingLegs)
      trades.push({
        date: entryObs.iso,
        expiry: exp,
        grossPnl,
        entryCost: costs,
        netPnl: grossPnl - costs,
        quoteSource:
          historicalEntryQuotes === 0
            ? 'model'
            : historicalEntryQuotes === legs.length
              ? 'real'
              : 'mixed',
      })
    }
    trades.sort((a, b) => a.date.localeCompare(b.date))
    const totalNet = trades.reduce((a, x) => a + x.netPnl, 0)
    const wins = trades.filter((x) => x.netPnl > 0).length
    let peak = 0,
      maxDrawdown = 0,
      cum = 0
    trades.forEach((x) => {
      cum += x.netPnl
      peak = Math.max(peak, cum)
      maxDrawdown = Math.max(maxDrawdown, peak - cum)
    })
    return {
      trades,
      wins,
      winRate: trades.length ? wins / trades.length : 0,
      totalNet,
      avgNet: trades.length ? totalNet / trades.length : 0,
      best: trades.length ? Math.max(...trades.map((x) => x.netPnl)) : 0,
      worst: trades.length ? Math.min(...trades.map((x) => x.netPnl)) : 0,
      maxDrawdown,
    }
  }

  /**
   * Re-anchor option legs from one anchor strike to a new spot: each leg keeps
   * its signed offset from `fromAnchor`, re-based on the 50-point strike grid
   * around `toSpot`. Used by the Day-by-Day simulator so a template built at
   * today's anchor is back-tested as it would have been entered on a past
   * date (at that date's ATM), instead of keeping far-away absolute strikes.
   * Entry prices are cleared so the caller re-prices them at the new date.
   * Returns new leg objects; the input legs are not mutated.
   */
  function reanchorLegs(legs, fromAnchor, toSpot, step = 50) {
    if (!Array.isArray(legs) || !Number.isFinite(fromAnchor) || !Number.isFinite(toSpot))
      return (legs || []).map((l) => ({ ...l }))
    const atm = Math.round(toSpot / step) * step
    return legs.map((l) => ({
      ...l,
      strike: atm + (Number(l.strike) - fromAnchor),
      entryPrice: null,
    }))
  }

  /**
   * Weekly expiry dates between two ISO dates (Thu before Sep-2025, Tue from
   * Sep-2025 per NSE/FAOP/68589), capped at today. The weekday regime is
   * evaluated per candidate day, so ranges spanning the Sep-2025 switch get
   * Thursdays before it and Tuesdays after. The old page-side generator
   * stepped month-by-month and returned only ~1 expiry per month (11 for
   * all of 2025) and skipped the expiry when the 1st fell on the weekday.
   */
  // On an NSE holiday the contract expires the trading day before.
  const MOVED_EXPIRIES = {
    '2025-04-10': '2025-04-09',
    '2025-05-01': '2025-04-30',
    '2025-10-21': '2025-10-20',
    '2026-03-03': '2026-03-02',
    '2026-03-31': '2026-03-30',
    '2026-04-14': '2026-04-13',
    '2026-10-20': '2026-10-19',
    '2026-11-10': '2026-11-09',
    '2026-11-24': '2026-11-23',
    '2027-01-26': '2027-01-25',
  }
  function generateWeeklyExpiries(startStr, endStr, options) {
    const out = []
    const start = new Date(`${isoDay(startStr)}T00:00:00Z`)
    const end = new Date(`${isoDay(endStr)}T00:00:00Z`)
    if (!isoDay(startStr) || !isoDay(endStr) || !(start < end)) return out
    // adjust93 (M5): capToday defaults true (historical cadence must not
    // invent future expiries), but PLANNING (auto hedge rolls over a
    // future window) passes { capToday: false } — capping there left
    // no weekly to roll a hedge to.
    const capToday93 = !options || options.capToday !== false
    const today = new Date()
    const hardEnd = capToday93 && end > today ? today : end
    const switchDate = new Date('2025-09-01T00:00:00Z')
    for (let dayMs = start.getTime(); dayMs <= hardEnd.getTime(); dayMs += 86400000) {
      const d = new Date(dayMs)
      const target = d < switchDate ? 4 : 2 // Thu pre-Sep-2025, Tue after
      const iso = d.toISOString().slice(0, 10)
      if (d.getUTCDay() === target) out.push(MOVED_EXPIRIES[iso] || iso)
    }
    return out
  }

  /**
   * Which expiry a saved paper trade's leg is priced at: the leg's own
   * expiry first, else the trade's expiry, else the builder's current
   * (main) expiry. A saved leg has no expiry of its own (null = follow
   * the main expiry when it was built), so without the trade's expiry the
   * leg re-prices at whatever the main expiry happens to be when the page
   * re-renders — after a reload the main expiry resets to nearest, and
   * on 5 Dec 2026 a 25-Jan-2027 condor was re-priced at the 08-Dec chain
   * (3 DTE): net premium ₹117 instead of ₹11,869, a phantom P&L of
   * ₹11,752 and a false "Target hit". The trade's expiry must win.
   */
  function resolveTradeLegExpiry(legExpiry, tradeExpiry, mainExpiry) {
    return legExpiry || tradeExpiry || mainExpiry || ''
  }

  /**
   * First unused strategy name: `base`, then `base (2)`, `base (3)`, …
   * Used by Save Strategy, which used to ask for a name with a blocking
   * native prompt() — an automated or dismissed prompt silently aborted
   * the save with no feedback. It now saves directly under the template
   * name, de-duplicated here.
   */
  function nextUniqueName(existingNames, base) {
    const have = new Set(existingNames || [])
    const name = String(base || 'Custom Paper Strategy')
    if (!have.has(name)) return name
    let n = 2
    while (have.has(`${name} (${n})`)) n++
    return `${name} (${n})`
  }

  // ── adjust63: AUTO adjustment trades — one rule engine, two surfaces ──
  // Paper trading (live) and the backtest simulation must add the SAME
  // adjustment trades automatically, so the decision lives here once.
  // Rules (video + validated stop), priority order:
  //   1) 3x-credit stop: P&L <= -3 x entry credit -> close all
  //      (validated for the 1:4; labelled, can be switched off).
  //   2) Book profit: P&L >= 80% of entry credit -> close all (video).
  //   3) Roll weekly hedge before it expires (video).
  //   4) Add weekly hedge BUY naked-qty CE short+300 (video).
  //   5) Shift bought call +100 once after a 300-pt fall (video).
  // Only ratio-style CE structures (SELL CE qty > BUY CE qty) get hedge /
  // shift rules; stop/book need a positive entry credit. Returns null
  // when nothing triggers — never invents a trade.
  function autoAdjDecision63(input) {
    const o = input || {}
    const legs = (o.legs || []).filter((l) => l && l.type !== 'FUT')
    if (!legs.length) return null
    const rules = { hedge: true, shift: true, book80: true, stop3x: true, ...(o.rules || {}) }
    const today = isoDay(o.todayIso) || ''
    const mainExp = isoDay(o.mainExpiryIso) || ''
    const credit = Number(o.credit) || 0
    const pnl = o.pnl === null || o.pnl === undefined ? null : Number(o.pnl)
    // adjust92: naked qty nets ALL main-expiry CE legs (split sells /
    // split buys / defined wing). A front weekly hedge is separate: it
    // covers only while it lives. The shift leg is the main-expiry buy
    // BELOW the short (never the wing above it, never the hedge).
    const isMain92 = (l) => {
      const e = isoDay(l.expiry)
      return !e || !mainExp || e === mainExp
    }
    const mainCe = legs.filter((l) => l.type === 'CE' && isMain92(l))
    const sellQty92 = mainCe
      .filter((l) => l.action === 'SELL')
      .reduce((t, l) => t + (Number(l.qty) || 0), 0)
    const buyQty92 = mainCe
      .filter((l) => l.action === 'BUY')
      .reduce((t, l) => t + (Number(l.qty) || 0), 0)
    const naked92 = sellQty92 - buyQty92
    const sellCe =
      mainCe
        .filter((l) => l.action === 'SELL')
        .sort((a, b) => Number(a.strike) - Number(b.strike))[0] || null
    const buyCe =
      mainCe
        .filter((l) => l.action === 'BUY' && (!sellCe || Number(l.strike) < Number(sellCe.strike)))
        .sort(
          (a, b) =>
            (Number(b.qty) || 0) - (Number(a.qty) || 0) || Number(a.strike) - Number(b.strike)
        )[0] || null
    const hedges92 = legs.filter(
      (l) =>
        l.action === 'BUY' &&
        l.type === 'CE' &&
        isoDay(l.expiry) &&
        mainExp &&
        isoDay(l.expiry) < mainExp
    )
    const hedgeQty92 = hedges92.reduce((t, l) => t + (Number(l.qty) || 0), 0)
    const hedge =
      hedges92.slice().sort((a, b) => isoDay(a.expiry).localeCompare(isoDay(b.expiry)))[0] || null
    const weeklies = [...new Set((o.weeklyExpiries || []).map(isoDay).filter(Boolean))].sort()
    const ref = (l) => ({
      action: l.action,
      type: l.type,
      strike: Number(l.strike),
      qty: Number(l.qty),
      expiry: isoDay(l.expiry) || mainExp || undefined,
    })
    // Book/stop basis is GROSS P&L vs fixed original entry credit, the
    // same basis as scenario SL/PT and paper figures (labelled gross).
    if (rules.stop3x && credit > 0 && pnl !== null && Number.isFinite(pnl) && pnl <= -3 * credit) {
      return {
        id: 'stop3x',
        label: 'Auto stop: close all (3x credit)',
        closeAll: true,
        reason: `Gross P&L ${Math.round(pnl)} <= -3x fixed entry credit ${Math.round(credit)} (validated 1:4 stop; gross, before costs)`,
      }
    }
    // adjust92: book80 needs day > 7 on paper too (same as backtest plan).
    const day92 =
      o.day !== null && o.day !== undefined
        ? Number(o.day)
        : o.ageDays !== null && o.ageDays !== undefined
          ? Number(o.ageDays) + 1
          : null
    if (
      rules.book80 &&
      credit > 0 &&
      pnl !== null &&
      Number.isFinite(pnl) &&
      pnl >= 0.8 * credit &&
      !(day92 !== null && Number.isFinite(day92) && day92 <= 7)
    ) {
      return {
        id: 'book80',
        label: 'Auto book profit: close all (80% of credit)',
        closeAll: true,
        reason: `Gross P&L ${Math.round(pnl)} >= 80% of fixed entry credit ${Math.round(credit)} (video rule; gross, before costs${day92 !== null ? ', day ' + day92 + ' > 7' : ''})`,
      }
    }
    // Defined wing / no naked main short: no hedge invented, no shift.
    if (!sellCe || !buyCe || naked92 <= 0) return null // ratio-style only: a lone short gets no invented hedge
    if (rules.hedge && hedge && today) {
      const hExp = isoDay(hedge.expiry)
      if (hExp < today) {
        // Expired hedge: cash-settle intrinsic + remove (paper execute /
        // scenario settlement), unblocking stop/book on the next check.
        return {
          id: 'settlehedge',
          label: 'Auto settle expired weekly hedge',
          settle: hedges92.filter((l) => isoDay(l.expiry) < today).map(ref),
          close: [],
          open: [],
          reason: `Weekly hedge expired ${hExp} — cash-settle at intrinsic and remove before any other rule`,
        }
      }
      if (hExp <= shiftDay(today, 1)) {
        const ne = weeklies.find((w) => w > hExp && w > today && (!mainExp || w < mainExp))
        if (ne)
          return {
            id: 'rollhedge',
            label: 'Auto roll weekly hedge',
            close: hedges92.map(ref),
            // adjust93: roll each hedge leg at its own strike/qty (shortfall
            // to full naked cover added to the first leg), never collapse
            // split hedges onto the first strike.
            open: hedges92.map((h, hi) => ({
              action: 'BUY',
              type: 'CE',
              strike: Number(h.strike),
              qty: Number(h.qty) + (hi === 0 ? Math.max(0, naked92 - hedgeQty92) : 0),
              expiry: ne,
            })),
            reason: `Weekly hedge expires ${hExp} — roll full naked ${naked92}x to ${ne} (DTE>=1) before naked tail returns (video)`,
          }
        return {
          id: 'closehedge',
          label: 'Auto close expiring weekly hedge',
          close: hedges92.map(ref),
          open: [],
          reason: `Weekly hedge expires ${hExp} and no later weekly (DTE>=1) falls before the main expiry`,
        }
      }
      if (hedgeQty92 < naked92) {
        // Insufficient hedge: top up the uncovered qty (same hedge expiry
        // while it still has DTE>=2, else next weekly DTE>=1).
        const topQty92 = naked92 - hedgeQty92
        const he =
          hExp > shiftDay(today, 1)
            ? hExp
            : weeklies.find((w) => w > today && (!mainExp || w < mainExp)) || null
        if (he)
          return {
            id: 'hedge',
            label: 'Auto top up weekly hedge',
            close: [],
            open: [
              {
                action: 'BUY',
                type: 'CE',
                strike: Number(hedge.strike),
                qty: topQty92,
                expiry: he,
              },
            ],
            reason: `Weekly hedge covers ${hedgeQty92} of ${naked92} naked CE — top up ${topQty92}x at hedge strike ${Number(hedge.strike)} exp ${he}`,
          }
      }
      // Hedge in place and sufficient: fall through — shift stays reachable.
    }
    if (rules.hedge && !hedge && today && mainExp) {
      const he =
        weeklies.find((w) => w >= shiftDay(today, 5) && w < mainExp) ||
        weeklies.find((w) => w > today && w < mainExp)
      if (he)
        return {
          id: 'hedge',
          label: 'Auto add weekly hedge',
          close: [],
          open: [
            {
              action: 'BUY',
              type: 'CE',
              strike: Number(sellCe.strike) + 300,
              qty: naked92,
              expiry: he,
            },
          ],
          reason: `Naked ${naked92}x CE short (main-expiry net) — weekly hedge at short+300 exp ${he} (DTE>=1), margin relief (video)`,
        }
    }
    if (
      rules.shift &&
      buyCe &&
      !(o.done && o.done.shifted) &&
      Number(o.entrySpot) > 0 &&
      Number(o.spot) > 0 &&
      Number(o.spot) <= Number(o.entrySpot) - 300
    ) {
      return {
        id: 'shiftup',
        label: 'Auto shift bought call up +100',
        close: [ref(buyCe)],
        open: [
          {
            action: 'BUY',
            type: 'CE',
            strike: Number(buyCe.strike) + 100,
            qty: Number(buyCe.qty),
            expiry: mainExp || undefined,
          },
        ],
        reason: `Spot ${Math.round(o.spot)} is 300+ pts below entry ${Math.round(o.entrySpot)} — shift main bought call ${Number(buyCe.strike)} up +100, pocket decayed premium (video; protection moves away)`,
      }
    }
    return null
  }

  // Backtest surface of the same engine: plan the auto adjustment trades
  // over a scenario window by replaying with scenario() and asking
  // autoAdjDecision63 at each step, exactly as paper asks it live.
  // Returns the adjustment specs to book (possibly empty).
  function planAutoAdjustments63(config, rules) {
    const plan = []
    let shifted = false
    let originalCredit92 = null // fixed original entry credit, excl. hedge
    const suppressed92 = new Set()
    for (let guard = 0; guard < 24; guard++) {
      const res = scenario({ ...config, adjustments: plan.length ? plan : undefined })
      const rows = res.rows
      if (!rows.length) break
      const first = rows[0],
        endIso = isoDay(config.end)
      if (originalCredit92 === null) {
        // Main-expiry legs only: a weekly hedge booked on day 1 (or already
        // present) must not shrink the credit book/stop are measured on.
        originalCredit92 = -first.legsData
          .filter((l) => !isoDay(l.expiry) || isoDay(l.expiry) === endIso)
          .reduce(
            (n, l) => n + l.entryPrice * l.qty * first.lotSize * (l.action === 'BUY' ? 1 : -1),
            0
          )
      }
      const credit = originalCredit92
      const weeklies = generateWeeklyExpiries(first.iso, endIso, { capToday: false }) // planning: future weeklies allowed (M5)
      let next = null
      for (const r of rows) {
        if (!r.legsData || !r.legsData.length) continue
        // adjust92: a trigger on a holiday/carried row is SKIPPED to the
        // next observed row — it neither books on the holiday nor
        // terminates planning.
        if (r.triggerEligible === false) continue
        const d = autoAdjDecision63({
          legs: r.legsData,
          spot: r.spot,
          entrySpot: first.startSpot,
          pnl: r.cumGrossPnl,
          credit,
          todayIso: r.iso,
          mainExpiryIso: endIso,
          weeklyExpiries: weeklies,
          done: { shifted },
          rules,
          day: r.day,
        })
        if (!d) continue
        if (d.id === 'settlehedge') continue // scenario settles it itself
        const key92 = r.iso + '|' + d.id
        if (suppressed92.has(key92)) continue
        next = {
          iso: r.iso,
          label: d.label.replace(/^Auto /, '').replace(/^./, (c) => c.toUpperCase()),
          ...(d.closeAll ? { closeAll: true } : {}),
          ...(d.close && d.close.length ? { close: d.close } : {}),
          ...(d.open && d.open.length ? { open: d.open } : {}),
        }
        if (d.id === 'shiftup') shifted = true
        break
      }
      if (!next) break
      if (plan.some((a) => a.iso === next.iso && a.label === next.label)) {
        // adjust92: duplicate trigger suppresses only that iso+rule and
        // planning continues — it does not terminate the whole plan.
        suppressed92.add(
          next.iso +
            '|' +
            next.label.replace(/^(Add|Top up|Roll|Close|Shift|Book|Stop).*/, (m) => m)
        )
        suppressed92.add(next.iso + '|hedge')
        suppressed92.add(next.iso + '|rollhedge')
        suppressed92.add(next.iso + '|shiftup')
        suppressed92.add(next.iso + '|book80')
        suppressed92.add(next.iso + '|stop3x')
        continue
      }
      plan.push(next)
      if (next.closeAll) break
    }
    return plan
  }

  /**
   * Compute institutional risk/return metrics from an array of trade P&Ls or { pnl } objects.
   */
  function backtestMetrics(trades) {
    const list = Array.isArray(trades) ? trades : []
    const pnls = list
      .map((t) => (typeof t === 'number' ? t : Number(t && (t.pnl ?? t.netPnl ?? t.net))))
      .filter((v) => Number.isFinite(v))
    const n = pnls.length
    if (!n) {
      return {
        count: 0,
        totalPnl: 0,
        winRate: 0,
        profitFactor: 0,
        expectancy: 0,
        maxDrawdown: 0,
        sharpe: 0,
        calmar: 0,
        avgWin: 0,
        avgLoss: 0,
        maxConsecutiveLosses: 0,
      }
    }
    let totalPnl = 0,
      wins = 0,
      losses = 0,
      grossWin = 0,
      grossLoss = 0
    let equity = 0,
      peak = 0,
      maxDrawdown = 0,
      consecLoss = 0,
      maxConsecutiveLosses = 0
    for (const p of pnls) {
      totalPnl += p
      equity += p
      if (equity > peak) peak = equity
      const dd = peak - equity
      if (dd > maxDrawdown) maxDrawdown = dd
      if (p > 0) {
        wins++
        grossWin += p
        consecLoss = 0
      } else if (p < 0) {
        losses++
        grossLoss += Math.abs(p)
        consecLoss++
        if (consecLoss > maxConsecutiveLosses) maxConsecutiveLosses = consecLoss
      }
    }
    const mean = totalPnl / n
    const variance = pnls.reduce((acc, p) => acc + (p - mean) ** 2, 0) / n
    const std = Math.sqrt(variance)
    return {
      count: n,
      totalPnl,
      winRate: (wins / n) * 100,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
      expectancy: mean,
      maxDrawdown,
      sharpe: std > 0 ? mean / std : 0,
      calmar: maxDrawdown > 0 ? totalPnl / maxDrawdown : totalPnl > 0 ? Infinity : 0,
      avgWin: wins > 0 ? grossWin / wins : 0,
      avgLoss: losses > 0 ? grossLoss / losses : 0,
      maxConsecutiveLosses,
    }
  }

  return {
    isoDay,
    autoAdjDecision63,
    planAutoAdjustments63,
    historicalTrades,
    rollingTrades,
    parseCsv,
    mergeHistoricalData,
    historicalTrade,
    spotOnOrBefore,
    spotAtDate,
    scenario,
    monteCarlo,
    monteCarloSummary,
    price,
    defaultRange,
    optionQuoteAt,
    realMark,
    realHistory,
    realTrade,
    beyond,
    ratioBreakeven,
    ratioInRange,
    quotesFromSnapshots,
    reanchorLegs,
    generateWeeklyExpiries,
    resolveTradeLegExpiry,
    nextUniqueName,
    dedupeWeeklyExpiries,
    annotateMarkIv,
    ivIssue59,
    quotePlausible59,
    backtestMetrics,
  }
})
