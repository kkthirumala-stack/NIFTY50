"""
Nifty Quantitative Options Strategy Framework - Configuration
Centralized settings for all components
"""
from dataclasses import dataclass, field
from typing import Dict, List, Optional
from enum import Enum
import os


class DataSource(Enum):
    MONEYTICKS = "moneyticks"
    STOLO = "stolo"
    TEJHQ = "tejhq"
    OPTIONSDATA = "optionsdata"
    BREEZE = "breeze"
    MOCK = "mock"


class StrategyType(Enum):
    SHORT_STRADDLE = "short_straddle"
    SHORT_STRANGLE = "short_strangle"
    IRON_CONDOR = "iron_condor"
    IRON_BUTTERFLY = "iron_butterfly"
    RATIO_SPREAD = "ratio_spread"
    BUTTERFLY = "butterfly"
    CALENDAR_SPREAD = "calendar_spread"
    JADE_LIZARD = "jade_lizard"
    DIAGONAL = "diagonal"
    CUSTOM = "custom"


class RegimeType(Enum):
    POSITIVE_GAMMA = "positive_gamma"
    NEGATIVE_GAMMA = "negative_gamma"
    NEUTRAL = "neutral"
    HIGH_VIX = "high_vix"
    LOW_VIX = "low_vix"
    EVENT_DRIVEN = "event_driven"


class ExitReason(Enum):
    PROFIT_TARGET = "profit_target"
    STOP_LOSS = "stop_loss"
    TIME_STOP = "time_stop"
    REGIME_CHANGE = "regime_change"
    ROLL = "roll"
    ASSIGNMENT_RISK = "assignment_risk"


@dataclass
class MarketConfig:
    symbol: str = "NIFTY"
    lot_size: int = 65
    tick_size: float = 0.05
    exchange: str = "NFO"
    timezone: str = "Asia/Kolkata"
    market_open: str = "09:15"
    market_close: str = "15:30"
    expiry_day: str = "thursday"


@dataclass
class CostConfig:
    brokerage_per_order: float = 20.0
    stt_rate: float = 0.0005
    exchange_charges_rate: float = 0.00053
    gst_rate: float = 0.18
    sebi_charges_rate: float = 0.000001
    stamp_duty_rate: float = 0.00003
    slippage_bps: float = 1.0
    min_slippage: float = 0.05


@dataclass
class DataConfig:
    source: DataSource = DataSource.MOCK
    api_key: str = ""
    api_secret: str = ""
    cache_dir: str = "./cache"
    start_date: str = "2023-01-01"
    end_date: str = "2025-12-31"
    interval: str = "1m"
    lookback_days: int = 730
    symbols: List[str] = field(default_factory=lambda: ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY"])


@dataclass
class StrategyConfig:
    strategy_type: StrategyType = StrategyType.IRON_CONDOR
    entry_dte: int = 45
    exit_dte: int = 5
    short_delta: float = 0.30
    long_delta: float = 0.16
    profit_target_pct: float = 0.50
    stop_loss_pct: float = 1.00
    max_trades_per_month: int = 1
    max_concurrent_positions: int = 1
    vix_filter_enabled: bool = True
    vix_max_threshold: float = 35.0
    iv_percentile_filter: bool = True
    iv_percentile_min: float = 30.0
    iv_percentile_max: float = 80.0
    gex_regime_filter: bool = True
    roll_untested_side: bool = True
    roll_delta_trigger: float = 0.35
    max_rolls_per_trade: int = 1


@dataclass
class RiskConfig:
    max_risk_per_trade_pct: float = 0.02
    max_portfolio_risk_pct: float = 0.10
    max_drawdown_pct: float = 0.15
    kelly_fraction: float = 0.25
    vix_parity_enabled: bool = True
    baseline_vix: float = 14.0
    min_lots: int = 1
    max_lots: int = 10
    lot_size: int = 65
    capital: float = 10_00_000
    margin_per_lot: float = 1_50_000
    margin_buffer_pct: float = 0.30
    correlation_limit: float = 0.70


@dataclass
class BacktestConfig:
    initial_capital: float = 10_00_000
    compound_returns: bool = False
    include_costs: bool = True
    include_slippage: bool = True
    min_volume_filter: int = 100
    min_oi_filter: int = 500
    benchmark_symbol: str = "NIFTY"
    walk_forward_window: int = 252
    optimization_metric: str = "sharpe"
    n_jobs: int = 4


@dataclass
class AnalyticsConfig:
    risk_free_rate: float = 0.065
    benchmark_returns: bool = True
    generate_plots: bool = True
    plot_dir: str = "./plots"
    report_dir: str = "./reports"
    save_trade_log: bool = True
    trade_log_path: str = "./logs/trades.csv"


@dataclass
class Settings:
    market: MarketConfig = field(default_factory=MarketConfig)
    costs: CostConfig = field(default_factory=CostConfig)
    data: DataConfig = field(default_factory=DataConfig)
    strategy: StrategyConfig = field(default_factory=StrategyConfig)
    risk: RiskConfig = field(default_factory=RiskConfig)
    backtest: BacktestConfig = field(default_factory=BacktestConfig)
    analytics: AnalyticsConfig = field(default_factory=AnalyticsConfig)

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            data=DataConfig(
                source=DataSource(os.getenv("DATA_SOURCE", "mock")),
                api_key=os.getenv("API_KEY", ""),
                api_secret=os.getenv("API_SECRET", ""),
                start_date=os.getenv("START_DATE", "2023-01-01"),
                end_date=os.getenv("END_DATE", "2025-12-31"),
            ),
            strategy=StrategyConfig(
                strategy_type=StrategyType(os.getenv("STRATEGY_TYPE", "iron_condor")),
                entry_dte=int(os.getenv("ENTRY_DTE", "45")),
                exit_dte=int(os.getenv("EXIT_DTE", "5")),
                short_delta=float(os.getenv("SHORT_DELTA", "0.30")),
                long_delta=float(os.getenv("LONG_DELTA", "0.16")),
            ),
            risk=RiskConfig(
                max_risk_per_trade_pct=float(os.getenv("MAX_RISK_PCT", "0.02")),
                kelly_fraction=float(os.getenv("KELLY_FRACTION", "0.25")),
            ),
            backtest=BacktestConfig(
                initial_capital=float(os.getenv("INITIAL_CAPITAL", "1000000")),
                include_costs=os.getenv("INCLUDE_COSTS", "true").lower() == "true",
            ),
        )


SETTINGS = Settings()