// Pure payoff / option-pricing math extracted from the Nifty Strategy Builder
// UI script so it can be unit-tested without a DOM.
//
// Loaded two ways:
//   1. <script src="payoff-math.js"> in the browser -> publishes window.PayoffMath
//   2. require('./payoff-math.js') in Node          -> exports the same object

;(function (root, factory) {
  const api = factory()
  root.PayoffMath = api
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : Function('return this')(), () => {
  'use strict'

  // ── Single source of truth for market parameters and statutory charges ──
  // Mutable on purpose: the UI may override LOT_SIZE etc. at runtime. Nothing else in
  // the code base should hardcode these numbers.
  const CONFIG = {
    LOT_SIZE: 65, // NIFTY lot size (NSE revises this; verify against the latest NSE circular)
    RISK_FREE_RATE: 0.065, // annualised, continuous
    DEFAULT_IV: 0.15, // last-resort volatility when neither chain IV nor a market price exists
    STRIKE_STEP: 50, // NIFTY strike interval
    FALLBACK_SPOT: 24000, // only used by pure functions called without a spot
  }
  // Indian F&O options charges. Verify against the current NSE / SEBI / Finance Act schedule.
  const FEES = {
    brokeragePerOrder: 20, // INR per executed order (broker specific)
    stt: 0.0015, // options SELL side, current era from Apr-2026 (see sttRatesForDate for history)
    exchange: 0.0003553, // NSE transaction charge + IPFT on premium turnover (0.03553% total in both charge eras)
    exchangeFutures: 0.0000183, // NSE futures transaction charge + IPFT (0.00183% of traded value)
    sebiPerCrore: 10, // INR per crore of premium turnover
    stampDuty: 0.00003, // options on premium, BUY side only
    stampFutures: 0.00002, // futures on traded value, BUY side only
    gst: 0.18, // on brokerage + exchange + SEBI
  }
  // Lot size from the UI input when running in a browser, else CONFIG.
  function getLotSize() {
    try {
      if (typeof document !== 'undefined') {
        const el = document.getElementById('lotSize')
        const v = el ? Number(el.value) : NaN
        if (Number.isFinite(v) && v > 0) return v
      }
    } catch (e) {
      /* non-browser */
    }
    return CONFIG.LOT_SIZE
  }

  // Parse a Date / ISO date / 'DD-Mon-YYYY' into 'YYYY-MM-DD' ('' when unparseable).
  function parseDateToIso(value) {
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) return ''
      const y = value.getFullYear(),
        m = String(value.getMonth() + 1).padStart(2, '0'),
        d = String(value.getDate()).padStart(2, '0')
      return `${y}-${m}-${d}`
    }
    const text = String(value ?? '').trim()
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text)
    if (iso) {
      const key = `${iso[1]}-${iso[2]}-${iso[3]}`
      const dt = new Date(key + 'T00:00:00Z')
      return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === key ? key : ''
    } // adjust123 calendar validation
    const local = /^(\d{1,2})[-/]([A-Za-z]{3})[-/](\d{4})$/.exec(text)
    if (local) {
      const months = {
        jan: '01',
        feb: '02',
        mar: '03',
        apr: '04',
        may: '05',
        jun: '06',
        jul: '07',
        aug: '08',
        sep: '09',
        oct: '10',
        nov: '11',
        dec: '12',
      }
      const mm = months[local[2].toLowerCase()]
      if (mm) {
        const key = `${local[3]}-${mm}-${local[1].padStart(2, '0')}`
        const dt = new Date(key + 'T00:00:00Z')
        return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === key ? key : ''
      }
    }
    return ''
  }

  // STT rates by trade-date era (fractions). Sources: NSE/FATAX/63809 (Oct-2024),
  // NSE/FATAX/73524 Finance Act 2026 (Apr-2026). Unparseable/missing date -> current era.
  function sttRatesForDate(asOf) {
    const iso = parseDateToIso(asOf)
    if (iso && iso < '2024-10-01')
      return { optionsSell: 0.000625, futuresSell: 0.000125, optionsExercise: 0.00125 }
    if (iso && iso < '2026-04-01')
      return { optionsSell: 0.001, futuresSell: 0.0002, optionsExercise: 0.00125 }
    return { optionsSell: 0.0015, futuresSell: 0.0005, optionsExercise: 0.0015 }
  }

  // NIFTY market lot by contract expiry (NSE/FAOP/70616, Oct-2025): contracts expiring
  // up to 30-Dec-2025 kept the old lot of 75; expiries from 06-Jan-2026 use 65.
  // Only the current default (65) is adjusted; any custom lot (e.g. BANKNIFTY 30) is respected.
  function lotSizeForExpiryDate(expiry, currentLotSize = CONFIG.LOT_SIZE) {
    const current = Number(currentLotSize)
    if (!Number.isFinite(current) || current <= 0) return CONFIG.LOT_SIZE
    if (current !== 65) return current
    const iso = parseDateToIso(expiry)
    if (!iso) return current
    return iso <= '2025-12-30' ? 75 : 65
  }

  // Abramowitz & Stegun 7.1.26 rational approximation of erf.
  function normalCdf(val) {
    const sign = val < 0 ? -1 : 1
    const x = Math.abs(val) / Math.sqrt(2)
    const t = 1 / (1 + 0.3275911 * x)
    const erf =
      1 -
      ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
        t *
        Math.exp(-x * x)
    return 0.5 * (1 + sign * erf)
  }

  // Inverse standard normal CDF (probit) via Acklam's rational approximation.
  // Accurate to ~1e-9 relative error; used by the IV solver and POP tails.
  function normalInv(p) {
    if (!Number.isFinite(p) || p <= 0 || p >= 1) return NaN
    const a = [
      -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
      -3.066479806614716e1, 2.506628277459239,
    ]
    const b = [
      -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
      -1.328068155288572e1,
    ]
    const c = [
      -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
      4.374664141464968, 2.938163982698783,
    ]
    const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
    const pLow = 0.02425,
      pHigh = 1 - pLow
    let q, r, x
    if (p < pLow) {
      q = Math.sqrt(-2 * Math.log(p))
      x =
        (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    } else if (p <= pHigh) {
      q = p - 0.5
      r = q * q
      x =
        ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    } else {
      q = Math.sqrt(-2 * Math.log(1 - p))
      x =
        -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    }
    return x
  }

  // Black-Scholes Greeks for a single option. Returns {delta, gamma, theta, vega, rho}.
  // theta is per-day; vega/rho are per 1 IV/rate point (code divides by 365 / 100).
  function optionGreeks(type, spot, strike, years, vol, rate = CONFIG.RISK_FREE_RATE) {
    const g = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 }
    // A future's delta is 1 by construction (gains ₹1 per ₹1 rise in the
    // underlying) and it has no gamma/theta/vega — time and vol do not apply.
    if (type === 'FUT') {
      g.delta = 1
      return g
    }
    if (
      years <= 0 ||
      !Number.isFinite(years) ||
      !Number.isFinite(rate) ||
      rate < -1 ||
      rate > 1 ||
      !Number.isFinite(spot) ||
      !Number.isFinite(strike) ||
      spot <= 0 ||
      strike <= 0 ||
      !Number.isFinite(vol) ||
      vol <= 0
    )
      return g
    vol = Math.min(vol, 3) // same IV clamp as optionModelPrice
    const sigmaTime = vol * Math.sqrt(years)
    const d1 = (Math.log(spot / strike) + (rate + (vol * vol) / 2) * years) / sigmaTime
    const d2 = d1 - sigmaTime
    const discountedStrike = strike * Math.exp(-rate * years)
    const pdfD1 = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI)
    const isCall = type === 'CE'
    g.gamma = pdfD1 / (spot * sigmaTime)
    g.vega = (spot * pdfD1 * Math.sqrt(years)) / 100
    if (isCall) {
      g.delta = normalCdf(d1)
      g.theta =
        (-(spot * pdfD1 * vol) / (2 * Math.sqrt(years)) - rate * discountedStrike * normalCdf(d2)) /
        365
      g.rho = (strike * years * Math.exp(-rate * years) * normalCdf(d2)) / 100
    } else {
      g.delta = normalCdf(d1) - 1
      g.theta =
        (-(spot * pdfD1 * vol) / (2 * Math.sqrt(years)) +
          rate * discountedStrike * normalCdf(-d2)) /
        365
      g.rho = (-strike * years * Math.exp(-rate * years) * normalCdf(-d2)) / 100
    }
    return g
  }

  // Portfolio Greeks: qty-weighted sum over priced legs (qty in lots, lotSize multiplier).
  function portfolioGreeks(legs, spot, years, vol, rate = CONFIG.RISK_FREE_RATE, lotSize = 1) {
    const agg = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 }
    if (!Array.isArray(legs) || !legs.length) return agg
    legs.forEach((leg) => {
      if (!leg || typeof leg !== 'object') return
      const qty = Number(leg.qty) * Number(lotSize || 1)
      if (!Number.isFinite(qty) || qty === 0) return
      const g = optionGreeks(leg.type, spot, Number(leg.strike), years, vol, rate)
      const sign = leg.action === 'BUY' ? 1 : -1
      agg.delta += sign * g.delta * qty
      agg.gamma += sign * g.gamma * qty
      agg.theta += sign * g.theta * qty
      agg.vega += sign * g.vega * qty
      agg.rho += sign * g.rho * qty
    })
    return agg
  }

  // Implied volatility solver (bisection on vega-bracketed price). Returns null
  // when no vol in [volMin, volMax] reproduces `target`, or when inputs are invalid.
  function impliedVolatility(
    type,
    spot,
    strike,
    years,
    target,
    rate = CONFIG.RISK_FREE_RATE,
    volMin = 1e-4,
    volMax = 5,
    tol = 1e-6,
    maxIter = 100
  ) {
    // A future has no implied volatility (its price is the underlying).
    if (type === 'FUT') return null
    if (!Number.isFinite(target) || target < 0 || years <= 0) return null
    if (!Number.isFinite(spot) || !Number.isFinite(strike) || spot <= 0 || strike <= 0) return null
    const intrinsic =
      type === 'CE'
        ? Math.max(spot - strike * Math.exp(-rate * years), 0)
        : Math.max(strike * Math.exp(-rate * years) - spot, 0)
    if (target < intrinsic - 1e-9) return null // below intrinsic: no positive IV
    let lo = volMin,
      hi = volMax
    let priceLo = optionModelPrice(type, spot, strike, years, lo, rate)
    let priceHi = optionModelPrice(type, spot, strike, years, hi, rate)
    if (priceLo === null || priceHi === null) return null
    if (target > priceHi + 1e-9) return null // target above max price at volMax
    for (let i = 0; i < maxIter; i++) {
      const mid = (lo + hi) / 2
      const priceMid = optionModelPrice(type, spot, strike, years, mid, rate)
      if (priceMid === null) return null
      if (Math.abs(priceMid - target) < tol) return mid
      if (priceMid < target) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }

  // Black-Scholes price; returns intrinsic value at expiry (years <= 0)
  // and null when the inputs cannot produce a finite price. `rate` defaults
  // to 0.065 (6.5%) but is configurable; `vol === 0` prices deterministically.
  function optionModelPrice(type, spot, strike, years, vol, rate = CONFIG.RISK_FREE_RATE) {
    // A future trades at the underlying (cost of carry ignored — the
    // builder has no live futures feed; the UI labels it as the spot).
    if (type === 'FUT') return Number.isFinite(spot) && spot > 0 ? spot : null
    // adjust123: invalid type / non-positive spot|strike / NaN years must
    // return null, never fabricate a PE intrinsic from bad inputs.
    if (type !== 'CE' && type !== 'PE') return null
    if (!Number.isFinite(years)) return null
    if (years <= 0) {
      if (!Number.isFinite(spot) || !Number.isFinite(strike) || spot <= 0 || strike <= 0)
        return null
      return type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0)
    }
    if (!Number.isFinite(spot) || !Number.isFinite(strike) || spot <= 0 || strike <= 0) return null
    if (!Number.isFinite(rate) || rate < -1 || rate > 1) return null
    if (vol === 0) {
      const discountedStrike = strike * Math.exp(-rate * years)
      return type === 'CE'
        ? Math.max(spot - discountedStrike, 0)
        : Math.max(discountedStrike - spot, 0)
    }
    if (!Number.isFinite(vol) || vol <= 0) return null
    vol = Math.min(vol, 3) // IV clamp 300% — beyond is bad data, not a price
    const sigmaTime = vol * Math.sqrt(years)
    const d1 = (Math.log(spot / strike) + (rate + (vol * vol) / 2) * years) / sigmaTime
    const d2 = d1 - sigmaTime
    const discountedStrike = strike * Math.exp(-rate * years)
    const price =
      type === 'CE'
        ? spot * normalCdf(d1) - discountedStrike * normalCdf(d2)
        : discountedStrike * normalCdf(-d2) - spot * normalCdf(-d1)
    return Number.isFinite(price) ? Math.max(0, price) : null
  }

  // Expiry P/L of a leg list at a given spot. Legs with no usable entry
  // price contribute nothing, matching the UI behaviour.
  function payoffAt(legs, spot, lotSize) {
    // adjust104 (Grok payoff diff): non-positive lot size is bad data, not
    // a multiplier — never invert or zero-flip a payoff through it.
    if (!Array.isArray(legs) || !Number.isFinite(spot) || !Number.isFinite(lotSize) || lotSize <= 0)
      return 0
    return legs.reduce((sum, leg) => {
      if (!leg || typeof leg !== 'object') return sum
      const entry = Number(leg.entryPrice)
      if (leg.entryPrice === null || leg.entryPrice === undefined || !Number.isFinite(entry))
        return sum
      // Negative option premium is impossible (bad quote/import); skip the
      // leg like an unpriced one, matching rightSlopeOf/computePayoffStats.
      // FUT entry is a price level, not a premium, so it is not gated here.
      if ((leg.type === 'CE' || leg.type === 'PE') && entry < 0) return sum
      const qty = Number(leg.qty)
      if (!Number.isFinite(qty) || qty <= 0) return sum
      // Futures settle at the underlying: P/L is (spot − entry) long,
      // (entry − spot) short. No strike is needed for a future leg.
      if (leg.type === 'FUT') {
        const diff = leg.action === 'BUY' ? spot - entry : entry - spot
        return sum + diff * qty * lotSize
      }
      const strike = Number(leg.strike)
      if (!Number.isFinite(strike)) return sum
      const intrinsic = leg.type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0)
      const diff = leg.action === 'BUY' ? intrinsic - entry : entry - intrinsic
      return sum + diff * qty * lotSize
    }, 0)
  }

  // Slope of the payoff for spot above the highest strike (calls and
  // futures — a future's payoff is linear in spot everywhere, so it
  // contributes its signed qty to the right-hand slope just like a call).
  // Unpriced legs are excluded, matching payoffAt's treatment of those legs.
  function rightSlopeOf(legs, lotSize) {
    return legs.reduce((slope, leg) => {
      if (!leg || typeof leg !== 'object') return slope
      const entry = Number(leg.entryPrice)
      if (
        leg.entryPrice === null ||
        leg.entryPrice === undefined ||
        !Number.isFinite(entry) ||
        entry < 0
      )
        return slope
      if (leg.type !== 'CE' && leg.type !== 'FUT') return slope
      const qty = Number(leg.qty)
      if (!Number.isFinite(qty)) return slope
      return slope + (leg.action === 'BUY' ? 1 : -1) * qty * lotSize
    }, 0)
  }

  // Extract zero-crossing breakevens from a sampled payoff curve. `values`
  // must be an ordered list of {spot, pnl} pairs. Returns exact breakevens
  // where pnl === 0 and linearly interpolated crossings where the sign flips
  // between consecutive samples.
  function computeBreakevens(values) {
    const breakevens = []
    values.forEach((point, index) => {
      // adjust43: flat-zero plateau emits BOTH endpoints (sign-change
      // boundary), else BE vanishes and POP collapses to 0.1.
      if (
        point.pnl === 0 &&
        point.spot > 0 &&
        (index === 0 ||
          values[index - 1].pnl !== 0 ||
          index === values.length - 1 ||
          values[index + 1].pnl !== 0)
      )
        breakevens.push(point.spot)
      if (index > 0) {
        const prev = values[index - 1]
        if ((point.pnl > 0 && prev.pnl < 0) || (point.pnl < 0 && prev.pnl > 0)) {
          const cross = prev.spot - (prev.pnl * (point.spot - prev.spot)) / (point.pnl - prev.pnl)
          breakevens.push(cross)
        }
      }
    })
    return breakevens
  }

  // Estimate probability of profit across all intervals separated by the
  // breakevens. `payoffFn` classifies each interval as profitable or not.
  // Returns a clamped percentage in [0.1, 99.9], or null without valid inputs.
  // NIFTY at expiry is lognormal and grows at the risk-free rate, the same
  // assumption the option prices make. (Before 1 Jan 2027 this used a bell curve
  // around today's spot, which read about 5 points too high for 45-day sold calls.)
  function estimatePop(breakevens, spot, years, vol, payoffFn) {
    if (
      !(spot > 0) ||
      !(vol > 0) ||
      !(years > 0) ||
      !Number.isFinite(years) ||
      typeof payoffFn !== 'function'
    )
      return null
    // adjust42 (Duck): no breakeven != unknown POP. Always-profit => ~100,
    // always-loss/flat-zero => ~0 (strict profit >0). Probe both sides.
    if (!breakevens || !breakevens.length) {
      const sd0 = spot * vol * Math.sqrt(Math.max(0.001, years))
      const probes = [Math.max(0, spot - 3 * sd0), spot, spot + 3 * sd0]
      return probes.some((x) => payoffFn(x) > 0) && probes.every((x) => payoffFn(x) > 0)
        ? 99.9
        : 0.1
    }
    const stdDev = spot * vol * Math.sqrt(Math.max(0.001, years))
    if (!Number.isFinite(stdDev) || stdDev <= 0) return null

    const points = Array.from(new Set(breakevens.filter(Number.isFinite))).sort((a, b) => a - b)
    if (!points.length) return null

    const t = Math.max(0.001, years)
    const below = (x) =>
      x === Infinity
        ? 1
        : x <= 0
          ? 0
          : normalCdf(
              (Math.log(x / spot) - (CONFIG.RISK_FREE_RATE - (vol * vol) / 2) * t) /
                (vol * Math.sqrt(t))
            )

    let profitableProbability = 0
    for (let index = 0; index <= points.length; index += 1) {
      const low = index === 0 ? -Infinity : points[index - 1]
      const high = index === points.length ? Infinity : points[index]
      // adjust43: probe several points; a zero plateau inside the
      // interval must not classify the whole interval as no-profit.
      const probes =
        low === -Infinity
          ? [high - Math.max(stdDev, 1), high - 1, high - 0.01]
          : high === Infinity
            ? [low + Math.max(stdDev, 1), low + 1, low + 0.01]
            : [(low + high) / 2, low + (high - low) * 0.25, low + (high - low) * 0.75]
      if (!probes.some((x) => x > 0 && payoffFn(x) > 0)) continue

      const lowerProbability = below(low)
      const upperProbability = below(high)
      profitableProbability += Math.max(0, upperProbability - lowerProbability) * 100
    }

    return Math.min(99.9, Math.max(0.1, profitableProbability))
  }

  // Pure version of the UI's getPayoffStats(). Returns null metrics when no
  // leg has an entry price; otherwise samples the payoff at every strike,
  // interpolates breakevens, handles the infinite right tail, and estimates
  // POP from a normal (zero-drift) distribution around the spot.
  function computePayoffStats({
    legs,
    lotSize = CONFIG.LOT_SIZE,
    spot,
    years,
    vol = CONFIG.DEFAULT_IV,
    rate = CONFIG.RISK_FREE_RATE,
    payoffFn,
  }) {
    const safeLegs = Array.isArray(legs) ? legs.filter((leg) => leg && typeof leg === 'object') : []
    // adjust43: invalid strike/type/action/qty => incomplete, never
    // contradictory unlimited stats from a leg payoffAt ignores.
    const invalidLeg = safeLegs.some(
      (leg) =>
        !['CE', 'PE', 'FUT'].includes(leg.type) ||
        !['BUY', 'SELL'].includes(leg.action) ||
        (leg.type !== 'FUT' && !(Number(leg.strike) > 0)) ||
        (leg.qty !== undefined && leg.qty !== null && !(Number(leg.qty) > 0))
    )
    if (invalidLeg)
      return {
        maxProfit: null,
        maxLoss: null,
        breakevens: [],
        pop: null,
        slope: null,
        maxProfitUnlimited: false,
        maxLossUnlimited: false,
        incomplete: true,
      }
    const payoff = payoffFn || ((s) => payoffAt(safeLegs, s, lotSize))
    const hasPrice = safeLegs.some((leg) => {
      const entry = Number(leg.entryPrice)
      return (
        leg.entryPrice !== null &&
        leg.entryPrice !== undefined &&
        Number.isFinite(entry) &&
        entry >= 0
      )
    })
    const allPriced =
      safeLegs.length > 0 &&
      safeLegs.every(
        (leg) =>
          leg.entryPrice !== null &&
          leg.entryPrice !== undefined &&
          Number.isFinite(Number(leg.entryPrice)) &&
          Number(leg.entryPrice) >= 0
      )
    if (!safeLegs.length || !hasPrice || !allPriced) {
      return {
        maxProfit: null,
        maxLoss: null,
        breakevens: [],
        pop: null,
        slope: null,
        maxProfitUnlimited: false,
        maxLossUnlimited: false,
        incomplete: safeLegs.length > 0 && !allPriced,
      }
    }

    const pricedLegs = safeLegs.filter((leg) => {
      const entry = Number(leg.entryPrice)
      return (
        leg.entryPrice !== null &&
        leg.entryPrice !== undefined &&
        Number.isFinite(entry) &&
        entry >= 0
      )
    })
    const breakpoints = Array.from(new Set([0, ...pricedLegs.map((leg) => Number(leg.strike))]))
      .filter((s) => s >= 0 && Number.isFinite(s))
      .sort((a, b) => a - b)
    // Adjust20: a caller payoffFn may be nonlinear (calendar far legs
    // BS-valued at front expiry — a tent, not piecewise-linear). Sample a
    // dense grid so BE/maxP/maxL/POP read the curve, not just strikes.
    // Piecewise-linear payoffs are unchanged (extrema stay at strikes,
    // crossings stay exact under linear interpolation).
    if (payoffFn && breakpoints.length > 1) {
      const strikes = pricedLegs.map((leg) => Number(leg.strike)).filter((k) => k > 0)
      const lo = Math.max(0, Math.min(...strikes) * 0.75)
      const hi = Math.max(...strikes) * 1.25
      const step = (hi - lo) / 400
      for (let x = lo; x <= hi; x += step) breakpoints.push(x)
      breakpoints.sort((a, b) => a - b)
    }
    const values = breakpoints.map((s) => ({ spot: s, pnl: payoff(s) }))
    const slope = rightSlopeOf(pricedLegs, lotSize)

    let min = Math.min(...values.map((p) => p.pnl))
    let max = Math.max(...values.map((p) => p.pnl))
    const breakevens = computeBreakevens(values)

    const last = values[values.length - 1]
    if (Math.abs(slope) > 1e-8) {
      if (slope > 0) max = Infinity
      else min = -Infinity
      if (last.pnl !== 0) {
        if (payoffFn) {
          // adjust43: nonlinear (calendar) payoff — bisect the true
          // curve beyond grid; expiry-slope extrapolation was ~200pt off.
          let loX = last.spot,
            loY = last.pnl,
            hiX = null
          for (let x = last.spot * 1.05 + 50; x < last.spot * 4 + 10000; x = x * 1.25 + 50) {
            const y = payoff(x)
            if (y === 0 || y > 0 !== loY > 0) {
              hiX = x
              break
            }
            loX = x
            loY = y
          }
          if (hiX !== null) {
            for (let i = 0; i < 80; i++) {
              const mid = (loX + hiX) / 2,
                y = payoff(mid)
              if (y > 0 === loY > 0) {
                loX = mid
                loY = y
              } else hiX = mid
            }
            breakevens.push((loX + hiX) / 2)
          }
        } else {
          const cross = last.spot - last.pnl / slope
          if (cross > last.spot) breakevens.push(cross)
        }
      }
    }

    const pop = estimatePop(breakevens, spot, years, vol, payoff)

    // Clamp non-finite extrema so callers/UI can serialize them safely.
    const maxProfit = Number.isFinite(max) ? max : null
    const maxLoss = Number.isFinite(min) ? min : null

    return {
      maxProfit,
      maxLoss,
      maxProfitUnlimited: max === Infinity,
      maxLossUnlimited: min === -Infinity,
      breakevens: Array.from(new Set(breakevens)).sort((a, b) => a - b),
      pop,
      slope: Number.isFinite(slope) ? slope : null,
    }
  }

  // Expected move (1 SD) for NIFTY: spot * vol * sqrt(T), in points.
  // Also returns the upper/lower strike levels for the expected move range.
  // Robust: strips commas from spot string, accepts vol as % or decimal, returns null on invalid input.
  function expectedMove(spot, vol, years) {
    // Coerce spot from string with commas (e.g., "24,000" -> 24000)
    if (typeof spot === 'string') {
      const cleaned = Number(spot.replace(/,/g, ''))
      if (!Number.isFinite(cleaned)) return null
      spot = cleaned
    }
    vol = Number(vol)
    years = Number(years)
    // Accept vol as percentage (e.g., 15) or decimal (e.g., 0.15)
    if (vol > 1) vol = vol / 100
    if (
      !Number.isFinite(spot) ||
      !Number.isFinite(vol) ||
      !Number.isFinite(years) ||
      spot <= 0 ||
      vol <= 0 ||
      years <= 0
    ) {
      return null
    }
    const move = spot * vol * Math.sqrt(Math.max(0.001, years))
    if (!Number.isFinite(move)) return null
    return {
      move,
      upper: spot + move,
      lower: spot - move,
      pct: (move / spot) * 100,
    }
  }

  // Robust one-sigma expected move range: spot * IV * sqrt(DTE/365), in points.
  // Accepts IV as a percentage (e.g. 15.1) or a decimal (e.g. 0.151), and spot as
  // a raw number or a comma-formatted string (e.g. "24,850.40"). Returns null when
  // any input is missing or non-finite, so callers never render "NaN – NaN".
  function getOneSigmaRange(spot, iv, dte) {
    const S = Number(String(spot).replace(/,/g, ''))
    const IV = Number(iv)
    const DTE = Number(dte)
    if (![S, IV, DTE].every(Number.isFinite) || S <= 0 || IV <= 0 || DTE <= 0) {
      return null
    }
    const vol = IV > 1 ? IV / 100 : IV
    const sigma = S * vol * Math.sqrt(DTE / 365)
    return { lower: S - sigma, upper: S + sigma, sigma }
  }

  // Probability of touch (not just profit): chance spot breaches a strike before expiry.
  // Approximation: 2 * (1 - N(d)) where d = |ln(spot/strike)| / (vol * sqrt(T)) for OTM strikes.
  // For ITM strikes, uses the complementary formulation.
  function probabilityOfTouch(spot, strike, years, vol, rate = CONFIG.RISK_FREE_RATE) {
    if (
      !Number.isFinite(spot) ||
      !Number.isFinite(strike) ||
      !Number.isFinite(years) ||
      !Number.isFinite(vol) ||
      spot <= 0 ||
      strike <= 0 ||
      vol <= 0 ||
      years <= 0
    )
      return null
    const sigmaTime = vol * Math.sqrt(Math.max(0.001, years))
    const d = Math.abs(Math.log(spot / strike)) / sigmaTime
    // Probability of ever touching = 2 * (1 - N(d)) for OTM; capped at [0.1, 99.9]
    const touchProb = 2 * (1 - normalCdf(d)) * 100
    return Math.min(99.9, Math.max(0.1, touchProb))
  }

  // Indian options cost model: brokerage ₹20/order, STT sell-side by trade-date era
  // (options 0.0625% pre-Oct-2024, 0.10% to Mar-2026, 0.15% from Apr-2026; futures lower — see sttRatesForDate),
  // exchange 0.03553% incl. IPFT, SEBI ₹10/cr, stamp 0.003% (buy side premium), GST 18% on brokerage+exchange+SEBI.
  // Pass options.asOf (trade date) for historical backtests; omit for current rates.
  // Returns per-leg and total costs for both entry and exit.
  function computeStrategyCosts(legs, lotSize = CONFIG.LOT_SIZE, premiums = null, options = {}) {
    // adjust93 (L3): validate instead of silently costing garbage — a
    // negative/NaN premium used to produce negative STT/exchange, an
    // invalid lot fell back to CONFIG, missing entryPrice costed as 0.
    if (!Array.isArray(legs)) throw new Error('computeStrategyCosts: legs must be an array.')
    const opts93 = options || {}
    if (!(Number(lotSize) > 0) || !Number.isFinite(Number(lotSize)))
      throw new Error('computeStrategyCosts: lotSize must be a positive number.')
    if (
      opts93.brokerage !== undefined &&
      !(Number.isFinite(Number(opts93.brokerage)) && Number(opts93.brokerage) >= 0)
    )
      throw new Error('computeStrategyCosts: brokerage must be a nonnegative number.')
    if (
      opts93.asOf !== undefined &&
      opts93.asOf !== null &&
      opts93.asOf !== '' &&
      !parseDateToIso(opts93.asOf)
    )
      throw new Error('computeStrategyCosts: asOf must be a valid trade date.')
    if (
      premiums !== null &&
      premiums !== undefined &&
      (!Array.isArray(premiums) || premiums.length !== legs.length)
    )
      throw new Error('computeStrategyCosts: premiums must align 1:1 with legs.')
    legs.forEach((leg, i) => {
      if (!leg || !['BUY', 'SELL'].includes(leg.action) || !['CE', 'PE', 'FUT'].includes(leg.type))
        throw new Error(
          `computeStrategyCosts: leg ${i} needs a valid action (BUY/SELL) and type (CE/PE/FUT).`
        )
      const rawPrem = premiums && premiums[i] !== undefined ? premiums[i] : leg.entryPrice
      if (
        rawPrem === null ||
        rawPrem === undefined ||
        rawPrem === '' ||
        !Number.isFinite(Number(rawPrem)) ||
        Number(rawPrem) < 0 ||
        (leg.type === 'FUT' && !(Number(rawPrem) > 0))
      )
        throw new Error(
          `computeStrategyCosts: leg ${i} premium must be a ${leg.type === 'FUT' ? 'positive traded value' : 'nonnegative premium'} (got ${JSON.stringify(rawPrem)}).`
        )
      if (!(Number(leg.qty) > 0) || !Number.isFinite(Number(leg.qty)))
        throw new Error(`computeStrategyCosts: leg ${i} qty must be positive.`)
      if (leg.type !== 'FUT' && !(Number(leg.strike) > 0))
        throw new Error(`computeStrategyCosts: leg ${i} strike must be positive.`)
    })
    options = opts93
    const BROKERAGE_PER_ORDER =
      options.brokerage !== undefined ? Number(options.brokerage) : FEES.brokeragePerOrder
    const STT_RATES = sttRatesForDate(options.asOf)
    const EXCHANGE_RATE = FEES.exchange
    const SEBI_PER_CR = FEES.sebiPerCrore
    const STAMP_RATE = FEES.stampDuty
    const GST_RATE = FEES.gst

    const lots = Number(lotSize)
    const legCosts = legs.map((leg, i) => {
      const premium =
        premiums && premiums[i] !== undefined ? Number(premiums[i]) : Number(leg.entryPrice)
      const qty = Number(leg.qty)
      const contractValue = premium * qty * lots
      const isBuy = leg.action === 'BUY'

      // Brokerage: ₹20 per order (per leg per side)
      const brokerage = BROKERAGE_PER_ORDER

      // STT: sell side only; options on premium, futures on traded value (leg.entryPrice)
      const sttRate = leg.type === 'FUT' ? STT_RATES.futuresSell : STT_RATES.optionsSell
      const stt = isBuy ? 0 : contractValue * sttRate

      // Exchange: options 0.03553% of premium turnover incl. IPFT; futures
      // 0.00183% of traded value (same contractValue base, much lower rate).
      const exchange = contractValue * (leg.type === 'FUT' ? FEES.exchangeFutures : EXCHANGE_RATE)

      // SEBI: ₹10 per crore
      const sebi = (contractValue / 10000000) * SEBI_PER_CR

      // Stamp duty: buy side only — options 0.003% of premium, futures 0.002% of value
      const stamp = isBuy
        ? contractValue * (leg.type === 'FUT' ? FEES.stampFutures : STAMP_RATE)
        : 0

      // GST: 18% on (brokerage + exchange + SEBI)
      const gst = (brokerage + exchange + sebi) * GST_RATE

      const total = brokerage + stt + exchange + sebi + stamp + gst

      return {
        legIndex: i,
        action: leg.action,
        type: leg.type,
        strike: Number(leg.strike),
        premium,
        qty,
        contractValue,
        brokerage,
        stt,
        exchange,
        sebi,
        stamp,
        gst,
        total,
        netPremium: isBuy ? -(premium * qty * lots + total) : premium * qty * lots - total,
      }
    })

    const totals = legCosts.reduce(
      (acc, c) => ({
        brokerage: acc.brokerage + c.brokerage,
        stt: acc.stt + c.stt,
        exchange: acc.exchange + c.exchange,
        sebi: acc.sebi + c.sebi,
        stamp: acc.stamp + c.stamp,
        gst: acc.gst + c.gst,
        total: acc.total + c.total,
        netPremium: acc.netPremium + c.netPremium,
      }),
      { brokerage: 0, stt: 0, exchange: 0, sebi: 0, stamp: 0, gst: 0, total: 0, netPremium: 0 }
    )

    return { legCosts, totals }
  }

  // Rough SPAN-style margin estimate for NIFTY option selling.
  // For defined-risk spreads: margin ≈ (max loss per lot) × lots + SPAN buffer.
  // For naked sells: margin ≈ (spot × lotSize × margin%) − premium received.
  function estimateMargin(legs, spot, lotSize = CONFIG.LOT_SIZE) {
    if (!Array.isArray(legs) || !legs.length)
      return {
        spnMargin: 0,
        exposureMargin: 0,
        totalMargin: 0,
        netCreditPerLot: 0,
        marginToCreditRatio: null,
      }
    // Unreadable quantities or premiums count as the 1-lot / no-credit case,
    // which can only raise the estimate, never as NaN.
    legs = legs
      .filter((l) => l && typeof l === 'object')
      .map((l) => ({
        ...l,
        qty: Math.abs(Number(l.qty)) > 0 && Number.isFinite(Number(l.qty)) ? l.qty : 1,
        entryPrice: Number.isFinite(Number(l.entryPrice)) ? l.entryPrice : 0,
      }))
    const lots =
      Number(lotSize) > 0 && Number.isFinite(Number(lotSize)) ? Number(lotSize) : CONFIG.LOT_SIZE
    const s =
      Number(spot) > 0 && Number.isFinite(Number(spot)) ? Number(spot) : CONFIG.FALLBACK_SPOT

    // Separate sells and buys (options only — a future's entry price is
    // not a premium, so futures never enter the credit math below).
    const optLegs = legs.filter((l) => l.type !== 'FUT')
    const futLegs = legs.filter((l) => l.type === 'FUT')
    const sells = optLegs.filter((l) => l.action === 'SELL')
    const buys = optLegs.filter((l) => l.action === 'BUY')

    // Net premium per lot (options only)
    let netCreditPerLot = 0
    optLegs.forEach((l) => {
      const premium = Number(l.entryPrice || 0) * Number(l.qty || 1)
      if (l.action === 'SELL') netCreditPerLot += premium
      else netCreditPerLot -= premium
    })

    // For naked short straddle/strangle: SPAN ≈ (spot × lotSize × 15%) − credit
    // For spreads: margin ≈ max loss per leg set × lots
    let margin = 0
    // adjust93 (M1): SPAN charges the HEAVIER side of a naked strangle/
    // straddle, not CE+PE summed (summing doubled a 1x1 strangle).
    const sellQty = Math.max(
      sells.filter((l) => l.type === 'CE').reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0),
      sells.filter((l) => l.type === 'PE').reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0)
    )
    const netShortQty = (type) =>
      optLegs
        .filter((l) => l.type === type)
        .reduce((n, l) => n + (l.action === 'SELL' ? 1 : -1) * Math.abs(Number(l.qty || 1)), 0)

    if (sells.length > 0 && buys.length === 0) {
      // Naked selling: worst case = (strike − 0) × lots for puts, or unlimited for calls
      // Use conservative: ATM strike × lotSize × 12% (typical SPAN for NIFTY naked)
      const atm = Math.round(s / CONFIG.STRIKE_STEP) * CONFIG.STRIKE_STEP
      const nakedMargin = atm * lots * Math.max(1, sellQty) * 0.12 // 12% of notional per net short lot
      margin = Math.max(0, nakedMargin - netCreditPerLot * lots)
    } else if (sells.length > 0 && buys.length > 0) {
      // Defined risk: compute max loss from payoff
      // Rough estimate: (wing width − net credit) × lots
      const st = computePayoffStats({ legs, lotSize: lots, spot: s, years: 7 / 365 })
      if (st && Number.isFinite(st.maxLoss)) {
        const atmCap = Math.round(s / CONFIG.STRIKE_STEP) * CONFIG.STRIKE_STEP
        const grossHeavier = Math.max(
          sells
            .filter((l) => l.type === 'CE')
            .reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0),
          sells.filter((l) => l.type === 'PE').reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0)
        )
        const nakedEquiv = Math.max(
          0,
          atmCap * lots * Math.max(1, grossHeavier) * 0.12 - Math.max(0, netCreditPerLot) * lots
        )
        margin = Math.min(Math.max(0, -st.maxLoss), nakedEquiv) // defined SPAN never above naked equivalent
      } else {
        // Loss is unbounded (e.g. unhedged short call leg): scale the naked heuristic by net short tail qty
        const atm = Math.round(s / CONFIG.STRIKE_STEP) * CONFIG.STRIKE_STEP
        const tailQty = Math.max(Math.max(0, netShortQty('CE')), Math.max(0, netShortQty('PE'))) // heavier side (M1)
        margin = Math.max(0, atm * lots * Math.max(1, tailQty) * 0.12 - netCreditPerLot * lots)
      }
    } else {
      // Long-only: premium paid is the max loss
      margin = Math.abs(netCreditPerLot) * lots
    }

    // Futures legs: SPAN-style margin ~12% of notional per lot, on top of
    // any options margin (a future's risk is linear and uncapped, and its
    // entry price is not a premium, so the branches above cannot price it).
    if (futLegs.length) {
      const futNotional = futLegs.reduce(
        (sum, l) => sum + Math.abs(Number(l.qty || 1)) * s * lots,
        0
      )
      margin += futNotional * 0.12
    }

    // Exposure margin (typically 3-5% for index options): only on short/futures
    // exposure, scaled by lots at risk; long-only books need none beyond premium.
    // Units are the GROSS short quantity on the heavier side, not the net:
    // netting made an iron condor's exposure 0 (short CE 1 + long CE 1 net to
    // zero) so its margin read as bare max loss with no exposure component
    // (Phase A R-13, 12 Dec 2026). Brokers charge exposure on the short side
    // of a spread; the long wing caps SPAN, it does not erase exposure.
    const futQty = futLegs.reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0)
    const grossShortQty = (type) =>
      sells.filter((l) => l.type === type).reduce((n, l) => n + Math.abs(Number(l.qty || 1)), 0)
    const sideUnits = (type) =>
      Math.min(
        grossShortQty(type),
        Math.max(grossShortQty(type) > 0 ? 1 : 0, Math.max(0, netShortQty(type)))
      )
    const exposureUnits = Math.max(sideUnits('CE'), sideUnits('PE'), futQty)
    const exposureMargin = exposureUnits > 0 ? s * lots * 0.03 * exposureUnits : 0
    return {
      spnMargin: Math.round(margin),
      exposureMargin: Math.round(exposureMargin),
      totalMargin: Math.round(margin + exposureMargin),
      netCreditPerLot: Math.round(netCreditPerLot),
      marginToCreditRatio:
        netCreditPerLot > 0 ? (margin + exposureMargin) / (netCreditPerLot * lots) : null,
    }
  }

  // Validate a multi-leg strategy for risk, margin, and cost sanity.
  // Returns { valid, warnings, errors, riskScore (0-100) }.
  function validateStrategy(legs, spot, lotSize = CONFIG.LOT_SIZE) {
    const warnings = []
    const errors = []
    let riskScore = 100

    if (!Array.isArray(legs) || legs.length === 0) {
      errors.push('Strategy has no legs.')
      return { valid: false, warnings, errors, riskScore: 0 }
    }

    const s = Number(spot) || CONFIG.FALLBACK_SPOT
    // Net-quantity check: a sell is only naked if, at the extreme strike for
    // its type, the net position is still short. Per-leg checks wrongly flag
    // spreads such as SELL CE +3300 / BUY CE +2700, where the long leg below
    // caps the loss (net CE quantity at the top strike is 0, slope 0).
    // For CE, walk strikes high to low and track net long qty (BUY +qty,
    // SELL -qty); risk is unlimited only if net qty is negative above the
    // highest strike. For PE, walk low to high; unlimited only if net qty
    // is negative below the lowest strike.
    const netQtyAtExtreme = (type) => {
      const byStrike = new Map()
      legs
        .filter((l) => l.type === type)
        .forEach((l) => {
          const k = Number(l.strike)
          byStrike.set(
            k,
            (byStrike.get(k) || 0) + (l.action === 'BUY' ? Number(l.qty || 1) : -Number(l.qty || 1))
          )
        })
      const strikes = [...byStrike.keys()].sort((a, b) => a - b)
      if (!strikes.length) return 0
      if (type === 'CE') {
        let net = 0
        for (let i = strikes.length - 1; i >= 0; i--) net += byStrike.get(strikes[i])
        return net // net long qty above the highest CE strike
      }
      let net = 0
      for (let i = 0; i < strikes.length; i++) net += byStrike.get(strikes[i])
      return net // net long qty below the lowest PE strike
    }
    const nakedSells = []
    if (netQtyAtExtreme('CE') < 0) {
      const topCeSell = legs
        .filter((l) => l.action === 'SELL' && l.type === 'CE')
        .sort((a, b) => Number(b.strike) - Number(a.strike))[0]
      if (topCeSell) nakedSells.push(topCeSell)
    }
    if (netQtyAtExtreme('PE') < 0) {
      const lowPeSell = legs
        .filter((l) => l.action === 'SELL' && l.type === 'PE')
        .sort((a, b) => Number(a.strike) - Number(b.strike))[0]
      if (lowPeSell) nakedSells.push(lowPeSell)
    }

    // Check for undefined risk (naked calls especially)
    const nakedCalls = nakedSells.filter((l) => l.type === 'CE')
    if (nakedCalls.length > 0) {
      errors.push(
        `Naked Call sell(s) detected at strike(s): ${nakedCalls.map((l) => l.strike).join(', ')}. Unlimited risk.`
      )
      riskScore -= 40
    }
    const nakedPuts = nakedSells.filter((l) => l.type === 'PE')
    if (nakedPuts.length > 0) {
      warnings.push(
        `Naked Put sell(s) detected at strike(s): ${nakedPuts.map((l) => l.strike).join(', ')}. Large downside risk.`
      )
      riskScore -= 15
    }

    // Check for zero-priced legs
    const unpriced = legs.filter(
      (l) => !Number.isFinite(Number(l.entryPrice)) || Number(l.entryPrice) <= 0
    )
    if (unpriced.length > 0) {
      warnings.push(
        `${unpriced.length} leg(s) missing entry price. Payoff/POP estimates may be inaccurate.`
      )
      riskScore -= 10
    }

    // Check leg count
    if (legs.length > 24) {
      warnings.push(
        `High leg count (${legs.length}). Execution complexity and costs increase significantly.`
      )
      riskScore -= 10
    }

    // Check for excessive width
    const allStrikes = legs.map((l) => Number(l.strike)).filter((n) => Number.isFinite(n))
    if (allStrikes.length > 1) {
      const width = Math.max(...allStrikes) - Math.min(...allStrikes)
      const widthPct = (width / s) * 100
      if (widthPct > 15) {
        warnings.push(
          `Wide strike range (${widthPct.toFixed(1)}% of spot). Lower capital efficiency.`
        )
        riskScore -= 5
      }
    }

    // Margin check
    const margin = estimateMargin(legs, s, lotSize)
    if (margin.marginToCreditRatio && margin.marginToCreditRatio > 10) {
      warnings.push(
        `Margin-to-credit ratio ${margin.marginToCreditRatio.toFixed(1)}x. Low return on margin.`
      )
      riskScore -= 10
    }

    return {
      valid: errors.length === 0,
      warnings,
      errors,
      riskScore: Math.max(0, Math.min(100, riskScore)),
      margin,
    }
  }

  // ── Scenario / risk helpers (enhance2, 12 Dec 2026) ─────────────────────
  // Pure math behind the classic builder's Scenario & Risk panel and the
  // Monte Carlo rewrite. Everything here is a MODEL estimate (Black-Scholes,
  // r = CONFIG.RISK_FREE_RATE) except payoffAt at years<=0, which is exact
  // expiry intrinsic. Callers label pre-expiry cells "~model".

  // P/L of a leg list marked at `spot` with `yearsList[i]` years left on leg i
  // (a scalar applies to every leg). Legs without a usable entry price make
  // the whole mark null — never silently zero.
  function modelPnlAt(legs, spot, lotSize, vol, yearsList) {
    if (!Array.isArray(legs) || !legs.length) return null
    if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(lotSize) || lotSize <= 0)
      return null
    let total = 0
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]
      const entry = Number(leg && leg.entryPrice)
      if (
        !leg ||
        leg.entryPrice === null ||
        leg.entryPrice === undefined ||
        !Number.isFinite(entry)
      )
        return null
      const qty = Number(leg.qty)
      if (!Number.isFinite(qty) || qty === 0) return null
      const years = Array.isArray(yearsList) ? Number(yearsList[i]) : Number(yearsList)
      if (!Number.isFinite(years)) return null
      const mark =
        leg.type === 'FUT'
          ? spot
          : optionModelPrice(leg.type, spot, Number(leg.strike), Math.max(0, years), vol)
      if (mark === null || !Number.isFinite(mark)) return null
      total += (leg.action === 'BUY' ? mark - entry : entry - mark) * qty * lotSize
    }
    return total
  }

  // Net premium (credit positive) of a leg list at caller-supplied prices
  // (mid / LTP / bid-ask-worst). Any missing price -> null.
  function netPremiumAt(legs, prices, lotSize) {
    if (!Array.isArray(legs) || !Array.isArray(prices) || legs.length !== prices.length) return null
    if (!Number.isFinite(lotSize) || lotSize <= 0) return null
    let total = 0
    for (let i = 0; i < legs.length; i++) {
      const price = prices[i] === null || prices[i] === undefined ? NaN : Number(prices[i])
      const qty = Number(legs[i] && legs[i].qty)
      if (!Number.isFinite(price) || price < 0 || !Number.isFinite(qty) || qty === 0) return null
      if (legs[i].type === 'FUT') continue // futures entry spot is not option premium
      total += (legs[i].action === 'SELL' ? 1 : -1) * price * qty * lotSize
    }
    return total
  }

  // Distribution of ACTUAL absolute moves over ~horizonDays calendar days in
  // an observed daily-close series [{iso, spot}] (no interpolation: each start
  // pairs with the first observation on/after start+horizon, and pairs whose
  // actual span exceeds horizon+10 days — a data gap — are dropped).
  // bandPct (optional): share of moves that stayed within ±bandPct.
  function realizedMoveStats(series, horizonDays, bandPct) {
    const rows = (Array.isArray(series) ? series : [])
      .filter((o) => o && o.iso && Number.isFinite(Number(o.spot)) && Number(o.spot) > 0)
      .map((o) => ({ t: Date.parse(o.iso + 'T00:00:00Z'), spot: Number(o.spot) }))
      .filter((o) => Number.isFinite(o.t))
      .sort((a, b) => a.t - b.t)
    const horizon = Number(horizonDays)
    if (rows.length < 2 || !Number.isFinite(horizon) || horizon <= 0) return null
    const moves = []
    let j = 0
    for (let i = 0; i < rows.length; i++) {
      if (j < i + 1) j = i + 1
      while (j < rows.length && (rows[j].t - rows[i].t) / 86400000 < horizon) j++
      if (j >= rows.length) break
      const span = (rows[j].t - rows[i].t) / 86400000
      if (span > horizon + 10) continue
      moves.push(Math.abs(rows[j].spot / rows[i].spot - 1) * 100)
    }
    if (!moves.length) return null
    const sorted = [...moves].sort((a, b) => a - b)
    const pct = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
    const band = Number(bandPct)
    return {
      count: moves.length,
      meanAbsPct: moves.reduce((a, b) => a + b, 0) / moves.length,
      medianAbsPct: pct(0.5),
      p90AbsPct: pct(0.9),
      maxAbsPct: sorted[sorted.length - 1],
      shareWithinBandPct:
        Number.isFinite(band) && band > 0
          ? (moves.filter((m) => m <= band).length / moves.length) * 100
          : null,
      // 2%-wide buckets of |move| for a text histogram.
      histogram: (() => {
        const buckets = []
        // `<=`: a largest move of exactly 4% belongs in 4–6%, not in no bucket.
        for (let lo = 0; lo <= sorted[sorted.length - 1]; lo += 2) {
          buckets.push({ lo, hi: lo + 2, count: moves.filter((m) => m >= lo && m < lo + 2).length })
        }
        return buckets
      })(),
    }
  }

  // Annualised historical (realised) vol from the last `window` close-to-close
  // log returns of a spot series (numbers or {spot} rows). Null if too short.
  function historicalVol(series, window) {
    const spots = (Array.isArray(series) ? series : [])
      .map((o) => Number(o && typeof o === 'object' ? o.spot : o))
      .filter((v) => Number.isFinite(v) && v > 0)
    const w = Math.floor(Number(window))
    if (!Number.isFinite(w) || w < 5 || spots.length < w + 1) return null
    const tail = spots.slice(-(w + 1))
    const rets = []
    for (let i = 1; i < tail.length; i++) rets.push(Math.log(tail[i] / tail[i - 1]))
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length
    const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (rets.length - 1)
    return Math.sqrt(variance * 252)
  }

  // Lots affordable under three separate caps. Denominators that are missing,
  // zero or unbounded (maxLossPerSet null) yield null for that cap — never a
  // fabricated lot count. All inputs are per-set (one template unit) rupees.
  function positionSizing({
    capital,
    marginPerSet,
    maxLossPerSet,
    drawdownPerSet,
    riskPct,
    ddPct,
  } = {}) {
    const cap = Number(capital)
    if (!Number.isFinite(cap) || cap <= 0) return null
    const lotsBy = (perSet, budget) => {
      const d = Number(perSet)
      return Number.isFinite(d) && d > 0 && Number.isFinite(budget) && budget > 0
        ? Math.floor(budget / d)
        : null
    }
    const risk = Number(riskPct)
    const dd = Number(ddPct)
    // Capital needed to size exactly 1 set under each cap, so a 0-set
    // binding cap can explain itself instead of dead-ending (enhance3).
    const capitalForOne = (perSet, pct) => {
      const d = Number(perSet)
      if (!Number.isFinite(d) || d <= 0) return null
      if (pct === null) return d // margin cap: capital must cover margin
      return Number.isFinite(pct) && pct > 0 ? d / (pct / 100) : null
    }
    return {
      byMargin: lotsBy(marginPerSet, cap),
      byMaxLoss: lotsBy(
        maxLossPerSet,
        Number.isFinite(risk) && risk > 0 ? (cap * risk) / 100 : NaN
      ),
      byDrawdown: lotsBy(drawdownPerSet, Number.isFinite(dd) && dd > 0 ? (cap * dd) / 100 : NaN),
      capitalForOneSet: {
        byMargin: capitalForOne(marginPerSet, null),
        byMaxLoss: capitalForOne(maxLossPerSet, risk),
        byDrawdown: capitalForOne(drawdownPerSet, dd),
      },
    }
  }

  // Path Monte Carlo with daily steps. Spot follows GBM at drift r (6.5%);
  // each path draws ONE vol from the chosen scenario (labelled honestly in
  // the UI — these are vol scenarios, not GARCH/mean-reversion path models)
  // and the position is Black-Scholes-marked at that vol on every step, so
  // the horizon P/L carries time value (the old engine valued expiry
  // intrinsic at any horizon). Touch/P50 statistics are "within the
  // simulated horizon". rng is injectable for tests.
  function simulatePaths({
    legs,
    spot,
    lotSize,
    baseVol,
    days,
    sims,
    yearsToExpiry,
    ptTarget,
    stopTarget,
    breakevens,
    shortStrikes,
    volModel,
    rng,
  } = {}) {
    const rand = typeof rng === 'function' ? rng : Math.random
    const nSims = Math.floor(Number(sims))
    const nDays = Math.floor(Number(days))
    if (
      !Array.isArray(legs) ||
      !legs.length ||
      !(spot > 0) ||
      !(lotSize > 0) ||
      !(baseVol > 0) ||
      !Number.isFinite(nSims) ||
      nSims < 1 ||
      !Number.isFinite(nDays) ||
      nDays < 1
    )
      return null
    const years0raw = legs.map((leg, i) => {
      const y = Array.isArray(yearsToExpiry) ? Number(yearsToExpiry[i]) : Number(yearsToExpiry)
      return Number.isFinite(y) ? Math.max(0, y) : 0
    })
    const years0 = years0raw
    const capDays36 = Math.max(
      1,
      Math.floor(Math.min(...years0raw.filter((y) => y > 0).concat([nDays / 365.25])) * 365.25)
    )
    const simDays36 = Math.min(nDays, capDays36) // never simulate past nearest expiry
    const pt = Number(ptTarget)
    const stop = Number(stopTarget)
    const bes = (Array.isArray(breakevens) ? breakevens : []).filter(Number.isFinite)
    const shorts = (Array.isArray(shortStrikes) ? shortStrikes : []).filter(Number.isFinite)
    const volForPath = () => {
      if (volModel === 'vol_jitter') return Math.max(0.03, baseVol + (rand() - 0.5) * 0.05)
      if (volModel === 'vol_up') return baseVol + rand() * 0.05
      if (volModel === 'vol_regime') {
        const regimes = [0.12, 0.18, 0.25, 0.35]
        return regimes[Math.floor(rand() * regimes.length)] * (baseVol / 0.15)
      }
      return baseVol
    }
    const results = []
    let ptHits = 0,
      stopHits = 0,
      beTouches = 0,
      shortTouches = 0
    const ptDays = []
    const dt = 1 / 365.25
    for (let s = 0; s < nSims; s++) {
      const vol = volForPath()
      let px = spot
      let ptDay = null,
        stopHit = false,
        beTouch = false,
        shortTouch = false
      let pnl = modelPnlAt(legs, px, lotSize, vol, years0)
      if (pnl === null) return null
      for (let d = 1; d <= simDays36; d++) {
        const z = normalInv(Math.min(0.999999, Math.max(1e-6, rand())))
        px *= Math.exp((CONFIG.RISK_FREE_RATE - 0.5 * vol * vol) * dt + vol * Math.sqrt(dt) * z)
        if (!beTouch && bes.length) {
          beTouch = bes.some((be) => (spot <= be && px >= be) || (spot >= be && px <= be))
        }
        if (!shortTouch && shorts.length) {
          shortTouch = shorts.some((k) => (spot <= k && px >= k) || (spot >= k && px <= k))
        }
        const yearsLeft = years0.map((y) => Math.max(0, y - d * dt))
        pnl = modelPnlAt(legs, px, lotSize, vol, yearsLeft)
        if (pnl === null) return null
        if (ptDay === null && Number.isFinite(pt) && pt > 0 && pnl >= pt) ptDay = d
        if (!stopHit && Number.isFinite(stop) && stop < 0 && pnl <= stop) stopHit = true
      }
      results.push(pnl)
      if (ptDay !== null) {
        ptHits++
        ptDays.push(ptDay)
      }
      if (stopHit) stopHits++
      if (beTouch) beTouches++
      if (shortTouch) shortTouches++
    }
    ptDays.sort((a, b) => a - b)
    return {
      results,
      sims: nSims,
      days: simDays36,
      probPtPct: Number.isFinite(pt) && pt > 0 ? (ptHits / nSims) * 100 : null,
      medianDaysToPt: ptDays.length ? ptDays[Math.floor(ptDays.length / 2)] : null,
      probStopPct: Number.isFinite(stop) && stop < 0 ? (stopHits / nSims) * 100 : null,
      probTouchBreakevenPct: bes.length ? (beTouches / nSims) * 100 : null,
      probTouchShortPct: shorts.length ? (shortTouches / nSims) * 100 : null,
    }
  }

  // ── Strike optimizer + roll comparator helpers (enhance4, 12 Dec 2026) ──
  // Pure candidate generation / scoring / roll construction. Every number
  // these produce is a MODEL estimate at the caller's current spot/IV (or a
  // live-chain price the caller supplies via priceFor) — never a backtest
  // result. The UI labels them as such; validated card figures apply only
  // to a card's exact strikes and are never carried onto altered strikes.

  const cloneLeg = (leg, patch) => ({
    action: leg.action,
    type: leg.type,
    strike: Number(leg.strike),
    qty: Number(leg.qty) || 1,
    expiry: leg.expiry || null,
    ...(leg.entryPrice !== undefined ? { entryPrice: leg.entryPrice } : {}),
    ...(patch || {}),
  })

  // Tail shape from net quantities at the extremes (same netting rule as
  // validateStrategy): upside is unlimited when the net CE/FUT position
  // above the highest strike is short; downside is "unlimited" (naked-put
  // convention — loss grows to strike×qty as spot → 0) when the net PE/FUT
  // position below the lowest strike is short. A long FUT is uncapped
  // downside, a short FUT uncapped upside.
  function tailRisk(legs, yearsList) {
    const list = Array.isArray(legs) ? legs : []
    let yrs = list.map((l, i) => {
      const y = Array.isArray(yearsList) ? Number(yearsList[i]) : NaN
      return Number.isFinite(y) ? y : null
    })
    // adjust93: without yearsList, derive segment tenors from leg expiry
    // strings — a front hedge must not net the main tail forever.
    if (yrs.every((y) => y === null)) {
      const times93 = list.map((l) => expiryTime92(l && l.expiry))
      const min93 = times93.filter((t) => t !== null).length
        ? Math.min(...times93.filter((t) => t !== null))
        : null
      if (min93 !== null)
        yrs = times93.map((t) => (t === null ? null : (t - min93) / 86400000 / 365))
    }
    // Callers compute years per leg from the clock, so legs sharing an expiry
    // can differ by a few milliseconds. Under an hour apart is one expiry.
    const HOUR = 1 / (24 * 365)
    const cuts = yrs
      .filter((y) => y !== null)
      .sort((a, b) => a - b)
      .filter((y, i, all) => i === 0 || y - all[i - 1] > HOUR)
    // Every leg is open until the first expiry; after each expiry, only the
    // later ones (or those of unknown tenor) remain. All of these must be safe.
    const segments = [
      list,
      ...(cuts.length > 1
        ? cuts.map((c) => list.filter((l, i) => yrs[i] === null || yrs[i] > c + HOUR))
        : []),
    ]
    let up = false,
      down = false
    for (const seg of segments) {
      const net = (type) =>
        seg
          .filter((l) => l && l.type === type)
          .reduce((n, l) => n + (l.action === 'BUY' ? 1 : -1) * Math.abs(Number(l.qty) || 1), 0)
      if (net('CE') + net('FUT') < 0) up = true
      if (net('PE') - net('FUT') < 0) down = true
    }
    return {
      upsideUnlimited: up,
      downsideUnlimited: down,
      get defined() {
        return !this.upsideUnlimited && !this.downsideUnlimited
      },
    }
  }

  // Candidate strike sets for the optimizer. Leg sides/types/qty/expiries
  // are preserved; only strikes move. Grid (stated in the UI, capped):
  //   - <= 3 distinct (type, strike) groups: each group shifted
  //     independently over ±range in 50-pt steps (legs sharing a strike
  //     move together) — at most 21^3 = 9,261 sets at ±500.
  //   - > 3 groups: structured parameters — shift-all over ±range in
  //     100-pt steps × widen/narrow (CE +w, PE −w) over ±range in 50-pt
  //     steps — at most 11 × 21 = 231 sets at ±500.
  // FUT legs never move (their "strike" is the spot reference).
  // Guardrails: a candidate is rejected when it collapses or inverts the
  // strike ordering within a type (wings must stay outside shorts — the
  // ordering of distinct strikes is preserved strictly), when any strike
  // leaves the positive 50-pt grid, or when a defined-risk original would
  // become undefined. Duplicates are removed; the original (all-zero
  // shift) is always present and flagged isOriginal.
  // Every "buy 1 call, sell 2 to 5 higher" on round-hundred strikes above spot.
  function ratioCandidates(spot, expiry, sold = [2, 3, 4, 5], hedge = 0, type = 'CE') {
    const candidates = []
    const put = type === 'PE'
    const way = put ? -1 : 1
    const first = put ? Math.floor(spot / 100) * 100 : Math.ceil(spot / 100) * 100
    const inside = (k) => way * (k - spot * (1 + way * 0.12)) < 0
    for (let near = first; inside(near); near += way * 100)
      for (let far = near + way * 100; inside(far); far += way * 100)
        for (const qty of sold)
          candidates.push({
            legs: [
              { action: 'BUY', type, strike: near, qty: 1, expiry },
              { action: 'SELL', type, strike: far, qty, expiry },
              ...(hedge
                ? [{ action: 'BUY', type, strike: far + way * hedge, qty: qty - 1, expiry }]
                : []),
            ],
            label: `1:${qty} ${put ? 'put' : 'call'} ratio${hedge ? `, hedged ${hedge} ${put ? 'lower' : 'higher'}` : ''}`,
            isOriginal: false,
          })
    const grid = `buy 1 ${put ? 'put' : 'call'}, sell ${sold.length > 1 ? '2–5' : sold[0]} ${put ? 'lower' : 'higher'}${hedge ? `, buy one fewer ${hedge} ${put ? 'below' : 'above'} those` : ''}, round-hundred strikes`
    return { candidates, grid, considered: candidates.length, rejected: 0 }
  }

  function optimizerCandidates(legs, options) {
    const opts = options || {}
    const range = Math.min(1500, Math.max(50, Math.round((Number(opts.range) || 500) / 50) * 50))
    const maxCandidates = Math.max(1, Math.floor(Number(opts.maxCandidates) || 10000))
    const src = (Array.isArray(legs) ? legs : []).filter((l) => l && l.type)
    if (!src.length) return { candidates: [], grid: 'none', considered: 0, rejected: 0 }
    const optLegs = src.filter((l) => l.type !== 'FUT')
    const groups = []
    const groupOf = new Map()
    // adjust93: group by (type, strike, EXPIRY) — a calendar's front and
    // back legs at one strike are different contracts and must be able
    // to move independently; grouping by strike alone forced them together.
    const groupKey93 = (leg) => leg.type + '|' + Number(leg.strike) + '|' + (leg.expiry || '')
    optLegs.forEach((leg) => {
      const key = groupKey93(leg)
      if (!groupOf.has(key)) {
        groupOf.set(key, groups.length)
        groups.push({ type: leg.type, strike: Number(leg.strike), expiry: leg.expiry || null })
      }
    })
    const originalTail = tailRisk(src)
    const seen = new Set()
    const candidates = []
    let considered = 0,
      rejected = 0
    const accept = (shiftForLeg, label) => {
      considered++
      if (candidates.length >= maxCandidates) {
        rejected++
        return
      }
      const candLegs = src.map((leg) =>
        leg.type === 'FUT'
          ? cloneLeg(leg)
          : cloneLeg(leg, { strike: Number(leg.strike) + shiftForLeg(leg), entryPrice: undefined })
      )
      candLegs.forEach((l) => {
        if (l.entryPrice === undefined) delete l.entryPrice
      })
      // adjust93 (L1): the original itself is always kept, even off-grid
      // or inverted — it is the existing position, not a proposal.
      const isOrig93 = candLegs.every(
        (l, i) => l.type === 'FUT' || l.strike === Number(src[i].strike)
      )
      // Positive 50-pt grid.
      if (
        !isOrig93 &&
        candLegs.some((l) => l.type !== 'FUT' && (!(l.strike > 0) || l.strike % 50 !== 0))
      ) {
        rejected++
        return
      }
      // Strict strike-order preservation within each (type, expiry) —
      // front/back calendar strikes may cross, same-expiry wings may not.
      for (const type of ['CE', 'PE']) {
        const expiries93 = [
          ...new Set(optLegs.filter((l) => l.type === type).map((l) => l.expiry || '')),
        ]
        for (const exp93 of expiries93) {
          const orig = [
            ...new Set(
              optLegs
                .filter((l) => l.type === type && (l.expiry || '') === exp93)
                .map((l) => Number(l.strike))
            ),
          ].sort((a, b) => a - b)
          const mapped = orig.map((k) => {
            const leg = optLegs.find(
              (l) => l.type === type && Number(l.strike) === k && (l.expiry || '') === exp93
            )
            return k + shiftForLeg(leg)
          })
          for (let i = 1; i < mapped.length; i++) {
            if (!isOrig93 && !(mapped[i] > mapped[i - 1])) {
              rejected++
              return
            }
          }
        }
      }
      // Defined-risk originals stay defined.
      if (!isOrig93 && originalTail.defined && !tailRisk(candLegs).defined) {
        rejected++
        return
      }
      const key = candLegs
        .map((l) => l.action + l.type + l.strike + 'x' + l.qty + '@' + (l.expiry || ''))
        .join(',')
      if (seen.has(key)) {
        rejected++
        return
      }
      seen.add(key)
      const isOriginal = candLegs.every(
        (l, i) => l.type === 'FUT' || l.strike === Number(src[i].strike)
      )
      candidates.push({ legs: candLegs, label, isOriginal })
    }
    let grid
    if (groups.length <= 3) {
      // Step scales with range so the grid stays <=21 values/axis
      // (<=9,261 sets for 3 groups) even at ±1500.
      const step = range > 1000 ? 150 : range > 500 ? 100 : 50
      grid = `per-strike-group ±${range} in ${step}-pt steps (${groups.length} group${groups.length === 1 ? '' : 's'})`
      const shifts = []
      for (let s = -range; s <= range; s += step) shifts.push(s)
      // adjust93 (L1): 0 must be on the grid (range 750 / step 100 gave
      // -750..-50,50..750 — the original was absent) and walked FIRST
      // so a small maxCandidates cap cannot crowd the original out.
      if (!shifts.includes(0)) shifts.push(0)
      shifts.sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : a - b))
      const walk = (gi, chosen) => {
        if (gi === groups.length) {
          accept(
            (leg) => chosen[groupOf.get(groupKey93(leg))],
            chosen
              .map(
                (s, i) => `${groups[i].type} ${groups[i].strike}${s ? (s > 0 ? '+' : '') + s : ''}`
              )
              .join(' · ')
          )
          return
        }
        shifts.forEach((s) => {
          chosen[gi] = s
          walk(gi + 1, chosen)
        })
      }
      walk(0, [])
    } else {
      grid = `shift-all ±${range} in 100-pt steps × widen/narrow ±${range} in 50-pt steps (CE +w / PE −w)`
      const axis93 = (step93) => {
        const v = []
        for (let x = -range; x <= range; x += step93) v.push(x)
        if (!v.includes(0)) v.push(0)
        return v.sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : a - b))
      }
      for (const shift of axis93(100)) {
        for (const w of axis93(50)) {
          accept(
            (leg) => shift + (leg.type === 'CE' ? w : -w),
            `shift ${shift > 0 ? '+' : ''}${shift} · widen ${w > 0 ? '+' : ''}${w}`
          )
        }
      }
    }
    return { candidates, grid, considered, rejected }
  }

  // ── Adjustment Advisor (adjust1) ──────────────────────────────────
  // Pure classification + trigger math for "what do I do with this
  // position now, based on profit/loss?" Validated management (D1/D4
  // 3x stop, PT50 rows, PR 21-DTE exit, A1/A9/A11 conditional rules)
  // is passed in by the caller via ctx.validated and labelled
  // VALIDATED; every other rule here is a heuristic and labelled
  // "Heuristic — not backtested". Never present heuristic as validated.
  // adjust92: expiry strings arrive as ISO or DD-Mon-YYYY; parse for order.
  function expiryTime92(v) {
    if (!v) return null
    const str = String(v).trim()
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str)
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3])
    m = /^(\d{1,2})[- ]([A-Za-z]{3,9})[- ](\d{4})/.exec(str)
    if (m) {
      const mon = [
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
      ].indexOf(m[2].slice(0, 3).toLowerCase())
      if (mon >= 0) return Date.UTC(+m[3], mon, +m[1])
    }
    const t = Date.parse(str)
    return Number.isFinite(t) ? t : null
  }
  function classifyStructure(legs) {
    const ls = (Array.isArray(legs) ? legs : []).filter(
      (l) => l && (l.type === 'CE' || l.type === 'PE' || l.type === 'FUT')
    )
    if (!ls.length) return 'other'
    const expiries = new Set(ls.map((l) => l.expiry).filter(Boolean))
    if (expiries.size > 1) {
      // adjust92: a long front-expiry hedge over a main-expiry structure
      // (1:4 + weekly hedge) is that structure WITH a hedge, not a
      // calendar — classifying it calendar made the advisor suggest
      // rolling/closing the MAIN short. Only a front SHORT (calendar /
      // diagonal / double-calendar) is a calendar.
      const times = ls.map((l) => expiryTime92(l.expiry)).filter((t) => t !== null)
      if (times.length) {
        const mainT = Math.max(...times)
        const front = ls.filter((l) => {
          const t = expiryTime92(l.expiry)
          return t !== null && t < mainT
        })
        const main = ls.filter((l) => {
          const t = expiryTime92(l.expiry)
          return t === null || t === mainT
        })
        if (
          front.length &&
          main.length &&
          front.every((l) => l.action === 'BUY') &&
          main.some((l) => l.action === 'SELL')
        ) {
          const fam = classifyStructure(main.map((l) => ({ ...l, expiry: undefined })))
          if (fam !== 'other' && fam !== 'calendar') return fam
        }
      }
      return 'calendar'
    }
    if (ls.some((l) => l.type === 'FUT')) return 'directional'
    const q = (type, action) =>
      ls
        .filter((l) => l.type === type && l.action === action)
        .reduce((t, l) => t + (Number(l.qty) || 0), 0)
    const ceB = q('CE', 'BUY'),
      ceS = q('CE', 'SELL'),
      peB = q('PE', 'BUY'),
      peS = q('PE', 'SELL')
    const strikes = (type, action) =>
      ls.filter((l) => l.type === type && l.action === action).map((l) => Number(l.strike))
    // Ratio: one side only, unequal long/short quantities.
    if ((ceB && ceS && !peB && !peS && ceB !== ceS) || (peB && peS && !ceB && !ceS && peB !== peS))
      return 'ratio'
    // adjust93 (L2): butterfly is a real 1-2-1 — three strikes, short
    // body BETWEEN the long wings, body qty = 2x each wing (broken-wing
    // widths allowed). BUY 2x one strike / SELL 2x another is not a fly.
    const fly93 = (type) => {
      const buys = ls.filter((l) => l.type === type && l.action === 'BUY')
      const sells = ls.filter((l) => l.type === type && l.action === 'SELL')
      const bStrikes = [...new Set(buys.map((l) => Number(l.strike)))].sort((a, b) => a - b)
      const sStrikes = [...new Set(sells.map((l) => Number(l.strike)))]
      if (bStrikes.length !== 2 || sStrikes.length !== 1) return false
      const wingQty = bStrikes.map((k) =>
        buys.filter((l) => Number(l.strike) === k).reduce((t, l) => t + (Number(l.qty) || 0), 0)
      )
      const bodyQty = sells.reduce((t, l) => t + (Number(l.qty) || 0), 0)
      return (
        wingQty[0] > 0 &&
        wingQty[0] === wingQty[1] &&
        bodyQty === 2 * wingQty[0] &&
        sStrikes[0] > bStrikes[0] &&
        sStrikes[0] < bStrikes[1]
      )
    }
    if ((fly93('CE') && !peB && !peS) || (fly93('PE') && !ceB && !ceS)) return 'butterfly'
    if (ceS && peS && ceB && peB) {
      // Iron fly / condor only when wings sit OUTSIDE the shorts and
      // each side is quantity-balanced; inverted or ratio-qty mixes
      // fall through to ratio/other instead of wearing a condor label
      // (the advisor's roll-untested-side suggestion assumes this shape).
      const sCe = Math.min(...strikes('CE', 'SELL')),
        sPe = Math.max(...strikes('PE', 'SELL'))
      const wingCe = Math.max(...strikes('CE', 'BUY')),
        wingPe = Math.min(...strikes('PE', 'BUY'))
      const balanced93 = ceB === ceS && peB === peS
      if (balanced93 && wingPe < sPe && wingCe > sCe) {
        if (sCe === sPe) return 'butterfly'
        if (sPe < sCe) return 'condor'
      }
    }
    if (ceS && peS && !ceB && !peB) {
      const sCe = Math.min(...strikes('CE', 'SELL')),
        sPe = Math.max(...strikes('PE', 'SELL'))
      return sCe === sPe ? 'straddle' : 'strangle'
    }
    if (ceB && peB && !ceS && !peS) {
      const bCe = Math.min(...strikes('CE', 'BUY')),
        bPe = Math.max(...strikes('PE', 'BUY'))
      return bCe === bPe ? 'straddle' : 'strangle'
    }
    // adjust92: defined ratio BUY1/SELL4/BUY3 has equal total long/short
    // qty but THREE strikes — it is a (defined) ratio, never a vertical;
    // the vertical suggestion (BUY inside the wing) was harmful. A true
    // vertical is one side, equal qty, exactly two strikes.
    const ceStrikes92 = new Set(ls.filter((l) => l.type === 'CE').map((l) => Number(l.strike)))
    const peStrikes92 = new Set(ls.filter((l) => l.type === 'PE').map((l) => Number(l.strike)))
    if (
      (ceB && ceS && !peB && !peS && ceStrikes92.size >= 3) ||
      (peB && peS && !ceB && !ceS && peStrikes92.size >= 3)
    )
      return 'ratio'
    // Vertical: one side, equal long/short qty, different strikes.
    if ((ceB && ceS && ceB === ceS && !peB && !peS) || (peB && peS && peB === peS && !ceB && !ceS))
      return 'vertical'
    if (ls.length === 1) return 'directional'
    // Multi-leg defined structures with shorts+longs on both sides were
    // caught as condor; remaining one-sided unequal mixes are ratios,
    // long-only mixes directional.
    if ((ceS || peS) && (ceB || peB)) return 'ratio'
    return 'directional'
  }

  const snap50 = (x) => Math.round(x / 50) * 50

  // ctx: { legs, lotSize, spot, mtm (null = unknown/fresh), dte, sigma
  // (1σ pts), ivPct, ivRank, delta, theta, templateName,
  // validated: { ptPct, stopMultiple, exitDte, label, figures } | null,
  // thresholds: { ptPct, stopMultiple } user overrides,
  // priceFor(leg) -> {price, modeled} | null, nextExpiry }
  function adjustmentAdvice(ctx) {
    const c = ctx || {}
    const legs = (Array.isArray(c.legs) ? c.legs : []).filter(
      (l) => (l && Number(l.strike) > 0) || (l && l.type === 'FUT')
    )
    const lot = Number(c.lotSize) || CONFIG.LOT_SIZE
    const spot = Number(c.spot) > 0 ? Number(c.spot) : null
    const family = classifyStructure(legs)
    const priced =
      legs.length > 0 &&
      legs.every(
        (l) =>
          l.entryPrice !== null &&
          l.entryPrice !== undefined &&
          Number.isFinite(Number(l.entryPrice))
      )
    if (!legs.length || !priced) {
      return {
        family,
        call: 'HOLD',
        reason: legs.length
          ? 'Entry prices missing on some legs — advisor needs priced legs.'
          : 'Load a strategy to see its adjustment plan.',
        triggers: [],
        nearest: null,
        nearestSpot: null,
        nearestMoney: null,
        suggested: null,
        validated: null,
        heuristic: true,
        stats: null,
      }
    }
    const years = Math.max(
      0.001,
      (Number.isFinite(Number(c.dte)) && c.dte !== null && c.dte !== undefined
        ? Math.max(0, Number(c.dte))
        : 30) / 365.25
    )
    const stats = computePayoffStats({
      legs,
      lotSize: lot,
      spot: spot || legs[0].strike,
      years,
      vol: Number(c.ivPct) > 0 ? Number(c.ivPct) / 100 : CONFIG.DEFAULT_IV,
      payoffFn: typeof c.payoffFn === 'function' ? c.payoffFn : undefined,
    })
    // One POP computation path: caller may pass the Strategy Analysis POP
    // (same legs/spot/years/IV) so advisor and analysis never disagree.
    if (Number.isFinite(Number(c.pop)) && c.pop !== null && c.pop !== undefined)
      stats.pop = Number(c.pop)
    const netPremium = netPremiumAt(
      legs,
      legs.map((l) => Number(l.entryPrice)),
      lot
    )
    const credit = netPremium > 0 ? netPremium : 0
    const debit = netPremium < 0 ? -netPremium : 0
    const mtm =
      Number.isFinite(Number(c.mtm)) && c.mtm !== null && c.mtm !== undefined ? Number(c.mtm) : null
    const sigma =
      Number(c.sigma) > 0
        ? Number(c.sigma)
        : spot
          ? spot *
            (Number(c.ivPct) > 0 ? Number(c.ivPct) / 100 : CONFIG.DEFAULT_IV) *
            Math.sqrt(years)
          : null
    const v = c.validated || null
    const th = c.thresholds || {}
    const userPt = Number(th.ptPct) > 0 ? Number(th.ptPct) : null
    const userStop = Number(th.stopMultiple) > 0 ? Number(th.stopMultiple) : null

    // Profit target ₹. Validated PT50 = % of entry premium (the tested
    // definition). Heuristic credit PT = % of finite max profit (else
    // % of credit); debit PT = % of debit.
    const ptPct = userPt || (v && v.ptPct) || 50
    const ptValidated = !userPt && !!(v && v.ptPct) && netPremium !== 0
    let ptAmt = null,
      ptBasis = ''
    if (ptValidated) {
      ptAmt = (Math.abs(netPremium) * ptPct) / 100
      ptBasis = ptPct + '% of entry premium'
    } else if (credit > 0) {
      const base =
        Number.isFinite(stats.maxProfit) && stats.maxProfit > 0 ? stats.maxProfit : credit
      ptAmt = (base * (userPt || 50)) / 100
      ptBasis = (userPt || 50) + '% of ' + (base === credit ? 'credit' : 'max profit')
    } else if (debit > 0) {
      ptAmt = (debit * (userPt || 75)) / 100
      ptBasis = (userPt || 75) + '% of debit'
    }

    // Stop ₹ (loss amount, positive). Validated stop = multiple of
    // fixed entry credit (D1/D4 3×). Heuristic credit stop 2× credit;
    // debit stop 50% of debit. Capped at defined max loss.
    const stopMult = userStop || (v && v.stopMultiple) || 2
    // Adjust19: validated stop may be a % of |entry premium| (IV-Rank
    // calendar debit stop 50% of debit; credit regimes 200% = 2x) —
    // stopPct covers debit trades the credit-multiple form cannot.
    const stopPct = v && Number(v.stopPct) > 0 ? Number(v.stopPct) : null
    const stopValidated =
      !userStop && ((!!(v && v.stopMultiple) && credit > 0) || (!!stopPct && netPremium !== 0))
    let stopAmt =
      !userStop && stopPct
        ? (Math.abs(netPremium) * stopPct) / 100
        : credit > 0
          ? stopMult * credit
          : debit > 0
            ? 0.5 * debit
            : null
    let stopBasis =
      !userStop && stopPct
        ? stopPct + '% of entry premium'
        : credit > 0
          ? stopMult + '× credit'
          : '50% of debit'
    if (
      stopAmt !== null &&
      Number.isFinite(stats.maxLoss) &&
      stats.maxLoss < 0 &&
      stopAmt > Math.abs(stats.maxLoss)
    ) {
      stopAmt = Math.abs(stats.maxLoss)
      stopBasis += ', capped at defined max loss'
    }

    // A card tested with one rule only: on the first close at breakeven, buy
    // back all but one sold option and sell the hedge. Nothing else applies
    // unless the person typed a target or stop.
    const soldLeg = v && v.buyBack ? legs.find((l) => l.action === 'SELL' && l.qty > 1) : null
    const backAt = soldLeg && (stats.breakevens || []).length === 1 ? stats.breakevens[0] : null
    const backHit =
      backAt !== null && !!spot && (soldLeg.type === 'PE' ? spot <= backAt : spot >= backAt)
    if (backAt !== null && !userPt) ptAmt = null
    if (backAt !== null && !userStop) stopAmt = null

    const bes = stats.breakevens || []
    const shortCe = legs
      .filter((l) => l.type === 'CE' && l.action === 'SELL')
      .map((l) => Number(l.strike))
    const shortPe = legs
      .filter((l) => l.type === 'PE' && l.action === 'SELL')
      .map((l) => Number(l.strike))
    const testedCe = spot && shortCe.length ? Math.min(...shortCe) : null
    const testedPe = spot && shortPe.length ? Math.max(...shortPe) : null
    const netCe36 =
      legs
        .filter((l) => l.type === 'CE')
        .reduce((t, l) => t + (l.action === 'BUY' ? 1 : -1) * Number(l.qty || 0), 0) +
      legs
        .filter((l) => l.type === 'FUT')
        .reduce((t, l) => t + (l.action === 'BUY' ? 1 : -1) * Number(l.qty || 0), 0)
    const unlimitedUp = netCe36 < 0
    const triggers = []
    if (ptAmt !== null)
      triggers.push({
        kind: 'take-profit',
        label:
          'Take profit at +' + Math.round(ptAmt).toLocaleString('en-IN') + ' (' + ptBasis + ')',
        level: ptAmt,
        distance: mtm === null ? null : ptAmt - mtm,
        validated: ptValidated,
      })
    if (stopAmt !== null)
      triggers.push({
        kind: 'stop-loss',
        label:
          'Hard stop at −' + Math.round(stopAmt).toLocaleString('en-IN') + ' (' + stopBasis + ')',
        level: -stopAmt,
        distance: mtm === null ? null : mtm + stopAmt,
        validated: stopValidated,
      })
    if (v && v.exitDte)
      triggers.push({
        kind: 'exit-dte',
        label: 'Exit at ' + v.exitDte + ' DTE (validated)',
        level: v.exitDte,
        distance: Number(c.dte) > 0 ? Number(c.dte) - v.exitDte : null,
        validated: true,
      })
    bes.forEach((be) => {
      if (!spot) return
      if (backAt !== null) {
        const put = soldLeg.type === 'PE'
        triggers.push({
          kind: 'adjust-spot',
          label: `If NIFTY closes at or ${put ? 'below' : 'above'} ${Math.round(be).toLocaleString('en-IN')}, buy back ${soldLeg.qty - 1} of the ${soldLeg.qty} sold ${put ? 'puts' : 'calls'} and sell the ${soldLeg.qty - 1} far ones`,
          level: be,
          distance: Math.abs(be - spot),
          sigmaDist: sigma ? Math.abs(be - spot) / sigma : null,
          validated: true,
        })
        return
      }
      triggers.push({
        kind: 'adjust-spot',
        label:
          (spot < be
            ? 'Adjust/close if spot crosses up through breakeven '
            : 'Adjust/close if spot crosses down through breakeven ') +
          Math.round(be).toLocaleString('en-IN'),
        level: be,
        distance: Math.abs(be - spot),
        sigmaDist: sigma ? Math.abs(be - spot) / sigma : null,
        validated: false,
      })
    })
    if (backAt === null && testedCe && spot && spot < testedCe)
      triggers.push({
        kind: 'adjust-spot',
        label:
          'Call side tested at short strike ' +
          testedCe.toLocaleString('en-IN') +
          ' — roll untested put side / add wing',
        level: testedCe,
        distance: testedCe - spot,
        sigmaDist: sigma ? (testedCe - spot) / sigma : null,
        validated: false,
      })
    if (backAt === null && testedPe && spot && spot > testedPe)
      triggers.push({
        kind: 'adjust-spot',
        label:
          'Put side tested at short strike ' +
          testedPe.toLocaleString('en-IN') +
          ' — roll untested call side / add wing',
        level: testedPe,
        distance: spot - testedPe,
        sigmaDist: sigma ? (spot - testedPe) / sigma : null,
        validated: false,
      })

    // Nearest trigger OF EACH KIND — spot triggers ranked by σ distance,
    // ₹ triggers by ₹ distance. A single normalized ranking buried a
    // breakeven 0.11σ away under a take-profit whose ₹ distance was small
    // only relative to a much larger stop. `nearest` (compat) is the spot
    // trigger when it is within 0.5σ (nearest RISK), else nearest ₹.
    const bySigma = (t) =>
      t.sigmaDist !== null && t.sigmaDist !== undefined
        ? Math.abs(t.sigmaDist)
        : Math.abs(t.distance) / 500
    const nearestSpot =
      triggers
        .filter((t) => t.kind === 'adjust-spot' && t.distance !== null && t.distance !== undefined)
        .sort((x, y) => bySigma(x) - bySigma(y))[0] || null
    const nearestMoney =
      triggers
        .filter(
          (t) =>
            (t.kind === 'take-profit' || t.kind === 'stop-loss') &&
            t.distance !== null &&
            t.distance !== undefined
        )
        .sort((x, y) => Math.abs(x.distance) - Math.abs(y.distance))[0] || null
    const nearest =
      nearestSpot && bySigma(nearestSpot) <= 0.5 ? nearestSpot : nearestMoney || nearestSpot

    // ── Suggested adjustment legs by family/situation ──
    // adjust92: naked excess is a MAIN-expiry quantity; a front weekly
    // hedge nets only while it lives and must be rolled, not treated as
    // a permanent wing (and never as a calendar front short).
    const legTimes92 = legs.map((l) => expiryTime92(l.expiry)).filter((t) => t !== null)
    const mainT92 = legTimes92.length ? Math.max(...legTimes92) : null
    const isMain92 = (l) => {
      const t = expiryTime92(l.expiry)
      return t === null || mainT92 === null || t === mainT92
    }
    const frontHedge92 = legs.filter((l) => !isMain92(l) && l.action === 'BUY')
    // adjust93: suggested MAIN legs carry the main expiry explicitly —
    // without it the caller's priceFor defaults to the FRONT (hedge)
    // expiry and prices a main wing at weekly tenor.
    const mainLeg93 = legs
      .filter((l) => isMain92(l) && l.expiry)
      .sort((a, b) => (expiryTime92(b.expiry) || 0) - (expiryTime92(a.expiry) || 0))[0]
    const mainExpiry93 = c.mainExpiry || c.currentExpiry || (mainLeg93 && mainLeg93.expiry) || null
    const excess = (type) => {
      const s = legs
        .filter((l) => l.type === type && l.action === 'SELL' && isMain92(l))
        .reduce((t, l) => t + Number(l.qty || 0), 0)
      const b = legs
        .filter((l) => l.type === type && l.action === 'BUY' && isMain92(l))
        .reduce((t, l) => t + Number(l.qty || 0), 0)
      return { s, b, net: s - b }
    }
    let suggested = null
    const upTested =
      spot &&
      ((testedCe && spot >= testedCe - 0.25 * (sigma || 400)) ||
        bes.some((be) => spot >= be - 0.25 * (sigma || 400) && be > (testedPe || 0)))
    const dnTested =
      spot &&
      ((testedPe && spot <= testedPe + 0.25 * (sigma || 400)) ||
        bes.some((be) => spot <= be + 0.25 * (sigma || 400) && be < (testedCe || Infinity)))
    if (family === 'ratio') {
      const ce = excess('CE'),
        pe = excess('PE')
      const hedgeCeQty92 = frontHedge92
        .filter((l) => l.type === 'CE')
        .reduce((t, l) => t + Number(l.qty || 0), 0)
      const hedgePeQty92 = frontHedge92
        .filter((l) => l.type === 'PE')
        .reduce((t, l) => t + Number(l.qty || 0), 0)
      if (ce.net > 0 && hedgeCeQty92 >= ce.net) {
        // Weekly hedge covers the naked qty for now: the adjustment is
        // rolling THAT hedge before it expires — never closing/rolling
        // the main short, and no extra wing on top of a full hedge.
        const h = frontHedge92.find((l) => l.type === 'CE')
        // adjust93: roll EACH hedge leg at its own strike/qty — collapsing
        // split hedges into one leg at the first strike changed the cover.
        suggested = {
          mode: 'roll-hedge',
          description:
            'Weekly hedge BUY ' +
            hedgeCeQty92 +
            '× CE ' +
            Number(h.strike).toLocaleString('en-IN') +
            ' ' +
            (h.expiry || '') +
            ' covers the naked ' +
            ce.net +
            '× main short — roll the hedge to the next weekly before it expires (tail returns unrolled); do not close the main short for this.',
          legs: c.nextExpiry
            ? frontHedge92
                .filter((l) => l.type === 'CE')
                .map((l) => ({
                  action: 'BUY',
                  type: 'CE',
                  strike: Number(l.strike),
                  qty: Number(l.qty || 1),
                  expiry: c.nextExpiry,
                }))
            : [],
        }
      } else if (pe.net > 0 && hedgePeQty92 >= pe.net) {
        const h = frontHedge92.find((l) => l.type === 'PE')
        suggested = {
          mode: 'roll-hedge',
          description:
            'Front hedge BUY ' +
            hedgePeQty92 +
            '× PE ' +
            Number(h.strike).toLocaleString('en-IN') +
            ' ' +
            (h.expiry || '') +
            ' covers the naked ' +
            pe.net +
            '× main short — roll the hedge before it expires; do not close the main short for this.',
          legs: c.nextExpiry
            ? frontHedge92
                .filter((l) => l.type === 'PE')
                .map((l) => ({
                  action: 'BUY',
                  type: 'PE',
                  strike: Number(l.strike),
                  qty: Number(l.qty || 1),
                  expiry: c.nextExpiry,
                }))
            : [],
        }
      } else if (ce.net > 0) {
        const be = bes.filter((x) => spot && x > spot).sort((a, b) => a - b)[0]
        const wingCe92 = Math.max(
          0,
          ...legs
            .filter((l) => l.type === 'CE' && l.action === 'BUY' && isMain92(l))
            .map((l) => Number(l.strike))
        )
        const need92 = ce.net - hedgeCeQty92
        const k = Math.max(
          snap50(be || 0),
          (testedCe || snap50(spot || 0)) + 500,
          wingCe92 && testedCe && wingCe92 > testedCe ? wingCe92 : 0
        )
        suggested = {
          mode: 'add',
          description:
            (hedgeCeQty92 > 0
              ? 'Weekly hedge covers only ' + hedgeCeQty92 + ' of ' + ce.net + ' naked — top up: '
              : 'Cap the call tail: ') +
            'BUY ' +
            need92 +
            '× CE ' +
            k.toLocaleString('en-IN') +
            ' (uncovered excess shorts) — defined risk above ' +
            k.toLocaleString('en-IN') +
            ' at main expiry.',
          legs: [{ action: 'BUY', type: 'CE', strike: k, qty: need92 }],
        }
      } else if (pe.net > 0) {
        const be = bes.filter((x) => spot && x < spot).sort((a, b) => b - a)[0]
        const wingPe92 = Math.min(
          Infinity,
          ...legs
            .filter((l) => l.type === 'PE' && l.action === 'BUY' && isMain92(l))
            .map((l) => Number(l.strike))
        )
        const need92 = pe.net - hedgePeQty92
        const k = Math.min(
          snap50(be || Infinity),
          (testedPe || snap50(spot || 0)) - 500,
          wingPe92 !== Infinity && testedPe && wingPe92 < testedPe ? wingPe92 : Infinity
        )
        suggested = {
          mode: 'add',
          description:
            (hedgePeQty92 > 0
              ? 'Front hedge covers only ' + hedgePeQty92 + ' of ' + pe.net + ' naked — top up: '
              : 'Cap the put tail: ') +
            'BUY ' +
            need92 +
            '× PE ' +
            k.toLocaleString('en-IN') +
            ' (uncovered excess shorts) — defined risk below ' +
            k.toLocaleString('en-IN') +
            ' at main expiry.',
          legs: [{ action: 'BUY', type: 'PE', strike: k, qty: need92 }],
        }
      } else {
        suggested = {
          mode: 'add',
          description:
            'Defined ratio — main-expiry longs already cover the shorts (no naked tail); no hedge wing to add. Adjust only at PT/stop or breakeven cross.',
          legs: [],
        }
      }
    } else if (family === 'strangle' || family === 'straddle') {
      const ce = excess('CE'),
        pe = excess('PE')
      const add = []
      const ceNeed92 =
        ce.net -
        frontHedge92.filter((l) => l.type === 'CE').reduce((t, l) => t + Number(l.qty || 0), 0)
      const peNeed92 =
        pe.net -
        frontHedge92.filter((l) => l.type === 'PE').reduce((t, l) => t + Number(l.qty || 0), 0)
      if (ceNeed92 > 0 && testedCe)
        add.push({ action: 'BUY', type: 'CE', strike: testedCe + 500, qty: ceNeed92 })
      if (peNeed92 > 0 && testedPe)
        add.push({ action: 'BUY', type: 'PE', strike: testedPe - 500, qty: peNeed92 })
      if (add.length)
        suggested = {
          mode: 'add',
          description:
            'Add hedge wings 500 pts beyond the shorts — converts naked ' +
            family +
            ' to defined-risk condor/fly. Alternative: roll the tested short out for a net credit.',
          legs: add,
        }
      else if (ce.b || pe.b)
        suggested = {
          mode: 'add',
          description:
            'Long ' +
            family +
            ': sell a wing against the tested side to cut theta, or close at PT/stop.',
          legs: [],
        }
    } else if (family === 'condor' || family === 'butterfly') {
      if (upTested && testedPe && spot) {
        const ns = snap50(spot - 0.5 * (sigma || 800))
        const wingPe = legs
          .filter((l) => l.type === 'PE' && l.action === 'BUY' && isMain92(l))
          .map((l) => Number(l.strike))
        const width = Math.max(
          250,
          wingPe.length && testedPe ? testedPe - Math.min(...wingPe) : 500
        )
        suggested = {
          mode: 'roll-untested-pe',
          description:
            'Call side tested: roll untested put side up — close short PE ' +
            testedPe.toLocaleString('en-IN') +
            ', SELL PE ' +
            ns.toLocaleString('en-IN') +
            ' + BUY PE ' +
            (ns - width).toLocaleString('en-IN') +
            ' for a net credit; re-centres the profit zone.',
          legs: [
            { action: 'SELL', type: 'PE', strike: ns, qty: excess('PE').s || 1 },
            { action: 'BUY', type: 'PE', strike: ns - width, qty: excess('PE').s || 1 },
          ],
        }
      } else if (dnTested && testedCe && spot) {
        const ns = snap50(spot + 0.5 * (sigma || 800))
        const wingCe = legs
          .filter((l) => l.type === 'CE' && l.action === 'BUY' && isMain92(l))
          .map((l) => Number(l.strike))
        const width = Math.max(
          250,
          wingCe.length && testedCe ? Math.max(...wingCe) - testedCe : 500
        )
        suggested = {
          mode: 'roll-untested-ce',
          description:
            'Put side tested: roll untested call side down — close short CE ' +
            testedCe.toLocaleString('en-IN') +
            ', SELL CE ' +
            ns.toLocaleString('en-IN') +
            ' + BUY CE ' +
            (ns + width).toLocaleString('en-IN') +
            ' for a net credit; re-centres the profit zone.',
          legs: [
            { action: 'SELL', type: 'CE', strike: ns, qty: excess('CE').s || 1 },
            { action: 'BUY', type: 'CE', strike: ns + width, qty: excess('CE').s || 1 },
          ],
        }
      } else {
        suggested = {
          mode: 'add',
          description:
            'No side tested yet. If spot reaches a short strike, roll the untested side toward spot for a net credit; inside 7 DTE close or roll out to the next expiry instead of adjusting.',
          legs: [],
        }
      }
    } else if (family === 'calendar') {
      suggested = {
        mode: 'add',
        description:
          'Calendar/diagonal: adjust on front-leg expiry or IV crush — close the near leg and roll it out (sell same strike, next expiry) only for a net credit; exit if spot leaves the tent (±1σ) or IV rank collapses.',
        legs: c.nextExpiry
          ? [
              {
                action: 'SELL',
                type: (legs.find((l) => l.action === 'SELL') || legs[0]).type,
                strike: (legs.find((l) => l.action === 'SELL') || legs[0]).strike,
                qty: (legs.find((l) => l.action === 'SELL') || legs[0]).qty || 1,
                expiry: c.nextExpiry,
              },
            ]
          : [],
      }
      suggested.mode = 'roll-calendar'
    } else if (family === 'vertical') {
      const type = legs[0].type
      const short92 = legs.filter((l) => l.type === type && l.action === 'SELL')
      const shortK92 = short92.length
        ? type === 'CE'
          ? Math.max(...short92.map((l) => Number(l.strike)))
          : Math.min(...short92.map((l) => Number(l.strike)))
        : null
      const shortQ92 = short92.reduce((t, l) => t + Number(l.qty || 0), 0) || 1
      // adjust92: hedge sits BEYOND the short, never inside the spread.
      const k =
        type === 'CE'
          ? Math.max(snap50((spot || 0) + 500), shortK92 ? shortK92 + 500 : 0)
          : Math.min(snap50((spot || 0) - 500), shortK92 ? shortK92 - 500 : Infinity)
      suggested = {
        mode: 'add',
        description:
          'Vertical tested: roll the whole spread out to the next expiry for a net credit, or close at stop — do not add legs that invert the spread. Optional hedge beyond the short: BUY ' +
          shortQ92 +
          '× ' +
          type +
          ' ' +
          k.toLocaleString('en-IN') +
          '.',
        legs: [{ action: 'BUY', type, strike: k, qty: shortQ92 }],
      }
    } else if (family === 'directional') {
      const longCe = legs.some((l) => l.type === 'CE' && l.action === 'BUY')
      suggested = {
        mode: 'add',
        description: longCe
          ? 'Protect the long call: BUY PE below spot, or sell a CE above to convert to a vertical and cut theta.'
          : 'Protect the position: buy the opposite wing (PE under a long/future, CE over a short) or convert to a defined-risk vertical.',
        legs: spot
          ? [
              {
                action: 'BUY',
                type: longCe ? 'PE' : 'CE',
                strike: snap50(spot + (longCe ? -500 : 500)),
                qty: 1,
              },
            ]
          : [],
      }
    }
    if (suggested && suggested.legs.length && mainExpiry93) {
      suggested.legs = suggested.legs.map((l) => (l.expiry ? l : { ...l, expiry: mainExpiry93 }))
    }
    // adjust45: do-nothing baseline attached even when suggestion has no
    // legs / no pricing — comparison must never vanish.
    if (suggested)
      suggested.doNothing = {
        maxProfit: stats.maxProfit,
        maxLoss: stats.maxLoss,
        maxProfitUnlimited: !!stats.maxProfitUnlimited,
        maxLossUnlimited: !!stats.maxLossUnlimited,
        margin: (() => {
          try {
            return estimateMargin(legs, spot || (legs[0] && legs[0].strike) || 0, lot).totalMargin
          } catch (_) {
            return null
          }
        })(),
      }
    // Price suggested legs + resulting expiry max profit/loss.
    if (suggested && suggested.legs.length && typeof c.priceFor === 'function') {
      let cost = 0,
        modeled = false,
        ok = true
      const pricedNew = suggested.legs.map((l) => {
        const q = c.priceFor(l)
        if (!q || !Number.isFinite(Number(q.price))) {
          ok = false
          return Object.assign({}, l, { entryPrice: null })
        }
        if (q.modeled) modeled = true
        cost += (l.action === 'BUY' ? -1 : 1) * Number(q.price) * Number(l.qty || 1) * lot
        return Object.assign({}, l, {
          entryPrice: Math.round(Number(q.price) * 100) / 100,
          modeled: !!q.modeled,
        })
      })
      suggested.legs = pricedNew
      // adjust43: rolls must price CLOSING old legs + banked P&L + costs,
      // and show do-nothing baseline. estNet = true execution net.
      let closeLegs43 = [],
        banked43 = 0,
        closeNet43 = 0,
        closeOk43 = true
      if (suggested.mode === 'roll-untested-pe')
        closeLegs43 = legs.filter(
          (l) => l.type === 'PE' && isMain92(l)
        ) /* adjust92 front hedge never closed by a main-side roll */
      if (suggested.mode === 'roll-untested-ce')
        closeLegs43 = legs.filter((l) => l.type === 'CE' && isMain92(l))
      if (suggested.mode === 'roll-calendar') {
        const f = legs
          .filter((l) => l.action === 'SELL')
          .sort(
            (a, b) => (expiryTime92(a.expiry) ?? Infinity) - (expiryTime92(b.expiry) ?? Infinity)
          )[0]
        if (f) closeLegs43 = [f]
      }
      if (suggested.mode === 'roll-hedge')
        closeLegs43 = frontHedge92.filter((l) =>
          suggested.legs.some((nl) => nl.type === l.type)
        ) /* adjust93 close only the rolled type's front hedge legs */
      for (const l of closeLegs43) {
        const q = c.priceFor(l)
        if (q && q.modeled) modeled = true // adjust45: modelled close counts
        if (!q || !Number.isFinite(Number(q.price))) {
          closeOk43 = false
          break
        }
        const px = Number(q.price),
          qty = Number(l.qty || 1)
        closeNet43 += (l.action === 'SELL' ? -1 : 1) * px * qty * lot
        banked43 +=
          (l.action === 'SELL' ? Number(l.entryPrice) - px : px - Number(l.entryPrice)) * qty * lot
      }
      suggested.closeLegs = closeLegs43
      suggested.bankedRealized = closeOk43 ? banked43 : null
      // adjust45: full costs (brokerage/STT/exchange/GST) on execution
      // trades + qty-weighted 0.5pt slippage; a 3x wing is 3 lots.
      const exec45 = pricedNew
        .filter((l) => l.entryPrice != null)
        .map((l) => ({
          action: l.action,
          type: l.type,
          strike: l.strike,
          qty: l.qty,
          entryPrice: l.entryPrice,
        }))
        .concat(
          closeLegs43.map((l) => {
            const q = c.priceFor(l)
            return {
              action: l.action === 'SELL' ? 'BUY' : 'SELL',
              type: l.type,
              strike: l.strike,
              qty: l.qty,
              entryPrice: q ? Number(q.price) : 0,
            }
          })
        )
      const slip45 = exec45.reduce((a, l) => a + Math.abs(Number(l.qty || 1)), 0) * lot * 0.5
      suggested.estCosts = Math.round(
        (exec45.length ? computeStrategyCosts(exec45, lot).totals.total : 0) + slip45
      )
      suggested.grossNet = ok && closeOk43 ? cost + closeNet43 : null
      suggested.estNet = ok && closeOk43 ? cost + closeNet43 - suggested.estCosts : null
      if (
        suggested.estNet !== null &&
        suggested.estNet < 0 &&
        /net credit/.test(suggested.description)
      )
        suggested.description +=
          ' ⚠ After closing legs + est. costs this is a NET DEBIT of ' +
          Math.round(-suggested.estNet).toLocaleString('en-IN') +
          ', not a credit — compare vs do-nothing before loading.'
      suggested.modeled = modeled
      if (ok) {
        let combined = legs.concat(pricedNew)
        if (suggested.mode === 'roll-untested-pe')
          combined = legs.filter((l) => !(l.type === 'PE' && isMain92(l))).concat(pricedNew)
        if (suggested.mode === 'roll-untested-ce')
          combined = legs.filter((l) => !(l.type === 'CE' && isMain92(l))).concat(pricedNew)
        if (suggested.mode === 'roll-calendar') {
          const front = legs
            .filter((l) => l.action === 'SELL')
            .sort(
              (a, b) => (expiryTime92(a.expiry) ?? Infinity) - (expiryTime92(b.expiry) ?? Infinity)
            )[0]
          combined = legs.filter((l) => l !== front).concat(pricedNew)
        }
        if (suggested.mode === 'roll-hedge')
          combined = legs.filter((l) => !closeLegs43.includes(l)).concat(pricedNew)
        // adjust93: mixed-expiry combined (front hedge + main, rolled
        // hedge + main) is valued at the FRONT expiry with far legs
        // BS-modelled over their gap — expiry-intrinsic on every leg
        // overstated a hedge that expires weeks before the main legs.
        const combTimes93 = combined.map((l) => expiryTime92(l.expiry))
        const combFront93 = combTimes93.filter((t) => t !== null).length
          ? Math.min(...combTimes93.filter((t) => t !== null))
          : null
        const combGaps93 = combTimes93.map((t) =>
          t === null || combFront93 === null ? 0 : Math.max(0, (t - combFront93) / 86400000 / 365)
        )
        const combMixed93 = combGaps93.some((g) => g > 1e-9)
        const combVol93 = Number(c.ivPct) > 0 ? Number(c.ivPct) / 100 : CONFIG.DEFAULT_IV
        suggested.statsBasis = combMixed93 ? 'front-expiry, far legs ~model' : 'expiry'
        const rs = computePayoffStats({
          legs: combined,
          lotSize: lot,
          spot: spot || legs[0].strike,
          years,
          vol: combVol93,
          payoffFn: combMixed93
            ? (x) => modelPnlAt(combined, x, lot, combVol93, combGaps93)
            : undefined,
        })
        const bank = closeOk43 ? banked43 - suggested.estCosts : 0
        suggested.resultMaxProfit = rs.maxProfit === null ? null : rs.maxProfit + bank
        suggested.resultMaxLoss = rs.maxLoss === null ? null : rs.maxLoss + bank
        suggested.resultMaxProfitUnlimited = !!rs.maxProfitUnlimited
        suggested.resultMaxLossUnlimited = !!rs.maxLossUnlimited
        suggested.combinedLegs = combined
        try {
          suggested.resultMargin = estimateMargin(combined, spot || legs[0].strike, lot).totalMargin
        } catch (_) {
          suggested.resultMargin = null
        }
      }
    }

    // ── The call ──
    let call = 'HOLD',
      reason = 'Inside the plan: no trigger hit. Nearest trigger below.'
    const dte =
      Number.isFinite(Number(c.dte)) && c.dte !== null && c.dte !== undefined
        ? Math.max(0, Number(c.dte))
        : null
    const ptDefinitive = !v || ptValidated || !!userPt
    const stopDefinitive = !v || stopValidated || !!userStop
    if (mtm !== null && ptAmt !== null && mtm >= ptAmt && ptDefinitive) {
      call = 'TAKE PROFIT'
      reason =
        'MTM +' +
        Math.round(mtm).toLocaleString('en-IN') +
        ' reached the ' +
        ptBasis +
        ' target (+' +
        Math.round(ptAmt).toLocaleString('en-IN') +
        '). Book it — remaining premium is not worth the gamma/tail risk.'
    } else if (mtm !== null && stopAmt !== null && mtm <= -stopAmt && stopDefinitive) {
      call = 'STOP LOSS'
      reason =
        'MTM −' +
        Math.round(Math.abs(mtm)).toLocaleString('en-IN') +
        ' hit the ' +
        stopBasis +
        ' stop (−' +
        Math.round(stopAmt).toLocaleString('en-IN') +
        '). Close ALL legs; do not average or roll a stopped trade.'
    } else if (backAt !== null) {
      if (backHit) {
        call = 'ADJUST'
        reason = `NIFTY is at or past breakeven ${Math.round(backAt).toLocaleString('en-IN')}. If it closes there, the tested rule is to buy back ${soldLeg.qty - 1} of the ${soldLeg.qty} sold ${soldLeg.type === 'PE' ? 'puts' : 'calls'} and sell the ${soldLeg.qty - 1} far ones that day.`
      }
    } else if (v && v.exitDte && dte !== null && dte <= v.exitDte) {
      call = 'EXIT'
      reason =
        dte +
        ' DTE ≤ validated ' +
        v.exitDte +
        '-DTE exit. Close the trade (tested management), whatever the MTM.'
    } else if (
      spot &&
      bes.length &&
      (stats.maxLoss === null || stats.maxLoss === -Infinity) &&
      ((unlimitedUp && spot >= Math.max(...bes)) || (!unlimitedUp && spot <= Math.min(...bes)))
    ) {
      call = 'ADJUST'
      reason =
        'Spot is beyond the breakeven on the UNLIMITED tail side. Hedge now (suggested legs) or close — never let an uncapped short run.'
    } else if ((upTested || dnTested) && (mtm === null || mtm < 0)) {
      call = 'ADJUST'
      reason =
        (upTested ? 'Call' : 'Put') +
        ' side is being tested (spot near short strike/breakeven) with MTM ' +
        (mtm === null ? 'unknown' : '−' + Math.round(Math.abs(mtm)).toLocaleString('en-IN')) +
        '. ' +
        (suggested ? suggested.description : 'Roll the untested side or add a hedge wing.')
    } else if (dte !== null && dte <= 7 && credit > 0 && family !== 'calendar' && !(v && v.hold)) {
      call = 'ADJUST'
      reason =
        dte +
        ' DTE: short gamma is now the dominant risk. Close, or roll out to the next expiry for a net credit — do not hold naked/defined credit into expiry week for the last premium.'
    } else if (family === 'calendar' && dte !== null && dte <= 7 && !(v && v.hold)) {
      call = 'ADJUST'
      reason =
        dte +
        ' DTE on the near leg: close/roll the front leg now; the calendar edge decays into pin risk inside a week.'
    } else if (mtm !== null && mtm > 0 && ptAmt && mtm >= 0.75 * ptAmt) {
      call = 'HOLD'
      reason =
        'MTM is ' +
        Math.round((mtm / ptAmt) * 100) +
        '% of the profit target — hold, but tighten: book early if spot turns toward a short strike.'
    }
    if (
      v &&
      call === 'HOLD' &&
      mtm !== null &&
      ((ptAmt !== null && mtm >= ptAmt && !ptDefinitive) ||
        (stopAmt !== null && mtm <= -stopAmt && !stopDefinitive))
    ) {
      reason =
        'Heuristic PT/stop level reached, but validated management for this row does not include that trigger — HOLD per validated plan (heuristic level shown in triggers only).'
    }
    const pctOf = (base) => (mtm !== null && base ? (mtm / Math.abs(base)) * 100 : null)
    return {
      family,
      call,
      reason,
      triggers,
      nearest,
      nearestSpot,
      nearestMoney,
      suggested: backAt === null ? suggested : null,
      validated: v
        ? {
            label: v.label || 'Validated management',
            figures: v.figures || '',
            ptValidated,
            stopValidated,
            hold: !!v.hold,
          }
        : null,
      heuristic: !(ptValidated || stopValidated || backAt !== null || (v && v.exitDte)),
      plan: {
        ptAmt,
        ptBasis,
        ptValidated,
        stopAmt,
        stopBasis,
        stopValidated,
        credit,
        debit,
        netPremium,
      },
      stats: {
        maxProfit: stats.maxProfit,
        maxLoss: stats.maxLoss,
        maxProfitUnlimited: !!stats.maxProfitUnlimited,
        maxLossUnlimited: !!stats.maxLossUnlimited,
        breakevens: bes,
        pop: stats.pop,
      },
      mtm,
      mtmPctMaxProfit: pctOf(stats.maxProfit === Infinity ? null : stats.maxProfit),
      mtmPctMaxLoss: pctOf(stats.maxLoss === -Infinity ? null : stats.maxLoss),
      mtmPctCredit: credit > 0 ? pctOf(credit) : null,
      spot,
      sigma,
      dte,
      beDistances: spot
        ? bes.map((be) => ({ be, pts: be - spot, sigma: sigma ? (be - spot) / sigma : null }))
        : [],
    }
  }

  // Net-credit verdict heuristic (model-based, NOT validated): grades a
  // candidate's credit against its risk. Inputs are evaluateCandidate
  // fields; sigma = 1-sigma expected move in points. Returns
  // { grade: 'Good'|'Fair'|'Poor', reason } with the numbers behind it.
  function creditVerdict(cand, ctx) {
    const c = cand || {}
    const lotSize = Number(ctx && ctx.lotSize) || CONFIG.LOT_SIZE
    const sigma = Number(ctx && ctx.sigma) > 0 ? Number(ctx.sigma) : null
    const credit = Number(c.netPremium)
    if (!Number.isFinite(credit)) return { grade: 'Poor', reason: 'no priced net premium' }
    const creditPts = credit / lotSize
    const maxLoss = c.maxLoss === null || c.maxLoss === undefined ? null : Number(c.maxLoss)
    const maxProfit = c.maxProfit === null || c.maxProfit === undefined ? null : Number(c.maxProfit)
    const pop =
      c.pop === null || c.pop === undefined || !Number.isFinite(Number(c.pop))
        ? null
        : Number(c.pop)
    const beSigma =
      c.beSigma === null || c.beSigma === undefined || !Number.isFinite(Number(c.beSigma))
        ? null
        : Number(c.beSigma)
    let score = 0
    const bits = []
    if (credit > 0) {
      bits.push('credit ' + creditPts.toFixed(0) + ' pts')
      if (maxLoss !== null && maxLoss < 0) {
        const r = credit / Math.abs(maxLoss)
        bits.push('credit/max-loss ' + r.toFixed(2))
        score += r >= 0.33 ? 2 : r >= 0.2 ? 1 : r < 0.1 ? -1 : 0
      } else {
        bits.push('unlimited max loss (tail risk)')
        score -= 1
      }
      if (sigma) {
        const rs = creditPts / sigma
        bits.push('credit ' + rs.toFixed(2) + 'x 1σ move (' + Math.round(sigma) + ' pts)')
        score += rs >= 0.25 ? 1 : rs < 0.08 ? -1 : 0
      }
    } else {
      bits.push('net debit ' + Math.abs(creditPts).toFixed(0) + ' pts (no credit to grade)')
      if (maxProfit !== null && maxLoss !== null && maxLoss < 0) {
        const rr = maxProfit / Math.abs(maxLoss)
        bits.push('max-profit/max-loss ' + rr.toFixed(2))
        score += rr >= 2 ? 1 : rr < 0.5 ? -1 : 0
      } else if (maxProfit === null) {
        bits.push('unlimited max profit')
        score += 1
      }
    }
    if (pop !== null) {
      bits.push('POP ~' + pop.toFixed(0) + '%')
      score += pop >= 75 ? 1 : pop < 60 ? -1 : 0
    }
    if (beSigma !== null) {
      bits.push('nearest BE ' + beSigma.toFixed(2) + 'σ')
      score += beSigma >= 1 ? 1 : beSigma < 0.5 ? -1 : 0
    }
    const grade = score >= 3 ? 'Good' : score >= 1 ? 'Fair' : 'Poor'
    return { grade, reason: bits.join(' · ') }
  }

  // Score one priced candidate. priceFor(leg) -> { price, modeled } | null
  // (live chain quote, or the caller's ~model mark). Any unpriced leg makes
  // the whole candidate null — never silently zero. yearsList[i] is leg i's
  // years to its own expiry (scalar applies to all); POP/breakeven-σ use
  // the longest leg horizon, matching the builder's effective-expiry stats.
  // sigma (1σ move in points) may be supplied by the caller (the builder's
  // expectedMoveSigma path); otherwise spot×vol×√years.
  function evaluateCandidate(legs, ctx) {
    const c = ctx || {}
    const spot = Number(c.spot),
      lotSize = Number(c.lotSize) || CONFIG.LOT_SIZE
    const vol = Number(c.vol) > 0 ? Number(c.vol) : CONFIG.DEFAULT_IV
    if (!Array.isArray(legs) || !legs.length || !(spot > 0) || typeof c.priceFor !== 'function')
      return null
    const yearsList = legs.map((leg, i) => {
      const y = Array.isArray(c.yearsList) ? Number(c.yearsList[i]) : Number(c.yearsList)
      return Number.isFinite(y) ? Math.max(0, y) : 0
    })
    const years = Math.max(...yearsList, 0)
    const frontYears = Math.min(...yearsList)
    const gaps = yearsList.map((y) => Math.max(0, y - frontYears))
    const mixedExpiry = gaps.some((g) => g > 1e-9)
    let modeledCount = 0,
      liveCount = 0,
      unknownCount = 0
    // adjust98: pricing provenance is never lumped as "live": executable
    // bid/ask, fresh live, last-close, cached, ~model and manual are
    // counted separately so a weekend/last-close candidate cannot read
    // as live-priced. liveCount/modeledCount kept for compatibility.
    const sourceCounts = {
      executable: 0,
      live: 0,
      lastClose: 0,
      cached: 0,
      model: 0,
      manual: 0,
      unknown: 0,
    }
    const spreads = []
    const priced = []
    for (const leg of legs) {
      const q = c.priceFor(leg)
      if (!q || !Number.isFinite(Number(q.price)) || Number(q.price) < 0) return null
      if (q.modeled) modeledCount++
      else if (q.modeled === false) liveCount++
      else unknownCount++ // adjust93 M6
      const src98 = q.executable
        ? 'executable'
        : q.modeled
          ? 'model'
          : {
              live: 'live',
              'last-close': 'lastClose',
              cached: 'cached',
              model: 'model',
              manual: 'manual',
            }[q.source] || (q.modeled === false ? 'unknown' : 'unknown')
      sourceCounts[src98]++
      if (Number.isFinite(Number(q.spread)) && Number(q.spread) >= 0) spreads.push(Number(q.spread))
      priced.push(
        cloneLeg(leg, {
          entryPrice: Math.round(Number(q.price) * 100) / 100,
          entryPriceSource: q.source || (q.modeled ? 'model' : null),
        })
      )
    }
    const stats = computePayoffStats({
      legs: priced,
      lotSize,
      spot,
      years: Math.max(0.001, mixedExpiry ? frontYears : years),
      vol,
      payoffFn: mixedExpiry ? (x) => modelPnlAt(priced, x, lotSize, vol, gaps) : undefined,
    })
    const netPremium = netPremiumAt(
      priced,
      priced.map((l) => l.entryPrice),
      lotSize
    )
    const margin = estimateMargin(priced, spot, lotSize).totalMargin
    const sigma =
      Number(c.sigma) > 0
        ? Number(c.sigma)
        : spot * vol * Math.sqrt(Math.max(0.001, mixedExpiry ? frontYears : years))
    const beSigma =
      stats.breakevens.length && sigma > 0
        ? Math.min(...stats.breakevens.map((be) => Math.abs(be - spot) / sigma))
        : null
    // BE-distance filter (research): nearest expiry breakeven to spot, pts.
    const nearestBe = stats.breakevens.length
      ? stats.breakevens.reduce((a, b) => (Math.abs(b - spot) < Math.abs(a - spot) ? b : a))
      : null
    const nearestBeDist = nearestBe === null ? null : Math.abs(nearestBe - spot)
    let delta = 0,
      theta = 0
    priced.forEach((leg, i) => {
      const g = optionGreeks(leg.type, spot, leg.strike, Math.max(0.0001, yearsList[i]), vol)
      const mult = (leg.action === 'BUY' ? 1 : -1) * leg.qty * lotSize
      delta += g.delta * mult
      theta += g.theta * mult
    })
    const tail = tailRisk(priced, yearsList)
    // adjust98: entry-cost honesty + cash hint + payoff preview. Entry
    // costs use the same full-cost model as backtests (brokerage/STT/
    // exchange/SEBI/stamp/GST, current rates); exit costs are NOT
    // included (exit premiums unknown) and the UI labels it entry-only.
    let entryCosts = null
    try {
      entryCosts = computeStrategyCosts(priced, lotSize).totals.total
    } catch (_) {
      entryCosts = null
    }
    const afterEntry = (v) =>
      v === null || v === undefined || entryCosts === null ? null : v - entryCosts
    // Payoff preview points on the same basis as the stats (front-expiry
    // ~model for mixed expiry, expiry intrinsic otherwise).
    const payoffFn98 = mixedExpiry
      ? (x) => modelPnlAt(priced, x, lotSize, vol, gaps)
      : (x) => payoffAt(priced, x, lotSize)
    const previewSpots = [spot - 2 * sigma, spot - sigma, spot, spot + sigma, spot + 2 * sigma]
      .concat(stats.breakevens)
      .filter((x) => Number.isFinite(x) && x > 0)
      .sort((a, b) => a - b)
      .filter((x, i, a) => i === 0 || Math.abs(x - a[i - 1]) > 1)
    const payoffPreview = previewSpots
      .map((x) => ({ spot: Math.round(x), pnl: payoffFn98(x) }))
      .filter((pt) => Number.isFinite(pt.pnl))
    return {
      legs: priced,
      netPremium,
      maxProfit: stats.maxProfit,
      maxLoss: stats.maxLoss,
      breakevens: stats.breakevens,
      pop: stats.pop,
      margin,
      rewardRisk:
        stats.maxProfit !== null && stats.maxLoss !== null && stats.maxLoss < 0
          ? stats.maxProfit / Math.abs(stats.maxLoss)
          : null,
      beSigma,
      nearestBe,
      nearestBeDist,
      delta,
      theta,
      upsideUnlimited: tail.upsideUnlimited,
      downsideUnlimited: tail.downsideUnlimited,
      modeledCount,
      liveCount,
      unknownCount,
      sourceCounts,
      maxSpread: spreads.length ? Math.max(...spreads) : null,
      defined: !tail.upsideUnlimited && !tail.downsideUnlimited,
      entryCosts,
      netPremiumAfterEntryCosts: afterEntry(netPremium),
      maxProfitAfterEntryCosts: afterEntry(stats.maxProfit),
      maxLossAfterEntryCosts: afterEntry(stats.maxLoss),
      // Cash hint: weekly 45-DTE entries overlap ~6 sets, peak 7 (see
      // cash-hold study); margin is an estimate, never broker SPAN.
      peakCash7Sets: margin === null || margin === undefined ? null : margin * 7,
      avgCash6Sets: margin === null || margin === undefined ? null : margin * 6,
      returnOnMarginPct:
        stats.maxProfit !== null && margin > 0 ? (stats.maxProfit / margin) * 100 : null,
      creditOnMarginPct: margin > 0 ? (netPremium / margin) * 100 : null,
      payoffPreview,
      mixedExpiry,
      horizonYears: mixedExpiry ? frontYears : years,
      statsBasis: mixedExpiry ? 'front-expiry, far legs ~model' : 'expiry',
    }
  }

  // Optimizer hard filters (research/model candidates, never validated):
  // nearest-BE distance band in pts + max-profit floor + min-profit
  // (max-loss) floor. null/undefined bound = off. No breakeven fails an
  // active BE band; maxProfit null = Unlimited passes a floor;
  // maxLoss null = uncapped fails a min-profit floor.
  function passesOptimizerFilters(ev, filters) {
    if (!ev) return false
    const f = filters || {}
    const bound = (v) =>
      v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)
    const minBe = bound(f.minBeDist),
      maxBe = bound(f.maxBeDist)
    const minMaxP = bound(f.minMaxProfit),
      minMinP = bound(f.minMinProfit)
    if (minBe !== null || maxBe !== null) {
      const rawBe = ev.nearestBeDist
      if (
        rawBe === null ||
        rawBe === undefined ||
        (typeof rawBe === 'string' && rawBe.trim() === '')
      )
        return false
      const d = Number(rawBe)
      if (!Number.isFinite(d)) return false
      if (minBe !== null && d < minBe) return false
      if (maxBe !== null && d > maxBe) return false
    }
    if (
      minMaxP !== null &&
      (ev.maxProfit === null || ev.maxProfit === undefined ? Infinity : ev.maxProfit) < minMaxP
    )
      return false
    if (
      minMinP !== null &&
      (ev.maxLoss === null || ev.maxLoss === undefined ? -Infinity : ev.maxLoss) < minMinP
    )
      return false
    // BE-band research definition is credit-positive: a debit "lottery
    // tent" can pass BE-distance + max-profit while losing at spot.
    if (f.requireCredit && !(Number(ev.netPremium) > 0)) return false
    if (bound(f.minCredit) !== null && !(Number(ev.netPremium) >= bound(f.minCredit))) return false
    if (f.definedOnly && (ev.upsideUnlimited || ev.downsideUnlimited)) return false
    return true
  }

  // adjust98: why did candidates fail, and which are nearest misses?
  // Pure diagnostics over evaluated candidates + the same filter shape
  // as passesOptimizerFilters (plus optional minCredit / minPop /
  // definedOnly). Near-miss violation is a transparent normalised
  // distance (BE pts/100, rupee shortfall/1000, credit shortfall/1000,
  // POP shortfall, +5 per hard flag) — a sorting aid, never a score
  // that makes a failing candidate pass.
  function optimizerDiagnostics(candidates, filters, options) {
    const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean)
    const f = filters || {}
    const limit = Math.max(1, Math.floor(Number(options && options.limit) || 5))
    const bound = (v) =>
      v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)
    const minBe = bound(f.minBeDist),
      maxBe = bound(f.maxBeDist)
    const minMaxP = bound(f.minMaxProfit),
      minMinP = bound(f.minMinProfit)
    const minCredit = bound(f.minCredit),
      minPop = bound(f.minPop)
    const failCounts = {
      beTooNear: 0,
      beTooFar: 0,
      noBe: 0,
      maxProfit: 0,
      minProfit: 0,
      credit: 0,
      defined: 0,
      pop: 0,
    }
    let pass = 0
    const misses = []
    list.forEach((ev) => {
      const reasons = []
      let violation = 0
      if (minBe !== null || maxBe !== null) {
        const d =
          ev.nearestBeDist === null || ev.nearestBeDist === undefined || ev.nearestBeDist === ''
            ? null
            : Number(ev.nearestBeDist)
        if (d === null || !Number.isFinite(d)) {
          failCounts.noBe++
          reasons.push('no breakeven')
          violation += 5
        } else if (minBe !== null && d < minBe) {
          failCounts.beTooNear++
          reasons.push(`nearest BE ${Math.round(d)} pts < ${minBe} pts (too near)`)
          violation += (minBe - d) / 100
        } else if (maxBe !== null && d > maxBe) {
          failCounts.beTooFar++
          reasons.push(`nearest BE ${Math.round(d)} pts > ${maxBe} pts (too far)`)
          violation += (d - maxBe) / 100
        }
      }
      if (minMaxP !== null) {
        const mp =
          ev.maxProfit === null || ev.maxProfit === undefined ? Infinity : Number(ev.maxProfit)
        if (!(mp >= minMaxP)) {
          failCounts.maxProfit++
          reasons.push(
            `max profit ${Number.isFinite(mp) ? '₹' + Math.round(mp).toLocaleString('en-IN') : 'n/a'} < ₹${Math.round(minMaxP).toLocaleString('en-IN')}`
          )
          violation += Number.isFinite(mp) ? (minMaxP - mp) / 1000 : 5
        }
      }
      if (minMinP !== null) {
        const ml = ev.maxLoss === null || ev.maxLoss === undefined ? -Infinity : Number(ev.maxLoss)
        if (!(ml >= minMinP)) {
          failCounts.minProfit++
          reasons.push(
            ml === -Infinity
              ? 'unlimited max loss'
              : `max loss ₹${Math.round(ml).toLocaleString('en-IN')} below floor ₹${Math.round(minMinP).toLocaleString('en-IN')}`
          )
          violation += Number.isFinite(ml) ? (minMinP - ml) / 1000 : 5
        }
      }
      if (f.requireCredit && !(Number(ev.netPremium) > 0)) {
        failCounts.credit++
        reasons.push('net debit (credit > 0 required)')
        violation += Math.abs(Number(ev.netPremium) || 0) / 1000 + 1
      }
      if (minCredit !== null && !(Number(ev.netPremium) >= minCredit)) {
        failCounts.credit++
        reasons.push(
          `net credit ₹${Math.round(Number(ev.netPremium) || 0).toLocaleString('en-IN')} < ₹${Math.round(minCredit).toLocaleString('en-IN')}`
        )
        violation += Math.max(0, minCredit - (Number(ev.netPremium) || 0)) / 1000
      }
      if (f.definedOnly && (ev.upsideUnlimited || ev.downsideUnlimited)) {
        failCounts.defined++
        reasons.push('unlimited tail (defined risk only)')
        violation += 5
      }
      if (minPop !== null && !(Number(ev.pop) >= minPop && Number(ev.pop) < 99.5)) {
        failCounts.pop++
        reasons.push(
          ev.pop === null || ev.pop === undefined
            ? 'POP n/a'
            : `POP ~${Number(ev.pop).toFixed(1)}% < ${minPop}%`
        )
        violation += ev.pop == null ? 5 : Math.max(0, minPop - Number(ev.pop))
      }
      if (!reasons.length) pass++
      else misses.push({ candidate: ev, reasons, violation })
    })
    misses.sort((a, b) => a.violation - b.violation)
    return { total: list.length, pass, failCounts, nearest: misses.slice(0, limit) }
  }

  // Rank evaluated candidates by a transparent criterion. Single-metric
  // criteria sort by that metric (unbounded/null always last); 'balanced'
  // is a weighted average of min–max-normalised components (POP,
  // reward/risk, net credit, safety = −maxLoss, breakeven σ) scaled to
  // 0–100, with caller weights (default 1 each). Returns a NEW array of
  // { candidate, score } in rank order; inputs are not mutated.
  function rankCandidates(candidates, criterion, weights) {
    const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean)
    const w = weights || {}
    const weight = (k) => (w[k] === undefined || w[k] === null ? 1 : Math.max(0, Number(w[k]) || 0))
    // Unlimited profit against a capped loss has no finite ratio, but it is
    // the best possible one, so it ranks first instead of last.
    const rewardRisk132 = (x) =>
      x.rewardRisk ?? (x.maxProfit == null && x.maxLoss != null && x.maxLoss < 0 ? Infinity : null)
    const metric = {
      pop: (x) => x.pop,
      rewardRisk: rewardRisk132,
      credit: (x) => x.netPremium,
      beSigma: (x) => x.beSigma,
      margin: (x) => (x.margin === null || x.margin === undefined ? null : -x.margin),
      maxLoss: (x) => x.maxLoss,
      // Adjust50: max profit null = Unlimited (ranks first); min profit = maxLoss (null = uncapped, ranks last).
      maxProfit: (x) =>
        x.maxProfit === null || x.maxProfit === undefined ? Infinity : x.maxProfit,
      minProfit: (x) => x.maxLoss,
    }
    if (criterion !== 'balanced' && metric[criterion]) {
      const f = metric[criterion]
      return list
        .map((candidate) => ({ candidate, score: f(candidate) }))
        .sort((a, b) => {
          const av = a.score,
            bv = b.score
          const aBad = av === null || av === undefined || Number.isNaN(av) || av === -Infinity
          const bBad = bv === null || bv === undefined || Number.isNaN(bv) || bv === -Infinity
          if (aBad && bBad) return 0
          if (aBad) return 1
          if (bBad) return -1
          if (av === Infinity && bv === Infinity) return 0
          if (av === Infinity) return -1
          if (bv === Infinity) return 1
          return bv - av
        })
    }
    const components = [
      ['pop', (x) => x.pop],
      ['rewardRisk', rewardRisk132],
      ['credit', (x) => x.netPremium],
      ['safety', (x) => x.maxLoss],
      ['beSigma', (x) => x.beSigma],
    ]
    const ranges = components.map(([k, f]) => {
      const vals = list.map(f).filter((v) => v !== null && v !== undefined && Number.isFinite(v))
      return {
        k,
        f,
        lo: vals.length ? Math.min(...vals) : 0,
        hi: vals.length ? Math.max(...vals) : 0,
      }
    })
    const totalWeight = ranges.reduce((n, r) => n + weight(r.k), 0) || 1
    return list
      .map((candidate) => {
        let score = 0
        const breakdown = {}
        ranges.forEach(({ k, f, lo, hi }) => {
          const v = f(candidate)
          const norm =
            v === Infinity
              ? 1
              : v === null || v === undefined || !Number.isFinite(v)
                ? 0
                : hi === lo
                  ? 0.5
                  : (v - lo) / (hi - lo)
          breakdown[k] = ((weight(k) * norm) / totalWeight) * 100
          score += weight(k) * norm
        })
        return { candidate, score: (score / totalWeight) * 100, breakdown }
      })
      .sort((a, b) => b.score - a.score)
  }

  // Roll / adjustment candidate set for a current position. Descriptors:
  // { id, label, kind, closeLegs, openLegs, resultLegs, daysAdded, expiry }
  // closeLegs are closed at current prices (banking realized P&L),
  // openLegs are newly opened, resultLegs is the resulting position
  // (held legs keep their entryPrice; opened legs get priced by the
  // evaluator). Options: nextExpiry, currentExpiry, daysAdded (for the
  // roll-out), shifts (default ±100/±200), customShift, wingWidth
  // (default 500), atm (for the convert spread anchor fallback).
  // The convert candidate is D4-STYLE (SELL 2× PE at the long-call strike
  // K1 / BUY 2× PE at K1−500, added immediately) — D4 itself adds it only
  // conditionally (K1 < spot < K2, DTE > 7); adding it now is NOT the
  // validated D4 rule and the UI says so.
  function buildRollCandidates(legs, options) {
    const opts = options || {}
    const src = (Array.isArray(legs) ? legs : []).filter((l) => l && l.type)
    if (!src.length) return []
    const shifts = (
      Array.isArray(opts.shifts) && opts.shifts.length ? opts.shifts : [-200, -100, 100, 200]
    )
      .map(Number)
      .filter((s) => Number.isFinite(s) && s !== 0)
    const custom = Number(opts.customShift)
    if (Number.isFinite(custom) && custom !== 0 && !shifts.includes(custom)) shifts.push(custom)
    shifts.sort((a, b) => a - b)
    const wingWidth = Math.max(50, Math.round((Number(opts.wingWidth) || 500) / 50) * 50)
    const nextExpiry = opts.nextExpiry || null
    const daysAdded = Number.isFinite(Number(opts.daysAdded))
      ? Math.round(Number(opts.daysAdded))
      : 0
    // adjust93: roll-out preserves each leg's expiry GAP to the main
    // expiry — a front weekly hedge rolls to the weekly before the new
    // main expiry, not onto the main expiry itself (which silently
    // converted hedge+ratio into a same-expiry structure). Legs with
    // no explicit expiry follow the main expiry (nextExpiry).
    const srcTimes93 = src.map((l) => expiryTime92(l.expiry)).filter((t) => t !== null)
    const srcMainT93 = srcTimes93.length ? Math.max(...srcTimes93) : null
    const srcMainLeg93 = src.filter((l) => expiryTime92(l.expiry) === srcMainT93 && l.expiry)[0]
    const mainExpiry93 = (srcMainLeg93 && srcMainLeg93.expiry) || opts.currentExpiry || null
    const rolledExpiry93 = (leg, expiry) => {
      if (!expiry) return leg.expiry || null
      const t = expiryTime92(leg.expiry),
        nextT = expiryTime92(expiry)
      if (t === null || srcMainT93 === null || nextT === null || t === srcMainT93) return expiry
      return new Date(t + (nextT - srcMainT93)).toISOString().slice(0, 10)
    }
    const shifted = (delta, expiry) =>
      src.map((leg) =>
        leg.type === 'FUT'
          ? cloneLeg(leg, expiry ? { expiry: rolledExpiry93(leg, expiry) } : {})
          : cloneLeg(leg, {
              strike: Number(leg.strike) + delta,
              ...(expiry ? { expiry: rolledExpiry93(leg, expiry) } : {}),
            })
      )
    const stripEntry = (list) =>
      list.map((l) => {
        const c = cloneLeg(l)
        delete c.entryPrice
        return c
      })
    const out = []
    out.push({
      id: 'hold',
      label: 'Hold (no change)',
      kind: 'hold',
      closeLegs: [],
      openLegs: [],
      resultLegs: src.map((l) => cloneLeg(l)),
      daysAdded: 0,
      expiry: opts.currentExpiry || null,
    })
    out.push({
      id: 'close',
      label: 'Close now (all legs)',
      kind: 'close',
      closeLegs: src.map((l) => cloneLeg(l)),
      openLegs: [],
      resultLegs: [],
      daysAdded: 0,
      expiry: null,
    })
    if (nextExpiry) {
      const rolled = stripEntry(shifted(0, nextExpiry))
      out.push({
        id: 'roll-out',
        label: `Roll out to ${nextExpiry} (same strikes)`,
        kind: 'roll',
        closeLegs: src.map((l) => cloneLeg(l)),
        openLegs: rolled,
        resultLegs: rolled,
        daysAdded,
        expiry: nextExpiry,
      })
    }
    shifts.forEach((s) => {
      const moved = stripEntry(shifted(s, null))
      out.push({
        id: 'roll-' + s,
        label: `Roll ${s > 0 ? 'up +' : 'down '}${s} (same expiry)`,
        kind: 'roll',
        closeLegs: src.map((l) => cloneLeg(l)),
        openLegs: moved,
        resultLegs: moved,
        daysAdded: 0,
        expiry: opts.currentExpiry || null,
      })
    })
    if (nextExpiry) {
      shifts.forEach((s) => {
        const moved = stripEntry(shifted(s, nextExpiry))
        out.push({
          id: 'roll-out-' + s,
          label: `Roll out + ${s > 0 ? 'up +' : 'down '}${s} (${nextExpiry})`,
          kind: 'roll',
          closeLegs: src.map((l) => cloneLeg(l)),
          openLegs: moved,
          resultLegs: moved,
          daysAdded,
          expiry: nextExpiry,
        })
      })
    }
    // Add wing/hedge: buy back the net-short quantity on each side,
    // wingWidth beyond the extreme short strike.
    // adjust92: naked qty nets MAIN-expiry legs only — a defined wing
    // already covers its shorts (no extra wing), and a front weekly
    // hedge does not permanently net the main tail.
    const rollTimes92 = src.map((l) => expiryTime92(l.expiry)).filter((t) => t !== null)
    const rollMainT92 = rollTimes92.length ? Math.max(...rollTimes92) : null
    const isRollMain92 = (l) => {
      const t = expiryTime92(l.expiry)
      return t === null || rollMainT92 === null || t === rollMainT92
    }
    const netShort = (type) =>
      Math.max(
        0,
        src
          .filter((l) => l.type === type && isRollMain92(l))
          .reduce((n, l) => n + (l.action === 'SELL' ? 1 : -1) * Math.abs(Number(l.qty) || 1), 0)
      )
    const wings = []
    if (netShort('CE') > 0) {
      const k = Math.max(
        ...src
          .filter((l) => l.type === 'CE' && l.action === 'SELL' && isRollMain92(l))
          .map((l) => Number(l.strike))
      )
      wings.push({
        action: 'BUY',
        type: 'CE',
        strike: k + wingWidth,
        qty: netShort('CE'),
        expiry: mainExpiry93,
      })
    }
    if (netShort('PE') > 0) {
      const k = Math.min(
        ...src
          .filter((l) => l.type === 'PE' && l.action === 'SELL' && isRollMain92(l))
          .map((l) => Number(l.strike))
      )
      wings.push({
        action: 'BUY',
        type: 'PE',
        strike: k - wingWidth,
        qty: netShort('PE'),
        expiry: mainExpiry93,
      })
    }
    if (wings.length && wings.every((w) => w.strike > 0)) {
      out.push({
        id: 'add-wing',
        label: `Add wing/hedge (${wings.map((w) => `BUY ${w.qty}x ${w.strike} ${w.type}`).join(' + ')})`,
        kind: 'add',
        closeLegs: [],
        openLegs: wings,
        resultLegs: [...src.map((l) => cloneLeg(l)), ...wings],
        daysAdded: 0,
        expiry: opts.currentExpiry || null,
      })
    }
    // Convert: D4-style defensive put spread, added immediately.
    const longCe = src
      .filter((l) => l.type === 'CE' && l.action === 'BUY' && isRollMain92(l))
      .map((l) => Number(l.strike)) // adjust93 main K1, not front hedge
    const k1 = longCe.length
      ? Math.min(...longCe)
      : Number(opts.atm) > 0
        ? Math.round(Number(opts.atm) / 50) * 50
        : null
    if (k1 && k1 - 500 > 0) {
      const spread = [
        { action: 'SELL', type: 'PE', strike: k1, qty: 2, expiry: mainExpiry93 },
        { action: 'BUY', type: 'PE', strike: k1 - 500, qty: 2, expiry: mainExpiry93 },
      ]
      out.push({
        id: 'convert-put-spread',
        label: `Convert: add D4-style put spread now (SELL 2x ${k1} PE / BUY 2x ${k1 - 500} PE)`,
        kind: 'add',
        closeLegs: [],
        openLegs: spread,
        resultLegs: [...src.map((l) => cloneLeg(l)), ...spread],
        daysAdded: 0,
        expiry: opts.currentExpiry || null,
      })
    }
    return out
  }

  // Price one roll descriptor. priceFor(leg) -> { price, modeled } | null
  // for BOTH closing (current mark of the held leg) and opening legs.
  // execNet is gross cash to execute (credit positive): closing a BUY leg
  // sells it (+price), closing a SELL leg buys it back (−price), opening
  // legs pay/receive their premium. estCosts is the computeStrategyCosts
  // estimate for the execution trades, shown separately — never netted
  // silently. bankedRealized is the P&L locked by closing legs vs their
  // entry prices. Resulting-position max profit/loss are reported both
  // standalone (result legs at held/new entry prices) and combined
  // (priorBanked + bankedRealized + standalone), so a roll cannot hide a
  // locked loss behind a fresh-looking payoff. Any unpriced execution leg
  // makes the candidate null.
  function evaluateRollCandidate(descriptor, ctx) {
    const c = ctx || {}
    const spot = Number(c.spot),
      lotSize = Number(c.lotSize) || CONFIG.LOT_SIZE
    const vol = Number(c.vol) > 0 ? Number(c.vol) : CONFIG.DEFAULT_IV
    if (!descriptor || !(spot > 0) || typeof c.priceFor !== 'function') return null
    const yearsFor = (leg) => {
      const y = typeof c.yearsFor === 'function' ? Number(c.yearsFor(leg)) : Number(c.yearsList)
      return Number.isFinite(y) ? Math.max(0, y) : 0
    }
    let modeledCount = 0,
      liveCount = 0,
      unknownCount = 0,
      execNet = 0,
      bankedRealized = 0
    const execTrades = []
    const price = (leg) => {
      const q = c.priceFor(leg)
      if (!q || !Number.isFinite(Number(q.price)) || Number(q.price) < 0) return null
      if (q.modeled) modeledCount++
      else if (q.modeled === false) liveCount++
      else unknownCount++
      return Math.round(Number(q.price) * 100) / 100
    }
    for (const leg of descriptor.closeLegs || []) {
      const px = price(leg)
      if (px === null) return null
      const qty = Math.abs(Number(leg.qty) || 1)
      execNet += (leg.action === 'BUY' ? 1 : -1) * px * qty * lotSize
      const entry = Number(leg.entryPrice)
      if (Number.isFinite(entry)) {
        bankedRealized += (leg.action === 'BUY' ? px - entry : entry - px) * qty * lotSize
      }
      execTrades.push({
        action: leg.action === 'BUY' ? 'SELL' : 'BUY',
        priceAction: leg.action,
        type: leg.type,
        strike: leg.strike,
        qty,
        entryPrice: px,
        expiry: leg.expiry || null,
      }) /* adjust106 priceAction: stale-guard reprices same book side */
    }
    const openPriced = []
    for (const leg of descriptor.openLegs || []) {
      const px = price(leg)
      if (px === null) return null
      const qty = Math.abs(Number(leg.qty) || 1)
      execNet += (leg.action === 'SELL' ? 1 : -1) * px * qty * lotSize
      openPriced.push(cloneLeg(leg, { entryPrice: px }))
      execTrades.push({
        action: leg.action,
        priceAction: leg.action,
        type: leg.type,
        strike: leg.strike,
        qty,
        entryPrice: px,
        expiry: leg.expiry || null,
      })
    }
    // Result legs: held legs keep entry, opened legs take their exec price
    // (matched in order — openLegs are the tail of resultLegs for adds and
    // the whole of it for rolls).
    const resultLegs = (descriptor.resultLegs || []).map((leg) => cloneLeg(leg))
    if (openPriced.length) {
      const tail = resultLegs.slice(resultLegs.length - openPriced.length)
      tail.forEach((leg, i) => {
        leg.entryPrice = openPriced[i].entryPrice
      })
    }
    const priorBanked = Number(c.priorBanked) || 0
    let stats = { maxProfit: null, maxLoss: null, breakevens: [], pop: null }
    let statsBasis93 = 'expiry'
    let margin = 0,
      delta = 0,
      theta = 0
    if (resultLegs.length) {
      // adjust93: mixed-expiry result valued at FRONT expiry, far legs
      // BS-modelled over their gap (same basis as evaluateCandidate);
      // expiry-intrinsic on all legs mis-stated hedge/calendar rolls.
      const yrs93 = resultLegs.map(yearsFor)
      const front93 = Math.min(...yrs93)
      const gaps93 = yrs93.map((y) => Math.max(0, y - front93))
      const mixed93 = gaps93.some((g) => g > 1e-9)
      stats = computePayoffStats({
        legs: resultLegs,
        lotSize,
        spot,
        years: Math.max(0.001, front93),
        vol,
        payoffFn: mixed93 ? (x) => modelPnlAt(resultLegs, x, lotSize, vol, gaps93) : undefined,
      })
      statsBasis93 = mixed93 ? 'front-expiry, far legs ~model' : 'expiry'
      margin = estimateMargin(resultLegs, spot, lotSize).totalMargin
      resultLegs.forEach((leg) => {
        const g = optionGreeks(leg.type, spot, leg.strike, Math.max(0.0001, yearsFor(leg)), vol)
        const mult = (leg.action === 'BUY' ? 1 : -1) * (Number(leg.qty) || 1) * lotSize
        delta += g.delta * mult
        theta += g.theta * mult
      })
    } else {
      // Closed flat: the result is exactly the banked P&L.
      stats = { maxProfit: 0, maxLoss: 0, breakevens: [], pop: null }
    }
    // adjust93: execution costs include qty-weighted slippage (default
    // 0.5 pt, ctx.slippage overrides; 0 disables) like the advisor —
    // statutory-only costs understated every roll/close.
    const slip93 =
      c.slippage === undefined || c.slippage === null ? 0.5 : Math.max(0, Number(c.slippage) || 0)
    const estCosts = execTrades.length
      ? computeStrategyCosts(
          execTrades,
          lotSize,
          execTrades.map((l) => l.entryPrice),
          { brokerage: c.brokerage, asOf: c.asOf }
        ).totals.total +
        execTrades.reduce((n, l) => n + Math.abs(Number(l.qty) || 1), 0) * lotSize * slip93
      : 0
    // adjust92: banked/combined are NET of execution costs — a roll or
    // close cannot hide its costs outside the banked total.
    const bankedNet = bankedRealized - estCosts
    const bankedTotal = priorBanked + bankedNet
    const tail = tailRisk(resultLegs, resultLegs.map(yearsFor)) // segment tails after front expiry
    return {
      id: descriptor.id,
      label: descriptor.label,
      kind: descriptor.kind,
      expiry: descriptor.expiry || null,
      daysAdded: descriptor.daysAdded || 0,
      execNet,
      estCosts,
      bankedRealized,
      bankedNet,
      bankedTotal,
      execLegs92: execTrades.map((l) => ({ ...l })),
      resultLegs,
      maxProfit: stats.maxProfit,
      maxLoss: stats.maxLoss,
      combinedMaxProfit: stats.maxProfit === null ? null : bankedTotal + stats.maxProfit,
      combinedMaxLoss: stats.maxLoss === null ? null : bankedTotal + stats.maxLoss,
      breakevens: stats.breakevens,
      pop: stats.pop,
      margin,
      delta,
      theta,
      upsideUnlimited: tail.upsideUnlimited,
      downsideUnlimited: tail.downsideUnlimited,
      modeledCount,
      liveCount,
      unknownCount,
      statsBasis: statsBasis93,
    }
  }

  // Best roll candidate by a user-chosen criterion (highlight only — the
  // comparator shows trade-offs, never a single "recommended" answer).
  // Returns the winning candidate object or null.
  function bestRollCandidate(candidates, criterion) {
    const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean)
    if (!list.length) return null
    const f =
      {
        execNet: (x) => x.execNet,
        maxLoss: (x) => x.combinedMaxLoss,
        pop: (x) => x.pop,
        margin: (x) => -x.margin,
        theta: (x) => x.theta,
        delta: (x) => -Math.abs(x.delta),
      }[criterion] || ((x) => x.combinedMaxLoss)
    let best = null,
      bestVal = null
    list.forEach((x) => {
      const v = f(x)
      if (v === null || v === undefined || !Number.isFinite(v)) return
      if (bestVal === null || v > bestVal) {
        best = x
        bestVal = v
      }
    })
    return best
  }

  // ── Master round (12 Dec 2026): provenance, dashboard, aggregate risk ──
  // No-arbitrage bounds for an option quote. A lastPrice outside them for the
  // current spot is a stale old trade, not a live quote (27000PE case).
  function quoteBounds(type, spot, strike, years) {
    const s = Number(spot),
      k = Number(strike)
    // adjust93: invalid/negative years is unknown tenor, not 0 — silently
    // using undiscounted bounds rejected valid PE quotes below intrinsic.
    const y = years === undefined || years === null ? 0 : Number(years)
    if (!(s > 0) || !(k > 0) || (type !== 'CE' && type !== 'PE') || !Number.isFinite(y) || y < 0)
      return null
    const discK = k * Math.exp(-CONFIG.RISK_FREE_RATE * y)
    return type === 'CE'
      ? { lower: Math.max(s - discK, 0), upper: s }
      : { lower: Math.max(discK - s, 0), upper: discK }
  }
  function isStaleQuote(type, spot, strike, years, price) {
    if (price === null || price === undefined || price === '') return true
    const p = Number(price)
    const b = quoteBounds(type, spot, strike, years)
    if (!b || !Number.isFinite(p) || p < 0) return true
    // adjust93 (M7): 0 is a legitimate quote for a worthless OTM leg
    // (lower bound 0); it is stale only below the discounted floor.
    return p < b.lower - 0.1 || p > b.upper + 0.1
  }
  // Chain age label: never call a weekend/cached chain "live".
  // ts: NSE "04-Dec-2026 15:40:14" or ISO/date; now: Date/ms (injectable).
  /* The day whose closing prices this NSE timestamp carries, as YYYY-MM-DD, but
     only when the market is shut and no later session has closed since. NSE
     holidays are not listed here, so after one this returns null. */
  function sessionClose(ts, now) {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/.exec(
      String(ts || '').trim()
    )
    if (!m) return null
    if (m[4] && Number(m[4]) * 60 + Number(m[5]) < 930) return null // taken during the session
    const day = Date.parse(`${m[1]} ${m[2]} ${m[3]} UTC`)
    if (!Number.isFinite(day)) return null
    const ist = (now instanceof Date ? now.getTime() : Number(now) || Date.now()) + 5.5 * 3600000
    const weekday = (ms) => ![0, 6].includes(new Date(ms).getUTCDay())
    const mins = Math.floor((ist % 86400000) / 60000)
    let last = Math.floor(ist / 86400000) * 86400000
    if (weekday(last) && mins >= 555 && mins < 930) return null // open now
    if (mins < 930) last -= 86400000
    while (!weekday(last)) last -= 86400000
    return day === last ? new Date(day).toISOString().slice(0, 10) : null
  }
  function chainAgeLabel(ts, now) {
    const raw = String(ts || '').trim()
    if (!raw) return { label: 'chain time unknown — not labelled live', stale: true, ageMin: null }
    // Adjust38: only a real NSE-shaped timestamp may be labelled live.
    // Garbage ('not-a-date') previously parsed as year 0530 and invented
    // a weekday; a future timestamp was clamped to age 0 = live.
    const m38 = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(raw)
    if (!m38)
      return {
        label: 'chain ' + raw + ' — age unknown, not labelled live',
        stale: true,
        ageMin: null,
      }
    let t = Date.parse(raw.replace(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/, '$1 $2 $3') + ' GMT+0530') // NSE timestamps are IST
    if (!Number.isFinite(t))
      return {
        label: 'chain ' + raw + ' — age unknown, not labelled live',
        stale: true,
        ageMin: null,
      }
    const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now()
    if (t > nowMs + 5 * 60000)
      return {
        label: 'chain ' + raw + ' — future timestamp, not labelled live',
        stale: true,
        ageMin: null,
      }
    const ageMin = Math.max(0, Math.round((nowMs - t) / 60000))
    const istDay = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10)
    const sameDay = istDay(t) === istDay(nowMs)
    // Weekday in IST (date-only stamps shifted a day in UTC/EST before).
    const dow = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
      new Date(t + 5.5 * 3600000).getUTCDay()
    ]
    // adjust93 (M7) + adjust96: live only inside NSE market hours
    // (Mon-Fri 09:15-15:30 IST — same bound as the builder's
    // istMarketOpen; the old 15:35 grace made chainAge call a chain
    // live while chainIsLive/deploy called it stale) for BOTH the
    // stamp and now — a fresh 03:00 or Saturday stamp, or a 15:40
    // stamp read at 15:50, is not a live chain.
    const istMins93 = (ms) => {
      const d = new Date(ms + 5.5 * 3600000)
      return d.getUTCHours() * 60 + d.getUTCMinutes()
    }
    const istDow93 = (ms) => new Date(ms + 5.5 * 3600000).getUTCDay()
    const inHours93 = (ms) => {
      const dw = istDow93(ms),
        mn = istMins93(ms)
      return dw >= 1 && dw <= 5 && mn >= 9 * 60 + 15 && mn <= 15 * 60 + 30
    }
    if (sameDay && ageMin <= 20 && inHours93(t) && inHours93(nowMs))
      return { label: 'live chain · ' + raw, stale: false, ageMin }
    if (!sameDay)
      return { label: dow + ' close · ' + raw + ' — market closed / not live', stale: true, ageMin }
    if (!inHours93(nowMs) || !inHours93(t))
      return {
        label: dow + ' chain · ' + raw + ' — outside market hours / not live',
        stale: true,
        ageMin,
      }
    return {
      label: 'delayed chain · ' + raw + ' (' + ageMin + ' min old) — not live',
      stale: true,
      ageMin,
    }
  }
  /* adjust105 (Grok server-meta diff): client freshness from server meta.
     Meta is validated (schema + label + timestamp match); anything
     missing/malformed/mismatched falls back to chainAgeLabel. Server
     verdict can only DOWNGRADE: live requires meta fresh AND a local
     recompute at `now` fresh, so a cached payload whose meta said live
     can never stay live after close / past the 20-min window. */
  function chainFreshness105(chain, now) {
    const ts = String(chain?.records?.timestamp || '')
    const local = chainAgeLabel(ts, now)
    const fallback = {
      ...local,
      live: !local.stale,
      state: local.stale ? 'stale' : 'live',
      source: 'client-fallback',
      fetchedAt: null,
      servedAt: null,
      cacheHit: false,
      marketOpen: null,
    }
    const meta = chain?.meta,
      f = meta?.freshness
    const servedMs = Date.parse(meta?.servedAt || '')
    if (
      !meta ||
      meta.schema !== 'nifty-chain-meta-v1' ||
      !f ||
      typeof f.stale !== 'boolean' ||
      typeof f.label !== 'string' ||
      !f.label ||
      String(meta.chainTimestamp || '') !== ts ||
      !Number.isFinite(servedMs)
    )
      return fallback
    const stale = f.stale || local.stale
    return {
      label: stale && !f.stale ? local.label : f.label,
      stale,
      live: !stale,
      ageMin: local.ageMin !== null ? local.ageMin : Number.isFinite(f.ageMin) ? f.ageMin : null,
      state: stale ? (f.stale ? f.state || 'stale' : 'stale') : 'live',
      source: 'server-meta',
      fetchedAt: meta.fetchedAt || null,
      servedAt: meta.servedAt || null,
      cacheHit: !!(meta.cache && meta.cache.hit),
      marketOpen: typeof f.marketOpen === 'boolean' ? f.marketOpen : null,
    }
  }
  /* A saved daily snapshot (scripts/capture-chain-snapshot.js) as an
     NSE-shaped chain. Returns null if it is malformed, dated in the future,
     or its expiry has passed. The timestamp is date-only because capture
     time is not recorded; chainAgeLabel can therefore never call it live. */
  function chainFromSnapshot(snapshot, now) {
    const isoRe = /^(\d{4})-(\d{2})-(\d{2})$/
    const spot = Number(snapshot?.spot)
    const rows = snapshot?.strikes
    if (!isoRe.test(snapshot?.date || '') || !isoRe.test(snapshot?.expiry || '')) return null
    if (!(spot > 0) || !Array.isArray(rows)) return null
    const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now()
    const today = new Date(nowMs + 5.5 * 3600000).toISOString().slice(0, 10)
    if (snapshot.date > today || snapshot.expiry < today) return null
    const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
    const nseDate = (iso) => {
      const [, y, m, d] = isoRe.exec(iso)
      return `${d}-${months[Number(m) - 1]}-${y}`
    }
    const expiry = nseDate(snapshot.expiry)
    const side = (ltp, iv) =>
      Number(ltp) > 0 ? { lastPrice: Number(ltp), impliedVolatility: Number(iv) || 0 } : undefined
    const data = rows
      .filter((r) => Number(r?.strike) > 0)
      .map((r) => ({
        expiryDate: expiry,
        strikePrice: Number(r.strike),
        CE: side(r.ceLtp, r.ceIv),
        PE: side(r.peLtp, r.peIv),
      }))
      .filter((r) => r.CE || r.PE)
    if (!data.length) return null
    // Only the captured expiry has quotes. The following Tuesdays (NIFTY's
    // weekly expiry day) stay selectable and are model-priced by the caller.
    const expiryDates = [expiry]
    const next = new Date(`${snapshot.expiry}T00:00:00Z`)
    while (expiryDates.length < 10) {
      next.setUTCDate(next.getUTCDate() + 1)
      if (next.getUTCDay() === 2 && next - Date.parse(snapshot.expiry) > 3 * 86400000)
        expiryDates.push(nseDate(next.toISOString().slice(0, 10)))
    }
    return {
      records: {
        underlyingValue: spot,
        timestamp: nseDate(snapshot.date),
        expiryDates,
        selectedExpiry: expiry,
        data,
      },
    }
  }
  function markValue(text, source) {
    const s = String(source || '')
    return s === 'model' ||
      s === 'stale' ||
      s === 'default' ||
      s === 'simulated' ||
      s === 'cached' ||
      s === 'last-close' ||
      s === 'unknown' ||
      s === 'carried' ||
      s === 'carried-forward' ||
      s === 'interpolated'
      ? '~' + text
      : String(text)
  }
  // Dashboard aggregation over tidy trade rows {strategy,group,expiry,entry,exit,pnl,win,costs,measure}
  function dashboardAggregate(rows, filters) {
    const f = filters || {}
    const list = (Array.isArray(rows) ? rows : [])
      .filter(
        (r) =>
          r &&
          r.pnl !== null &&
          r.pnl !== undefined &&
          r.pnl !== '' &&
          Number.isFinite(Number(r.pnl))
      ) // adjust93 null pnl != 0 trade
      .filter((r) => !f.group || f.group === 'all' || r.group === f.group)
      .filter((r) => !f.measure || f.measure === 'all' || r.measure === f.measure)
      .filter((r) => !f.from || String(r.expiry || r.exit || '') >= f.from)
      .filter((r) => !f.to || String(r.expiry || r.exit || '') <= f.to)
    const bucket = (keyFn) => {
      const m = new Map()
      list.forEach((r) => {
        const k = keyFn(r)
        if (!k) return
        const o = m.get(k) || { key: k, pnl: 0, trades: 0, wins: 0 }
        o.pnl += Number(r.pnl)
        o.trades++
        if (Number(r.pnl) > 0) o.wins++
        m.set(k, o)
      })
      return [...m.values()]
        .map((o) => ({ ...o, winRate: o.trades ? (o.wins / o.trades) * 100 : null }))
        .sort((a, b) => String(a.key).localeCompare(String(b.key)))
    }
    const byStrategy = bucket((r) => r.strategy).sort((a, b) => b.pnl - a.pnl)
    const byMonth = bucket((r) => String(r.expiry || r.exit || '').slice(0, 7))
    const byYear = bucket((r) => String(r.expiry || r.exit || '').slice(0, 4))
    const sorted = [...list].sort((a, b) =>
      String(a.expiry || a.exit || '').localeCompare(String(b.expiry || b.exit || ''))
    )
    let cum = 0,
      peak = 0
    const equity = sorted.map((r) => {
      cum += Number(r.pnl)
      peak = Math.max(peak, cum)
      return { date: r.expiry || r.exit || '', equity: cum, drawdown: cum - peak }
    })
    const pnls = list.map((r) => Number(r.pnl))
    const histogram = (() => {
      if (!pnls.length) return []
      const lo = Math.min(...pnls),
        hi = Math.max(...pnls),
        w = (hi - lo) / 10 || 1
      return Array.from({ length: 10 }, (_, i) => ({
        lo: lo + i * w,
        hi: lo + (i + 1) * w,
        count: pnls.filter((p) => p >= lo + i * w && (i === 9 ? p <= hi : p < lo + (i + 1) * w))
          .length,
      }))
    })()
    const heatmap = {} // heatmap[year][month1-12]=pnl
    byMonth.forEach((o) => {
      const [y, m] = o.key.split('-')
      if (!y || !m) return
      ;(heatmap[y] = heatmap[y] || {})[Number(m)] = o.pnl
    })
    return {
      rows: list,
      byStrategy,
      byMonth,
      byYear,
      equity,
      histogram,
      heatmap,
      totalPnl: pnls.reduce((a, b) => a + b, 0),
      trades: list.length,
      wins: pnls.filter((p) => p > 0).length,
      winRate: list.length ? (pnls.filter((p) => p > 0).length / list.length) * 100 : null,
      maxDrawdown: equity.length ? Math.min(...equity.map((e) => e.drawdown)) : 0,
    }
  }
  function csvEscape(v) {
    let s = v === null || v === undefined ? '' : String(v)
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  // Flat tidy Power BI pack: one row per trade + strategy summary rows are
  // separate exports (summary flag picks table). Plain numbers, ISO dates.
  function powerBiCsv(rows, summary) {
    if (summary) {
      const agg = dashboardAggregate(rows, {})
      const head = 'strategy,group,measure,trades,wins,win_rate_pct,total_pnl,provenance'
      const lines = agg.byStrategy.map((o) => {
        const r0 = (rows || []).find((r) => r.strategy === o.key) || {}
        return [
          o.key,
          r0.group || '',
          r0.measure || '',
          o.trades,
          o.wins,
          o.winRate === null ? '' : o.winRate.toFixed(2),
          Math.round(o.pnl),
          r0.provenance ||
            'unknown — not recorded' /* adjust93 (M6) never fabricate validated provenance */,
        ]
          .map(csvEscape)
          .join(',')
      })
      return [head, ...lines].join('\n') + '\n'
    }
    const head = 'strategy,group,expiry,entry,exit,pnl,win,costs,measure,provenance'
    const lines = (Array.isArray(rows) ? rows : []).map((r) =>
      [
        r.strategy || '',
        r.group || '',
        r.expiry || '',
        r.entry || '',
        r.exit || '',
        r.pnl !== null && r.pnl !== undefined && r.pnl !== '' && Number.isFinite(Number(r.pnl))
          ? Math.round(Number(r.pnl))
          : '',
        r.pnl !== null && r.pnl !== undefined && r.pnl !== '' && Number(r.pnl) > 0 ? 1 : 0,
        r.costs === undefined || r.costs === null ? '' : r.costs,
        r.measure || '',
        r.provenance || 'unknown — not recorded',
      ]
        .map(csvEscape)
        .join(',')
    )
    return [head, ...lines].join('\n') + '\n'
  }
  // Aggregate risk across positions: legs [{action,type,strike,qty,entryPrice,years,iv,expiry,book}]
  // Per-leg years/IV (caller supplies; ivSource labels model IV). Greeks in
  // ₹ terms: delta ₹/pt, theta ₹/day, vega ₹/IV-pt (optionGreeks vega is /100).
  function aggregateRisk(legs, spot, lotSize) {
    // A future has no strike but carries the largest delta and tail risk.
    const list = (Array.isArray(legs) ? legs : []).filter(
      (l) => l && (l.type === 'FUT' || Number(l.strike) > 0)
    )
    const lot = Number(lotSize) || CONFIG.LOT_SIZE
    const s = Number(spot)
    const out = {
      delta: 0,
      gamma: 0,
      theta: 0,
      vega: 0,
      legs: list.length,
      maxProfit: null,
      maxLoss: null,
      margin: null,
      modeledIvLegs: 0,
      byExpiry: Object.create(null),
      byBook: Object.create(null),
    } // adjust123 prototype-pollution guard
    if (!list.length || !(s > 0)) return out
    list.forEach((leg) => {
      const years = Math.max(0.0001, Number(leg.years) || 0.0001)
      const iv =
        Number(leg.iv) > 0
          ? Number(leg.iv) > 1
            ? Number(leg.iv) / 100
            : Number(leg.iv)
          : CONFIG.DEFAULT_IV
      if (
        leg.type !== 'FUT' &&
        (!(Number(leg.iv) > 0) || leg.ivSource === 'model' || leg.ivSource === 'default')
      )
        out.modeledIvLegs++
      const g = optionGreeks(leg.type, s, Number(leg.strike), years, iv)
      const mult = (leg.action === 'BUY' ? 1 : -1) * (Number(leg.qty) || 1) * lot
      const d = {
        delta: g.delta * mult,
        gamma: g.gamma * mult,
        theta: g.theta * mult,
        vega: g.vega * mult,
      }
      ;['delta', 'gamma', 'theta', 'vega'].forEach((k) => {
        out[k] += d[k]
      })
      ;[
        ['byExpiry', leg.expiry || 'unknown'],
        ['byBook', leg.book || 'all'],
      ].forEach(([bag, key]) => {
        const o = (out[bag][key] = out[bag][key] || { delta: 0, theta: 0, vega: 0, legs: 0 })
        o.delta += d.delta
        o.theta += d.theta
        o.vega += d.vega
        o.legs++
      })
    })
    const stats = computePayoffStats({ legs: list, lotSize: lot, spot: s, years: 30 / 365 })
    out.maxProfit = stats.maxProfit
    out.maxLoss = stats.maxLoss
    out.maxProfitUnlimited = stats.maxProfitUnlimited
    out.maxLossUnlimited = stats.maxLossUnlimited
    try {
      out.margin = estimateMargin(list, s, lot).totalMargin
    } catch (e) {
      out.margin = null
    }
    return out
  }
  // Crosshair data: value of each visible series at x (linear interp of
  // [{x,y}] points or valueAt fn), plus pinned delta. Pure; UI draws lines.
  function crosshairData(series, x, pinnedX) {
    const val = (s, at) => {
      if (!s || s.visible === false || !Number.isFinite(at)) return null
      if (typeof s.valueAt === 'function') {
        const v = Number(s.valueAt(at))
        return Number.isFinite(v) ? v : null
      }
      const pts = (s.points || [])
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .sort((a, b) => a.x - b.x)
      if (!pts.length) return null
      if (at <= pts[0].x) return pts[0].y
      if (at >= pts[pts.length - 1].x) return pts[pts.length - 1].y
      for (let i = 1; i < pts.length; i++)
        if (at <= pts[i].x) {
          const a = pts[i - 1],
            b = pts[i]
          return a.y + ((b.y - a.y) * (at - a.x)) / (b.x - a.x || 1)
        }
      return null
    }
    return (Array.isArray(series) ? series : []).map((s) => {
      const y = val(s, x)
      const py = pinnedX === null || pinnedX === undefined ? null : val(s, pinnedX)
      return {
        label: s.label || '',
        color: s.color || '',
        y,
        pinnedY: py,
        delta: y !== null && py !== null ? y - py : null,
        visible: s.visible !== false,
      }
    })
  }
  // Verified event seeds only (audit E/F §4, verified 12 Dec 2026). Budget is
  // EXPECTED not official; Tuesday expiry rule provisional for 2027.
  const EVENT_SEEDS = [
    {
      date: '2027-02-01',
      type: 'budget',
      label: 'Union Budget 2027-28 (expected, not official)',
      source: 'widely reported; no official notice found',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-02-05',
      type: 'rbi',
      label: 'RBI MPC decision (meeting 3–5 Feb)',
      source: 'RBI FY27 schedule',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-01-27',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-03-17',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-04-28',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-06-09',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-07-28',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-09-15',
      type: 'fomc',
      label: 'FOMC decision',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '2027-11-17',
      type: 'fomc',
      label: 'FOMC decision (26–27 Oct = strategy meeting, no rate decision)',
      source: 'Federal Reserve revised tentative schedule 12 Nov 2026',
      verifiedOn: '2026-12-12',
    },
    {
      date: '',
      type: 'expiry-rule',
      label:
        'NIFTY weekly expiry Tuesday, monthly last Tuesday, holiday → previous trading day (2027 provisional until NSE holiday circular; derive dates from live chain)',
      source: 'expiry schedule summary',
      verifiedOn: '2026-12-12',
    },
  ]
  function eventsInWindow(events, fromIso, toIso) {
    return (Array.isArray(events) ? events : [])
      .filter((e) => e && e.date && e.date >= fromIso && e.date <= toIso)
      .sort((a, b) => a.date.localeCompare(b.date))
  }

  // adjust39: one OI context. PCR = total Put OI / total Call OI.
  // Supports = largest Put OI strikes BELOW spot; resistances =
  // largest Call OI strikes ABOVE spot. Positioning levels, not
  // guaranteed support/resistance. Null on zero total OI.
  function oiContext(rows, spot) {
    // adjust42 (Duck): missing OI stays missing (null), never zero;
    // negative OI is invalid; duplicate strikes are NOT summed (first
    // kept, duplicates flagged); concentration share uses same-side total.
    const raw = (Array.isArray(rows) ? rows : []).filter(
      (r) => r && Number.isFinite(Number(r.strike)) && Number(r.strike) > 0
    )
    const seen = new Set()
    let duplicateRows = 0,
      invalidRows = 0
    const list = []
    for (const r of raw) {
      const k = Number(r.strike)
      if (seen.has(k)) {
        duplicateRows++
        continue
      }
      seen.add(k)
      const norm = (v) =>
        v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)
      const callOi = norm(r.callOi),
        putOi = norm(r.putOi)
      if ((callOi !== null && callOi < 0) || (putOi !== null && putOi < 0)) invalidRows++
      list.push({
        ...r,
        strike: k,
        callOi: callOi !== null && callOi >= 0 ? callOi : null,
        putOi: putOi !== null && putOi >= 0 ? putOi : null,
      })
    }
    const totC = list.reduce((sum, r) => sum + (r.callOi || 0), 0)
    const totP = list.reduce((sum, r) => sum + (r.putOi || 0), 0)
    if (!list.length || totC + totP <= 0 || !(spot > 0)) return null
    const mk = (r, oi, chg, sideTotal) => ({
      strike: r.strike,
      oi,
      chgOi: chg || 0,
      distance: Math.round(r.strike - spot),
      share: sideTotal > 0 ? oi / sideTotal : null,
    })
    const partialRows = list.filter((r) => r.callOi === null || r.putOi === null).length
    const supAll = list
      .filter((r) => r.strike < spot && r.putOi > 0)
      .sort(
        (a, b) =>
          b.putOi - a.putOi ||
          Math.abs(a.strike - spot) - Math.abs(b.strike - spot) ||
          a.strike - b.strike
      )
    const resAll = list
      .filter((r) => r.strike > spot && r.callOi > 0)
      .sort(
        (a, b) =>
          b.callOi - a.callOi ||
          Math.abs(a.strike - spot) - Math.abs(b.strike - spot) ||
          a.strike - b.strike
      )
    const supports = supAll.slice(0, 3).map((r) => mk(r, r.putOi, r.putChgOi, totP))
    const resistances = resAll.slice(0, 3).map((r) => mk(r, r.callOi, r.callChgOi, totC))
    const scope = {
      strikes: list.length,
      from: Math.min(...list.map((r) => r.strike)),
      to: Math.max(...list.map((r) => r.strike)),
      partialRows,
      partial: partialRows > 0,
      duplicateRows,
      invalidRows,
      tieSupport: supAll.length > 1 && supAll[0].putOi === supAll[1].putOi,
      tieResistance: resAll.length > 1 && resAll[0].callOi === resAll[1].callOi,
      tieMaxPain: false,
    }
    let maxPain = null,
      minPain = Infinity
    list.forEach((cand) => {
      let pain = 0
      list.forEach((r) => {
        if (r.strike < cand.strike) pain += (cand.strike - r.strike) * (r.callOi || 0)
        if (r.strike > cand.strike) pain += (r.strike - cand.strike) * (r.putOi || 0)
      })
      if (pain < minPain - 1e-9) {
        minPain = pain
        maxPain = cand.strike
        scope.tieMaxPain = false
      } else if (Math.abs(pain - minPain) <= 1e-9 && cand.strike !== maxPain)
        scope.tieMaxPain = true
    })
    const volNorm = (v) =>
      v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0
        ? null
        : Number(v)
    const totCV = list.reduce((sum, r) => sum + (volNorm(r.callVol) || 0), 0)
    const totPV = list.reduce((sum, r) => sum + (volNorm(r.putVol) || 0), 0)
    const hasCall = list.some((r) => r.callOi !== null),
      hasPut = list.some((r) => r.putOi !== null)
    // adjust43: all-missing put side is unknown PCR, not fabricated 0.
    return {
      pcr: hasCall && hasPut && totC > 0 ? totP / totC : null,
      pcrVolume: totCV > 0 ? totPV / totCV : null,
      supports,
      resistances,
      maxPain,
      totalCallOi: totC,
      totalPutOi: totP,
      scope,
      thresholds: { bullish: 1.2, bearish: 0.7 },
    }
  }

  // adjust45: one named PCR tier table. Surfaces used 0.7/0.8/0.85/0.9/
  // 0.95/1.0/1.05/1.1/1.2/1.3 bands with opposite meanings for the same
  // value; tiers are heuristic positioning reads, not a forecast.
  function pcrBand(pcr) {
    if (pcr === null || pcr === undefined || !Number.isFinite(Number(pcr))) return null
    const v = Number(pcr)
    if (v < 0.7)
      return {
        tier: 'extreme-low',
        label: 'PCR <0.7 — heavy call writing (heuristic bearish)',
        neutral: false,
      }
    if (v < 0.8)
      return { tier: 'low', label: 'PCR 0.7–0.8 — low, below ideal (heuristic)', neutral: false }
    if (v <= 1.2)
      return {
        tier: 'ideal',
        label: 'PCR 0.8–1.2 — neutral/ideal range (heuristic)',
        neutral: true,
      }
    if (v <= 1.3)
      return {
        tier: 'high',
        label: 'PCR 1.2–1.3 — heavy put writing (heuristic bullish)',
        neutral: false,
      }
    return {
      tier: 'extreme-high',
      label: 'PCR >1.3 — extreme put writing, contrarian caution (heuristic)',
      neutral: false,
    }
  }

  // adjust41: dynamic BE-at-Call-OI-wall iteration. Fixed ATM offsets
  // only put BE on the wall when wall distance happened to match.
  // price(strike) must be same entry pricing loaded legs will use.
  function anchorCallOiBE(opts) {
    const o = opts || {},
      wall = Number(o.wall),
      atm = Math.round(Number(o.atm) / 50) * 50,
      price = o.price
    if (!(wall > 0) || !(atm > 0) || typeof price !== 'function') return null
    let best = null
    const cands53 = []
    const consider = (legs, creditPts, breakeven) => {
      if (!(creditPts > 0) || !Number.isFinite(breakeven)) return
      const err = breakeven - wall,
        cand = { legs, creditPts, breakeven, wall, error: err, absError: Math.abs(err) }
      cands53.push(cand)
      if (
        !best ||
        cand.absError < best.absError - 1e-9 ||
        (Math.abs(cand.absError - best.absError) <= 1e-9 && err <= 0 && best.error > 0)
      )
        best = cand
    }
    if (o.kind === 'spread') {
      for (let short = wall - 1000; short <= wall; short += 50) {
        if (short <= atm) continue
        const sp = price(short),
          bp = price(short + 500)
        if (!(sp > 0) || !(bp >= 0)) continue
        const credit = sp - bp
        consider(
          [
            ['SELL', 'CE', short, 1],
            ['BUY', 'CE', short + 500, 1],
          ],
          credit,
          short + credit
        )
      }
    } else if (o.kind === 'ratio14' || o.kind === 'ratio14wing') {
      // adjust52: 1:4 BE at wall. Validated offsets BUY ATM+700 /
      // SELL 4x ATM+1050 (plain) and +650/+1050/+2150 wing (defined),
      // BE ~ATM+1250. Search buy/short near those widths so BE~=wall;
      // wing fixed short+1100 (defined cap preserved).
      for (let buy = atm - 100; buy <= wall; buy += 50) {
        const bp = price(buy)
        if (!(bp > 0)) continue
        for (let short = buy + 250; short <= buy + 600; short += 50) {
          const sp = price(short)
          if (!(sp > 0)) continue
          if (o.kind === 'ratio14wing') {
            const wq = Number(o.wingQty) || 3,
              wd = Number(o.wingDist) || 1100
            const wp = price(short + wd)
            if (!(wp >= 0)) continue
            const credit = 4 * sp - bp - wq * wp
            // BE between short and wing: credit+(S-buy)-4(S-short)=0
            // => S=(credit-buy+4short)/3. With a 1x wing (wq<3) the
            // payoff keeps falling above the wing, so BE can sit past
            // it: S=(credit-buy+4short-wq*wing)/(3-wq).
            let be = (credit - buy + 4 * short) / 3
            if (be >= short + wd) {
              if (wq >= 3) continue
              be = (credit - buy + 4 * short - wq * (short + wd)) / (3 - wq)
            }
            if (be <= short) continue
            consider(
              [
                ['BUY', 'CE', buy, 1],
                ['SELL', 'CE', short, 4],
                ['BUY', 'CE', short + wd, wq],
              ],
              credit,
              be
            )
          } else {
            const credit = 4 * sp - bp,
              be = (credit - buy + 4 * short) / 3
            if (be <= short) continue
            consider(
              [
                ['BUY', 'CE', buy, 1],
                ['SELL', 'CE', short, 4],
              ],
              credit,
              be
            )
          }
        }
      }
    } else if (o.kind === 'ratio') {
      // Buy near ATM (+/-300) and width 400-900 keeps structure near
      // validated BUY ATM / SELL 5x ATM+700; far walls may only get
      // closest achievable BE — error is returned and shown, not hidden.
      for (let buy = atm - 300; buy <= atm + 300; buy += 50) {
        const bp = price(buy)
        if (!(bp > 0)) continue
        for (let short = buy + 400; short <= buy + 900; short += 50) {
          const sp = price(short)
          if (!(sp > 0)) continue
          const credit = 5 * sp - bp,
            be = (credit - buy + 5 * short) / 4
          if (be <= short) continue
          consider(
            [
              ['BUY', 'CE', buy, 1],
              ['SELL', 'CE', short, 5],
            ],
            credit,
            be
          )
        }
      }
    }
    // adjust53: among candidates whose BE lands within 25 pts of the
    // wall (or the closest achievable band), prefer the validated
    // offset family (preferBuyOffset / preferWidth) instead of an
    // arbitrary first-found combo — anchoring shifts the validated
    // legs out, it does not reshape them.
    if (best && (o.preferBuyOffset != null || o.preferWidth != null)) {
      const band = cands53.filter((c) => c.absError <= Math.max(25, best.absError))
      const dev = (c) => {
        const b = c.legs[0][2] - atm,
          w = c.legs[1][2] - c.legs[0][2]
        return (
          (o.preferBuyOffset != null ? Math.abs(b - Number(o.preferBuyOffset)) : 0) +
          (o.preferWidth != null ? Math.abs(w - Number(o.preferWidth)) : 0)
        )
      }
      band.sort((a, b) => dev(a) - dev(b) || a.absError - b.absError)
      if (band.length) best = band[0]
    }
    return best
  }

  // adjust101 clean-room enhancements (ideas only, original code).
  const fin101 = (v) => {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  function scenarioHeatmap101(legs, spot, lot, vol, yearsList, opts = {}) {
    if (!Array.isArray(legs) || !legs.length || !(spot > 0) || !(lot > 0) || !(vol > 0)) return null
    const spotPcts = opts.spotPcts || [-5, -2.5, 0, 2.5, 5]
    const ivShifts = opts.ivShifts || [-0.03, 0, 0.03] // decimal IV points
    const dayShifts = opts.dayShifts || [0, 7, 14]
    const baseYears = Array.isArray(yearsList) ? yearsList : legs.map(() => Number(yearsList) || 0)
    const slices = dayShifts.map((days) => ({
      days,
      rows: spotPcts.map((pct) => {
        const s = spot * (1 + pct / 100)
        return {
          pct,
          spot: s,
          cells: ivShifts.map((ivShift) => {
            const v = Math.max(0.01, vol + ivShift)
            const yrs = baseYears.map((y) => Math.max(0, (Number(y) || 0) - days / 365.25))
            return { ivShift, vol: v, pnl: modelPnlAt(legs, s, lot, v, yrs) }
          }),
        }
      }),
    }))
    return {
      spotPcts,
      ivShifts,
      dayShifts,
      slices,
      basis: 'Black-Scholes ~model, r 6.5%; expiry intrinsic only when years reach 0',
    }
  }
  function volContext101(input = {}) {
    const iv = fin101(input.iv)
    const hist = (Array.isArray(input.ivHistory) ? input.ivHistory : [])
      .map(fin101)
      .filter((v) => v !== null && v > 0)
    let ivRank = null,
      ivPercentile = null
    if (iv !== null && hist.length >= 20) {
      const lo = Math.min(...hist),
        hi = Math.max(...hist)
      ivRank = hi > lo ? Math.max(0, Math.min(100, ((iv - lo) / (hi - lo)) * 100)) : null
      ivPercentile = (hist.filter((v) => v <= iv).length / hist.length) * 100
    }
    const hv20 = input.series ? historicalVol(input.series, 20) : fin101(input.hv20)
    const hv45 = input.series ? historicalVol(input.series, 45) : fin101(input.hv45)
    const vrp = iv !== null && hv20 !== null ? iv - hv20 : null
    const term =
      fin101(input.frontIv) !== null && fin101(input.backIv) !== null
        ? fin101(input.backIv) - fin101(input.frontIv)
        : null
    const skew =
      fin101(input.putIv) !== null && fin101(input.callIv) !== null
        ? fin101(input.putIv) - fin101(input.callIv)
        : null
    const em =
      fin101(input.spot) > 0 && iv > 0 && fin101(input.years) > 0
        ? expectedMove(input.spot, iv, input.years)
        : null
    return {
      iv,
      ivRank,
      ivPercentile,
      ivHistoryCount: hist.length,
      hv20,
      hv45,
      vrp,
      term,
      skew,
      expectedMove: em,
      labels: {
        iv: input.ivSource || 'source not supplied',
        history: input.historySource || 'daily history',
        term: term === null ? 'unavailable — need two expiries observed' : 'front/back IV supplied',
        skew:
          skew === null ? 'unavailable — need OTM put/call IV' : 'OTM put minus call IV supplied',
      },
    }
  }
  function gexProfile101(rows, spot, years, lot) {
    const clean = (Array.isArray(rows) ? rows : [])
      .map((r) => ({
        strike: fin101(r.strike ?? r.strikePrice),
        callOi: fin101(r.callOi ?? r.CE?.openInterest) ?? 0,
        putOi: fin101(r.putOi ?? r.PE?.openInterest) ?? 0,
        callIv: fin101(r.callIv ?? r.CE?.impliedVolatility),
        putIv: fin101(r.putIv ?? r.PE?.impliedVolatility),
      }))
      .filter((r) => r.strike > 0 && (r.callOi > 0 || r.putOi > 0))
    if (!(spot > 0) || !(lot > 0) || clean.length < 5)
      return {
        available: false,
        reason: 'GEX unavailable — need spot, lot and at least 5 strikes with OI',
        rows: [],
      }
    if (!(years > 1 / 365.25 / 24))
      return {
        available: false,
        reason: 'GEX unavailable — expiry-day gamma unstable (under 1 hour to expiry)',
        rows: [],
      }
    const normIv = (v) => {
      if (v === null) return null
      const d = v > 1 ? v / 100 : v
      return d > 0 && d <= 2 ? d : null
    }
    const totalAt = (S) =>
      clean.reduce((sum, r) => {
        const civ = normIv(r.callIv),
          piv = normIv(r.putIv)
        const cg = civ ? optionGreeks('CE', S, r.strike, years, civ).gamma : 0
        const pg = piv ? optionGreeks('PE', S, r.strike, years, piv).gamma : 0
        return sum + (cg * r.callOi - pg * r.putOi) * lot * S * S * 0.01
      }, 0)
    let usable = 0,
      oiTotal = 0,
      oiCovered = 0
    const out = clean
      .map((r) => {
        const civ = normIv(r.callIv),
          piv = normIv(r.putIv)
        const cg = civ ? optionGreeks('CE', spot, r.strike, years, civ).gamma : 0
        const pg = piv ? optionGreeks('PE', spot, r.strike, years, piv).gamma : 0
        oiTotal += r.callOi + r.putOi
        if (r.callOi > 0 && cg > 0) oiCovered += r.callOi
        if (r.putOi > 0 && pg > 0) oiCovered += r.putOi
        if ((r.callOi > 0 && cg > 0) || (r.putOi > 0 && pg > 0)) usable++
        const gex = (cg * r.callOi - pg * r.putOi) * lot * spot * spot * 0.01
        return { ...r, callGamma: cg, putGamma: pg, gex }
      })
      .sort((a, b) => a.strike - b.strike)
    const coverage = oiTotal > 0 ? (oiCovered / oiTotal) * 100 : 0
    if (usable < 5 || coverage < 50)
      return {
        available: false,
        reason:
          'GEX unavailable — IV missing on OI strikes (coverage ' + coverage.toFixed(0) + '%)',
        rows: out,
        coverage,
      }
    const totalGex = totalAt(spot)
    // Gamma flip: hypothetical spot where total GEX = 0, gamma recomputed.
    let gammaFlip = null,
      prevS = spot * 0.9,
      prevV = totalAt(prevS)
    for (let S = spot * 0.9 + 10; S <= spot * 1.1; S += 10) {
      const v = totalAt(S)
      if ((prevV < 0 && v >= 0) || (prevV > 0 && v <= 0)) {
        let lo = prevS,
          hi = S
        for (let i = 0; i < 40; i++) {
          const mid = (lo + hi) / 2
          const mv = totalAt(mid)
          if ((prevV < 0 && mv < 0) || (prevV > 0 && mv > 0)) lo = mid
          else hi = mid
        }
        const cand = (lo + hi) / 2
        if (gammaFlip === null || Math.abs(cand - spot) < Math.abs(gammaFlip - spot))
          gammaFlip = cand
      }
      prevS = S
      prevV = v
    }
    const callWall = out.reduce((a, b) => (b.callOi > a.callOi ? b : a), out[0])
    const putWall = out.reduce((a, b) => (b.putOi > a.putOi ? b : a), out[0])
    return {
      available: true,
      rows: out,
      totalGex,
      gammaFlip,
      coverage,
      callWall: { strike: callWall.strike, oi: callWall.callOi },
      putWall: { strike: putWall.strike, oi: putWall.putOi },
      basis:
        'selected expiry only; OI assumed contracts × contract lot; OI × BS gamma × lot × spot² × 1% (₹ per 1% move); dealer sign assumed calls + / puts −, not observed positioning; heuristic, not backtested',
    }
  }
  function stats101(trades) {
    const pnls = trades.map((t) => fin101(t.pnl ?? t.netPnl ?? t.profit)).filter((v) => v !== null)
    if (!pnls.length)
      return { n: 0, total: 0, winRate: null, avg: null, sharpe: null, maxDrawdown: 0 }
    const total = pnls.reduce((a, b) => a + b, 0),
      mean = total / pnls.length
    const sd =
      pnls.length > 1
        ? Math.sqrt(pnls.reduce((s, v) => s + (v - mean) ** 2, 0) / (pnls.length - 1))
        : 0
    let cum = 0,
      peak = 0,
      dd = 0
    pnls.forEach((v) => {
      cum += v
      peak = Math.max(peak, cum)
      dd = Math.min(dd, cum - peak)
    })
    return {
      n: pnls.length,
      total,
      winRate: (pnls.filter((v) => v > 0).length / pnls.length) * 100,
      avg: mean,
      sharpe: sd > 0 ? (mean / sd) * Math.sqrt(52) : null,
      maxDrawdown: dd,
    }
  }
  function robustness101(trades, opts = {}) {
    const rows = (Array.isArray(trades) ? trades : [])
      .filter((t) => t && (t.entryDate || t.entry || t.date))
      .slice()
      .sort((a, b) =>
        String(a.entryDate || a.entry || a.date).localeCompare(
          String(b.entryDate || b.entry || b.date)
        )
      )
    if (rows.length < 10)
      return {
        available: false,
        reason: 'Need at least 10 dated trades for train/validation split',
      }
    const split = Math.max(
      1,
      Math.min(rows.length - 1, Math.floor(rows.length * (opts.trainFraction || 0.7)))
    )
    const splitDate = String(rows[split].entryDate || rows[split].entry || rows[split].date)
    const trainRows = rows
      .slice(0, split)
      .filter((t) => String(t.exitDate || t.expiry || t.exit || '') < splitDate)
    const purged = split - trainRows.length
    const train = stats101(trainRows),
      validation = stats101(rows.slice(split)),
      all = stats101(rows)
    const trials = Math.max(1, Math.floor(Number(opts.trials) || 1))
    // Deflated-Sharpe style penalty: expected max Sharpe grows with trials; labelled approximation.
    const sr = all.sharpe
    let dsr = null
    if (sr !== null && all.n > 2) {
      const perTradeSr = sr / Math.sqrt(52)
      const expectedMax = trials > 1 ? Math.sqrt((2 * Math.log(trials)) / all.n) : 0
      const se = Math.sqrt(Math.max(1e-12, (1 + 0.5 * perTradeSr * perTradeSr) / (all.n - 1)))
      dsr = normalCdf((perTradeSr - expectedMax) / se) * 100
    }
    const decay =
      train.avg !== null && validation.avg !== null && train.avg !== 0
        ? validation.avg / train.avg
        : null
    const pboWarning =
      (decay !== null && decay < 0.5) || (validation.total < 0 && train.total > 0)
        ? 'HIGH overfit risk: validation decayed vs train — do not deploy on train figures'
        : decay !== null && decay < 0.8
          ? 'MEDIUM overfit risk: validation weaker than train'
          : 'No strong decay in this split — still not proof; grid-selected rows remain in-sample'
    return {
      available: true,
      splitDate,
      purged,
      train,
      validation,
      all,
      trials,
      dsrApproxPct: dsr,
      decay,
      pboWarning,
      basis:
        '70/30 chronological split by entry date, train purged of trades open at split; DSR is an approximation, PBO is a warning heuristic not CSCV',
    }
  }
  function marginSkip101(trades, capital) {
    const cap = fin101(capital)
    if (!(cap > 0))
      return {
        available: false,
        reason: 'Enter capital to simulate margin skips',
        skipped: [],
        taken: 0,
      }
    const rows = (Array.isArray(trades) ? trades : [])
      .slice()
      .sort((a, b) =>
        String(a.entryDate || a.entry || a.date || '').localeCompare(
          String(b.entryDate || b.entry || b.date || '')
        )
      )
    const open = [],
      skipped = []
    let taken = 0,
      peakUsed = 0,
      realized = 0,
      takenTotal = 0,
      foregoneTotal = 0
    rows.forEach((t, i) => {
      const entry = String(t.entryDate || t.entry || t.date || ''),
        exit = String(t.exitDate || t.expiry || t.exit || entry)
      for (let j = open.length - 1; j >= 0; j--)
        if (open[j].exit < entry) {
          realized += open[j].pnl || 0
          open.splice(j, 1)
        }
      const margin = fin101(t.margin ?? t.marginPerSet ?? t.capitalRequired ?? t.investment)
      if (margin === null || margin <= 0) {
        skipped.push({
          index: i,
          entry,
          strategy: t.strategy || t.name || '',
          reason: 'margin unknown — not assumed',
        })
        return
      }
      const used = open.reduce((s, o) => s + o.margin, 0)
      if (used + margin > cap + realized) {
        skipped.push({
          index: i,
          entry,
          strategy: t.strategy || t.name || '',
          margin,
          used,
          available: cap + realized - used,
          capital: cap,
          foregonePnl: fin101(t.pnl),
          reason: 'margin exceeds free capital',
        })
        foregoneTotal += fin101(t.pnl) || 0
        return
      }
      open.push({ exit, margin, pnl: fin101(t.pnl) || 0 })
      taken++
      takenTotal += fin101(t.pnl) || 0
      peakUsed = Math.max(peakUsed, used + margin)
    })
    return {
      available: true,
      capital: cap,
      taken,
      skipped,
      skipCount: skipped.length,
      peakUsed,
      takenTotal,
      foregoneTotal,
      basis: 'est. margin per set, overlapping trades hold capital until exit; not broker SPAN',
    }
  }
  function shareRun101(payload) {
    const clean = {
      schema: 'nifty-builder-share-v1',
      build: 'adjust101',
      createdAt: new Date().toISOString(),
      strategyName: String(payload?.strategyName || 'custom').slice(0, 120),
      expiry: String(payload?.expiry || '').slice(0, 30),
      spot: fin101(payload?.spot),
      legs: (Array.isArray(payload?.legs) ? payload.legs : []).slice(0, 24).map((l) => ({
        action: l.action === 'SELL' ? 'SELL' : 'BUY',
        type: ['CE', 'PE', 'FUT'].includes(l.type) ? l.type : 'CE',
        strike: fin101(l.strike),
        qty: Math.max(1, Math.min(100, Math.floor(Number(l.qty) || 1))),
        expiry: String(l.expiry || payload?.expiry || '').slice(0, 30),
        entryPrice: fin101(l.entryPrice),
      })),
      backtest: payload?.backtest
        ? {
            label: String(payload.backtest.label || '').slice(0, 120),
            trades: fin101(payload.backtest.trades),
            total: fin101(payload.backtest.total),
            winRate: fin101(payload.backtest.winRate),
            measure: String(payload.backtest.measure || '').slice(0, 120),
          }
        : null,
      note: 'Shareable research JSON — no secrets, no order. Verify live prices/margin before any trade.',
    }
    return clean
  }
  function validateShare101(obj) {
    if (!obj || typeof obj !== 'object' || obj.schema !== 'nifty-builder-share-v1')
      return { ok: false, reason: 'Not a nifty-builder-share-v1 file' }
    if (!Array.isArray(obj.legs) || !obj.legs.length || obj.legs.length > 24)
      return { ok: false, reason: 'Legs missing or too many' }
    for (const l of obj.legs) {
      if (
        !['BUY', 'SELL'].includes(l.action) ||
        !['CE', 'PE', 'FUT'].includes(l.type) ||
        !(Number(l.strike) > 0) ||
        !(Number(l.qty) > 0)
      )
        return { ok: false, reason: 'Invalid leg in share file' }
    }
    const text = JSON.stringify(obj)
    if (text.length > 200000) return { ok: false, reason: 'Share file too large' }
    if (/"(api[_-]?key|password|secret|token)"\s*:/i.test(text))
      return { ok: false, reason: 'Share file contains secret-like fields — refused' }
    return { ok: true, value: shareRun101(obj) }
  }

  /* adjust103 Grok-verified gaps: versioned contract calendar, quote
     envelope, put-call parity. Holidays are NOT invented: list is empty
     and provisional until populated from an NSE holiday circular, so
     computed expiries must be labelled holiday-unverified. */
  const CONTRACT_CALENDAR103 = Object.freeze({
    version: '2026-12-27.1',
    verifiedOn: '2026-12-27',
    validThrough: '2027-12-31',
    source:
      'NSE/FAOP/70616 lot era; NSE/FAOP/68589 expiry weekday era; holidays provisional (no circular list loaded)',
    symbol: 'NIFTY',
    tickSize: 0.05,
    strikeStep: 50,
    marketHoursIST: { open: '09:15', close: '15:30' },
    lotEras: [
      { from: null, to: '2025-12-30', lot: 75, ref: 'NSE/FAOP/70616' },
      { from: '2025-12-31', to: null, lot: 65, ref: 'NSE/FAOP/70616' },
    ],
    expiryWeekdayEras: [
      { from: null, to: '2025-08-31', weekday: 4, label: 'Thursday', ref: 'pre-Sep-2025' },
      { from: '2025-09-01', to: null, weekday: 2, label: 'Tuesday', ref: 'NSE/FAOP/68589' },
    ],
    holidays: [],
    holidaysProvisional: true,
  })
  const MODEL_ASSUMPTIONS103 =
    'Black-Scholes European, r 6.5% continuous, q=0 (spot, not futures forward), per-leg IV (published chain IV, else solved, else ATM fallback, else default 15% — fallback marked ~), theta/day, vega per 1 IV pt. NSE published IVs use a forward basis, so model/solved IV can differ.'
  function contractFor103(expiry) {
    const iso = parseDateToIso(expiry)
    const lotEra =
      CONTRACT_CALENDAR103.lotEras.find(
        (e) => (!e.from || (iso && iso >= e.from)) && (!e.to || (iso && iso <= e.to))
      ) || CONTRACT_CALENDAR103.lotEras[1]
    const wdEra =
      CONTRACT_CALENDAR103.expiryWeekdayEras.find(
        (e) => (!e.from || (iso && iso >= e.from)) && (!e.to || (iso && iso <= e.to))
      ) || CONTRACT_CALENDAR103.expiryWeekdayEras[1]
    return {
      symbol: 'NIFTY',
      expiry: iso || null,
      lot: iso ? lotEra.lot : CONFIG.LOT_SIZE,
      lotRef: lotEra.ref,
      expiryWeekday: wdEra.weekday,
      expiryWeekdayLabel: wdEra.label,
      tickSize: 0.05,
      strikeStep: 50,
      calendarVersion: CONTRACT_CALENDAR103.version,
      holidaysProvisional: true,
      verified: !!iso && iso <= CONTRACT_CALENDAR103.validThrough,
    }
  }
  function isTradingDay103(isoDate) {
    const iso = parseDateToIso(isoDate)
    if (!iso) return false
    const d = new Date(iso + 'T00:00:00Z')
    const wd = d.getUTCDay()
    return wd >= 1 && wd <= 5 && !CONTRACT_CALENDAR103.holidays.includes(iso)
  }
  function shiftToTradingDay103(isoDate, dir = -1) {
    let iso = parseDateToIso(isoDate)
    if (!iso) return ''
    for (let i = 0; i < 10 && !isTradingDay103(iso); i++) {
      const d = new Date(iso + 'T00:00:00Z')
      d.setUTCDate(d.getUTCDate() + (dir < 0 ? -1 : 1))
      iso = d.toISOString().slice(0, 10)
    }
    return iso
  }
  function quoteEnvelope103(quote, meta = {}) {
    const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
    const ltp = num(quote?.lastPrice),
      bid = num(quote?.buyPrice1),
      ask = num(quote?.sellPrice1)
    const spread =
      bid !== null && ask !== null && ask >= bid ? Math.round((ask - bid) * 100) / 100 : null
    return {
      ltp: ltp > 0 ? ltp : null,
      bid: bid > 0 ? bid : null,
      ask: ask > 0 ? ask : null,
      spread,
      volume: num(quote?.totalTradedVolume),
      oi: num(quote?.openInterest),
      iv: num(quote?.impliedVolatility),
      chainTimestamp: meta.chainTimestamp || null,
      fetchedAt: meta.fetchedAt || null,
      source: meta.source || 'unknown',
      modeled: !!meta.modeled,
      executable: !meta.modeled && bid > 0 && ask > 0 && ask >= bid,
    }
  }
  function parityCheck103(rows, spot, years, r = CONFIG.RISK_FREE_RATE) {
    const S = Number(spot),
      T = Math.max(0, Number(years) || 0)
    if (!(S > 0) || !Array.isArray(rows))
      return { available: false, reason: 'spot/rows unavailable', flagged: [], n: 0 }
    const disc = Math.exp(-r * T),
      out = []
    for (const row of rows) {
      const K = Number(row.strike ?? row.strikePrice)
      const ce = Number(row.callLtp ?? row.CE?.lastPrice),
        pe = Number(row.putLtp ?? row.PE?.lastPrice)
      if (!(K > 0) || !(ce > 0) || !(pe > 0)) continue
      const residual = ce - pe - (S - K * disc)
      out.push({
        strike: K,
        ce,
        pe,
        residual: Math.round(residual * 100) / 100,
        impliedForward: Math.round((ce - pe + K * disc) * 100) / 100,
      })
    }
    if (!out.length) return { available: false, reason: 'no CE+PE pairs', flagged: [], n: 0 }
    const sorted = out.map((o) => o.impliedForward).sort((a, b) => a - b)
    const medianForward = sorted[Math.floor(sorted.length / 2)]
    const tol = Math.max(2, S * 0.005)
    const flagged = out.filter((o) => Math.abs(o.residual) > tol)
    return {
      available: true,
      n: out.length,
      medianForward,
      medianOffsetPts: Math.round((medianForward - S) * 100) / 100,
      tolerance: Math.round(tol * 100) / 100,
      flagged,
      rows: out,
      basis: 'CE-PE vs S-Ke^-rT (q=0); flagged = stale/misaligned quote suspect, not proof',
    }
  }

  /* adjust106 Grok pricing diff: defaults verified — suggested premium is
     mid only; errors block use-mid (suggested=null, never auto LTP),
     warnings (wide spread/delayed/LTP outside book) label but do not block. */
  const PRICING_DEFAULTS106 = Object.freeze({
    basis: 'mid',
    maxLiveAgeMs: 90000,
    maxDelayedAgeMs: 15 * 60 * 1000,
    wideSpreadPct: 0.08,
    fallback: 'none',
  })
  function validateQuote106(q, nowMs = Date.now(), opts = PRICING_DEFAULTS106) {
    const o = { ...PRICING_DEFAULTS106, ...(opts || {}) }
    const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
    if (!q || typeof q !== 'object')
      return {
        ok: false,
        useMidBlocked: true,
        suggestedPremium: null,
        issues: [{ level: 'error', code: 'MISSING_QUOTE', message: 'missing quote' }],
      }
    const bid = num(q.bid ?? q.buyPrice1),
      ask = num(q.ask ?? q.sellPrice1)
    const ltp = num(q.ltp ?? q.lastPrice),
      vol = num(q.volume ?? q.totalTradedVolume)
    const ts = num(q.timestampMs),
      source = q.source || 'historical',
      issues = []
    const err = (code, message) => issues.push({ level: 'error', code, message })
    const warn = (code, message) => issues.push({ level: 'warning', code, message })
    if (ts !== null && source === 'live' && nowMs - ts > o.maxLiveAgeMs)
      err(
        'STALE',
        `live quote ${Math.round((nowMs - ts) / 1000)}s old (limit ${o.maxLiveAgeMs / 1000}s)`
      )
    if (ts !== null && source === 'delayed' && nowMs - ts > o.maxDelayedAgeMs)
      err('STALE', 'delayed quote too old')
    if (source === 'delayed') warn('DELAYED_SOURCE', 'delayed data — not live')
    if (bid === null && ask === null)
      err('MISSING_BID_ASK', 'bid/ask missing — use-mid blocked, no silent LTP')
    else if (bid === null || ask === null) err('ONE_SIDED_BOOK', 'one-sided book — use-mid blocked')
    if ((bid !== null && bid <= 0) || (ask !== null && ask <= 0) || (ltp !== null && ltp < 0))
      err('INVALID_PRICE', 'zero/negative price')
    if (bid !== null && ask !== null && bid > ask) err('CROSSED', `crossed bid ${bid} > ask ${ask}`)
    let mid = null
    if (bid !== null && ask !== null && bid > 0 && ask >= bid) {
      mid = Math.round(((bid + ask) / 2) * 100) / 100
      if ((ask - bid) / mid > o.wideSpreadPct)
        warn(
          'WIDE_SPREAD',
          `spread ${(((ask - bid) / mid) * 100).toFixed(1)}% > ${o.wideSpreadPct * 100}% — liquidity risk`
        )
      if (ltp !== null && ltp > 0 && (ltp < bid || ltp > ask))
        warn('LTP_OUTSIDE_BOOK', 'LTP outside bid/ask — stale LTP suspect')
    }
    if (vol === 0) warn('ZERO_VOLUME', 'zero traded volume')
    const hasError = issues.some((i) => i.level === 'error')
    return {
      ok: !hasError && mid !== null,
      useMidBlocked: hasError || mid === null,
      suggestedPremium: hasError ? null : mid,
      issues,
      defaults: o,
    }
  }
  function chargesLabel103(costs) {
    const t = costs?.totals || costs || {}
    const f = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN')
    return `Charges est.: brokerage ${f(t.brokerage)} + STT ${f(t.stt)} + exchange ${f(t.exchange)} + SEBI ${f(t.sebi)} + stamp ${f(t.stampDuty ?? t.stamp)} + GST ${f(t.gst)} = ${f(t.total)} (brokerage ₹20/order assumed; exercise STT at expiry not modelled; no income tax)`
  }

  // adjust110: any-DTE finder — defined 1:4 wing, max profit >= floor
  // (default ₹25,000), upside breakeven >=1500 pts from spot, net credit
  // >0. Model-priced search (~BS at supplied vol); Load re-prices live/
  // ~model and re-verifies — a model pass is never a live pass.
  function finder110(opts) {
    const o = opts || {}
    const spot = Number(o.spot),
      vol = Number(o.vol) > 0 ? Number(o.vol) : CONFIG.DEFAULT_IV
    const lot = Number(o.lotSize) > 0 ? Number(o.lotSize) : CONFIG.LOT_SIZE
    const gate132 = (v, fallback) =>
      v === null || v === undefined || v === '' || !(Number(v) >= 0) ? fallback : Number(v)
    const minProfit = gate132(o.minProfit, 25000)
    const minBeDist = gate132(o.minBeDist, 1500)
    const targetDte =
      o.targetDte === null ||
      o.targetDte === undefined ||
      o.targetDte === '' ||
      o.targetDte === 'any'
        ? null
        : Number(o.targetDte)
    const expiries = (Array.isArray(o.expiries) ? o.expiries : [])
      .map((e) => ({ expiry: e.expiry || e.date || '', dte: Number(e.dte) }))
      .filter((e) => Number.isFinite(e.dte) && e.dte >= 5 && e.dte <= 90)
      .filter((e) => targetDte === null || Math.abs(e.dte - targetDte) <= 10)
      .sort((a, b) =>
        targetDte === null
          ? a.dte - b.dte
          : Math.abs(a.dte - targetDte) - Math.abs(b.dte - targetDte)
      )
    if (!(spot > 0) || !expiries.length)
      return {
        candidates: [],
        misses: [],
        searched: 0,
        expiries: [],
        error: !(spot > 0) ? 'spot unavailable' : 'no expiry in DTE range',
      }
    const anchor = Math.round(spot / 50) * 50
    const out = []
    let searched = 0
    for (const ex of expiries) {
      const years = Math.max(1, ex.dte) / 365
      for (let buyOff = 200; buyOff <= 1600; buyOff += 100)
        for (let width = 200; width <= 800; width += 100)
          for (let wingDist = 400; wingDist <= 1500; wingDist += 100) {
            searched++
            const strikes = [
              anchor + buyOff,
              anchor + buyOff + width,
              anchor + buyOff + width + wingDist,
            ]
            const spec = [
              ['BUY', 1, strikes[0]],
              ['SELL', 4, strikes[1]],
              ['BUY', 3, strikes[2]],
            ]
            const legs = spec.map(([action, qty, strike]) => ({
              action,
              type: 'CE',
              strike,
              qty,
              entryPrice: Math.round(optionModelPrice('CE', spot, strike, years, vol) * 100) / 100,
              expiry: ex.expiry || null,
            }))
            if (legs.some((l) => !(l.entryPrice >= 0.05))) continue
            const credit = legs.reduce(
              (t, l) => t + (l.action === 'SELL' ? 1 : -1) * l.entryPrice * l.qty * lot,
              0
            )
            if (!(credit > 0)) continue
            const st = computePayoffStats({ legs, lotSize: lot, spot, years, vol })
            if (st.incomplete || st.maxProfit === null || st.maxLoss === null) continue
            const upBes = (st.breakevens || []).filter((b) => b > spot)
            if (!upBes.length) continue
            const be = Math.min(...upBes),
              beDist = be - spot
            let entryCosts = null
            try {
              entryCosts = computeStrategyCosts(legs, lot).totals.total
            } catch (_) {}
            const cand = {
              expiry: ex.expiry,
              dte: ex.dte,
              buyOff,
              width,
              wingDist,
              legs,
              credit: Math.round(credit),
              maxProfit: Math.round(st.maxProfit),
              maxLoss: Math.round(st.maxLoss),
              breakeven: Math.round(be),
              beDist: Math.round(beDist),
              pop: st.pop,
              entryCosts: entryCosts === null ? null : Math.round(entryCosts),
              margin: (() => {
                try {
                  return Math.round(estimateMargin(legs, spot, lot).totalMargin)
                } catch (_) {
                  return null
                }
              })(),
              defined: true,
              modelPriced: true,
            }
            cand.pass = cand.maxProfit >= minProfit && cand.beDist >= minBeDist
            cand.shortfall =
              Math.max(0, minProfit - cand.maxProfit) / 1000 +
              Math.max(0, minBeDist - cand.beDist) / 50
            out.push(cand)
          }
    }
    const rank = (a, b) => {
      // adjust110 backtest: tiny-credit far tents cannot pay costs —
      // prefer real credit first, then smaller defined tail.
      const band = (c) => (c.maxProfit >= minProfit && c.maxProfit <= minProfit + 25000 ? 0 : 1)
      const cred = (c) => (c.credit >= 10000 ? 0 : c.credit >= 5000 ? 1 : 2)
      return (
        band(a) - band(b) ||
        cred(a) - cred(b) ||
        Math.abs(a.maxLoss) - Math.abs(b.maxLoss) ||
        b.credit - a.credit ||
        (b.pop || 0) - (a.pop || 0)
      )
    }
    const candidates = out
      .filter((c) => c.pass)
      .sort(rank)
      .slice(0, 8)
    const misses = out
      .filter((c) => !c.pass)
      .sort((a, b) => a.shortfall - b.shortfall || b.maxProfit - a.maxProfit || b.beDist - a.beDist)
      .slice(0, 8)
    return {
      candidates,
      misses,
      searched,
      expiries,
      minProfit,
      minBeDist,
      targetDte,
      spot,
      vol,
      lotSize: lot,
    }
  }
  function finder110Plan(c, gates) {
    if (!c) return []
    const credit = Number(c.credit) || 0
    const minProfit = gates && Number.isFinite(gates.minProfit) ? gates.minProfit : 25000
    const minBeDist = gates && Number.isFinite(gates.minBeDist) ? gates.minBeDist : 1500
    const f = (v) => '₹' + Math.round(Math.abs(v)).toLocaleString('en-IN')
    return [
      [
        'Entry gate',
        `Load only if live/~model re-check still shows max profit ≥ ${f(minProfit)} AND breakeven ≥${minBeDist} pts from spot AND net credit > 0 (model credit ${f(credit)}). Else NO TRADE.`,
      ],
      [
        'Profit ≥ 50% of max profit',
        `Close ALL legs (PT ≈ +${f((Number(c.maxProfit) || 0) * 0.5)} before exit costs; entry credit is small on far-BE tents, so PT is max-profit based, not credit based). Do not wait for expiry pin.`,
      ],
      [
        'Profit 0–50% / loss < 1× credit',
        'Hold. No adjustment, no late hedge (backtest: hedge-on-breach lost money).',
      ],
      [
        'Loss up to 100% of max profit',
        `Alert only, prepare exit. Wing is already bought at entry (defined max loss ${f(c.maxLoss)}); do not add legs, no late hedge / buyback ladder (backtest: mixed, not proven).`,
      ],
      [
        'Loss ≥ 100% of max profit',
        `Close ALL legs immediately (SL1xMaxP ≈ −${f(Number(c.maxProfit) || 0)} before exit costs, daily-close rule backtested adjust110). No roll, no averaging.`,
      ],
      [
        'Spot reaches breakeven / DTE ≤ 7',
        `Close all — breakeven ${Number(c.breakeven).toLocaleString('en-IN')} (${Number(c.beDist).toLocaleString('en-IN')} pts from spot at entry) or 7 DTE, whichever first.`,
      ],
      [
        'Gap-up overnight',
        'Stop cannot protect a gap; defined wing caps expiry loss but MTM/margin can spike — 1 set, paper first.',
      ],
    ]
  }

  return {
    finder110,
    finder110Plan,
    CONTRACT_CALENDAR103,
    MODEL_ASSUMPTIONS103,
    contractFor103,
    isTradingDay103,
    shiftToTradingDay103,
    quoteEnvelope103,
    parityCheck103,
    chargesLabel103,
    PRICING_DEFAULTS106,
    validateQuote106,
    scenarioHeatmap101,
    volContext101,
    gexProfile101,
    robustness101,
    marginSkip101,
    shareRun101,
    validateShare101,
    oiContext,
    anchorCallOiBE,
    pcrBand,
    CONFIG,
    FEES,
    getLotSize,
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
    computePayoffStats,
    expectedMove,
    getOneSigmaRange,
    probabilityOfTouch,
    computeStrategyCosts,
    sttRatesForDate,
    lotSizeForExpiryDate,
    estimateMargin,
    validateStrategy,
    modelPnlAt,
    netPremiumAt,
    realizedMoveStats,
    historicalVol,
    positionSizing,
    simulatePaths,
    tailRisk,
    ratioCandidates,
    optimizerCandidates,
    creditVerdict,
    classifyStructure,
    expiryTime92,
    adjustmentAdvice,
    evaluateCandidate,
    passesOptimizerFilters,
    optimizerDiagnostics,
    rankCandidates,
    buildRollCandidates,
    evaluateRollCandidate,
    bestRollCandidate,
    quoteBounds,
    isStaleQuote,
    chainAgeLabel,
    sessionClose,
    chainFreshness105,
    chainFromSnapshot,
    markValue,
    dashboardAggregate,
    powerBiCsv,
    aggregateRisk,
    crosshairData,
    EVENT_SEEDS,
    eventsInWindow,
  }
})
