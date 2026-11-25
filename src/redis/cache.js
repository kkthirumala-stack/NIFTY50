'use strict';

const { getClientOrNull } = require('../redis/client');

const SPOT_TTL_SECONDS = 30;
const CHAIN_TTL_SECONDS = 60;
const GREEKS_TTL_SECONDS = 10;

// ---------------------------------------------------------------------------
// JSON helpers  (store strings; retrieve objects)
// ---------------------------------------------------------------------------

async function _getJson(key) {
  const c = await getClientOrNull();
  if (!c) return null;
  const raw = await c.get(key);
  if (raw === null) return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

async function _setJson(key, value, ttlSec) {
  const c = await getClientOrNull();
  if (!c) return;
  await c.set(key, JSON.stringify(value), { EX: ttlSec });
}

// ---------------------------------------------------------------------------
// Cache layer — per-key scope helpers
// ---------------------------------------------------------------------------

/**
 * Get cached spot price data.
 * Key: `"spot:${dateISO}"` → value: {spot, iv, iso}
 */
async function getSpotCache(key) {
  return _getJson(`spot:${key}`);
}

async function setSpotCache(key, data) {
  await _setJson(key, data, SPOT_TTL_SECONDS);
}

/**
 * Get cached option-chain expiry data.
 * Key: `"chain:${expiryISO}"` → value: [{strike, ce_ltp, pe_ltp, iv, oi, ...}]
 */
async function getChainCache(key) {
  return _getJson(`chain:${key}`);
}

async function setChainCache(key, data) {
  await _setJson(key, data, CHAIN_TTL_SECONDS);
}

/**
 * Get cached Greeks for a leg config.
 * Key: `"greeks:${type}:${strike}:${spot}:${years}:${vol}:${rate}"`
 */
async function getGreeksCache(key) {
  return _getJson(`greeks:${key}`);
}

async function setGreeksCache(key, data) {
  await _setJson(key, data, GREEKS_TTL_SECONDS);
}

/**
 * Invalidate caches matching a pattern (use for data flush).
 * NOTE: `KEYS` blocks Redis in production; for scale use SCAN.
 */
async function invalidatePattern(pattern) {
  const c = await getClientOrNull();
  if (!c) return;
  // For simplicity in this dev setup, use KEYS; production should use SCAN.
  const keys = await c.keys(pattern);
  if (keys.length) await c.del(...keys);
}

/**
 * Generic JSON cache helpers keyed by an exact string.
 * TTL is per call; returns null on cache miss.
 */
async function getJson(key) {
  const c = await getClientOrNull();
  if (!c) return null;
  const raw = await c.get(key);
  if (raw === null) return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

async function setJson(key, value, ttlSec) {
  const c = await getClientOrNull();
  if (!c) return;
  await c.set(key, JSON.stringify(value), { EX: ttlSec });
}

module.exports = {
  getSpotCache,
  setSpotCache,
  getChainCache,
  setChainCache,
  getGreeksCache,
  setGreeksCache,
  invalidatePattern,
  getJson,
  setJson,
  SPOT_TTL_SECONDS,
  CHAIN_TTL_SECONDS,
  GREEKS_TTL_SECONDS,
};