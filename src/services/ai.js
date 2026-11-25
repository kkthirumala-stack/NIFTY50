'use strict';

const pricing = require('./pricing');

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
 * Returns the best-matching strategy template.
 */
function freeRecommend({ view, capital = 50000, risk = 'medium', iv = 14, spot = 25000, lotSize = 65, dte = 7 }) {
  const isHighIV = iv >= 18;
  const isLowIV = iv <= 12;
  const riskMult = risk === 'high' ? 1.4 : risk === 'low' ? 0.7 : 1.0;
  const capitalPerLot = capital / lotSize;

  let template = null;

  if (view === 'bullish') {
    if (isHighIV) template = bullCallSpread(capitalPerLot, riskMult);
    else if (isLowIV) template = bullPutSpread(capitalPerLot, riskMult);
    else template = bullCallSpread(capitalPerLot, riskMult);
  } else if (view === 'bearish') {
    if (isHighIV) template = bearCallSpread(capitalPerLot, riskMult);
    else if (isLowIV) template = bearPutSpread(capitalPerLot, riskMult);
    else template = bearCallSpread(capitalPerLot, riskMult);
  } else if (view === 'neutral') {
    if (isHighIV) template = ironCondor(capitalPerLot, riskMult);
    else template = ironButterfly(capitalPerLot, riskMult);
  } else if (view === 'volatile') {
    if (isHighIV) template = calendarSpread(capitalPerLot, riskMult);
    else template = longStraddle(capitalPerLot, riskMult);
  } else {
    // Default: neutral iron condor
    template = ironCondor(capitalPerLot, riskMult);
  }

  // Compute payoff stats from the template legs (using approximate entry prices)
  const years = dte / 365;
  const stats = pricing.computePayoffStats({
    legs: template.legs,
    spot,
    years,
    vol: iv / 100,
    lotSize,
  });

  const costInfo = pricing.computeStrategyCosts(template.legs, lotSize, template.legs.map((l) => l.entryPrice));

  return {
    strategy: template.name,
    probability: stats.pop != null ? Math.round(stats.pop) : null,
    maxRisk: stats.maxLoss != null ? Math.abs(stats.maxLoss) : template.maxLoss,
    maxProfit: stats.maxProfit != null ? stats.maxProfit : template.maxProfit,
    breakevens: stats.breakevens,
    expectedReturn: estimateExpectedReturn(stats, template, capitalPerLot, iv, dte, lotSize),
    totalCosts: costInfo.totals.total,
    legs: template.legs,
    explanation: template.explanation,
    ivLevel: iv >= 18 ? 'High' : iv <= 12 ? 'Low' : 'Normal',
    mode: 'free-rule-based',
  };
}

function estimateExpectedReturn(stats, template, capitalPerLot, iv, dte, lotSize) {
  const pop = stats.pop;
  const maxProfit = stats.maxProfit != null ? stats.maxProfit : template.maxProfit || 0;
  const maxLoss = stats.maxLoss != null ? Math.abs(stats.maxLoss) : template.maxLoss || 0;
  if (pop == null || maxProfit === 0) return 0;
  const exp = (pop / 100) * maxProfit - (1 - pop / 100) * maxLoss;
  return Math.round(exp);
}

// ── Strategy templates (all use per-lot pricing for modularity) ──

function bullCallSpread(capPerLot, riskMult) {
  const wingWidth = Math.min(capPerLot * riskMult, 500) * 0.8;
  const entry = 100, exit = Math.max(10, wingWidth - entry);
  return {
    name: 'Bull Call Spread',
    explanation: `Debit spread — profit when spot rises modestly. Max risk = net debit × lots.`,
    maxLoss: entry,
    maxProfit: Math.max(0, exit - entry),
    legs: [
      { action: 'BUY', type: 'CE', strike: 25000, qty: 1, entryPrice: entry },
      { action: 'SELL', type: 'CE', strike: 25000 + wingWidth, qty: 1, entryPrice: Math.max(10, entry * 0.4) },
    ],
  };
}

function bullPutSpread(capPerLot, riskMult) {
  const wingWidth = Math.min(capPerLot * riskMult, 500) * 0.8;
  const credit = Math.round(wingWidth * 0.25);
  return {
    name: 'Bull Put Spread',
    explanation: `Credit spread — collect premium, profit when spot stays above short put.`,
    maxLoss: Math.max(0, wingWidth - credit),
    maxProfit: credit,
    legs: [
      { action: 'SELL', type: 'PE', strike: 25000, qty: 1, entryPrice: credit },
      { action: 'BUY', type: 'PE', strike: 25000 - wingWidth, qty: 1, entryPrice: 10 },
    ],
  };
}

function bearCallSpread(capPerLot, riskMult) {
  const wingWidth = Math.min(capPerLot * riskMult, 500) * 0.8;
  const credit = Math.round(wingWidth * 0.25);
  return {
    name: 'Bear Call Spread',
    explanation: `Credit spread — collect premium, profit when spot stays below short call.`,
    maxLoss: Math.max(0, wingWidth - credit),
    maxProfit: credit,
    legs: [
      { action: 'SELL', type: 'CE', strike: 25000, qty: 1, entryPrice: credit },
      { action: 'BUY', type: 'CE', strike: 25000 + wingWidth, qty: 1, entryPrice: 10 },
    ],
  };
}

function bearPutSpread(capPerLot, riskMult) {
  const wingWidth = Math.min(capPerLot * riskMult, 500) * 0.8;
  const entry = 100, exit = Math.max(10, wingWidth - entry);
  return {
    name: 'Bear Put Spread',
    explanation: `Debit spread — profit when spot falls. Max risk = net debit.`,
    maxLoss: entry,
    maxProfit: Math.max(0, exit - entry),
    legs: [
      { action: 'BUY', type: 'PE', strike: 25000, qty: 1, entryPrice: entry },
      { action: 'SELL', type: 'PE', strike: 25000 - wingWidth, qty: 1, entryPrice: Math.max(10, entry * 0.4) },
    ],
  };
}

function ironCondor(capPerLot, riskMult) {
  const width = Math.min(capPerLot * riskMult, 500) * 0.6;
  const credit = 80;
  return {
    name: 'Iron Condor',
    explanation: `Defined-risk neutral strategy — short strangle + protective wings. Collect premium.`,
    maxLoss: Math.max(0, width - credit),
    maxProfit: credit,
    legs: [
      { action: 'SELL', type: 'CE', strike: 25000 + width, qty: 1, entryPrice: 40 },
      { action: 'BUY', type: 'CE', strike: 25000 + width * 2, qty: 1, entryPrice: 15 },
      { action: 'SELL', type: 'PE', strike: 25000 - width, qty: 1, entryPrice: 40 },
      { action: 'BUY', type: 'PE', strike: 25000 - width * 2, qty: 1, entryPrice: 15 },
    ],
  };
}

function ironButterfly(capPerLot, riskMult) {
  const width = Math.min(capPerLot * riskMult, 500) * 0.6;
  const credit = 150;
  return {
    name: 'Iron Butterfly',
    explanation: `Neutral, high-probability — sell ATM straddle, buy wings.`,
    maxLoss: Math.max(0, width - credit),
    maxProfit: credit,
    legs: [
      { action: 'SELL', type: 'CE', strike: 25000, qty: 1, entryPrice: 80 },
      { action: 'BUY', type: 'CE', strike: 25000 + width, qty: 1, entryPrice: 20 },
      { action: 'SELL', type: 'PE', strike: 25000, qty: 1, entryPrice: 80 },
      { action: 'BUY', type: 'PE', strike: 25000 - width, qty: 1, entryPrice: 20 },
    ],
  };
}

function longStraddle(capPerLot, riskMult) {
  const entry = Math.min(capPerLot * riskMult, 200);
  return {
    name: 'Long Straddle',
    explanation: `Buy ATM CE + PE — profit from large move either direction.`,
    maxLoss: entry * 2,
    maxProfit: null,
    legs: [
      { action: 'BUY', type: 'CE', strike: 25000, qty: 1, entryPrice: entry },
      { action: 'BUY', type: 'PE', strike: 25000, qty: 1, entryPrice: entry },
    ],
  };
}

function calendarSpread(capPerLot, riskMult) {
  return {
    name: 'Calendar Spread',
    explanation: `Sell near-term ATM option, buy longer-dated ATM — profit from IV crush.`,
    maxLoss: 150,
    maxProfit: 200,
    legs: [
      { action: 'SELL', type: 'CE', strike: 25000, qty: 1, entryPrice: 50 },
      { action: 'BUY', type: 'CE', strike: 25000, qty: 1, entryPrice: 200, expiryOffset: 7 },
    ],
  };
}

// ── Optional LLM hook ───────────────────────────────────

async function llmRecommend(input, opts) {
  const apiKey = opts.apiKey || process.env.OPENAI_API_KEY;
  const ollamaUrl = opts.ollamaUrl || process.env.OLLAMA_URL;
  const model = opts.model || process.env.AI_MODEL || 'gpt-4o-mini';

  if (apiKey) {
    return callOpenAI(apiKey, model, input);
  }
  if (ollamaUrl) {
    return callOllama(ollamaUrl, opts.ollamaModel || 'llama3', input);
  }
  return null; // no LLM configured → fall back to free engine
}

async function callOpenAI(apiKey, model, input) {
  const fetch = require('node-fetch');
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'You are a NIFTY options strategy advisor. Return ONLY a JSON object with keys: strategy (string), probability (number 0-100), maxRisk (number), expectedReturn (number), legs (array of {action,type,strike,qty,entryPrice}), explanation (string).' },
        { role: 'user', content: JSON.stringify(input) },
      ],
      temperature: 0.3,
      response_format: { type: 'json_object' },
    }),
  });
  if (!resp.ok) throw new Error(`OpenAI HTTP ${resp.status}`);
  const json = await resp.json();
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI empty response');
  return { ...JSON.parse(content), mode: 'openai' };
}

async function callOllama(url, model, input) {
  const fetch = require('node-fetch');
  const resp = await fetch(`${url}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Return ONLY JSON: {strategy, probability, maxRisk, expectedReturn, legs, explanation}' },
        { role: 'user', content: JSON.stringify(input) },
      ],
      stream: false,
      format: 'json',
    }),
  });
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
  const json = await resp.json();
  const content = json.message?.content;
  if (!content) throw new Error('Ollama empty response');
  return { ...JSON.parse(content), mode: 'ollama' };
}

// ── Public API ──────────────────────────────────────────

/**
 * Get an AI recommendation.
 * Tries LLM first (if configured); falls back to the free rule-based engine.
 *
 * @param {object} input { view, capital, risk, iv, spot, lotSize, dte }
 * @param {object} [opts] { apiKey, ollamaUrl, model }
 * @returns {Promise<object>} recommendation
 */
async function recommend(input, opts = {}) {
  const llmResult = await llmRecommend(input, opts).catch((e) => {
    console.warn('LLM recommendation failed, falling back to free engine:', e.message);
    return null;
  });
  if (llmResult) return llmResult;
  return freeRecommend(input);
}

module.exports = { recommend, freeRecommend };