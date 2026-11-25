-- Schema for NIFTY Strategy Simulator persistence layer
-- Apply with: psql $DATABASE_URL -f src/db/schema.sql

-- ── Strategies ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS strategies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  template_name TEXT,
  lot_size INTEGER NOT NULL DEFAULT 65,
  spot NUMERIC NOT NULL DEFAULT 24000,
  iv NUMERIC NOT NULL DEFAULT 14.5,
  slippage NUMERIC NOT NULL DEFAULT 0.5,
  legs JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_strategies_user_id ON strategies(user_id);
CREATE INDEX IF NOT EXISTS idx_strategies_created_at ON strategies(created_at DESC);

-- ── Strategy snapshots (per-expiry Greeks/Payoff moments) ──
CREATE TABLE IF NOT EXISTS strategy_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  strategy_id UUID REFERENCES strategies(id) ON DELETE CASCADE,
  expiry_date DATE NOT NULL,
  spot NUMERIC NOT NULL,
  iv NUMERIC NOT NULL,
  years NUMERIC NOT NULL,
  max_profit NUMERIC,
  max_loss NUMERIC,
  breakevens JSONB DEFAULT '[]',
  pop NUMERIC,
  greeks JSONB DEFAULT '{}',
  margin NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_strategy_snapshots_strategy ON strategy_snapshots(strategy_id);
CREATE INDEX IF NOT EXISTS idx_strategy_snapshots_expiry ON strategy_snapshots(expiry_date);

-- ── Backtests ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS backtests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL DEFAULT 'default',
  strategy_id UUID REFERENCES strategies(id) ON DELETE SET NULL,
  name TEXT,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  expiry_date DATE,
  spot NUMERIC,
  iv NUMERIC,
  slippage NUMERIC,
  lot_size INTEGER,
  stop_loss_pct NUMERIC,
  profit_target_pct NUMERIC,
  total_trades INTEGER DEFAULT 0,
  win_rate NUMERIC,
  total_pnl NUMERIC DEFAULT 0,
  max_drawdown NUMERIC DEFAULT 0,
  sharpe NUMERIC,
  result JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backtests_user_id ON backtests(user_id);
CREATE INDEX IF NOT EXISTS idx_backtests_created_at ON backtests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backdates_strategy ON backtests(strategy_id);

-- ── Historical option chain ────────────────────────────────
-- Your chain-data.csv becomes the seed for this table.
-- Source columns: tradedate, expiry, spot, ce_ltp, pe_ltp, ce_iv, pe_iv, ce_oi, pe_oi
CREATE TABLE IF NOT EXISTS option_chain_history (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL DEFAULT 'NIFTY',
  trade_date DATE NOT NULL,
  expiry DATE NOT NULL,
  spot NUMERIC NOT NULL,
  strike NUMERIC NOT NULL,
  ce_ltp NUMERIC,
  pe_ltp NUMERIC,
  ce_iv NUMERIC,
  pe_iv NUMERIC,
  ce_oi BIGINT,
  pe_oi BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_option_chain_history_unique
  ON option_chain_history(symbol, trade_date, expiry, strike);
CREATE INDEX IF NOT EXISTS idx_option_chain_history_trade ON option_chain_history(trade_date);
CREATE INDEX IF NOT EXISTS idx_option_chain_history_expiry ON option_chain_history(expiry);
