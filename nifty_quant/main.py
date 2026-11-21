"""
Main entry point for Nifty Quantitative Options Strategy Framework
"""
import argparse
import logging
import sys
from datetime import date, datetime
from pathlib import Path

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# Import all components
from nifty_quant.config.settings import SETTINGS, Settings, StrategyConfig, RiskConfig, BacktestConfig, CostConfig, DataConfig, StrategyType
from nifty_quant.data.provider import create_data_manager, DataManager
from nifty_quant.analytics.greeks import create_greeks_engine, GreeksEngine
from nifty_quant.analytics.regime import create_regime_detector, RegimeDetector
from nifty_quant.strategies.engine import create_strategy_manager, StrategyManager
from nifty_quant.risk.sizing import create_position_sizer, PositionSizer
from nifty_quant.backtest.engine import create_backtest_engine, BacktestEngine, WalkForwardOptimizer
from nifty_quant.analytics.reporting import create_report_generator, create_plot_generator, ReportGenerator
from nifty_quant.bots.manager import BotConfig


def run_backtest(
    symbol: str = "NIFTY",
    start_date: str = "2023-01-01",
    end_date: str = "2025-12-31",
    strategy_type: str = "iron_condor",
    entry_dte: int = 45,
    exit_dte: int = 5,
    capital: float = 10_00_000,
    data_source: str = "mock",
    output_dir: str = "./results"
):
    """Run a complete backtest"""

    logger.info("=" * 60)
    logger.info("NIFTY QUANTITATIVE OPTIONS STRATEGY BACKTEST")
    logger.info("=" * 60)

    # Parse dates
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()

    # Configure settings
    SETTINGS.data.source = data_source
    SETTINGS.data.start_date = start_date
    SETTINGS.data.end_date = end_date
    SETTINGS.strategy.strategy_type = StrategyType(strategy_type)
    SETTINGS.strategy.entry_dte = entry_dte
    SETTINGS.strategy.exit_dte = exit_dte
    SETTINGS.backtest.initial_capital = capital
    SETTINGS.analytics.report_dir = f"{output_dir}/reports"
    SETTINGS.analytics.plot_dir = f"{output_dir}/plots"

    # Create components
    logger.info("Initializing components...")
    data_manager = create_data_manager(SETTINGS.data)
    greeks_engine = create_greeks_engine()
    regime_detector = create_regime_detector()
    strategy_manager = create_strategy_manager(greeks_engine, regime_detector, SETTINGS.strategy)
    position_sizer = create_position_sizer(SETTINGS.risk)

    # Create backtest engine
    engine = create_backtest_engine(
        data_manager=data_manager,
        config=SETTINGS.backtest,
        strategy_config=SETTINGS.strategy,
        risk_config=SETTINGS.risk
    )
    engine.greeks_engine = greeks_engine
    engine.regime_detector = regime_detector
    engine.strategy_manager = strategy_manager
    engine.position_sizer = position_sizer

    # Run backtest
    logger.info(f"Starting backtest for {symbol} from {start} to {end}")
    logger.info(f"Strategy: {strategy_type}, Entry DTE: {entry_dte}, Exit DTE: {exit_dte}")
    logger.info(f"Initial Capital: Rs.{capital:,.0f}")

    result = engine.run_backtest(symbol, start, end)

    # Generate reports
    logger.info("Generating reports...")
    report_gen = create_report_generator(result, SETTINGS.analytics)
    report_paths = report_gen.save_reports(f"{symbol}_{strategy_type}_{start}_{end}")

    # Generate plots
    logger.info("Generating plots...")
    plot_gen = create_plot_generator(result, SETTINGS.analytics)
    plot_paths = plot_gen.generate_all_plots()

    # Print summary
    print("\n" + "=" * 60)
    print("BACKTEST COMPLETE - SUMMARY")
    print("=" * 60)
    print(f"Period:           {start} to {end}")
    print(f"Strategy:         {strategy_type}")
    print(f"Initial Capital:  Rs.{capital:,.0f}")
    print(f"Final Capital:    Rs.{result.final_capital:,.0f}")
    print(f"Total Return:     {result.total_return_pct:.2f}%")
    print(f"CAGR:             {result.cagr:.2f}%")
    print(f"Sharpe Ratio:     {result.sharpe_ratio:.3f}")
    print(f"Sortino Ratio:    {result.sortino_ratio:.3f}")
    print(f"Calmar Ratio:     {result.calmar_ratio:.3f}")
    print(f"Max Drawdown:     {result.max_drawdown_pct:.2f}%")
    print(f"Total Trades:     {result.total_trades}")
    print(f"Win Rate:         {result.win_rate:.2f}%")
    print(f"Profit Factor:    {result.profit_factor:.3f}")
    print(f"Expectancy:       Rs.{result.expectancy:,.0f}")
    print("=" * 60)
    print(f"Reports saved to: {output_dir}/reports/")
    print(f"Plots saved to:   {output_dir}/plots/")

    return result


def run_optimization(
    symbol: str = "NIFTY",
    start_date: str = "2023-01-01",
    end_date: str = "2025-12-31",
    param_grid: dict = None
):
    """Run walk-forward optimization"""

    if param_grid is None:
        param_grid = {
            'short_delta': [0.20, 0.25, 0.30, 0.35],
            'long_delta': [0.10, 0.16, 0.20],
            'profit_target_pct': [0.40, 0.50, 0.60],
            'stop_loss_pct': [0.75, 1.00, 1.50],
            'vix_max_threshold': [25, 30, 35],
        }

    logger.info("Running walk-forward optimization...")

    # Setup base engine
    SETTINGS.data.start_date = start_date
    SETTINGS.data.end_date = end_date

    data_manager = create_data_manager(SETTINGS.data)
    greeks_engine = create_greeks_engine()
    regime_detector = create_regime_detector()
    strategy_manager = create_strategy_manager(greeks_engine, regime_detector, SETTINGS.strategy)
    position_sizer = create_position_sizer(SETTINGS.risk)

    engine = create_backtest_engine(
        data_manager=data_manager,
        config=SETTINGS.backtest,
        strategy_config=SETTINGS.strategy,
        risk_config=SETTINGS.risk
    )
    engine.greeks_engine = greeks_engine
    engine.regime_detector = regime_detector
    engine.strategy_manager = strategy_manager
    engine.position_sizer = position_sizer

    # Run optimization
    optimizer = WalkForwardOptimizer(engine, param_grid)
    results = optimizer.optimize(
        symbol=symbol,
        start_date=datetime.strptime(start_date, "%Y-%m-%d").date(),
        end_date=datetime.strptime(end_date, "%Y-%m-%d").date(),
        train_window=252,
        test_window=63,
        metric='sharpe'
    )

    # Print results
    print("\n" + "=" * 60)
    print("WALK-FORWARD OPTIMIZATION RESULTS")
    print("=" * 60)
    for r in results:
        print(f"\nTrain: {r['train_period'][0]} to {r['train_period'][1]}")
        print(f"Test:  {r['test_period'][0]} to {r['test_period'][1]}")
        print(f"Best Params: {r['best_params']}")
        print(f"Train Sharpe: {r['train_score']:.3f}")
        print(f"Test Sharpe:  {r['test_score']:.3f}")

    return results


def run_multi_strategy_comparison(
    symbol: str = "NIFTY",
    start_date: str = "2023-01-01",
    end_date: str = "2025-12-31",
    capital: float = 10_00_000
):
    """Compare multiple strategies"""

    strategies = [
        ("iron_condor", "Iron Condor"),
        ("iron_butterfly", "Iron Butterfly"),
        ("short_straddle", "Short Straddle"),
        ("short_strangle", "Short Strangle (16-delta)"),
        ("jade_lizard", "Jade Lizard"),
    ]

    results = {}

    for strategy_key, strategy_name in strategies:
        logger.info(f"\nTesting {strategy_name}...")
        try:
            result = run_backtest(
                symbol=symbol,
                start_date=start_date,
                end_date=end_date,
                strategy_type=strategy_key,
                capital=capital,
                data_source="mock"
            )
            results[strategy_key] = result
        except Exception as e:
            logger.error(f"Error testing {strategy_name}: {e}")
            results[strategy_key] = None

    # Comparison table
    print("\n" + "=" * 100)
    print("STRATEGY COMPARISON")
    print("=" * 100)
    print(f"{'Strategy':<25} {'Return%':>8} {'CAGR%':>8} {'Sharpe':>8} {'Sortino':>8} {'Calmar':>8} {'MaxDD%':>8} {'Trades':>8} {'Win%':>8}")
    print("-" * 100)

    for strategy_key, strategy_name in strategies:
        r = results.get(strategy_key)
        if r:
            print(f"{strategy_name:<25} {r.total_return_pct:>8.1f} {r.cagr:>8.1f} {r.sharpe_ratio:>8.3f} {r.sortino_ratio:>8.3f} {r.calmar_ratio:>8.3f} {r.max_drawdown_pct:>8.1f} {r.total_trades:>8} {r.win_rate:>8.1f}")
        else:
            print(f"{strategy_name:<25} {'ERROR':>8}")

    print("=" * 100)

    return results


def main():
    parser = argparse.ArgumentParser(description="Nifty Quantitative Options Strategy Framework")
    parser.add_argument('command', choices=['backtest', 'optimize', 'compare', 'analyze', 'dashboard', 'bot', 'paper'],
                        help='Command to run')
    parser.add_argument('--symbol', default='NIFTY', help='Symbol to trade')
    parser.add_argument('--start', default='2023-01-01', help='Start date (YYYY-MM-DD)')
    parser.add_argument('--end', default='2025-12-31', help='End date (YYYY-MM-DD)')
    parser.add_argument('--strategy', default='iron_condor',
                        choices=['iron_condor', 'iron_butterfly', 'short_straddle', 'short_strangle', 'ratio_spread', 'butterfly', 'jade_lizard', 'calendar_spread'],
                        help='Strategy type')
    parser.add_argument('--entry-dte', type=int, default=45, help='Days to expiry at entry')
    parser.add_argument('--exit-dte', type=int, default=5, help='Days to expiry at exit')
    parser.add_argument('--capital', type=float, default=10_00_000, help='Initial capital')
    parser.add_argument('--data-source', default='mock', choices=['mock', 'moneyticks', 'stolo', 'tejhq'],
                        help='Data source')
    parser.add_argument('--output', default='./results', help='Output directory')
    parser.add_argument('--port', type=int, default=8000, help='Dashboard port')
    parser.add_argument('--name', default=None, help='Bot name (for bot command)')
    parser.add_argument('--template', default='iron_condor', help='Strategy template (for bot command)')

    args = parser.parse_args()

    if args.command == 'backtest':
        run_backtest(
            symbol=args.symbol,
            start_date=args.start,
            end_date=args.end,
            strategy_type=args.strategy,
            entry_dte=args.entry_dte,
            exit_dte=args.exit_dte,
            capital=args.capital,
            data_source=args.data_source,
            output_dir=args.output
        )
    elif args.command == 'optimize':
        run_optimization(
            symbol=args.symbol,
            start_date=args.start,
            end_date=args.end
        )
    elif args.command == 'compare':
        run_multi_strategy_comparison(
            symbol=args.symbol,
            start_date=args.start,
            end_date=args.end,
            capital=args.capital
        )
    elif args.command == 'analyze':
        logger.info("Analysis mode - load existing results")
        # Would load and analyze existing backtest results
    elif args.command == 'dashboard':
        from nifty_quant.dashboard.api import create_dashboard_api
        from nifty_quant.bots.manager import create_multi_bot_manager
        logger.info(f"Starting dashboard on port {args.port}...")
        bot_mgr = create_multi_bot_manager()
        api = create_dashboard_api(multi_bot_manager=bot_mgr)
        api.run(host="0.0.0.0", port=args.port)
    elif args.command == 'bot':
        from nifty_quant.bots.manager import create_multi_bot_manager
        import asyncio
        async def run_bot():
            bot_mgr = create_multi_bot_manager()
            name = args.name or f"Bot-{args.strategy}"
            await bot_mgr.add_bot(BotConfig(
                bot_id=name.replace(" ", "_")[:20],
                name=name,
                strategy_template=args.template,
                capital=args.capital,
            ))
            logger.info(f"Bot '{name}' created with strategy '{args.template}'")
            await bot_mgr.start_all()
            logger.info("All bots started. Press Ctrl+C to stop.")
            try:
                await asyncio.sleep(3600)
            except KeyboardInterrupt:
                await bot_mgr.stop_all()
        asyncio.run(run_bot())
    elif args.command == 'paper':
        from nifty_quant.paper.engine import create_paper_trading_engine
        import asyncio
        async def run_paper():
            engine = create_paper_trading_engine(initial_cash=args.capital)
            await engine.start()
            logger.info(f"Paper trading started with Rs.{args.capital:,.0f} capital")
            try:
                while engine.running:
                    await asyncio.sleep(1)
            except KeyboardInterrupt:
                await engine.stop()
            summary = engine.get_account_summary()
            logger.info(f"Final: Equity=Rs.{summary['equity']:,.0f}, P&L=Rs.{summary['total_pnl']:,.0f}")
        asyncio.run(run_paper())


if __name__ == "__main__":
    main()