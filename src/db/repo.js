'use strict'

const { getDbOrNull } = require('../db/client')
const { seedOptionChainHistory } = require('./seed')

// ── Strategies ───────────────────────────────────────────

async function saveStrategy({ id, userId, name, templateName, lotSize, spot, iv, slippage, legs }) {
  const db = await getDbOrNull()
  if (!db) return null
  if (id) {
    const { rows } = await db.query(
      `UPDATE strategies SET name=$2, template_name=$3, lot_size=$4, spot=$5, iv=$6, slippage=$7, legs=$8, updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [id, name, templateName, lotSize, spot, iv, slippage, JSON.stringify(legs)]
    )
    return rows[0]
  }
  const { rows } = await db.query(
    `INSERT INTO strategies (user_id, name, template_name, lot_size, spot, iv, slippage, legs)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [
      userId || 'default',
      name,
      templateName || null,
      lotSize || 65,
      spot || 24000,
      iv || 14.5,
      slippage || 0.5,
      JSON.stringify(legs),
    ]
  )
  return rows[0]
}

async function listStrategies(userId = 'default') {
  const db = await getDbOrNull()
  if (!db) return []
  const { rows } = await db.query(
    'SELECT * FROM strategies WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 50',
    [userId]
  )
  return rows
}

async function deleteStrategy(id) {
  const db = await getDbOrNull()
  if (!db) return false
  const { rowCount } = await db.query('DELETE FROM strategies WHERE id=$1', [id])
  return rowCount > 0
}

// ── Strategy snapshots ───────────────────────────────────

async function saveSnapshot({
  strategyId,
  expiryDate,
  spot,
  iv,
  years,
  maxProfit,
  maxLoss,
  breakevens,
  pop,
  greeks,
  margin,
}) {
  const db = await getDbOrNull()
  if (!db) return null
  const { rows } = await db.query(
    `INSERT INTO strategy_snapshots
      (strategy_id, expiry_date, spot, iv, years, max_profit, max_loss, breakevens, pop, greeks, margin)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [
      strategyId || null,
      expiryDate,
      spot,
      iv,
      years,
      maxProfit || null,
      maxLoss || null,
      JSON.stringify(breakevens || []),
      pop || null,
      JSON.stringify(greeks || {}),
      margin || null,
    ]
  )
  return rows[0]
}

async function listSnapshots(strategyId, limit = 10) {
  const db = await getDbOrNull()
  if (!db) return []
  const { rows } = await db.query(
    'SELECT * FROM strategy_snapshots WHERE strategy_id=$1 ORDER BY expiry_date DESC LIMIT $2',
    [strategyId, limit]
  )
  return rows
}

// ── Backtests ────────────────────────────────────────────

async function saveBacktest({
  userId,
  strategyId,
  name,
  startDate,
  endDate,
  expiryDate,
  spot,
  iv,
  slippage,
  lotSize,
  stopLossPct,
  profitTargetPct,
  totalTrades,
  winRate,
  totalPnl,
  maxDrawdown,
  sharpe,
  result,
}) {
  const db = await getDbOrNull()
  if (!db) return null
  const { rows } = await db.query(
    `INSERT INTO backtests
      (user_id, strategy_id, name, start_date, end_date, expiry_date, spot, iv, slippage, lot_size,
       stop_loss_pct, profit_target_pct, total_trades, win_rate, total_pnl, max_drawdown, sharpe, result)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
    [
      userId || 'default',
      strategyId || null,
      name || 'Backtest',
      startDate,
      endDate,
      expiryDate || null,
      spot || null,
      iv || null,
      slippage || null,
      lotSize || 65,
      stopLossPct || 0,
      profitTargetPct || 0,
      totalTrades || 0,
      winRate || null,
      totalPnl || 0,
      maxDrawdown || 0,
      sharpe || null,
      JSON.stringify(result || {}),
    ]
  )
  return rows[0]
}

async function listBacktests(userId = 'default', limit = 10) {
  const db = await getDbOrNull()
  if (!db) return []
  const { rows } = await db.query(
    'SELECT * FROM backtests WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2',
    [userId, limit]
  )
  return rows
}

// ── Option chain history ─────────────────────────────────

async function insertOptionChainHistory({
  symbol,
  tradeDate,
  expiry,
  spot,
  strike,
  ceLtp,
  peLtp,
  ceIv,
  peIv,
  ceOi,
  peOi,
}) {
  const db = await getDbOrNull()
  if (!db) return null
  const { rows } = await db.query(
    `INSERT INTO option_chain_history
      (symbol, trade_date, expiry, spot, strike, ce_ltp, pe_ltp, ce_iv, pe_iv, ce_oi, pe_oi)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (symbol, trade_date, expiry, strike) DO UPDATE
       SET ce_ltp=EXCLUDED.ce_ltp, pe_ltp=EXCLUDED.pe_ltp,
           ce_iv=EXCLUDED.ce_iv, pe_iv=EXCLUDED.pe_iv,
           ce_oi=EXCLUDED.ce_oi, pe_oi=EXCLUDED.pe_oi
     RETURNING *`,
    [symbol || 'NIFTY', tradeDate, expiry, spot, strike, ceLtp, peLtp, ceIv, peIv, ceOi, peOi]
  )
  return rows[0]
}

async function getOptionChain(expiry) {
  const db = await getDbOrNull()
  if (!db) return []
  const { rows } = await db.query(
    'SELECT strike, ce_ltp, pe_ltp, ce_iv, pe_iv, ce_oi, pe_oi, spot FROM option_chain_history WHERE expiry=$1 ORDER BY strike',
    [expiry]
  )
  return rows
}

async function getLatestSpot() {
  const db = await getDbOrNull()
  if (!db) return null
  const { rows } = await db.query(
    'SELECT spot, trade_date, expiry FROM option_chain_history ORDER BY trade_date DESC, expiry DESC LIMIT 1'
  )
  return rows[0] || null
}

module.exports = {
  saveStrategy,
  listStrategies,
  deleteStrategy,
  saveSnapshot,
  listSnapshots,
  saveBacktest,
  listBacktests,
  insertOptionChainHistory,
  getOptionChain,
  getLatestSpot,
  seedOptionChainHistory,
}
