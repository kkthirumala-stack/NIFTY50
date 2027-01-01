'use strict'

const pricing = require('./pricing')

/* adjust107 (Grok review): sanitize + disclaimer.
   LLM/free text is untrusted: strip markup/handlers/control chars before it
   can reach any innerHTML sink, whitelist+clamp inputs before they are sent
   to a provider (no extra fields/secrets/prompt-injection text leaves), and
   attach one canonical disclaimer the model cannot override. */
const DISCLAIMER107 =
  'Educational only — not financial or investment advice, not a recommendation to trade, and no real order is placed. Model/heuristic figures (~) are not live quotes; verify spot, expiry, lot size, bid/ask, margin (est., not broker SPAN) and max loss with your broker before any real trade. Options can lose more than the premium; past/backtested performance does not guarantee future results.'

function sanitizeText107(value, max = 1000) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<\s*(script|style|iframe|object|embed|form)[\s\S]*?<\/\s*\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '')
    .replace(/\bon\w+\s*=/gi, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max)
}

const VIEWS107 = [
  'bullish',
  'bearish',
  'neutral',
  'range',
  'volatile',
  'trending-up',
  'trending-down',
]
function clamp107(v, lo, hi, dflt) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}
function sanitizeInput107(input) {
  const raw = input && typeof input === 'object' ? input : {}
  return {
    view: VIEWS107.includes(raw.view) ? raw.view : 'neutral',
    capital: clamp107(raw.capital, 1, 1e9, 50000),
    risk: ['low', 'medium', 'high'].includes(raw.risk) ? raw.risk : 'medium',
    iv: clamp107(raw.iv, 1, 300, 14),
    spot: clamp107(raw.spot, 100, 1e7, 25000),
    lotSize: Math.round(clamp107(raw.lotSize, 1, 10000, 65)),
    dte: clamp107(raw.dte, 0, 365, 7),
  }
}

/**
 * AI Recommendation Layer
 *
 * Two modes:
 *   1. FREE (default): rule-based engine that maps market view + capital + risk
 *      + IV level to a strategy with concrete legs, POP, max risk, expected return.
 *   2. Optional LLM: if OPENAI_API_KEY or OLLAMA_URL is set, delegates to an
 *      LLM with a JSON-schema prompt and falls back to the free engine on any error.
 *
 * This keeps the service fully functional offline while allowing pluggable AI.
 */

// ── Free rule-based engine ──────────────────────────────

/**
 * Score each candidate strategy for the given market view.
 * Returns the best-matching strategy template with full payoff stats.
 */
function freeRecommend(rawInput) {
  const { view, capital, risk, iv, spot, lotSize, dte } = sanitizeInput107(rawInput) /* adjust107 */
  const isHighIV = iv >= 18
  const isLowIV = iv <= 12
  const riskMult = risk === 'high' ? 1.4 : risk === 'low' ? 0.7 : 1.0
  const capitalPerLot = Math.max(1, capital / lotSize)
  const years = dte / 365
  const vol = iv / 100

  let best = null
  let bestScore = -1

  // Score helper: combines regime fit, IV fit, and payoff efficiency
  function scoreStrategy(t, viewMatch, isHighIV, isLowIV, iv) {
    const name123 = String(t.name || '').toLowerCase() // adjust123 Title-Case names never matched
    let score = 50
    // Base score from template's own score if any
    if (t.score != null && Number.isFinite(t.score)) score = t.score

    // A trade built for another market view must not win: "neutral" used to give
    // a bull call spread, and "volatile" an iron condor.
    if (viewMatch !== (view === 'range' ? 'neutral' : view)) score -= 30

    // Regime fit bonus
    if (viewMatch === 'bullish' && (name123.includes('bull') || name123.includes('call')))
      score += 10
    if (viewMatch === 'bearish' && (name123.includes('bear') || name123.includes('put')))
      score += 10
    if (
      viewMatch === 'neutral' &&
      (name123.includes('iron') || name123.includes('butterfly') || name123.includes('condor'))
    )
      score += 10
    if (
      viewMatch === 'volatile' &&
      (name123.includes('straddle') || name123.includes('strangle') || name123.includes('calendar'))
    )
      score += 10

    // IV fit
    if (
      isHighIV &&
      (name123.includes('short') ||
        name123.includes('sell') ||
        name123.includes('iron') ||
        name123.includes('calendar'))
    )
      score += 8
    if (
      isLowIV &&
      (name123.includes('long') ||
        name123.includes('buy') ||
        name123.includes('straddle') ||
        name123.includes('strangle'))
    )
      score += 8

    // Penalty for undefined-risk in high-risk mode
    if (risk === 'low' && name123.includes('straddle') && !name123.includes('calendar')) score -= 10

    // Penalty for undefined-risk templates (naked sell): prefer defined-risk engines
    try {
      const vs = pricing.validateStrategy(t.legs)
      if (!vs.valid) score -= 45
    } catch (e) {
      /* ignore validate errors during scoring */
    }

    return Math.min(99, Math.max(1, score))
  }

  // ----- Score every candidate strategy -----
  const candidates = []

  // === BULLISH ===
  if (view === 'bullish' || view === 'neutral') {
    // Bull Call Spread (debit) — modest rise
    let t = bullCallSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'bullish', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Bull Put Spread (credit) — collect, stay above short put
    t = bullPutSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'bullish', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Long Straddle — if very high IV, bet on move; otherwise avoid
    if (isHighIV) {
      t = longStraddle(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'volatile', isHighIV, isLowIV, iv)
      t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
      candidates.push(t)
    }

    // Calendar Spread — profit from IV crush, neutral
    if (!isLowIV) {
      t = calendarSpread(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'neutral', isHighIV, isLowIV, iv)
      t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
      candidates.push(t)
    }
  }

  // === BEARISH ===
  if (view === 'bearish' || view === 'neutral') {
    // Bear Call Spread (credit) — stay below short call
    let t = bearCallSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'bearish', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Bear Put Spread (debit) — profit from decline
    t = bearPutSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'bearish', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Long Strangle (winged) — if high IV, bet on large move
    if (isHighIV) {
      t = longStrangle(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'volatile', isHighIV, isLowIV, iv)
      t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
      candidates.push(t)
    }

    // Short Strangle — if low IV, collect premium; defined risk via wings later
    if (isLowIV) {
      t = shortStrangleWings(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'neutral', isHighIV, isLowIV, iv)
      t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
      candidates.push(t)
    }
  }

  // === NEUTRAL / RANGE-BOUND ===
  if (view === 'neutral' || view === 'range' || view === 'volatile') {
    // Iron Condor — defined risk, collect premium; best in low/normal IV, wide wings in high IV
    let t = ironCondor(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'neutral', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Iron Butterfly — narrower, higher probability, lower profit
    t = ironButterfly(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'neutral', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Short Strangle with wings (safer than naked)
    if (isLowIV) {
      t = shortStrangleWings(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'neutral', isHighIV, isLowIV, iv)
      t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
      candidates.push(t)
    }

    // Long Strangle — pure volatility bet; prefer at low/normal IV too instead of falling back to neutral short-vol
    if (isHighIV) {
      t = longStrangle(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'volatile', isHighIV, isLowIV, iv)
      t.ivLevel = 'High'
      candidates.push(t)
    } else {
      t = longStrangle(capitalPerLot, riskMult, spot, years, vol)
      t.score = scoreStrategy(t, 'volatile', isHighIV, isLowIV, iv)
      t.ivLevel = isLowIV ? 'Low' : 'Normal'
      candidates.push(t)
    }
  }

  // === TRENDING / DIRECTIONAL ===
  if (view === 'trending-up') {
    // Ratio Call Spread — win more on strong rise; undefined risk on infinite rise
    let t = ratioCallSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'trending-up', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Bull Call Ratio Backspread — unlimited upside, limited downside
    t = bullCallRatioBackspread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'trending-up', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)
  }

  if (view === 'trending-down') {
    // Ratio Put Spread
    let t = ratioPutSpread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'trending-down', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)

    // Bear Put Ratio Backspread
    t = bearPutRatioBackspread(capitalPerLot, riskMult, spot, years, vol)
    t.score = scoreStrategy(t, 'trending-down', isHighIV, isLowIV, iv)
    t.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    candidates.push(t)
  }

  // Pick the highest-scoring, valid candidate
  for (const c of candidates) {
    if (c.score > bestScore && c.score > 0) {
      bestScore = c.score
      best = c
    }
  }

  // Fallback: neutral iron condor if nothing scored
  if (!best) {
    best = ironCondor(capitalPerLot, riskMult, spot, years, vol)
    best.score = 50
    best.ivLevel = iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal'
    best.mode = 'free-rule-based'
  }

  // Compute full payoff stats from template legs
  const stats = pricing.computePayoffStats({
    legs: best.legs,
    spot,
    years,
    vol: iv / 100,
    lotSize,
  })

  const costInfo = pricing.computeStrategyCosts(
    best.legs,
    lotSize,
    best.legs.map((l) => l.entryPrice)
  )

  return {
    strategy: best.name,
    probability: stats.pop != null ? Math.round(stats.pop) : null,
    maxRisk: stats.maxLoss != null ? Math.abs(stats.maxLoss) : best.maxLoss,
    maxProfit: stats.maxProfit != null ? stats.maxProfit : best.maxProfit,
    breakevens: stats.breakevens,
    expectedReturn: estimateExpectedReturn(stats, best, capitalPerLot, iv, dte, lotSize),
    totalCosts: costInfo.totals.total,
    legs: best.legs,
    explanation: best.explanation,
    ivLevel: best.ivLevel,
    mode: 'free-rule-based',
    marketView: view,
    capital,
    risk,
    dte,
    disclaimer: DISCLAIMER107 /* adjust107 */,
  }
}

function estimateExpectedReturn(stats, template, capitalPerLot, iv, dte, lotSize) {
  const pop = stats.pop
  const maxProfit = stats.maxProfit != null ? stats.maxProfit : template.maxProfit || 0
  const maxLoss = stats.maxLoss != null ? Math.abs(stats.maxLoss) : template.maxLoss || 0
  if (pop == null || maxProfit === 0) return 0
  const exp = (pop / 100) * maxProfit - (1 - pop / 100) * maxLoss
  return Math.round(exp)
}

function roundStrike(value, grid = 50) {
  const safeValue = Number.isFinite(value) ? value : 25000
  return Math.round(safeValue / grid) * grid
}

function wingWidth(capPerLot, riskMult) {
  return Math.max(50, roundStrike(Math.min(capPerLot * riskMult, 500) * 0.8))
}

// Realistic per-leg entry price via Black-Scholes, with a safe fallback so the
// engine degrades gracefully if BS cannot price a leg.
function bsPrice(type, spot, strike, dteYears, vol, fallback) {
  const p = pricing.optionModelPrice(type, spot, strike, dteYears, vol)
  return Number.isFinite(p) && p > 0 ? Math.max(1, p) : fallback
}

// ── Strategy templates (all use per-lot pricing for modularity) ──

function bullCallSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const longPrice = bsPrice('CE', spot, atm, years, vol, 100)
  const shortPrice = bsPrice('CE', spot, atm + width, years, vol, Math.max(10, longPrice * 0.4))
  return {
    name: 'Bull Call Spread',
    explanation: `Debit spread — profit when spot rises modestly. Max risk = net debit × lots.`,
    maxLoss: Math.max(1, longPrice - shortPrice),
    maxProfit: Math.max(0, width - (longPrice - shortPrice)),
    legs: [
      { action: 'BUY', type: 'CE', strike: atm, qty: 1, entryPrice: longPrice },
      { action: 'SELL', type: 'CE', strike: atm + width, qty: 1, entryPrice: shortPrice },
    ],
  }
}

function bullPutSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const shortPrice = bsPrice('PE', spot, atm, years, vol, Math.round(width * 0.25))
  const longPrice = bsPrice('PE', spot, atm - width, years, vol, 10)
  const netCredit = shortPrice - longPrice
  return {
    name: 'Bull Put Spread',
    explanation: `Credit spread — collect premium, profit when spot stays above short put.`,
    maxLoss: Math.max(0, width - netCredit),
    maxProfit: Math.max(1, netCredit),
    legs: [
      { action: 'SELL', type: 'PE', strike: atm, qty: 1, entryPrice: shortPrice },
      { action: 'BUY', type: 'PE', strike: atm - width, qty: 1, entryPrice: longPrice },
    ],
  }
}

function bearCallSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const shortPrice = bsPrice('CE', spot, atm, years, vol, Math.round(width * 0.25))
  const longPrice = bsPrice('CE', spot, atm + width, years, vol, 10)
  const netCredit = shortPrice - longPrice
  return {
    name: 'Bear Call Spread',
    explanation: `Credit spread — collect premium, profit when spot stays below short call.`,
    maxLoss: Math.max(0, width - netCredit),
    maxProfit: Math.max(1, netCredit),
    legs: [
      { action: 'SELL', type: 'CE', strike: atm, qty: 1, entryPrice: shortPrice },
      { action: 'BUY', type: 'CE', strike: atm + width, qty: 1, entryPrice: longPrice },
    ],
  }
}

function bearPutSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const longPrice = bsPrice('PE', spot, atm, years, vol, 100)
  const shortPrice = bsPrice('PE', spot, atm - width, years, vol, Math.max(10, longPrice * 0.4))
  return {
    name: 'Bear Put Spread',
    explanation: `Debit spread — profit when spot falls. Max risk = net debit.`,
    maxLoss: Math.max(1, longPrice - shortPrice),
    maxProfit: Math.max(0, width - (longPrice - shortPrice)),
    legs: [
      { action: 'BUY', type: 'PE', strike: atm, qty: 1, entryPrice: longPrice },
      { action: 'SELL', type: 'PE', strike: atm - width, qty: 1, entryPrice: shortPrice },
    ],
  }
}

function ironCondor(capPerLot, riskMult, spot, years, vol) {
  const width = Math.max(50, roundStrike(Math.min(capPerLot * riskMult, 500) * 0.6))
  const atm = roundStrike(spot)
  const shortCe = bsPrice('CE', spot, atm + width, years, vol, 40)
  const longCe = bsPrice('CE', spot, atm + width * 2, years, vol, 15)
  const shortPe = bsPrice('PE', spot, atm - width, years, vol, 40)
  const longPe = bsPrice('PE', spot, atm - width * 2, years, vol, 15)
  const credit = shortCe + shortPe - longCe - longPe
  return {
    name: 'Iron Condor',
    explanation: `Defined-risk neutral strategy — short strangle + protective wings. Collect premium.`,
    maxLoss: Math.max(0, width - credit),
    maxProfit: Math.max(1, credit),
    legs: [
      { action: 'SELL', type: 'CE', strike: atm + width, qty: 1, entryPrice: shortCe },
      { action: 'BUY', type: 'CE', strike: atm + width * 2, qty: 1, entryPrice: longCe },
      { action: 'SELL', type: 'PE', strike: atm - width, qty: 1, entryPrice: shortPe },
      { action: 'BUY', type: 'PE', strike: atm - width * 2, qty: 1, entryPrice: longPe },
    ],
  }
}

function ironButterfly(capPerLot, riskMult, spot, years, vol) {
  const width = Math.max(50, roundStrike(Math.min(capPerLot * riskMult, 500) * 0.6))
  const atm = roundStrike(spot)
  const shortCe = bsPrice('CE', spot, atm, years, vol, 80)
  const longCe = bsPrice('CE', spot, atm + width, years, vol, 20)
  const shortPe = bsPrice('PE', spot, atm, years, vol, 80)
  const longPe = bsPrice('PE', spot, atm - width, years, vol, 20)
  const credit = shortCe + shortPe - longCe - longPe
  return {
    name: 'Iron Butterfly',
    explanation: `Neutral, high-probability — sell ATM straddle, buy wings.`,
    maxLoss: Math.max(0, width - credit),
    maxProfit: Math.max(1, credit),
    legs: [
      { action: 'SELL', type: 'CE', strike: atm, qty: 1, entryPrice: shortCe },
      { action: 'BUY', type: 'CE', strike: atm + width, qty: 1, entryPrice: longCe },
      { action: 'SELL', type: 'PE', strike: atm, qty: 1, entryPrice: shortPe },
      { action: 'BUY', type: 'PE', strike: atm - width, qty: 1, entryPrice: longPe },
    ],
  }
}

function longStraddle(capPerLot, riskMult, spot, years, vol) {
  const entry = bsPrice(
    'CE',
    spot,
    roundStrike(spot),
    years,
    vol,
    Math.min(capPerLot * riskMult, 200)
  )
  const atm = roundStrike(spot)
  return {
    name: 'Long Straddle',
    explanation: `Buy ATM CE + PE — profit from large move either direction.`,
    maxLoss: entry * 2,
    maxProfit: null,
    legs: [
      { action: 'BUY', type: 'CE', strike: atm, qty: 1, entryPrice: entry },
      { action: 'BUY', type: 'PE', strike: atm, qty: 1, entryPrice: entry },
    ],
  }
}

function calendarSpread(capPerLot, riskMult, spot, years, vol) {
  const atm = roundStrike(spot)
  const nearPrice = bsPrice('CE', spot, atm, years, vol, 50)
  const farPrice = bsPrice('CE', spot, atm, Math.max(0.02, years + 7 / 365), vol, 200)
  return {
    name: 'Calendar Spread',
    explanation: `Sell near-term ATM option, buy longer-dated ATM — profit from IV crush.`,
    maxLoss: Math.max(1, farPrice - nearPrice),
    maxProfit: Math.max(1, nearPrice),
    legs: [
      { action: 'SELL', type: 'CE', strike: atm, qty: 1, entryPrice: nearPrice },
      { action: 'BUY', type: 'CE', strike: atm, qty: 1, entryPrice: farPrice, expiryOffset: 7 },
    ],
  }
}

function longStrangle(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const entry = bsPrice(
    'CE',
    spot,
    roundStrike(spot) + width,
    years,
    vol,
    Math.min(capPerLot * riskMult * 0.3, 120)
  )
  const atm = roundStrike(spot)
  return {
    name: 'Long Strangle',
    explanation: `Buy OTM CE + PE — cheaper than a straddle, profit from a large move either direction.`,
    maxLoss: entry * 2,
    maxProfit: null,
    legs: [
      { action: 'BUY', type: 'CE', strike: atm + width, qty: 1, entryPrice: entry },
      { action: 'BUY', type: 'PE', strike: atm - width, qty: 1, entryPrice: entry },
    ],
  }
}

function shortStrangleWings(capPerLot, riskMult, spot, years, vol) {
  const width = Math.max(50, roundStrike(Math.min(capPerLot * riskMult, 500) * 0.6))
  const wing = width * 2
  const atm = roundStrike(spot)
  const shortCe = bsPrice('CE', spot, atm + width, years, vol, 30)
  const longCe = bsPrice('CE', spot, atm + wing, years, vol, 15)
  const shortPe = bsPrice('PE', spot, atm - width, years, vol, 30)
  const longPe = bsPrice('PE', spot, atm - wing, years, vol, 15)
  const credit = shortCe + shortPe - longCe - longPe
  return {
    name: 'Short Strangle (Winged)',
    explanation: `Sell OTM CE + PE, buy further OTM wings — defined-risk neutral premium collection.`,
    maxLoss: Math.max(0, wing - credit),
    maxProfit: Math.max(1, credit),
    legs: [
      { action: 'SELL', type: 'CE', strike: atm + width, qty: 1, entryPrice: shortCe },
      { action: 'BUY', type: 'CE', strike: atm + wing, qty: 1, entryPrice: longCe },
      { action: 'SELL', type: 'PE', strike: atm - width, qty: 1, entryPrice: shortPe },
      { action: 'BUY', type: 'PE', strike: atm - wing, qty: 1, entryPrice: longPe },
    ],
  }
}

function ratioCallSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const longPrice = bsPrice('CE', spot, atm, years, vol, 100)
  const shortPrice = bsPrice('CE', spot, atm + width, years, vol, Math.max(10, longPrice * 0.65))
  return {
    name: 'Ratio Call Spread (1x2)',
    explanation: `Buy 1 ATM call, sell 2 OTM calls — collect credit; unlimited risk if spot rallies past the short strikes.`,
    maxLoss: null,
    maxProfit: width - netCredit(longPrice, shortPrice),
    legs: [
      { action: 'BUY', type: 'CE', strike: atm, qty: 1, entryPrice: longPrice },
      { action: 'SELL', type: 'CE', strike: atm + width, qty: 2, entryPrice: shortPrice },
    ],
  }
}

function bullCallRatioBackspread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const shortPrice = bsPrice('CE', spot, atm, years, vol, 100)
  const longPrice = bsPrice('CE', spot, atm + width, years, vol, 60)
  const netCredit = shortPrice - longPrice * 2
  return {
    name: 'Bull Call Ratio Backspread',
    explanation: `Sell 1 ATM call, buy 2 OTM calls — unlimited upside, limited downside; best in a strong uptrend.`,
    maxLoss: Math.max(0, width + netCredit),
    maxProfit: null,
    legs: [
      { action: 'SELL', type: 'CE', strike: atm, qty: 1, entryPrice: shortPrice },
      { action: 'BUY', type: 'CE', strike: atm + width, qty: 2, entryPrice: longPrice },
    ],
  }
}

function ratioPutSpread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const longPrice = bsPrice('PE', spot, atm, years, vol, 100)
  const shortPrice = bsPrice('PE', spot, atm - width, years, vol, Math.max(10, longPrice * 0.65))
  return {
    name: 'Ratio Put Spread (1x2)',
    explanation: `Buy 1 ATM put, sell 2 OTM puts — collect credit; unlimited risk if spot falls past the short strikes.`,
    maxLoss: null,
    maxProfit: width - netCredit(longPrice, shortPrice),
    legs: [
      { action: 'BUY', type: 'PE', strike: atm, qty: 1, entryPrice: longPrice },
      { action: 'SELL', type: 'PE', strike: atm - width, qty: 2, entryPrice: shortPrice },
    ],
  }
}

function bearPutRatioBackspread(capPerLot, riskMult, spot, years, vol) {
  const width = wingWidth(capPerLot, riskMult)
  const atm = roundStrike(spot)
  const shortPrice = bsPrice('PE', spot, atm, years, vol, 100)
  const longPrice = bsPrice('PE', spot, atm - width, years, vol, 60)
  const netCredit = shortPrice - longPrice * 2
  return {
    name: 'Bear Put Ratio Backspread',
    explanation: `Sell 1 ATM put, buy 2 OTM puts — unlimited downside, limited upside loss; best in a strong downtrend.`,
    maxLoss: Math.max(0, width + netCredit),
    maxProfit: null,
    legs: [
      { action: 'SELL', type: 'PE', strike: atm, qty: 1, entryPrice: shortPrice },
      { action: 'BUY', type: 'PE', strike: atm - width, qty: 2, entryPrice: longPrice },
    ],
  }
}

function netCredit(longPrice, shortPrice) {
  return Math.max(1, shortPrice - longPrice)
}

// ── Optional Multi-Provider LLM Router & Fallback ──────

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1'
const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
const DEFAULT_TOTAL_TIMEOUT_MS = 9000
const MIN_ATTEMPT_BUDGET_MS = 1500
const DEFAULT_COOLDOWN_MS = 60000

// In-memory rate-limit cooldowns keyed by bucket (e.g. "groq", "openrouter_free")
// so rotating between two models on the same free-tier account won't thrash 429s.
const providerCooldowns = new Map()

function clearProviderCooldowns() {
  providerCooldowns.clear()
}

function isCoolingDown(bucket, now = Date.now()) {
  const until = providerCooldowns.get(bucket)
  if (!until) return false
  if (now >= until) {
    providerCooldowns.delete(bucket)
    return false
  }
  return true
}

function parseRetryAfterMs(resp) {
  const raw = resp?.headers?.get?.('retry-after')
  if (!raw) return DEFAULT_COOLDOWN_MS
  const secs = Number(raw)
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 300000)
  const dateMs = Date.parse(raw)
  if (Number.isFinite(dateMs)) return Math.min(Math.max(1000, dateMs - Date.now()), 300000)
  return DEFAULT_COOLDOWN_MS
}

function stripJsonFences(text) {
  const trimmed = String(text || '').trim()
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim()
  }
  return trimmed
}

function validOllamaBase(url) {
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    if (parsed.username || parsed.password) return null
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

function validOpenAIBase(url) {
  const base = validOllamaBase(url)
  if (!base) return null
  return base.replace(/\/chat\/completions$/, '')
}

function buildProviderChain(opts = {}) {
  const chain = []

  const pushOpenAI = (entry) => {
    if (!entry || !entry.apiKey) return
    const base = validOpenAIBase(entry.baseUrl || DEFAULT_OPENAI_BASE_URL)
    if (!base) {
      console.warn(
        `Ignoring invalid base URL for ${entry.id || 'openai'} (must be http(s) without userinfo)`
      )
      return
    }
    chain.push({
      kind: 'openai',
      id: entry.id || 'openai',
      bucket: entry.bucket || entry.id || 'openai',
      baseUrl: base,
      apiKey: entry.apiKey,
      model: entry.model || 'gpt-4o-mini',
      timeoutMs: Number.isFinite(entry.timeoutMs) && entry.timeoutMs > 0 ? entry.timeoutMs : 4000,
    })
  }

  // 1. Explicit runtime providers array (tests or programmatic multi-agent callers)
  if (Array.isArray(opts.providers)) {
    for (const entry of opts.providers) {
      if (entry.kind === 'ollama') {
        const base = validOllamaBase(entry.baseUrl || entry.url)
        if (base) {
          chain.push({
            kind: 'ollama',
            id: entry.id || 'ollama',
            bucket: entry.bucket || 'ollama',
            baseUrl: base,
            model: entry.model || 'llama3',
            timeoutMs:
              Number.isFinite(entry.timeoutMs) && entry.timeoutMs > 0 ? entry.timeoutMs : 4000,
          })
        }
      } else {
        const apiKey = entry.apiKey || (entry.apiKeyEnv ? process.env[entry.apiKeyEnv] : '')
        pushOpenAI({ ...entry, apiKey })
      }
    }
    return chain
  }

  // 2. Declarative AI_AGENTS JSON env var for zero-redeploy multi-provider routing
  if (process.env.AI_AGENTS) {
    try {
      const parsed = JSON.parse(process.env.AI_AGENTS)
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const apiKey = entry.apiKey || (entry.apiKeyEnv ? process.env[entry.apiKeyEnv] : '')
          if (entry.kind === 'ollama') {
            const base = validOllamaBase(entry.baseUrl || process.env.OLLAMA_URL)
            if (base) {
              chain.push({
                kind: 'ollama',
                id: entry.id || 'ollama',
                bucket: entry.bucket || 'ollama',
                baseUrl: base,
                model: entry.model || 'llama3',
                timeoutMs:
                  Number.isFinite(entry.timeoutMs) && entry.timeoutMs > 0 ? entry.timeoutMs : 4000,
              })
            }
          } else {
            pushOpenAI({ ...entry, apiKey })
          }
        }
      }
    } catch (e) {
      console.warn('Ignoring malformed AI_AGENTS env var:', e.message)
    }
  }

  // 3. Explicit single-endpoint opt/env overrides (respects existing OPENAI_BASE_URL behavior)
  const explicitOpenAIKey = opts.apiKey || process.env.OPENAI_API_KEY
  if (explicitOpenAIKey) {
    pushOpenAI({
      id: 'openai',
      bucket: 'openai',
      baseUrl: opts.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL,
      apiKey: explicitOpenAIKey,
      model: opts.model || process.env.AI_MODEL || 'gpt-4o-mini',
      timeoutMs: 4000,
    })
  }

  // 4. Free-tier multi-provider auto-discovery (fast-first, no-card perpetual tiers)
  if (process.env.GROQ_API_KEY) {
    pushOpenAI({
      id: 'groq',
      bucket: 'groq',
      baseUrl: process.env.GROQ_BASE_URL || DEFAULT_GROQ_BASE_URL,
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
      timeoutMs: 3500,
    })
  }
  if (process.env.OPENROUTER_API_KEY) {
    pushOpenAI({
      id: 'openrouter',
      bucket: 'openrouter_free',
      baseUrl: process.env.OPENROUTER_BASE_URL || DEFAULT_OPENROUTER_BASE_URL,
      apiKey: process.env.OPENROUTER_API_KEY,
      model: process.env.OPENROUTER_MODEL || 'openrouter/free',
      timeoutMs: 4000,
    })
  }
  if (process.env.GEMINI_API_KEY) {
    pushOpenAI({
      id: 'gemini',
      bucket: 'gemini',
      baseUrl: process.env.GEMINI_BASE_URL || DEFAULT_GEMINI_BASE_URL,
      apiKey: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
      timeoutMs: 4000,
    })
  }

  // 5. Local/self-hosted Ollama fallback
  const ollamaUrl = opts.ollamaUrl || process.env.OLLAMA_URL
  if (ollamaUrl) {
    const base = validOllamaBase(ollamaUrl)
    if (!base) {
      console.warn(
        'Ignoring invalid OLLAMA_URL (must be http(s) without userinfo); falling back to free engine'
      )
    } else {
      chain.push({
        kind: 'ollama',
        id: 'ollama',
        bucket: 'ollama',
        baseUrl: base,
        model: opts.ollamaModel || 'llama3',
        timeoutMs: 4000,
      })
    }
  }

  return chain
}

async function llmRecommend(input, opts = {}) {
  const chain = buildProviderChain(opts)
  if (chain.length === 0) return null // no LLM configured → fall back to free engine

  const totalBudgetMs =
    Number.isFinite(opts.totalTimeoutMs) && opts.totalTimeoutMs > 0
      ? opts.totalTimeoutMs
      : DEFAULT_TOTAL_TIMEOUT_MS
  const deadline = Date.now() + totalBudgetMs
  const fetchFn = opts.fetchImpl || fetch

  for (const provider of chain) {
    if (isCoolingDown(provider.bucket)) continue
    const remainingMs = deadline - Date.now()
    if (remainingMs < MIN_ATTEMPT_BUDGET_MS) break
    const attemptTimeoutMs = Math.min(provider.timeoutMs, remainingMs)

    try {
      if (provider.kind === 'ollama') {
        return await callOllama(provider.baseUrl, provider.model, input, attemptTimeoutMs, fetchFn)
      }
      return await callOpenAI(
        provider.apiKey,
        provider.model,
        input,
        provider.baseUrl,
        attemptTimeoutMs,
        fetchFn,
        provider.id
      )
    } catch (e) {
      if (e && e.status === 429) {
        const retryMs = Number.isFinite(e.retryAfterMs) ? e.retryAfterMs : DEFAULT_COOLDOWN_MS
        providerCooldowns.set(provider.bucket, Date.now() + retryMs)
      }
      console.warn(`AI provider ${provider.id} failed, trying next fallback:`, e.message)
    }
  }
  return null
}

async function callOpenAI(
  apiKey,
  model,
  input,
  baseUrl = DEFAULT_OPENAI_BASE_URL,
  timeoutMs = 10000,
  fetchFn = fetch,
  mode = 'openai'
) {
  const resp = await fetchFn(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content:
            'You are a NIFTY options strategy advisor. Return ONLY a JSON object with keys: strategy (string), probability (number 0-100), maxRisk (number), expectedReturn (number), legs (array of {action,type,strike,qty,entryPrice}), explanation (string).',
        },
        {
          role: 'user',
          content: JSON.stringify(sanitizeInput107(input)),
        } /* adjust107 whitelist only */,
      ],
      temperature: 0.3,
      response_format: { type: 'json_object' },
    }),
  })
  if (!resp.ok) {
    const err = new Error(`${mode} HTTP ${resp.status}`)
    err.status = resp.status
    if (resp.status === 429) err.retryAfterMs = parseRetryAfterMs(resp)
    throw err
  }
  const json = await resp.json()
  const content = json.choices?.[0]?.message?.content
  if (!content) throw new Error(`${mode} empty response`)
  return validateLlmRecommendation(JSON.parse(stripJsonFences(content)), mode)
}

async function callOllama(url, model, input, timeoutMs = 10000, fetchFn = fetch) {
  const resp = await fetchFn(`${url}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content:
            'Return ONLY JSON: {strategy, probability, maxRisk, expectedReturn, legs, explanation}',
        },
        {
          role: 'user',
          content: JSON.stringify(sanitizeInput107(input)),
        } /* adjust107 whitelist only */,
      ],
      stream: false,
      format: 'json',
    }),
  })
  if (!resp.ok) {
    const err = new Error(`Ollama HTTP ${resp.status}`)
    err.status = resp.status
    if (resp.status === 429) err.retryAfterMs = parseRetryAfterMs(resp)
    throw err
  }
  const json = await resp.json()
  const content = json.message?.content
  if (!content) throw new Error('Ollama empty response')
  return validateLlmRecommendation(JSON.parse(stripJsonFences(content)), 'ollama')
}

function validateLlmRecommendation(result, mode) {
  if (!result || typeof result !== 'object') throw new Error('LLM returned an invalid response')
  if (
    typeof result.strategy !== 'string' ||
    !Array.isArray(result.legs) ||
    result.legs.length === 0
  ) {
    throw new Error('LLM returned an incomplete strategy')
  }
  if (result.legs.length > 12) throw new Error('LLM returned too many legs')
  for (const leg of result.legs) {
    if (
      !leg ||
      !['BUY', 'SELL'].includes(leg.action) ||
      !['CE', 'PE'].includes(leg.type) ||
      !Number.isFinite(leg.strike) ||
      leg.strike <= 0 ||
      !Number.isInteger(leg.qty) ||
      leg.qty <= 0 ||
      !Number.isFinite(leg.entryPrice) ||
      leg.entryPrice < 0 ||
      leg.strike % 50 !== 0
    ) {
      throw new Error('LLM returned an invalid strategy leg')
    }
  }
  if (
    !Number.isFinite(result.maxRisk) ||
    result.maxRisk < 0 ||
    !Number.isFinite(result.expectedReturn) ||
    !Number.isFinite(result.probability) ||
    result.probability < 0 ||
    result.probability > 100
  ) {
    throw new Error('LLM returned invalid risk metrics')
  }
  // Whitelist fields, sanitize free text (adjust107) — never pass through
  // arbitrary extra keys, markup, or unbounded strings from the model.
  const strategy = sanitizeText107(result.strategy, 200)
  if (!strategy) throw new Error('LLM returned an empty strategy after sanitization')
  return {
    strategy,
    probability: result.probability,
    maxRisk: result.maxRisk,
    expectedReturn: result.expectedReturn,
    legs: result.legs.map((leg) => ({
      action: leg.action,
      type: leg.type,
      strike: leg.strike,
      qty: leg.qty,
      entryPrice: leg.entryPrice,
    })),
    explanation: sanitizeText107(result.explanation, 1000),
    disclaimer: DISCLAIMER107 /* adjust107 canonical, model cannot override */,
    mode,
  }
}

// ── Public API ──────────────────────────────────────────

/**
 * Get an AI recommendation.
 * Tries configured LLM providers in order (skipping rate-limited cooldown buckets);
 * falls back to the deterministic free rule-based engine.
 *
 * @param {object} input { view, capital, risk, iv, spot, lotSize, dte }
 * @param {object} [opts] { apiKey, baseUrl, ollamaUrl, model, providers, totalTimeoutMs, fetchImpl }
 * @returns {Promise<object>} recommendation
 */
async function recommend(rawInput, opts = {}) {
  const input = sanitizeInput107(rawInput) /* adjust107 */
  const llmResult = await llmRecommend(input, opts).catch((e) => {
    console.warn('LLM recommendation failed, falling back to free engine:', e.message)
    return null
  })
  if (llmResult) return llmResult
  return freeRecommend(input)
}

module.exports = {
  recommend,
  freeRecommend,
  validOpenAIBase,
  buildProviderChain,
  clearProviderCooldowns,
  sanitizeText107,
  sanitizeInput107,
  validateLlmRecommendation,
  DISCLAIMER107,
} /* adjust107 */
