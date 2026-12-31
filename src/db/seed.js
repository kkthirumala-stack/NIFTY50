'use strict'

const fs = require('fs')
const path = require('path')
const BacktestCore = require('../../backtest-core.js')
const { getDbOrNull } = require('./client')

async function seedOptionChainHistory() {
  // repo.js requires this file, so load it on use rather than in a cycle.
  const { insertOptionChainHistory } = require('./repo')
  const csvPath = path.resolve(process.cwd(), 'chain-data.csv')
  if (!fs.existsSync(csvPath)) {
    console.warn('chain-data.csv not found, skipping seed')
    return { inserted: 0 }
  }
  const content = fs.readFileSync(csvPath, 'utf8')
  const { observations } = BacktestCore.parseCsv(content)
  if (!observations?.length) {
    console.warn('No observations in CSV, skipping seed')
    return { inserted: 0 }
  }

  const db = await getDbOrNull()
  if (!db) {
    console.log('PostgreSQL not configured, skipping seed')
    return { inserted: 0 }
  }

  console.log(`Seeding ${observations.length} observations into option_chain_history...`)
  let inserted = 0
  for (const obs of observations) {
    if (!obs.iso || !obs.spot) continue
    try {
      // The CSV has trade_date=expiry=iso, spot, ce_iv, pe_iv
      // We don't have strike-level data, so we create a single "ATM" row per observation
      const atm = Math.round(obs.spot / 50) * 50
      await insertOptionChainHistory({
        symbol: 'NIFTY',
        tradeDate: obs.iso,
        expiry: obs.iso,
        spot: obs.spot,
        strike: atm,
        ceLtp: null,
        peLtp: null,
        ceIv: obs.hasIv ? obs.iv * 100 : null,
        peIv: obs.hasIv ? obs.iv * 100 : null,
        ceOi: null,
        peOi: null,
      })
      inserted++
    } catch (e) {
      console.warn('Insert failed for', obs.iso, e.message)
    }
  }
  console.log(`✓ Seeded ${inserted} rows into option_chain_history`)
  return { inserted }
}

if (require.main === module) {
  seedOptionChainHistory().catch((e) => {
    console.error('Seed failed:', e.message)
    process.exit(1)
  })
}

module.exports = { seedOptionChainHistory }
