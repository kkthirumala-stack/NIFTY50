"""
Comprehensive Backtesting Engine
Event-driven backtest with realistic fills, costs, slippage, and regime-aware execution
"""
import numpy as np
import pandas as pd
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Tuple, Any, Callable
from dataclasses import dataclass, field
from enum import Enum
import logging
import hashlib
import json
from concurrent.futures import ProcessPoolExecutor, as_completed
from tqdm import tqdm

from ..config.models import (
    TradeRecord, BacktestResult, MarketData, MultiLegPosition,
    OptionChainSnapshot, OptionContract, OptionType, PositionSide, Greeks
)
from ..config.settings import SETTINGS, BacktestConfig, CostConfig, StrategyConfig, RiskConfig
from ..config.settings import StrategyType
from ..analytics.regime import RegimeSignal
from ..data.provider import DataManager, create_data_manager
from ..analytics.greeks import GreeksEngine, create_greeks_engine
from ..analytics.regime import RegimeDetector, create_regime_detector, MarketStructureAnalyzer
from ..strategies.engine import StrategyManager, create_strategy_manager, StrategyBuilder
from ..risk.sizing import PositionSizer, create_position_sizer, SizingMethod, SizingResult

logger = logging.getLogger(__name__)


class BacktestEngine:
    """Main backtesting engine"""

    def __init__(
        self,
        data_manager: DataManager = None,
        greeks_engine: GreeksEngine = None,
        regime_detector: RegimeDetector = None,
        strategy_manager: StrategyManager = None,
        position_sizer: PositionSizer = None,
        config: BacktestConfig = None,
        cost_config: CostConfig = None,
        strategy_config: StrategyConfig = None,
        risk_config: RiskConfig = None
    ):
        self.config = config or SETTINGS.backtest
        self.cost_config = cost_config or SETTINGS.costs
        self.strategy_config = strategy_config or SETTINGS.strategy
        self.risk_config = risk_config or SETTINGS.risk

        # Initialize components
        self.data_manager = data_manager or create_data_manager()
        self.greeks_engine = greeks_engine or create_greeks_engine()
        self.regime_detector = regime_detector or create_regime_detector()
        self.strategy_manager = strategy_manager or create_strategy_manager(
            self.greeks_engine, self.regime_detector, self.strategy_config
        )
        self.position_sizer = position_sizer or create_position_sizer(self.risk_config)

        # State
        self.current_capital = self.config.initial_capital
        self.peak_capital = self.config.initial_capital
        self.equity_curve: List[float] = [self.config.initial_capital]
        self.drawdown_curve: List[float] = [0.0]
        self.daily_pnl: List[Tuple[date, float]] = []
        self.all_trades: List[TradeRecord] = []
        self.current_positions: List[MultiLegPosition] = []

        # Performance tracking
        self.dates_processed = 0
        self.signals_generated = 0
        self.trades_executed = 0

    def run_backtest(
        self, symbol: str = "NIFTY",
        start_date: date = None, end_date: date = None,
        progress_bar: bool = True
    ) -> BacktestResult:
        """Run full backtest"""

        start_date = start_date or pd.Timestamp(SETTINGS.data.start_date).date()
        end_date = end_date or pd.Timestamp(SETTINGS.data.end_date).date()

        logger.info(f"Starting backtest for {symbol} from {start_date} to {end_date}")

        # Build market data series
        market_data = self.data_manager.build_market_data_series(
            symbol,
            datetime.combine(start_date, pd.Timestamp("09:15").time()),
            datetime.combine(end_date, pd.Timestamp("15:30").time())
        )

        # Get trading days
        trading_days = market_data.index.normalize().unique()
        trading_days = [d.date() for d in trading_days if d.weekday() < 5]

        # Main backtest loop
        iterator = tqdm(trading_days, desc="Backtesting") if progress_bar else trading_days

        for trade_date in iterator:
            self._process_trading_day(symbol, trade_date, market_data)

        # Close any remaining positions
        self._close_all_positions(market_data.index[-1])

        # Generate result
        return self._generate_result(symbol, start_date, end_date)

    def _process_trading_day(
        self, symbol: str, trade_date: date, market_data: pd.DataFrame
    ):
        """Process a single trading day"""

        # Get day's data
        day_data = market_data[market_data.index.date == trade_date]
        if len(day_data) == 0:
            return

        # Get expiries for this day
        expiries = self.data_manager.get_expiries(symbol, trade_date, trade_date + timedelta(days=max(60, self.strategy_config.entry_dte + 15)))
        if not expiries:
            return

        # Process each 15-minute bar (decision points)
        decision_times = day_data.index[day_data.index.minute % 15 == 0]

        for decision_time in decision_times:
            if decision_time.time() < pd.Timestamp("09:15").time() or decision_time.time() > pd.Timestamp("15:15").time():
                continue

            # Get market snapshot
            row = day_data.loc[decision_time]
            market_snapshot = MarketData(
                timestamp=decision_time,
                spot=row['spot'],
                vix=row['vix'],
                atm_iv=row['vix'] / 100,  # Approximation
                iv_percentile=row['iv_percentile'],
                gex_total=row['gex_total'],
                gex_flip=row['gex_flip'],
                dex_total=row['dex_total'],
                pcr=row['pcr'],
                fii_oi=0,  # Would need separate data
                dii_oi=0,
                regime=row['regime'],
                trend=row['trend'],
                realized_vol=row['realized_vol_20']
            )

            # Entry chain: the expiry closest to the configured entry DTE
            target_expiry = min(
                expiries,
                key=lambda e: abs((e - trade_date).days - self.strategy_config.entry_dte)
            )
            chain = self.data_manager.get_chain_at(symbol, target_expiry, decision_time)

            # Mark open positions using the chain for their own expiry
            for position in self.strategy_manager.active_positions:
                own_expiry = position.legs[0].contract.expiry
                own_chain = chain if own_expiry == target_expiry else \
                    self.data_manager.get_chain_at(symbol, own_expiry, decision_time)
                self.greeks_engine.update_position_prices(position, own_chain)

            # Detect regime
            regime_signal = self.regime_detector.detect_regime(
                chain, market_snapshot.spot, market_snapshot.vix,
                market_snapshot.pcr, market_snapshot.realized_vol, decision_time
)

            # Manage existing positions
            closed = self.strategy_manager.manage_positions(chain, market_snapshot, regime_signal)
            for pos in closed:
                self._close_position(pos, chain, decision_time)

            # Check for new entry (at or after 15:15 for 45 DTE strategies, or first tick of day if no exact match)
            entry_window = decision_time.time() >= pd.Timestamp("15:15").time()
            # Also allow entry on first data point of the day if no 15:15 data
            if entry_window:
                should_enter, reason = self.strategy_manager.should_enter_trade(chain, market_snapshot, regime_signal)
                if should_enter:
                    self._enter_new_position(chain, market_snapshot, regime_signal, decision_time)

        # End of day: record equity
        self._record_daily_equity(trade_date)

    def _enter_new_position(
        self, chain: OptionChainSnapshot, market_data: MarketData,
        regime_signal: RegimeSignal, timestamp: datetime
    ):
        """Enter a new position with proper sizing"""

        # Build position based on configured strategy type
        position = None
        strategy_type = self.strategy_config.strategy_type

        if strategy_type == StrategyType.IRON_CONDOR:
            position = self.strategy_manager.builder.build_iron_condor(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.IRON_BUTTERFLY:
            position = self.strategy_manager.builder.build_iron_butterfly(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.SHORT_STRADDLE:
            position = self.strategy_manager.builder.build_short_straddle(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.SHORT_STRANGLE:
            position = self.strategy_manager.builder.build_short_strangle(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.RATIO_SPREAD:
            position = self.strategy_manager.builder.build_ratio_spread(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.JADE_LIZARD:
            position = self.strategy_manager.builder.build_jade_lizard(
                chain, market_data.spot, timestamp, quantity=1
            )
        elif strategy_type == StrategyType.BUTTERFLY:
            position = self.strategy_manager.builder.build_butterfly(
                chain, market_data.spot, timestamp, quantity=1
            )

        if not position:
            return

        # Calculate position size
        sizing_result = self.position_sizer.calculate_size(
            position, market_data.spot, market_data.vix,
            (self.peak_capital - self.current_capital) / self.peak_capital,
            market_data.realized_vol,
            method=SizingMethod.HYBRID
        )

        if sizing_result.lots < 1:
            return

        # Adjust position quantity
        for leg in position.legs:
            leg.quantity = sizing_result.lots
# Recalculate metrics with new quantity
        position.max_profit = abs(position.net_premium) * position.legs[0].contract.lot_size * self.strategy_config.profit_target_pct
        position.max_loss = abs(position.net_premium) * position.legs[0].contract.lot_size * self.strategy_config.stop_loss_pct
        position.profit_target = position.max_profit
        position.stop_loss = position.max_loss

        position.gex_regime = regime_signal.regime.value

        # Add to active positions
        self.current_positions.append(position)
        self.strategy_manager.active_positions.append(position)
        self.signals_generated += 1

    def _close_position(self, position: MultiLegPosition, chain: OptionChainSnapshot, timestamp: datetime):
        """Close a position and record trade"""
        from nifty_quant.config.models import TradeRecord

        costs = self._calculate_costs(position)

        # Calculate max favorable/adverse during holding period (simplified)
        # In practice would track intraday highs/lows
        max_favorable = max(0, position.current_pnl)
        max_adverse = min(0, position.current_pnl)

        trade = TradeRecord(
            position=position,
            entry_time=position.entry_time,
            exit_time=timestamp,
            entry_spot=position.entry_spot,
            exit_spot=chain.spot_price,
            net_premium=position.net_premium,
            realized_pnl=position.realized_pnl,
            max_favorable_pnl=max_favorable,
            max_adverse_pnl=max_adverse,
            holding_days=(timestamp.date() - position.entry_time.date()).days,
            exit_reason=position.exit_reason,
            strategy_type=position.strategy_type,
            dte_at_entry=position.entry_dte,
            dte_at_exit=min((leg.contract.expiry - timestamp.date()).days for leg in position.legs),
            rolls=position.rolls_count,
            commission=costs['commission'],
            slippage=costs['slippage'],
            taxes=costs['stt'] + costs['exchange_charges'] + costs['gst'] + costs['sebi'] + costs['stamp_duty'],
            net_pnl_after_costs=position.realized_pnl - costs['total']
        )

        # Update capital
        self.current_capital += trade.net_pnl_after_costs
        if self.current_capital > self.peak_capital:
            self.peak_capital = self.current_capital

        # Record
        self.all_trades.append(trade)
        self.trades_executed += 1

        # Update position sizer history
        self.position_sizer.update_history(self.all_trades)

    def _close_all_positions(self, timestamp: datetime):
        """Force close remaining positions at their last marked prices"""
        for position in self.current_positions[:]:
            if position.is_closed:
                continue
            position.close_position(timestamp, "end_of_backtest", {})
            chain = self.data_manager.get_chain_at(
                "NIFTY", position.legs[0].contract.expiry, timestamp
            )
            self._close_position(position, chain, timestamp)
            if position in self.strategy_manager.active_positions:
                self.strategy_manager.active_positions.remove(position)

    def _calculate_costs(self, position: MultiLegPosition) -> Dict:
        """Calculate entry and exit costs using side-specific turnover."""
        buy_turnover = 0.0
        sell_turnover = 0.0

        for leg in position.legs:
            lot_size = float(leg.contract.lot_size)
            quantity = abs(float(leg.quantity))
            if not np.isfinite(lot_size) or lot_size <= 0:
                raise ValueError("Option lot size must be finite and positive")
            if not np.isfinite(quantity) or quantity <= 0:
                raise ValueError("Option quantity must be finite and positive")

            entry_price = float(leg.entry_price)
            exit_price = float(leg.exit_price if leg.exit_price is not None else leg.current_price)
            if (not np.isfinite(entry_price) or entry_price < 0
                or not np.isfinite(exit_price) or exit_price < 0):
                raise ValueError("Option entry and exit prices must be finite and non-negative")
            entry_value = entry_price * quantity * lot_size
            exit_value = exit_price * quantity * lot_size

            # Opening a long is a buy; opening a short is a sell. Closing
            # reverses that side, so STT and stamp duty must be assigned to
            # the correct turnover rather than charged on every premium.
            if leg.side == PositionSide.LONG:
                buy_turnover += entry_value
                sell_turnover += exit_value
            elif leg.side == PositionSide.SHORT:
                sell_turnover += entry_value
                buy_turnover += exit_value
            else:
                raise ValueError(f"Unsupported position side: {leg.side!r}")

        total_turnover = buy_turnover + sell_turnover

        include_costs = bool(getattr(getattr(self, "config", None), "include_costs", True))
        include_slippage = bool(getattr(getattr(self, "config", None), "include_slippage", True))

        # Brokerage: one entry and one exit order for each leg.
        num_orders = len(position.legs) * 2
        brokerage = num_orders * self.cost_config.brokerage_per_order if include_costs else 0.0

        # STT is charged on sell-side option premium turnover.
        stt = sell_turnover * self.cost_config.stt_rate if include_costs else 0.0

        # Exchange and SEBI charges apply to both buy and sell turnover.
        exchange_charges = total_turnover * self.cost_config.exchange_charges_rate if include_costs else 0.0
        sebi = total_turnover * self.cost_config.sebi_charges_rate if include_costs else 0.0

        # GST on brokerage + exchange charges.
        gst = (brokerage + exchange_charges) * self.cost_config.gst_rate if include_costs else 0.0

        # Stamp duty applies to buy-side turnover.
        stamp = buy_turnover * self.cost_config.stamp_duty_rate if include_costs else 0.0

        # Slippage applies to both entry and exit turnover when enabled.
        slippage = (
            total_turnover * self.cost_config.slippage_bps / 10000
            if include_costs and include_slippage else 0.0
        )

        total = brokerage + stt + exchange_charges + gst + sebi + stamp + slippage
        return {
            'commission': brokerage,
            'stt': stt,
            'exchange_charges': exchange_charges,
            'gst': gst,
            'sebi': sebi,
            'stamp_duty': stamp,
            'slippage': slippage,
            'buy_turnover': buy_turnover,
            'sell_turnover': sell_turnover,
            'total_turnover': total_turnover,
            'total': total
        }

    def _record_daily_equity(self, trade_date: date):
        """Record daily equity and drawdown"""
        self.equity_curve.append(self.current_capital)
        drawdown = (self.peak_capital - self.current_capital) / self.peak_capital if self.peak_capital > 0 else 0
        self.drawdown_curve.append(drawdown)
        self.daily_pnl.append((trade_date, self.current_capital - self.equity_curve[-2] if len(self.equity_curve) > 1 else 0))

    def _generate_result(self, symbol: str, start_date: date, end_date: date) -> BacktestResult:
        """Generate comprehensive backtest result"""

        if not self.all_trades:
            return self._empty_result(symbol, start_date, end_date)

        trades = self.all_trades
        winning = [t for t in trades if t.win]
        losing = [t for t in trades if not t.win]

        equity = np.array(self.equity_curve)
        returns = np.diff(equity) / equity[:-1]

        # Basic metrics
        total_return = self.current_capital - self.config.initial_capital
        total_return_pct = total_return / self.config.initial_capital * 100

        years = (end_date - start_date).days / 365.25
        cagr = (self.current_capital / self.config.initial_capital) ** (1 / years) - 1 if years > 0 else 0

        # Risk metrics
        sharpe = np.mean(returns) / np.std(returns) * np.sqrt(252) if np.std(returns) > 0 else 0
        downside_returns = returns[returns < 0]
        sortino = np.mean(returns) / np.std(downside_returns) * np.sqrt(252) if len(downside_returns) > 0 and np.std(downside_returns) > 0 else 0

        max_dd = max(self.drawdown_curve)
        max_dd_idx = np.argmax(self.drawdown_curve)
        calmar = cagr / max_dd if max_dd > 0 else 0

        # Drawdown duration
        dd_durations = self._calculate_drawdown_durations()
        max_dd_duration = max(dd_durations) if dd_durations else 0

        # Trade metrics
        avg_win = np.mean([t.net_pnl_after_costs for t in winning]) if winning else 0
        avg_loss = np.mean([t.net_pnl_after_costs for t in losing]) if losing else 0
        profit_factor = abs(sum(t.net_pnl_after_costs for t in winning) / sum(t.net_pnl_after_costs for t in losing)) if losing else float('inf')
        expectancy = np.mean([t.net_pnl_after_costs for t in trades])

        # Consecutive wins/losses
        consec_wins = consec_losses = 0
        max_consec_wins = max_consec_losses = 0
        for t in trades:
            if t.win:
                consec_wins += 1
                consec_losses = 0
                max_consec_wins = max(max_consec_wins, consec_wins)
            else:
                consec_losses += 1
                consec_wins = 0
                max_consec_losses = max(max_consec_losses, consec_losses)

        # Monthly/Yearly returns
        daily_returns = pd.Series(
            [pnl for _, pnl in self.daily_pnl],
            index=pd.to_datetime([dt for dt, _ in self.daily_pnl])
        )
        monthly = daily_returns.resample('ME').sum() / self.config.initial_capital * 100
        yearly = daily_returns.resample('YE').sum() / self.config.initial_capital * 100
        monthly.index = monthly.index.strftime('%Y-%m')
        yearly.index = yearly.index.strftime('%Y')

        # Regime performance
        regime_perf = self._calculate_regime_performance()

        # Config hash
        config_str = json.dumps({
            'strategy': self.strategy_config.__dict__,
            'risk': self.risk_config.__dict__,
            'costs': self.cost_config.__dict__
        }, sort_keys=True, default=str)
        config_hash = hashlib.md5(config_str.encode()).hexdigest()[:12]

        return BacktestResult(
            config_hash=config_hash,
            start_date=start_date,
            end_date=end_date,
            initial_capital=self.config.initial_capital,
            final_capital=self.current_capital,
            total_return=total_return,
            total_return_pct=total_return_pct,
            cagr=cagr * 100,
            sharpe_ratio=sharpe,
            sortino_ratio=sortino,
            calmar_ratio=calmar,
            max_drawdown=max_dd * self.peak_capital,
            max_drawdown_pct=max_dd * 100,
            max_drawdown_duration=max_dd_duration,
            total_trades=len(trades),
            winning_trades=len(winning),
            losing_trades=len(losing),
            win_rate=len(winning) / len(trades) * 100,
            avg_win=avg_win,
            avg_loss=avg_loss,
            profit_factor=profit_factor,
            expectancy=expectancy,
            avg_holding_days=np.mean([t.holding_days for t in trades]),
            best_trade=max(t.net_pnl_after_costs for t in trades),
            worst_trade=min(t.net_pnl_after_costs for t in trades),
            consecutive_wins=max_consec_wins,
            consecutive_losses=max_consec_losses,
            monthly_returns=monthly.to_dict(),
            yearly_returns=yearly.to_dict(),
            trades=trades,
            equity_curve=self.equity_curve,
            drawdown_curve=self.drawdown_curve,
            regime_performance=regime_perf,
            strategy_params=self.strategy_config.__dict__
        )

    def _calculate_drawdown_durations(self) -> List[int]:
        """Calculate drawdown durations"""
        durations = []
        in_dd = False
        start_idx = 0

        for i, dd in enumerate(self.drawdown_curve):
            if dd > 0 and not in_dd:
                in_dd = True
                start_idx = i
            elif dd == 0 and in_dd:
                in_dd = False
                durations.append(i - start_idx)

        if in_dd:
            durations.append(len(self.drawdown_curve) - start_idx)

        return durations

    def _calculate_regime_performance(self) -> Dict:
        """Calculate performance by regime"""
        # Would need to track regime for each trade
        return {}

    def _empty_result(self, symbol: str, start_date: date, end_date: date) -> BacktestResult:
        return BacktestResult(
            config_hash="empty",
            start_date=start_date,
            end_date=end_date,
            initial_capital=self.config.initial_capital,
            final_capital=self.config.initial_capital,
            total_return=0, total_return_pct=0, cagr=0,
            sharpe_ratio=0, sortino_ratio=0, calmar_ratio=0,
            max_drawdown=0, max_drawdown_pct=0, max_drawdown_duration=0,
            total_trades=0, winning_trades=0, losing_trades=0,
            win_rate=0, avg_win=0, avg_loss=0, profit_factor=0,
            expectancy=0, avg_holding_days=0, best_trade=0, worst_trade=0,
            consecutive_wins=0, consecutive_losses=0,
            monthly_returns={}, yearly_returns={}, trades=[],
            equity_curve=[self.config.initial_capital], drawdown_curve=[0],
            regime_performance={}, strategy_params={}
        )


class WalkForwardOptimizer:
    """Walk-forward optimization for parameter tuning"""

    def __init__(self, engine: BacktestEngine, param_grid: Dict):
        self.engine = engine
        self.param_grid = param_grid
        self.results: List[Tuple[Dict, BacktestResult]] = []

    def optimize(
        self, symbol: str, start_date: date, end_date: date,
        train_window: int = 252, test_window: int = 63,
        metric: str = 'sharpe', n_jobs: int = 4
    ) -> List[Dict]:
        """Run walk-forward optimization"""

        # Generate parameter combinations
        param_combos = self._generate_param_combos()

        # Split into train/test periods
        periods = self._generate_periods(start_date, end_date, train_window, test_window)

        all_results = []

        for train_start, train_end, test_start, test_end in periods:
            logger.info(f"Train: {train_start} to {train_end}, Test: {test_start} to {test_end}")

            # Train: find best params
            best_params = None
            best_score = -np.inf

            for params in param_combos:
                # Update engine config
                self._apply_params(params)

                # Run on training data
                result = self.engine.run_backtest(symbol, train_start, train_end, progress_bar=False)
                score = self._get_metric(result, metric)

                if score > best_score:
                    best_score = score
                    best_params = params

            # Test: run best params on test period
            if best_params:
                self._apply_params(best_params)
                test_result = self.engine.run_backtest(symbol, test_start, test_end, progress_bar=False)
                test_score = self._get_metric(test_result, metric)

                all_results.append({
                    'train_period': (train_start, train_end),
                    'test_period': (test_start, test_end),
                    'best_params': best_params,
                    'train_score': best_score,
                    'test_score': test_score,
                    'test_result': test_result
                })

        return all_results

    def _generate_param_combos(self) -> List[Dict]:
        """Generate all parameter combinations"""
        import itertools
        keys = list(self.param_grid.keys())
        values = list(self.param_grid.values())
        combos = []
        for combo in itertools.product(*values):
            combos.append(dict(zip(keys, combo)))
        return combos

    def _generate_periods(self, start: date, end: date, train: int, test: int) -> List[Tuple]:
        """Generate walk-forward periods"""
        periods = []
        current = start
        while current + timedelta(days=train + test) <= end:
            train_start = current
            train_end = current + timedelta(days=train)
            test_start = train_end + timedelta(days=1)
            test_end = min(test_start + timedelta(days=test), end)
            periods.append((train_start, train_end, test_start, test_end))
            current += timedelta(days=test)
        return periods

    def _apply_params(self, params: Dict):
        """Apply parameters to engine configs"""
        for key, value in params.items():
            if hasattr(self.engine.strategy_config, key):
                setattr(self.engine.strategy_config, key, value)
            elif hasattr(self.engine.risk_config, key):
                setattr(self.engine.risk_config, key, value)

    def _get_metric(self, result: BacktestResult, metric: str) -> float:
        """Extract metric from result"""
        metrics = {
            'sharpe': result.sharpe_ratio,
            'sortino': result.sortino_ratio,
            'calmar': result.calmar_ratio,
            'cagr': result.cagr,
            'return': result.total_return_pct,
            'profit_factor': result.profit_factor,
            'expectancy': result.expectancy
        }
        return metrics.get(metric, 0)


def create_backtest_engine(
    data_manager: DataManager = None,
    config: BacktestConfig = None,
    strategy_config: StrategyConfig = None,
    risk_config: RiskConfig = None
) -> BacktestEngine:
    """Factory function to create fully configured backtest engine"""
    return BacktestEngine(
        data_manager=data_manager,
        config=config,
        strategy_config=strategy_config,
        risk_config=risk_config
    )