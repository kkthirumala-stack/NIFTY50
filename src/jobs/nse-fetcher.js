'use strict';

const fetch = require('node-fetch');
const { getRedisClient, isRedisConfigured } = require('../redis/client');
const { getDbOrNull, isDbConfigured } = require('../db/client');
const { insertOptionChainHistory } = require('../db/repo');

// ── NSE proxy discovery ────────────────────────────────
// If this process runs alongside the NSE proxy, it can share the
// Cookie jar. Otherwise we re-init our own session.
//
// In practice, the NSE proxy (nse-proxy.js) already handles session
// management; this fetcher calls its internal fetch helpers via
// a direct fetch using the same headers & cookie pattern.

const NSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
  'Referer': 'https://www.nseindia.com/option-chain',
  'Cache-Control': 'no-cache',
};

let cookies = '';

async function initSession() {
  try {
    const resp = await fetch('https://www.nseindia.com/option-chain', { headers: NSE_HEADERS, timeout: 10000 });
    // node-fetch v2: headers.get('set-cookie') returns a joined string (calling
    // .map on it throws); .raw()['set-cookie'] is the array form.
    const rawCookies = typeof resp.headers.raw === 'function'
      ? resp.headers.raw()['set-cookie']
      : (typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : null);
    const setCookie = rawCookies || resp.headers.get('set-cookie');
    if (setCookie) {
      cookies = (Array.isArray(setCookie) ? setCookie : [setCookie]).map(c => c.split(';')[0]).join('; ');
      console.log('NSE session initialized');
    }
  } catch (e) {
    console.error('NSE session init failed:', e.message);
  }
}

async function fetchOptionChain(symbol = 'NIFTY') {
  if (!cookies) await initSession();

  const url = `https://www.nseindia.com/api/option-chain-indices?symbol=${symbol}`;
  const headers = { ...NSE_HEADERS, 'Cookie': cookies };

  try {
    const resp = await fetch(url, { headers });
    if (!resp.ok) {
      console.error(`NSE chain fetch HTTP ${resp.status}, re-initing session`);
      cookies = '';
      await initSession();
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.json();
  } catch (e) {
    console.error('NSE chain fetch error:', e.message);
    cookies = '';
    await initSession();
    throw e;
  }
}

// ── Transformer ────────────────────────────────────────
// Map NSE option-chain payload → rows for option_chain_history.
// NSE structure: { underlyingValue, records: { expiryDates, data: [{ strike, ce: { bidQty, askQty, bidPrice, askPrice, openInterest, }, pe: {...} }] }}
function transformChain(nsePayload, symbol) {
  if (!nsePayload?.records?.data?.length) return [];

  const rows = [];
  const atmStrike = Math.round(nsePayload.underlyingValue / 50) * 50;

  for (const leg of nsePayload.records.data) {
    const strike = leg.strike || atmStrike;
    const expiry = leg.expiryDate || '';
    if (!expiry) continue;

    // CE leg
    const ce = leg.ce || {};
    const pe = leg.pe || {};

    rows.push({
      symbol,
      tradeDate: nsePayload.records?.info?.lastTradeDate || '',
      expiry,
      strike,
      spot: nsePayload.underlyingValue,
      ceLtp: ce.lastPrice,
      peLtp: pe.lastPrice,
      ceIV: ce.impVolatility,
      peIV: pe.impVolatility,
      ceOi: ce.openInterest,
      peOi: pe.openInterest,
    });
  }
  return rows;
}

// ── Persist ────────────────────────────────────────────
async function persistChain(rows, symbol = 'NIFTY') {
  const db = await getDbOrNull();
  if (!db) {
    console.warn('PostgreSQL not configured, skipping DB persist');
    return;
  }
  for (const r of rows) {
    try {
      await insertOptionChainHistory({
        symbol: r.symbol || symbol,
        tradeDate: r.tradeDate,
        expiry: r.expiry,
        spot: r.spot,
        strike: r.strike,
        ceLtp: r.ceLtp,
        peLtp: r.peLtp,
        ceIV: r.ceIV,
        peIV: r.peIV,
        ceOi: r.ceOi,
        peOi: r.peOi,
      });
    } catch (e) {
      console.warn('DB insert failed for', r.tradeDate, r.strike, e.message);
    }
  }
}

// ── Redis cache helpers ────────────────────────────────
async function cacheChain(rows, symbol = 'NIFTY') {
  if (!isRedisConfigured()) return;
  const c = await getRedisClient();
  if (!c) return;
  const key = `chain:${symbol}:${new Date().toISOString().slice(0, 10)}`;
  await c.set(key, JSON.stringify(rows), { EX: 60 });
  console.log(`✓ Redis cached chain data: ${rows.length} rows (TTL 60s)`);
}

// ── Main fetch + persist routine ───────────────────────
async function runFetcher() {
  console.log('▶ NSE chain fetcher started');
  try {
    const nsePayload = await fetchOptionChain('NIFTY');
    const rows = transformChain(nsePayload, 'NIFTY');
    if (rows.length) {
      await persistChain(rows, 'NIFTY');
      await cacheChain(rows, 'NIFTY');
      console.log(`✓ Fetched ${rows.length} chain rows, spot=${nsePayload.underlyingValue}`);
    } else {
      console.warn('No chain rows parsed from NSE response');
    }
  } catch (e) {
    console.error('NSE fetcher failed:', e.message);
  }
}

// ── Module export ──────────────────────────────────────
module.exports = { runFetcher, transformChain, fetchOptionChain, persistChain, cacheChain };