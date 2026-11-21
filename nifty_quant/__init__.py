"""
Nifty Quantitative Options Strategy Framework
A comprehensive quantitative trading system for Nifty 50 options
"""
__version__ = "1.0.0"
__author__ = "Kilo Quantitative Research"

from .config.settings import SETTINGS, Settings, StrategyType, RegimeType, StrategyConfig, RiskConfig, BacktestConfig, CostConfig, DataConfig
from .config.models import (
    OptionContract, OptionQuote, OptionChainSnapshot,
    MultiLegPosition, PositionLeg, TradeRecord,
    MarketData, BacktestResult, Greeks,
    OptionType, PositionSide
)

from .data.provider import DataManager, create_data_manager, DataSource
from .analytics.greeks import GreeksEngine, create_greeks_engine, BlackScholesCalculator, IVSurfaceBuilder
from .analytics.regime import RegimeDetector, create_regime_detector, GEXEngine, DEXEngine, MarketStructureAnalyzer
from .strategies.engine import StrategyManager, create_strategy_manager, StrategyBuilder, StrikeSelector
from .strategies.factory import StrategyFactory, create_strategy_factory, LegSpec, StrategyTemplate, PREDEFINED_STRATEGIES
from .bots.manager import MultiBotManager, create_multi_bot_manager, BotConfig, BotState, BotStatus, StrategyBot
from .optimizers.genetic import GeneticOptimizer, StrategyOptimizer, create_strategy_optimizer, OptimizationResult, OPTIMIZATION_CONFIGS
from .dashboard.api import DashboardAPI, create_dashboard_api, DASHBOARD_HTML
from .paper.engine import PaperTradingEngine, PaperTradingBot, create_paper_trading_engine, Order, Fill, Account, OrderStatus, OrderType, SlippageModel, LatencySimulator
from .risk.dashboard import RiskDashboard, GreeksMonitor, create_risk_dashboard, create_greeks_monitor, RiskAlert, RiskMetricType, AlertLevel, GreeksSnapshot, PositionRiskProfile, PortfolioRiskReport
from .risk.sizing import PositionSizer, create_position_sizer, KellyCalculator, VIXParitySizer, SizingMethod, SizingResult
from .backtest.engine import BacktestEngine, create_backtest_engine, WalkForwardOptimizer
from .analytics.reporting import (
    PerformanceAnalyzer, ReportGenerator, PlotGenerator,
    StrategyComparisonTable, MultiStrategyBacktest,
    StrategyFilter, FilterOperator, FilterCondition,
    create_analyzer, create_report_generator, create_plot_generator,
    create_strategy_comparison, create_multi_strategy_backtest,
    run_quick_comparison, PREDEFINED_STRATEGIES
)

__all__ = [
    # Config
    'SETTINGS', 'Settings',
    # Models
    'OptionContract', 'OptionQuote', 'OptionChainSnapshot',
    'MultiLegPosition', 'PositionLeg', 'TradeRecord',
    'MarketData', 'BacktestResult', 'Greeks',
    'OptionType', 'PositionSide', 'StrategyType', 'RegimeType',
    # Data
    'DataManager', 'create_data_manager', 'DataSource',
    # Analytics
    'GreeksEngine', 'create_greeks_engine', 'BlackScholesCalculator', 'IVSurfaceBuilder',
    'RegimeDetector', 'create_regime_detector', 'GEXEngine', 'DEXEngine', 'MarketStructureAnalyzer',
    # Strategies
    'StrategyManager', 'create_strategy_manager', 'StrategyBuilder', 'StrikeSelector',
    'StrategyFactory', 'create_strategy_factory', 'LegSpec', 'StrategyTemplate', 'PREDEFINED_STRATEGIES',
    # Bots
    'MultiBotManager', 'create_multi_bot_manager', 'BotConfig', 'BotState', 'BotStatus', 'StrategyBot',
    # Optimizers
    'GeneticOptimizer', 'StrategyOptimizer', 'create_strategy_optimizer', 'OptimizationResult', 'OPTIMIZATION_CONFIGS',
    # Dashboard
    'DashboardAPI', 'create_dashboard_api', 'DASHBOARD_HTML',
    # Paper Trading
    'PaperTradingEngine', 'PaperTradingBot', 'create_paper_trading_engine', 'Order', 'Fill', 'Account', 'OrderStatus', 'OrderType', 'SlippageModel', 'LatencySimulator',
    # Risk Dashboard
    'RiskDashboard', 'GreeksMonitor', 'create_risk_dashboard', 'create_greeks_monitor', 'RiskAlert', 'RiskMetricType', 'AlertLevel', 'GreeksSnapshot', 'PositionRiskProfile', 'PortfolioRiskReport',
    # Risk Sizing
    'PositionSizer', 'create_position_sizer', 'KellyCalculator', 'VIXParitySizer', 'SizingMethod', 'SizingResult',
    # Backtest
    'BacktestEngine', 'create_backtest_engine', 'WalkForwardOptimizer',
    # Reporting
    'PerformanceAnalyzer', 'ReportGenerator', 'PlotGenerator',
    'StrategyComparisonTable', 'MultiStrategyBacktest', 'StrategyFilter', 'FilterOperator', 'FilterCondition',
    'create_analyzer', 'create_report_generator', 'create_plot_generator',
    'create_strategy_comparison', 'create_multi_strategy_backtest',
    'run_quick_comparison', 'PREDEFINED_STRATEGIES',
]