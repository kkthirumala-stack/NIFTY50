'use strict'

const fs = require('fs')
const path = require('path')
const BacktestCore = require('../../backtest-core.js')

/**
 * Free data layer.
 * - Historical: local chain-data.csv (free, bundled)
 * - Live spot: Yahoo Finance quote endpoint (no auth needed, free)
 */
async function getFreeSpot() {
  // 1. Try Yahoo Finance for live free spot (NIFTY)
  try {
    const fetch = require('node-fetch')
    const resp = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/NIFTY', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    })
    if (resp.ok) {
      const json = await resp.json()
      const meta = json?.chart?.meta
      const price = meta?.regularMarketPrice
      if (price) {
        return { spot: price, source: 'yahoo-finance' }
      }
    }
  } catch (e) {
    console.warn('Yahoo Finance fetch failed:', e.message)
  }
  // 2. Fall back to CSV observation (free historical)
  const csvPath = path.resolve(process.cwd(), 'chain-data.csv')
  if (fs.existsSync(csvPath)) {
    const content = fs.readFileSync(csvPath, 'utf8')
    const { observations } = BacktestCore.parseCsv(content)
    const first = observations?.[0]
    if (first) return { spot: first.spot, source: 'csv', date: first.iso }
  }
  return null
}

async function getFreeChainData() {
  const csvPath = path.resolve(process.cwd(), 'chain-data.csv')
  if (!fs.existsSync(csvPath)) return null
  const content = fs.readFileSync(csvPath, 'utf8')
  const parsed = BacktestCore.parseCsv(content)
  return parsed
}

module.exports = { getFreeSpot, getFreeChainData }
