'use strict';

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const pricing = require('../services/pricing');
const backtest = require('../services/backtest');
const BacktestCore = require('../../backtest-core.js');

const app = express();
app.use(cors());
app.use(express.json());

// ── Health ──────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// ── Greeks ──────────────────────────────────────────────
app.post('/api/greeks', (req, res) => {
  const { type, spot, strike, years, vol, rate } = req.body || {};
  if (typeof type !== 'string' || typeof spot !== 'number' || typeof strike !== 'number'
    || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: type, spot, strike, years' });
  }
  const g = pricing.optionGreeks(type, spot, strike, years, vol);
  res.json({ delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho });
});

// ── Portfolio Greeks ────────────────────────────────────
app.post('/api/portfolio-greeks', (req, res) => {
  const { legs, spot, years, vol, rate, lotSize } = req.body || {};
  if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot, years' });
  }
  const g = pricing.portfolioGreeks(legs, spot, years, vol, rate, lotSize);
  res.json({ delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho });
});

// ── Payoff / POP ────────────────────────────────────────
app.post('/api/payoff-stats', (req, res) => {
  const { legs, lotSize, spot, years, vol } = req.body || {};
  if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot, years' });
  }
  const stats = pricing.computePayoffStats({ legs, lotSize, spot, years, vol });
  res.json({ maxProfit: stats.maxProfit, maxLoss: stats.maxLoss, breakevens: stats.breakevens, pop: stats.pop, slope: stats.slope });
});

app.post('/api/pop', (req, res) => {
  const { breakevens, spot, years, vol } = req.body || {};
  if (typeof spot !== 'number' || typeof years !== 'number' || typeof vol !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: spot, years, vol' });
  }
  const pop = pricing.estimatePop(breakevens, spot, years, vol);
  res.json({ pop });
});

// ── Expected move ───────────────────────────────────────
app.post('/api/expected-move', (req, res) => {
  const { spot, vol, years } = req.body || {};
  if (typeof spot !== 'number' || typeof vol !== 'number' || typeof years !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: spot, vol, years' });
  }
  const m = pricing.expectedMove(spot, vol, years);
  res.json({ move: m.move, upper: m.upper, lower: m.lower, pct: m.pct });
});

// ── Probability of touch ────────────────────────────────
app.post('/api/probability-of-touch', (req, res) => {
  const { spot, strike, years, vol, rate } = req.body || {};
  if (typeof spot !== 'number' || typeof strike !== 'number' || typeof years !== 'number' || typeof vol !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: spot, strike, years, vol' });
  }
  const p = pricing.probabilityOfTouch(spot, strike, years, vol, rate);
  res.json({ touchProb: p });
});

// ── Strategy validation ─────────────────────────────────
app.post('/api/strategy/validate', (req, res) => {
  const { legs, spot, lotSize } = req.body || {};
  if (!Array.isArray(legs) || typeof spot !== 'number') {
    return res.status(400).json({ error: 'Missing/invalid fields: legs, spot' });
  }
  const result = pricing.validateStrategy(legs, spot, lotSize);
  res.json(result);
});

// ── Backtest scenario ───────────────────────────────────
app.post('/api/backtest/scenario', (req, res) => {
  const config = req.body || {};
  try {
    const result = backtest.runScenario(config);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ── Monte Carlo ─────────────────────────────────────────
app.post('/api/backtest/monte-carlo', (req, res) => {
  const { config, count } = req.body || {};
  if (typeof config !== 'object') return res.status(400).json({ error: 'config required' });
  try {
    const result = backtest.runMonteCarlo(config, count || 20);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ── Option chain / price lookup ─────────────────────────
app.get('/api/option-chain/spot', (req, res) => {
  // Try loading the live CSV if available
  try {
    const csvPath = path.resolve(process.cwd(), 'chain-data.csv');
    if (fs.existsSync(csvPath)) {
      const content = fs.readFileSync(csvPath, 'utf8');
      const { observations } = BacktestCore.parseCsv(content);
      const first = observations[0];
      res.json({ spot: first?.spot, date: first?.iso, observations: observations.length });
    }
  } catch (e) {
    // ignore
  }
  res.json({ spot: null, error: 'chain-data.csv not found or failed to parse' });
});

// ── Static serve for index.html if gateway is root server ──
app.use(express.static(path.join(process.cwd())));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✓ API Gateway listening on http://localhost:${PORT}`);
  console.log('Available endpoints:');
  console.log('  GET  /api/health');
  console.log('  POST /api/greeks');
  console.log('  POST /api/portfolio-greeks');
  console.log('  POST /api/payoff-stats');
  console.log('  POST /api/pop');
  console.log('  POST /api/expected-move');
  console.log('  POST /api/probability-of-touch');
  console.log('  POST /api/strategy/validate');
  console.log('  POST /api/backtest/scenario');
  console.log('  POST /api/backtest/monte-carlo');
  console.log('  GET  /api/option-chain/spot');
});