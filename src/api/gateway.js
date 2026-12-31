'use strict'

const express = require('express')
const cors = require('cors')
const path = require('path')
const fs = require('fs')
const pricing = require('../services/pricing')
const backtest = require('../services/backtest')
const BacktestCore = require('../../backtest-core.js')
const cache = require('../redis/cache')
const { getDbOrNull } = require('../db/client')
const { runFetcher: marketFetcher } = require('../jobs/nse-fetcher.js')
const cron = require('node-cron')

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  next()
})

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function validatePositiveNumber(value, label, max = 1e9) {
  if (!isFiniteNumber(value) || value <= 0 || value > max) {
    throw new Error(`${label} must be between 0 and ${max}`)
  }
}

/**
 * Cache-or-compute wrapper. `compute` returns a Promise of the result object.
 * If Redis is configured and a cache hit exists, returns { ...value, cached: true }.
 * Otherwise computes, stores to Redis, returns { ...value, cached: false }.
 */
const inflight = new Map()

async function cachedJson(key, ttlSec, compute, res) {
  try {
    const hit = await cacheGet(key)
    if (hit !== null) return res.json({ ...hit, cached: true })
  } catch {
    // fall through to compute
  }
  if (inflight.has(key)) {
    try {
      const value = await inflight.get(key)
      return res.json({ ...value, cached: true })
    } catch (err) {
      const status =
        Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : 500
      return res.status(status).json({ error: err.message || 'Internal error' })
    }
  }
  const pending = (async () => {
    const value = await compute()
    try {
      await cacheSet(key, value, ttlSec)
    } catch {
      /* cache write failure is non-fatal */
    }
    return value
  })()
  inflight.set(key, pending)
  let value
  try {
    value = await pending
  } catch (err) {
    const status =
      Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500
    return res.status(status).json({ error: err.message || 'Internal error' })
  } finally {
    inflight.delete(key)
  }
  return res.json({ ...value, cached: false })
}

const MAX_LEGS_GW = 24

async function cacheGet(key) {
  try {
    return cache.getJson(key)
  } catch {
    return null
  }
}
async function cacheSet(key, value, ttlSec) {
  try {
    await cache.setJson(key, value, ttlSec)
  } catch {
    /* non-fatal */
  }
}

// ── Health ──────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() })
})

// ── Greeks ──────────────────────────────────────────────
app.post('/api/greeks', (req, res) => {
  const { type, spot, strike, years, vol, rate } = req.body || {}
  if (
    typeof type !== 'string' ||
    typeof spot !== 'number' ||
    typeof strike !== 'number' ||
    typeof years !== 'number'
  ) {
    return res.status(400).json({ error: 'Missing/invalid fields: type, spot, strike, years' })
  }
  const key = `greeks:${type}:${spot}:${strike}:${years}:${vol}:${rate || 0.065}`
  const compute = async () => {
    const g = pricing.optionGreeks(type, spot, strike, years, vol, rate)
    return { delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Portfolio Greeks ────────────────────────────────────
app.post('/api/portfolio-greeks', (req, res) => {
  const { legs, spot, years, vol, rate, lotSize } = req.body || {}
  if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot, years' })
  }
  if (legs.length > MAX_LEGS_GW) return res.status(400).json({ error: 'Too many legs (max 24)' })
  const key = `greeksp:${JSON.stringify({ legs, spot, years, vol, rate, lotSize })}`
  const compute = async () => {
    const g = pricing.portfolioGreeks(legs, spot, years, vol, rate, lotSize)
    return { delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Payoff / POP ────────────────────────────────────────
app.post('/api/payoff-stats', (req, res) => {
  const { legs, lotSize, spot, years, vol } = req.body || {}
  if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot, years' })
  }
  if (legs.length > MAX_LEGS_GW) return res.status(400).json({ error: 'Too many legs (max 24)' })
  const key = `payoff:${JSON.stringify({ legs, lotSize, spot, years, vol })}`
  const compute = async () => {
    const stats = pricing.computePayoffStats({ legs, lotSize, spot, years, vol })
    return {
      maxProfit: stats.maxProfit,
      maxLoss: stats.maxLoss,
      breakevens: stats.breakevens,
      pop: stats.pop,
      slope: stats.slope,
    }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

app.post('/api/pop', (req, res) => {
  const { breakevens, spot, years, vol, legs, lotSize, profitInside } = req.body || {}
  if (
    !Array.isArray(breakevens) ||
    typeof spot !== 'number' ||
    typeof years !== 'number' ||
    typeof vol !== 'number'
  ) {
    return res.status(400).json({ error: 'Missing/invalid fields: breakevens, spot, years, vol' })
  }
  if (breakevens.length > 8 || (Array.isArray(legs) && legs.length > MAX_LEGS_GW)) {
    return res.status(400).json({ error: 'Too many legs/breakevens (max 24 legs, 8 breakevens)' })
  }
  const key = `pop:${JSON.stringify({ breakevens, spot, years, vol, legs, lotSize, profitInside })}`
  const compute = async () => {
    const payoffFn =
      Array.isArray(legs) && legs.length > 0
        ? (s) => pricing.payoffAt(legs, s, lotSize || 65)
        : (s) => {
            if (!breakevens.length) return 0
            const minBe = Math.min(...breakevens)
            const maxBe = Math.max(...breakevens)
            const inside = s >= minBe && s <= maxBe
            const winInside = profitInside !== false
            return inside === winInside ? 1 : -1
          }
    const pop = pricing.estimatePop(breakevens, spot, years, vol, payoffFn)
    return { pop }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Expected move ───────────────────────────────────────
app.post('/api/expected-move', (req, res) => {
  const { spot, vol, years } = req.body || {}
  if (typeof spot !== 'number' || typeof vol !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: spot, vol, years' })
  }
  const key = `expectedmove:${spot}:${vol}:${years}`
  const compute = async () => {
    const m = pricing.expectedMove(spot, vol, years)
    if (!m) {
      const err = new Error('Invalid inputs: spot, vol, years')
      err.statusCode = 400
      throw err
    }
    return { move: m.move, upper: m.upper, lower: m.lower, pct: m.pct }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Probability of touch ────────────────────────────────
app.post('/api/probability-of-touch', (req, res) => {
  const { spot, strike, years, vol, rate } = req.body || {}
  if (
    typeof spot !== 'number' ||
    typeof strike !== 'number' ||
    typeof years !== 'number' ||
    typeof vol !== 'number'
  ) {
    return res.status(400).json({ error: 'Missing/invalid fields: spot, strike, years, vol' })
  }
  const key = `touch:${spot}:${strike}:${years}:${vol}:${rate || 0.065}`
  const compute = async () => {
    const p = pricing.probabilityOfTouch(spot, strike, years, vol, rate)
    return { touchProb: p }
  }
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Strategy validation ─────────────────────────────────
app.post('/api/strategy/validate', (req, res) => {
  const { legs, spot, lotSize } = req.body || {}
  if (!Array.isArray(legs) || typeof spot !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot' })
  }
  if (legs.length > MAX_LEGS_GW) return res.status(400).json({ error: 'Too many legs (max 24)' })
  const key = `validate:${JSON.stringify({ legs, spot, lotSize })}`
  const compute = async () => pricing.validateStrategy(legs, spot, lotSize)
  return cachedJson(key, cache.GREEKS_TTL_SECONDS, compute, res)
})

// ── Backtest scenario ───────────────────────────────────
app.post('/api/backtest/scenario', (req, res) => {
  const config = req.body || {}
  try {
    const result = backtest.runScenario(config)
    res.json(result)
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ── Monte Carlo ─────────────────────────────────────────
app.post('/api/backtest/monte-carlo', (req, res) => {
  const { config, count } = req.body || {}
  if (typeof config !== 'object') return res.status(400).json({ error: 'config required' })
  const requestedCount = count == null ? 20 : count
  if (!Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > 200) {
    return res.status(400).json({ error: 'count must be an integer between 1 and 200' })
  }
  try {
    const result = backtest.runMonteCarlo(config, requestedCount)
    res.json(result)
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ── Option chain / price lookup (cached 30s, free data first) ────────────
app.get('/api/option-chain/spot', async (req, res) => {
  const key = 'spot:chain-data'
  const compute = async () => {
    // 1. Try Yahoo Finance for free live spot
    try {
      const { getFreeSpot } = require('../services/freedata.js')
      const freeSpot = await getFreeSpot()
      if (freeSpot?.spot) {
        return { spot: freeSpot.spot, source: freeSpot.source, cached: 'freedata' }
      }
    } catch (e) {
      console.warn('Free data spot fetch failed:', e.message)
    }

    // 2. Try PostgreSQL if configured
    const db = await getDbOrNull()
    if (db) {
      try {
        const { rows } = await db.query(
          'SELECT spot, trade_date, expiry FROM option_chain_history ORDER BY trade_date DESC, expiry DESC LIMIT 1'
        )
        if (rows && rows.length) {
          const r = rows[0]
          return { spot: r.spot, date: r.trade_date, expiry: r.expiry, cached: 'postgres' }
        }
      } catch (e) {
        console.warn('DB option-chain read failed, falling back to CSV:', e.message)
      }
    }
    // 3. Fall back to CSV
    const csvPath = path.resolve(process.cwd(), 'chain-data.csv')
    if (!fs.existsSync(csvPath)) return { spot: null, error: 'chain-data.csv not found' }
    const content = fs.readFileSync(csvPath, 'utf8')
    const { observations } = BacktestCore.parseCsv(content)
    const first = observations[0]
    if (first)
      return { spot: first.spot, date: first.iso, observations: observations.length, cached: 'csv' }
    return { spot: null, error: 'no observations in CSV' }
  }
  return cachedJson(key, cache.SPOT_TTL_SECONDS, compute, res)
})

// ── Market data sync (manual trigger for NSE fetcher) ───
app.post('/api/market/sync', async (req, res) => {
  const requiredToken = process.env.MARKET_SYNC_TOKEN
  const authorization = req.get('authorization') || ''
  if (!requiredToken || authorization !== `Bearer ${requiredToken}`) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' })
  }
  try {
    const { runFetcher } = require('../jobs/nse-fetcher.js')
    const result = await runFetcher()
    return res.json({ ok: true, result })
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message })
  }
})

// ── AI Recommendation (free rule-based + optional LLM) ──
app.post('/api/ai/recommend', async (req, res) => {
  try {
    const { recommend } = require('../services/ai.js')
    const input = req.body || {}
    const view = input.view || 'neutral'
    const capital = input.capital || 50000
    const risk = input.risk || 'medium'
    const iv = input.iv || 14
    const spot = input.spot || 25000
    const lotSize = input.lotSize || 65
    const dte = input.dte || 7
    if (!['bullish', 'bearish', 'neutral', 'volatile'].includes(view)) {
      return res.status(400).json({ error: 'view must be bullish, bearish, neutral, or volatile' })
    }
    if (!['low', 'medium', 'high'].includes(risk)) {
      return res.status(400).json({ error: 'risk must be low, medium, or high' })
    }
    validatePositiveNumber(capital, 'capital', 1e9)
    validatePositiveNumber(iv, 'iv', 300)
    validatePositiveNumber(spot, 'spot', 1e7)
    validatePositiveNumber(lotSize, 'lotSize', 10000)
    validatePositiveNumber(dte, 'dte', 365)
    const result = await recommend({
      view,
      capital,
      risk,
      iv,
      spot,
      lotSize,
      dte,
    })
    res.json(result)
  } catch (e) {
    console.error('AI recommend error:', e.message)
    res.status(500).json({ error: e.message })
  }
})

// NOTE: no static file serving here. The gateway is API-only; pages and
// assets are served by Nifty_Option_Chain_Server.js with an allowlist.
// (Previously this served the whole repo root, exposing source and config.)

const PORT = process.env.PORT || 3000

async function startServer() {
  // Seed option_chain_history from chain-data.csv on first run if DB is available
  const db = await getDbOrNull()
  if (db) {
    const repo = require('../db/repo.js')
    const { inserted } = await repo.seedOptionChainHistory()
    if (inserted > 0) {
      console.log(`✓ Seeded ${inserted} rows into option_chain_history from chain-data.csv`)
    }
  }

  // ── Schedule periodic NSE option-chain fetcher ──────
  // Cron format: minute hour day-of-month month day-of-week
  // Default: every 15 minutes during weekdays (Mon-Fri), all day.
  // Override with MARKET_CRON_EXPR env var, e.g. "0 9 * * 1-5" for 9 AM weekdays.
  const marketCronExpr = process.env.MARKET_CRON_EXPR || '*/15 * * * *'
  try {
    cron.schedule(marketCronExpr, async () => {
      try {
        console.log('▶ Scheduled market data sync (cron)')
        await marketFetcher()
      } catch (e) {
        console.error('Scheduled sync error:', e.message)
      }
    })
    console.log(`✓ Market cron started: ${marketCronExpr}`)
  } catch (e) {
    console.warn('Could not start market cron:', e.message)
  }

  app.listen(PORT, () => {
    console.log(`✓ API Gateway listening on http://localhost:${PORT}`)
    console.log('Available endpoints:')
    console.log('  GET  /api/health')
    console.log('  POST /api/greeks')
    console.log('  POST /api/portfolio-greeks')
    console.log('  POST /api/payoff-stats')
    console.log('  POST /api/pop')
    console.log('  POST /api/expected-move')
    console.log('  POST /api/probability-of-touch')
    console.log('  POST /api/strategy/validate')
    console.log('  POST /api/backtest/scenario')
    console.log('  POST /api/backtest/monte-carlo')
    console.log('  GET  /api/option-chain/spot')
  })
}

startServer().catch((e) => {
  console.error('Gateway start failed:', e.message)
  process.exit(1)
})
