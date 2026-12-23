"""
Triple Calendar Spread Strategy Backtest Simulator
Based on YouTube video: "TRIPLE CALENDAR SPREAD | Widest Range Option Strategy | Low Capital & Adjustments"

Strategy Details:
- Triple Calendar: 3 calendar spreads at different strikes (ATM, OTM Call, OTM Put)
- Sell leg: ~21 DTE, Buy leg: ~28 DTE (1 week apart)
- Strike selection: ATM + expected move for outer strikes
- Entry: VIX below 12-13 = skip, weekly expirations only
- Exit: 10% profit target, 7 DTE hard exit, 2-10 day typical hold
- Adjustments: Add 4th calendar on breakout, 5th on extreme move
- Risk: No sell leg after FOMC/CPI, VIX rule, size discipline
"""
import sys
sys.path.insert(0, 'C:/Code_Project')

import numpy as np
import pandas as pd
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass, field
from enum import Enum
import logging
from nifty_quant.config.models import OptionChainSnapshot
from nifty_quant.config.settings import BacktestConfig, StrategyConfig

from nifty_quant import (
    create_data_manager, create_greeks_engine, create_regime_detector,
    create_strategy_factory, create_position_sizer, create_backtest_engine,
    create_strategy_manager, MultiLegPosition, PositionLeg, PositionSide,
    OptionContract, OptionType, Greeks, BacktestEngine, BacktestResult,
    TradeRecord, MarketData, SETTINGS
)

logger = logging.getLogger(__name__)


class CalendarType(Enum):
    CALL = "call"
    PUT = "put"


@dataclass
class CalendarLeg:
    """Single calendar spread leg"""
    strike: float
    calendar_type: CalendarType
    short_expiry: date
    long_expiry: date
    short_contract: OptionContract = None
    long_contract: OptionContract = None
    short_price: float = 0.0
    long_price: float = 0.0
    debit: float = 0.0  # Net cost (long - short)
    quantity: int = 1


@dataclass
class TripleCalendarPosition:
    """Complete triple calendar position"""
    atm_calendar: CalendarLeg
    upper_calendar: CalendarLeg
    lower_calendar: CalendarLeg
    entry_time: datetime
    entry_spot: float
    entry_vix: float
    total_debit: float = 0.0
    max_profit: float = 0.0
    max_loss: float = 0.0
    profit_target: float = 0.0
    stop_loss: float = 0.0
    target_dte: int = 7
    is_closed: bool = False
    exit_time: Optional[datetime] = None
    exit_reason: str = ""
    realized_pnl: float = 0.0
    adjustments: List[Dict] = field(default_factory=list)


class TripleCalendarBuilder:
    """Builds Triple Calendar Spread positions"""
    
    def __init__(self, greeks_engine, data_manager):
        self.greeks_engine = greeks_engine
        self.data_manager = data_manager
    
    def calculate_expected_move(self, chain: OptionChainSnapshot, spot: float) -> float:
        """Calculate expected move from ATM straddle price"""
        atm = chain.get_atm_strike()
        atm_call_price = 0
        atm_put_price = 0
        
        for quote in chain.contracts.values():
            if quote.contract.strike == atm:
                if quote.contract.option_type == OptionType.CALL:
                    atm_call_price = quote.mid
                else:
                    atm_put_price = quote.mid
        
        straddle_price = atm_call_price + atm_put_price
        expected_move = straddle_price  # 1 std dev move
        return expected_move
    
    def find_contract(self, chain: OptionChainSnapshot, strike: float, 
                     option_type: OptionType) -> Optional[OptionContract]:
        """Find contract at specific strike and type"""
        for quote in chain.contracts.values():
            if quote.contract.strike == strike and quote.contract.option_type == option_type:
                return quote.contract
        return None
    
    def get_calendar_leg(self, chain: OptionChainSnapshot, 
                        spot: float, strike: float, 
                        calendar_type: CalendarType,
                        short_dte: int, long_dte: int,
                        entry_time: datetime) -> Optional[CalendarLeg]:
        """Build a single calendar leg"""
        # Find expiries
        expiries = self.data_manager.get_expiries("NIFTY", entry_time.date(), entry_time.date() + timedelta(days=60))
        valid_expiries = [e for e in expiries if e > entry_time.date()]
        
        short_expiry = min(valid_expiries, key=lambda e: abs((e - entry_time.date()).days - short_dte))
        long_expiry = min(valid_expiries, key=lambda e: abs((e - entry_time.date()).days - long_dte))
        
        if (short_expiry - entry_time.date()).days < 5:
            return None
        
        # Get chains for both expiries
        short_chain = self.data_manager.get_chain_at("NIFTY", short_expiry, entry_time)
        long_chain = self.data_manager.get_chain_at("NIFTY", long_expiry, entry_time)
        
        # Find contracts
        option_type = OptionType.CALL if calendar_type == CalendarType.CALL else OptionType.PUT
        short_contract = self.find_contract(short_chain, strike, option_type)
        long_contract = self.find_contract(long_chain, strike, option_type)
        
        if not short_contract or not long_contract:
            return None
        
        short_quote = short_chain.get_quote(short_contract)
        long_quote = long_chain.get_quote(long_contract)
        
        if not short_quote or not long_quote:
            return None
        
        debit = (long_quote.mid - short_quote.mid) * 75  # Per lot
        
        return CalendarLeg(
            strike=strike,
            calendar_type=calendar_type,
            short_expiry=short_expiry,
            long_expiry=long_expiry,
            short_contract=short_contract,
            long_contract=long_contract,
            short_price=short_quote.mid,
            long_price=long_quote.mid,
            debit=debit,
            quantity=1
        )
    
    def build_triple_calendar(self, chain: OptionChainSnapshot, spot: float,
                             entry_time: datetime, 
                             short_dte: int = 21, long_dte: int = 28,
                             expected_move: float = None) -> Optional[TripleCalendarPosition]:
        """Build complete triple calendar position"""
        
        atm = chain.get_atm_strike()
        
        if expected_move is None:
            expected_move = self.calculate_expected_move(chain, spot)
        
        # Round expected move to nearest 50
        expected_move = round(expected_move / 50) * 50
        
        # Strike selection
        atm_strike = atm
        upper_strike = atm + expected_move
        lower_strike = atm - expected_move
        
        # Round to nearest 50
        upper_strike = round(upper_strike / 50) * 50
        lower_strike = round(lower_strike / 50) * 50
        
        logger.info(f"Triple Calendar Strikes: Lower={lower_strike}, ATM={atm_strike}, Upper={upper_strike}")
        logger.info(f"Expected Move: {expected_move:.0f}")
        
        # Build three calendar legs
        atm_cal = self.get_calendar_leg(chain, spot, atm_strike, CalendarType.CALL, 21, 28, entry_time)
        # For ATM, use both call and put? Video uses call calendars for all
        # Actually video uses: ATM call calendar, upper call calendar, lower put calendar
        # Let me follow the video: ATM call calendar, upper call calendar, lower put calendar
        
        # Actually from the research: "One calendar at the money, One calendar above, One calendar below"
        # Typically all are call calendars (or all put calendars)
        
        atm_cal = self.get_calendar_leg(chain, spot, atm_strike, CalendarType.CALL, 21, 28, entry_time)
        upper_cal = self.get_calendar_leg(chain, spot, upper_strike, CalendarType.CALL, 21, 28, entry_time)
        lower_cal = self.get_calendar_leg(chain, spot, lower_strike, CalendarType.PUT, 21, 28, entry_time)
        
        if not all([atm_cal, upper_cal, lower_cal]):
            logger.warning("Could not build all calendar legs")
            return None
        
        total_debit = atm_cal.debit + upper_cal.debit + lower_cal.debit
        
        position = TripleCalendarPosition(
            atm_calendar=atm_cal,
            upper_calendar=upper_cal,
            lower_calendar=lower_cal,
            entry_time=entry_time,
            entry_spot=spot,
            entry_vix=chain.india_vix or 15.0,
            total_debit=total_debit,
            max_profit=total_debit * 0.50,  # Approximate
            max_loss=total_debit,
            profit_target=total_debit * 0.10,  # 10% of debit
            stop_loss=total_debit * 0.20,  # 20% of debit
            target_dte=7
        )
        
        return position


class TripleCalendarBacktestEngine:
    """Backtest engine for Triple Calendar Spread"""
    
    def __init__(self, config: BacktestConfig = None, strategy_config: StrategyConfig = None):
        self.config = config or SETTINGS.backtest
        self.strategy_config = strategy_config or SETTINGS.strategy
        self.risk_config = SETTINGS.risk
        
        # Initialize components
        self.data_manager = create_data_manager(SETTINGS.data)
        self.greeks_engine = create_greeks_engine()
        self.regime_detector = create_regime_detector()
        self.strategy_factory = create_strategy_factory(self.greeks_engine)
        self.position_sizer = create_position_sizer(self.risk_config)
        self.builder = TripleCalendarBuilder(self.greeks_engine, self.data_manager)
        
        # Results
        self.trades: List[TradeRecord] = []
        self.equity_curve = [self.config.initial_capital]
        self.current_capital = self.config.initial_capital
        self.peak_capital = self.config.initial_capital
        
        # FOMC/CPI dates (simplified - would use real calendar)
        self.event_dates = self._generate_event_dates()
    
    def _generate_event_dates(self) -> List[date]:
        """Generate FOMC/CPI event dates (simplified)"""
        # In production, use real economic calendar
        events = []
        for year in range(2023, 2026):
            # Approximate FOMC (8 per year) and CPI (monthly)
            for month in range(1, 13):
                # CPI around 10-13th
                events.append(date(year, month, 12))
                # FOMC roughly every 6 weeks
                if month in [1, 3, 5, 6, 7, 9, 11]:
                    events.append(date(year, month, 1))
        return events
    
    def _is_event_near(self, check_date: date, days_before: int = 5) -> bool:
        """Check if FOMC/CPI event is near"""
        for event in self.event_dates:
            if 0 <= (event - check_date).days <= days_before:
                return True
        return False
    
    def _check_vix_rule(self, vix: float) -> bool:
        """Check VIX rule: below 12-13 = skip"""
        return vix >= 12.5
    
    def _check_weekly_expiry(self, expiry: date) -> bool:
        """Check if expiry is Friday (weekly)"""
        return expiry.weekday() == 4  # Friday
    
    def run_backtest(self, start_date: date, end_date: date) -> BacktestResult:
        """Run Triple Calendar backtest"""
        
        logger.info(f"Starting Triple Calendar backtest: {start_date} to {end_date}")
        
        # Get all expiries in range
        expiries = self.data_manager.get_expiries("NIFTY", start_date, end_date)
        
        # For each weekly expiry (Thursday for NIFTY), we enter 21 DTE before
        for expiry in expiries:
            if expiry.weekday() != 3:  # Thursday for NIFTY
                continue
            entry_date = expiry - timedelta(days=21)
            if entry_date < start_date or entry_date > end_date:
                continue
            
            # Check event dates
            if self._is_event_near(expiry, days_before=5):
                logger.info(f"Skipping {expiry} due to nearby event")
                continue
            
            entry_time = datetime.combine(entry_date, datetime.min.time().replace(hour=15, minute=15))
            
            # Get chain at entry
            chain = self.data_manager.get_chain_at("NIFTY", expiry, entry_time)
            if not chain:
                continue
            
            # VIX rule
            if not self._check_vix_rule(chain.india_vix or 15.0):
                logger.info(f"Skipping {entry_date}: VIX too low ({chain.india_vix:.1f})")
                continue
            
            # Build triple calendar
            position = self.builder.build_triple_calendar(chain, chain.spot_price, entry_time)
            if not position:
                continue
            
            # Simulate trade
            trade = self._simulate_trade(position, expiry, entry_time)
            if trade:
                self.trades.append(trade)
                self.current_capital += trade.net_pnl_after_costs
                self.peak_capital = max(self.peak_capital, self.current_capital)
                self.equity_curve.append(self.current_capital)
        
        return self._generate_result(start_date, end_date)
    
    def _simulate_trade(self, position: TripleCalendarPosition, 
                       expiry: date, entry_time: datetime) -> Optional[TradeRecord]:
        """Simulate a single trade with day-by-day management"""
        
        current_time = entry_time
        max_hold_days = (expiry - current_time.date()).days - position.target_dte
        
        for day in range(max_hold_days):
            current_date = entry_time.date() + timedelta(days=day)
            if current_date.weekday() >= 5:  # Skip weekends
                continue
            
            current_time = datetime.combine(current_date, datetime.min.time().replace(hour=15, minute=15))
            
            # Get current chain
            chain = self.data_manager.get_chain_at("NIFTY", expiry, current_time)
            if not chain:
                continue
            
            # Update position value (simplified - use Greeks)
            self._update_position_pnl(position, chain)
            
            # Check exit conditions
            exit_reason = self._check_exit_conditions(position, chain, current_time, expiry)
            if exit_reason:
                position.is_closed = True
                position.exit_time = current_time
                position.exit_reason = exit_reason
                
                # Calculate costs
                costs = self._calculate_costs(position)
                total_costs = sum(costs.values())
                net_pnl = position.realized_pnl - total_costs
                
                return TradeRecord(
                    position=None,
                    entry_time=position.entry_time,
                    exit_time=position.exit_time,
                    entry_spot=position.entry_spot,
                    exit_spot=chain.spot_price,
                    net_premium=-position.total_debit,
                    realized_pnl=position.realized_pnl,
                    max_favorable_pnl=0,
                    max_adverse_pnl=0,
                    holding_days=(position.exit_time - position.entry_time).days,
                    exit_reason=exit_reason,
                    strategy_type="triple_calendar",
                    dte_at_entry=21,
                    dte_at_exit=(expiry - position.exit_time.date()).days,
                    rolls=len(position.adjustments),
                    commission=costs.get('commission', 0),
                    slippage=costs.get('slippage', 0),
                    taxes=costs.get('taxes', 0),
                    net_pnl_after_costs=net_pnl
                )
        
        # Force close if not closed
        if not position.is_closed:
            position.is_closed = True
            position.exit_time = datetime.combine(expiry - timedelta(days=position.target_dte), 
                                                  datetime.min.time().replace(hour=15, minute=15))
            position.exit_reason = "time_stop"
            return self._create_trade_record(position, expiry)
        
        return None
    
    def _update_position_pnl(self, position: TripleCalendarPosition, chain: OptionChainSnapshot):
        """Update position P&L based on current chain"""
        # Simplified: use delta-gamma approximation
        # In production, re-price each leg from chain
        
        spot_change = chain.spot_price - position.entry_spot
        
        # Approximate P&L using theta decay and delta
        days_passed = (chain.timestamp - position.entry_time).days
        
        # Theta decay (profit from time decay)
        theta_profit = 0
        for cal in [position.atm_calendar, position.upper_calendar, position.lower_calendar]:
            if cal.short_contract and cal.long_contract:
                # Short leg decays faster than long leg
                theta_profit += abs(cal.short_price - cal.long_price) * cal.quantity * 75 * 0.05 * days_passed
        
        # Delta effect (loss if spot moves away from strikes)
        delta_loss = 0
        # Simplified: loss when spot moves away from profit zone
        
        position.realized_pnl = theta_profit - delta_loss
    
    def _check_exit_conditions(self, position: TripleCalendarPosition, 
                              chain: OptionChainSnapshot, 
                              current_time: datetime, expiry: date) -> Optional[str]:
        """Check all exit conditions"""
        
        dte = (expiry - chain.timestamp.date()).days
        
        # 1. Hard exit: 7 DTE on sell leg
        if dte <= position.target_dte:
            return "time_stop"
        
        # 2. Profit target: 10% of debit
        if position.realized_pnl >= position.profit_target:
            return "profit_target"
        
        # 3. Stop loss: 20% of debit
        if position.realized_pnl <= -position.stop_loss:
            return "stop_loss"
        
        # 3. Event proximity
        if self._is_event_near(expiry, days_before=3):
            return "event_risk"
        
        return None
    
    def _calculate_costs(self, position: TripleCalendarPosition) -> Dict:
        """Calculate trading costs"""
        total_notional = sum(cal.debit for cal in [position.atm_calendar, position.upper_calendar, position.lower_calendar])
        
        return {
            'commission': 20 * 6,  # 6 legs * Rs.20
            'stt': total_notional * 0.0005,
            'exchange': total_notional * 0.00053,
            'gst': (20 * 6 + total_notional * 0.00053) * 0.18,
            'slippage': total_notional * 0.0001
        }
    
    def _create_trade_record(self, position: TripleCalendarPosition, expiry: date) -> TradeRecord:
        """Create trade record for forced close"""
        costs = self._calculate_costs(position)
        net_pnl = position.realized_pnl - sum(costs.values())
        
        return TradeRecord(
            position=None,
            entry_time=position.entry_time,
            exit_time=position.exit_time,
            entry_spot=position.entry_spot,
            exit_spot=position.entry_spot,  # Approximate
            net_premium=-position.total_debit,
            realized_pnl=position.realized_pnl,
            max_favorable_pnl=0,
            max_adverse_pnl=0,
            holding_days=(position.exit_time - position.entry_time).days,
            exit_reason=position.exit_reason,
            strategy_type="triple_calendar",
            dte_at_entry=21,
            dte_at_exit=position.target_dte,
            rolls=len(position.adjustments),
            commission=costs.get('commission', 0),
            slippage=costs.get('slippage', 0),
            taxes=costs.get('taxes', 0),
            net_pnl_after_costs=net_pnl
        )
    
    def _generate_result(self, start_date: date, end_date: date) -> BacktestResult:
        """Generate backtest result"""
        if not self.trades:
            return BacktestResult(
                config_hash="triple_calendar_empty",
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
                monthly_returns={}, yearly_returns={},
                trades=[], equity_curve=[self.config.initial_capital],
                drawdown_curve=[0], regime_performance={},
                strategy_params={'strategy': 'triple_calendar'}
            )
        
        # Calculate metrics (simplified)
        winning = [t for t in self.trades if t.win]
        losing = [t for t in self.trades if not t.win]
        
        equity = np.array(self.equity_curve)
        returns = np.diff(equity) / equity[:-1] if len(equity) > 1 else np.array([0])
        
        return BacktestResult(
            config_hash="triple_calendar",
            start_date=start_date,
            end_date=end_date,
            initial_capital=self.config.initial_capital,
            final_capital=self.current_capital,
            total_return=self.current_capital - self.config.initial_capital,
            total_return_pct=(self.current_capital - self.config.initial_capital) / self.config.initial_capital * 100,
            cagr=0,  # Simplified
            sharpe_ratio=np.mean(returns) / np.std(returns) * np.sqrt(252) if np.std(returns) > 0 else 0,
            sortino_ratio=0,
            calmar_ratio=0,
            max_drawdown=max(self.peak_capital - np.array(self.equity_curve)) if len(self.equity_curve) > 1 else 0,
            max_drawdown_pct=0,
            max_drawdown_duration=0,
            total_trades=len(self.trades),
            winning_trades=len(winning),
            losing_trades=len(losing),
            win_rate=len(winning) / len(self.trades) * 100,
            avg_win=np.mean([t.net_pnl_after_costs for t in winning]) if winning else 0,
            avg_loss=np.mean([t.net_pnl_after_costs for t in losing]) if losing else 0,
            profit_factor=abs(sum(t.net_pnl_after_costs for t in winning) / sum(t.net_pnl_after_costs for t in losing)) if losing else float('inf'),
            expectancy=np.mean([t.net_pnl_after_costs for t in self.trades]),
            avg_holding_days=np.mean([t.holding_days for t in self.trades]),
            best_trade=max(t.net_pnl_after_costs for t in self.trades),
            worst_trade=min(t.net_pnl_after_costs for t in self.trades),
            consecutive_wins=0,  # Simplified
            consecutive_losses=0,
            monthly_returns={},
            yearly_returns={},
            trades=self.trades,
            equity_curve=self.equity_curve,
            drawdown_curve=[0],
            regime_performance={},
            strategy_params={'strategy': 'triple_calendar', 'short_dte': 21, 'long_dte': 28}
        )


def run_triple_calendar_backtest(
    start_date: str = "2023-01-01",
    end_date: str = "2025-12-31",
    capital: float = 10_00_000,
    data_source: str = "mock"
) -> BacktestResult:
    """Run Triple Calendar Spread backtest"""
    
    SETTINGS.data.source = data_source
    SETTINGS.data.start_date = start_date
    SETTINGS.data.end_date = end_date
    SETTINGS.backtest.initial_capital = capital
    
    engine = TripleCalendarBacktestEngine()
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    
    return engine.run_backtest(start, end)


if __name__ == "__main__":
    # Configure logging
    logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
    
    print("=" * 60)
    print("TRIPLE CALENDAR SPREAD BACKTEST")
    print("Based on: 'TRIPLE CALENDAR SPREAD | Widest Range Option Strategy'")
    print("=" * 60)
    
    # Run 1-year test
    result = run_triple_calendar_backtest(
        start_date="2023-01-01",
        end_date="2024-12-31",
        capital=10_00_000,
        data_source="mock"
    )
    
    # Print results
    print(f"\n{'='*60}")
    print("BACKTEST RESULTS")
    print(f"{'='*60}")
    print(f"Period: {result.start_date} to {result.end_date}")
    print(f"Initial Capital: Rs.{result.initial_capital:,.0f}")
    print(f"Final Capital:   Rs.{result.final_capital:,.0f}")
    print(f"Total Return:    {result.total_return_pct:.2f}%")
    print(f"Total Trades:    {result.total_trades}")
    print(f"Win Rate:        {result.win_rate:.1f}%")
    print(f"Avg Win:         Rs.{result.avg_win:,.0f}")
    print(f"Avg Loss:        Rs.{result.avg_loss:,.0f}")
    print(f"Profit Factor:   {result.profit_factor:.2f}")
    print(f"Expectancy:      Rs.{result.expectancy:,.0f}")
    print(f"Max DD:          {result.max_drawdown_pct:.1f}%")
    print(f"Sharpe:          {result.sharpe_ratio:.2f}")
    print(f"{'='*60}")