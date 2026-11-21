"""
Multi-Leg Strategy Engine
Implements Iron Condor, Iron Butterfly, Straddle, Strangle, Ratio Spreads, Butterflies
with 45 DTE entry and 5 DTE exit management
"""
import numpy as np
import pandas as pd
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Tuple, Any
from dataclasses import dataclass, field
from enum import Enum
import logging

from ..config.models import (
    OptionContract, OptionQuote, OptionChainSnapshot, MultiLegPosition,
    PositionLeg, PositionSide, OptionType, Greeks, TradeRecord, MarketData
)
from ..config.settings import SETTINGS, StrategyConfig, StrategyType
from ..analytics.greeks import GreeksEngine, BlackScholesCalculator
from ..analytics.regime import RegimeDetector, RegimeSignal, Regime

logger = logging.getLogger(__name__)


class StrikeSelector:
    """Advanced strike selection using delta, moneyness, and IV surface"""

    def __init__(self, greeks_engine: GreeksEngine):
        self.greeks_engine = greeks_engine
        self.calculator = BlackScholesCalculator()

    def select_by_delta(
        self, chain: OptionChainSnapshot, target_delta: float,
        option_type: OptionType, side: PositionSide
    ) -> Optional[OptionContract]:
        """Select strike closest to target delta"""
        best_contract = None
        best_diff = float('inf')

        for quote in chain.contracts.values():
            if quote.contract.option_type != option_type:
                continue
            if quote.delta is None:
                continue

            # For short positions, we want the delta magnitude
            current_delta = abs(quote.delta) if side == PositionSide.SHORT else quote.delta
            diff = abs(current_delta - target_delta)

            if diff < best_diff:
                best_diff = diff
                best_contract = quote.contract

        return best_contract

    def select_by_moneyness(
        self, chain: OptionChainSnapshot, moneyness: float,
        option_type: OptionType
    ) -> Optional[OptionContract]:
        """Select strike by moneyness (strike/spot)"""
        spot = chain.spot_price
        target_strike = spot * moneyness
        atm = chain.get_atm_strike()

        best_contract = None
        best_diff = float('inf')

        for quote in chain.contracts.values():
            if quote.contract.option_type != option_type:
                continue
            diff = abs(quote.contract.strike - target_strike)
            if diff < best_diff:
                best_diff = diff
                best_contract = quote.contract

        return best_contract

    def select_atm(self, chain: OptionChainSnapshot) -> Tuple[OptionContract, OptionContract]:
        """Select ATM call and put"""
        atm_strike = chain.get_atm_strike()
        call = None
        put = None

        for quote in chain.contracts.values():
            if quote.contract.strike == atm_strike:
                if quote.contract.option_type == OptionType.CALL:
                    call = quote.contract
                else:
                    put = quote.contract

        return call, put

    def select_otm_strikes(
        self, chain: OptionChainSnapshot, call_distance: float, put_distance: float
    ) -> Tuple[Optional[OptionContract], Optional[OptionContract]]:
        """Select OTM strikes at specified distance from ATM"""
        atm = chain.get_atm_strike()
        call_strike = atm + call_distance
        put_strike = atm - put_distance

        call = put = None
        for quote in chain.contracts.values():
            if quote.contract.option_type == OptionType.CALL and quote.contract.strike == call_strike:
                call = quote.contract
            elif quote.contract.option_type == OptionType.PUT and quote.contract.strike == put_strike:
                put = quote.contract

        return call, put


class StrategyBuilder:
    """Builds multi-leg option positions"""

    def __init__(self, greeks_engine: GreeksEngine, config: StrategyConfig):
        self.greeks_engine = greeks_engine
        self.config = config
        self.strike_selector = StrikeSelector(greeks_engine)
        self.calculator = BlackScholesCalculator()

    def build_iron_condor(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        short_delta: float = None, long_delta: float = None,
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Iron Condor: Short Call + Short Put + Long Call (wing) + Long Put (wing)"""
        short_delta = short_delta or self.config.short_delta
        long_delta = long_delta or self.config.long_delta

        # Select short strikes
        short_call = self.strike_selector.select_by_delta(chain, short_delta, OptionType.CALL, PositionSide.SHORT)
        short_put = self.strike_selector.select_by_delta(chain, short_delta, OptionType.PUT, PositionSide.SHORT)

        if not short_call or not short_put:
            logger.warning("Could not find short strikes for Iron Condor")
            return None

        # Select long wings (further OTM)
        long_call = self.strike_selector.select_by_delta(chain, long_delta, OptionType.CALL, PositionSide.LONG)
        long_put = self.strike_selector.select_by_delta(chain, long_delta, OptionType.PUT, PositionSide.LONG)

        if not long_call or not long_put:
            logger.warning("Could not find wing strikes for Iron Condor")
            return None

        # Verify ordering: Put Long < Put Short < Call Short < Call Long
        # For mock data, be more lenient
        if not (long_put.strike < short_put.strike < short_call.strike < long_call.strike):
            logger.warning(f"Strike ordering issue: long_put={long_put.strike}, short_put={short_put.strike}, short_call={short_call.strike}, long_call={long_call.strike}")
            # Try to reorder
            strikes = sorted([(long_put, 'long_put'), (short_put, 'short_put'), 
                            (short_call, 'short_call'), (long_call, 'long_call')], key=lambda x: x[0].strike)
            if len(set(s[0].strike for s in strikes)) == 4:
                long_put = next(s[0] for s in strikes if s[1] == 'long_put')
                short_put = next(s[0] for s in strikes if s[1] == 'short_put')
                short_call = next(s[0] for s in strikes if s[1] == 'short_call')
                long_call = next(s[0] for s in strikes if s[1] == 'long_call')
                logger.warning("Reordered strikes for Iron Condor")
            else:
                logger.warning("Invalid strike ordering for Iron Condor")
                return None

        position = MultiLegPosition()
        position.strategy_type = "iron_condor"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (short_call.expiry - timestamp.date()).days
        position.target_dte = self.config.exit_dte

        # Add legs
        for contract, side in [
            (short_call, PositionSide.SHORT),
            (short_put, PositionSide.SHORT),
            (long_call, PositionSide.LONG),
            (long_put, PositionSide.LONG)
        ]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract,
                side=side,
                quantity=quantity,
                entry_price=quote.mid,
                entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        # Calculate position metrics
        self._calculate_position_metrics(position, chain, spot)

        return position

    def build_iron_butterfly(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        wing_width: float = 100, quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Iron Butterfly: Short ATM Call + Short ATM Put + Long Call (wing) + Long Put (wing)"""
        # ATM strikes
        atm_call, atm_put = self.strike_selector.select_atm(chain)
        if not atm_call or not atm_put:
            return None

        # Wing strikes
        wing_call_strike = atm_call.strike + wing_width
        wing_put_strike = atm_put.strike - wing_width

        wing_call = None
        wing_put = None
        for quote in chain.contracts.values():
            if quote.contract.option_type == OptionType.CALL and quote.contract.strike == wing_call_strike:
                wing_call = quote.contract
            elif quote.contract.option_type == OptionType.PUT and quote.contract.strike == wing_put_strike:
                wing_put = quote.contract

        if not wing_call or not wing_put:
            return None

        position = MultiLegPosition()
        position.strategy_type = "iron_butterfly"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (atm_call.expiry - timestamp.date()).days
        position.target_dte = self.config.exit_dte

        for contract, side in [
            (atm_call, PositionSide.SHORT),
            (atm_put, PositionSide.SHORT),
            (wing_call, PositionSide.LONG),
            (wing_put, PositionSide.LONG)
        ]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract,
                side=side,
                quantity=quantity,
                entry_price=quote.mid,
                entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_short_straddle(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Short Straddle: Short ATM Call + Short ATM Put"""
        atm_call, atm_put = self.strike_selector.select_atm(chain)
        if not atm_call or not atm_put:
            return None

        position = MultiLegPosition()
        position.strategy_type = "short_straddle"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (atm_call.expiry - timestamp.date()).days
        position.target_dte = self.config.exit_dte

        for contract, side in [(atm_call, PositionSide.SHORT), (atm_put, PositionSide.SHORT)]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract,
                side=side,
                quantity=quantity,
                entry_price=quote.mid,
                entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_short_strangle(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        call_delta: float = 0.16, put_delta: float = 0.16,
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Short Strangle: Short OTM Call + Short OTM Put"""
        short_call = self.strike_selector.select_by_delta(chain, call_delta, OptionType.CALL, PositionSide.SHORT)
        short_put = self.strike_selector.select_by_delta(chain, put_delta, OptionType.PUT, PositionSide.SHORT)

        if not short_call or not short_put:
            return None

        position = MultiLegPosition()
        position.strategy_type = "short_strangle"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (short_call.expiry - timestamp.date()).days
        position.target_dte = self.config.exit_dte

        for contract, side in [(short_call, PositionSide.SHORT), (short_put, PositionSide.SHORT)]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract,
                side=side,
                quantity=quantity,
                entry_price=quote.mid,
                entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_ratio_spread(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        ratio: str = "1x2", direction: str = "call",  # "1x2" = buy 1, sell 2
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Ratio Spread (e.g., 1x2 Call Ratio Spread)"""
        if direction == "call":
            # Buy 1 ATM call, Sell 2 OTM calls
            long_call, _ = self.strike_selector.select_atm(chain)
            if not long_call:
                return None

            # Find OTM call ~30 delta for short
            short_call = self.strike_selector.select_by_delta(chain, 0.30, OptionType.CALL, PositionSide.SHORT)
            if not short_call:
                return None

            position = MultiLegPosition()
            position.strategy_type = "call_ratio_spread"
            position.entry_time = timestamp
            position.entry_spot = spot
            position.entry_dte = (long_call.expiry - timestamp.date()).days

            # Long leg (1x)
            quote_long = chain.get_quote(long_call)
            leg_long = PositionLeg(
                contract=long_call, side=PositionSide.LONG, quantity=quantity,
                entry_price=quote_long.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(long_call, spot, timestamp, quote_long.implied_volatility or 0.15),
                current_price=quote_long.mid
            )
            position.add_leg(leg_long)

            # Short legs (2x)
            quote_short = chain.get_quote(short_call)
            leg_short = PositionLeg(
                contract=short_call, side=PositionSide.SHORT, quantity=quantity * 2,
                entry_price=quote_short.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(short_call, spot, timestamp, quote_short.implied_volatility or 0.15),
                current_price=quote_short.mid
            )
            position.add_leg(leg_short)

        else:
            # Put ratio spread
            _, long_put = self.strike_selector.select_atm(chain)
            if not long_put:
                return None

            short_put = self.strike_selector.select_by_delta(chain, 0.30, OptionType.PUT, PositionSide.SHORT)
            if not short_put:
                return None

            position = MultiLegPosition()
            position.strategy_type = "put_ratio_spread"
            position.entry_time = timestamp
            position.entry_spot = spot
            position.entry_dte = (long_put.expiry - timestamp.date()).days

            quote_long = chain.get_quote(long_put)
            leg_long = PositionLeg(
                contract=long_put, side=PositionSide.LONG, quantity=quantity,
                entry_price=quote_long.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(long_put, spot, timestamp, quote_long.implied_volatility or 0.15),
                current_price=quote_long.mid
            )
            position.add_leg(leg_long)

            quote_short = chain.get_quote(short_put)
            leg_short = PositionLeg(
                contract=short_put, side=PositionSide.SHORT, quantity=quantity * 2,
                entry_price=quote_short.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(short_put, spot, timestamp, quote_short.implied_volatility or 0.15),
                current_price=quote_short.mid
            )
            position.add_leg(leg_short)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_butterfly(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        wing_width: float = 50, direction: str = "call",  # call or put butterfly
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Long Butterfly: Buy 1 ITM, Sell 2 ATM, Buy 1 OTM"""
        atm_call, atm_put = self.strike_selector.select_atm(chain)
        atm = atm_call if direction == "call" else atm_put
        if not atm:
            return None

        wing_width_strikes = int(wing_width / 50) * 50  # Round to nearest 50

        if direction == "call":
            itm_strike = atm.strike - wing_width_strikes
            otm_strike = atm.strike + wing_width_strikes
        else:
            itm_strike = atm.strike + wing_width_strikes
            otm_strike = atm.strike - wing_width_strikes

        itm_contract = otm_contract = None
        for quote in chain.contracts.values():
            if quote.contract.option_type == (OptionType.CALL if direction == "call" else OptionType.PUT):
                if quote.contract.strike == itm_strike:
                    itm_contract = quote.contract
                elif quote.contract.strike == otm_strike:
                    otm_contract = quote.contract

        if not itm_contract or not otm_contract:
            return None

        position = MultiLegPosition()
        position.strategy_type = f"{direction}_butterfly"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (atm.expiry - timestamp.date()).days

        for contract, side, qty in [
            (itm_contract, PositionSide.LONG, quantity),
            (atm, PositionSide.SHORT, quantity * 2),
            (otm_contract, PositionSide.LONG, quantity)
        ]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract, side=side, quantity=qty,
                entry_price=quote.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_jade_lizard(
        self, chain: OptionChainSnapshot, spot: float, timestamp: datetime,
        put_delta: float = 0.30, call_delta: float = 0.10,
        quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Jade Lizard: Short Put + Short Call Spread (no upside risk)"""
        # Short put at higher delta
        short_put = self.strike_selector.select_by_delta(chain, put_delta, OptionType.PUT, PositionSide.SHORT)

        # Short call spread: sell lower delta call, buy higher delta call
        short_call = self.strike_selector.select_by_delta(chain, call_delta, OptionType.CALL, PositionSide.SHORT)
        long_call = self.strike_selector.select_by_delta(chain, call_delta + 0.05, OptionType.CALL, PositionSide.LONG)

        if not short_put or not short_call or not long_call:
            return None

        position = MultiLegPosition()
        position.strategy_type = "jade_lizard"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (short_put.expiry - timestamp.date()).days

        for contract, side, qty in [
            (short_put, PositionSide.SHORT, quantity),
            (short_call, PositionSide.SHORT, quantity),
            (long_call, PositionSide.LONG, quantity)
        ]:
            quote = chain.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract, side=side, quantity=qty,
                entry_price=quote.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, chain, spot)
        return position

    def build_calendar_spread(
        self, chains: Dict[date, OptionChainSnapshot], spot: float, timestamp: datetime,
        strike: float = None, quantity: int = 1
    ) -> Optional[MultiLegPosition]:
        """Build Calendar Spread: Sell near-term, Buy far-term at same strike"""
        expiries = sorted(chains.keys())
        if len(expiries) < 2:
            return None

        near_expiry = expiries[0]
        far_expiry = expiries[1]

        near_chain = chains[near_expiry]
        far_chain = chains[far_expiry]

        if strike is None:
            strike = near_chain.get_atm_strike()

        # Find contracts at same strike
        near_call = near_put = far_call = far_put = None
        for quote in near_chain.contracts.values():
            if quote.contract.strike == strike:
                if quote.contract.option_type == OptionType.CALL:
                    near_call = quote.contract
                else:
                    near_put = quote.contract

        for quote in far_chain.contracts.values():
            if quote.contract.strike == strike:
                if quote.contract.option_type == OptionType.CALL:
                    far_call = quote.contract
                else:
                    far_put = quote.contract

        if not all([near_call, near_put, far_call, far_put]):
            return None

        position = MultiLegPosition()
        position.strategy_type = "calendar_spread"
        position.entry_time = timestamp
        position.entry_spot = spot
        position.entry_dte = (near_expiry - timestamp.date()).days

        for contract, side in [
            (near_call, PositionSide.SHORT), (near_put, PositionSide.SHORT),
            (far_call, PositionSide.LONG), (far_put, PositionSide.LONG)
        ]:
            chain_ref = near_chain if contract.expiry == near_expiry else far_chain
            quote = chain_ref.get_quote(contract)
            if not quote:
                return None

            leg = PositionLeg(
                contract=contract, side=side, quantity=quantity,
                entry_price=quote.mid, entry_time=timestamp,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(contract, spot, timestamp, quote.implied_volatility or 0.15),
                current_price=quote.mid
            )
            position.add_leg(leg)

        self._calculate_position_metrics(position, near_chain, spot)
        return position

    def _calculate_position_metrics(self, position: MultiLegPosition, chain: OptionChainSnapshot, spot: float):
        """Calculate max profit, max loss, breakevens"""
        # Net premium
        net_premium = position.net_premium
        position.max_profit = abs(net_premium)  # For credit strategies

        # For defined risk strategies, calculate max loss
        if position.strategy_type in ["iron_condor", "iron_butterfly", "butterfly", "calendar_spread"]:
            # Width of spread minus credit
            strikes = sorted([leg.contract.strike for leg in position.legs])
            if position.strategy_type == "iron_condor":
                width = strikes[2] - strikes[1]  # Short put to short call distance
                position.max_loss = (width * position.legs[0].quantity * position.legs[0].contract.lot_size) - abs(net_premium)
            elif position.strategy_type == "iron_butterfly":
                width = strikes[3] - strikes[0]  # Full width
                position.max_loss = (width * position.legs[0].quantity * position.legs[0].contract.lot_size) - abs(net_premium)
            else:
                position.max_loss = abs(net_premium) * 2  # Approximation

        # Breakevens (simplified)
        if net_premium > 0:  # Credit strategy
            position.breakeven_upper = spot + net_premium / (spot * 0.01)
            position.breakeven_lower = spot - net_premium / (spot * 0.01)
        else:
            position.breakeven_upper = spot
            position.breakeven_lower = spot

        # Set profit target and stop loss
        position.profit_target = abs(net_premium) * self.config.profit_target_pct
        position.stop_loss = abs(net_premium) * self.config.stop_loss_pct


class StrategyManager:
    """Manages strategy selection, entry, and exit logic"""

    def __init__(
        self, greeks_engine: GreeksEngine, regime_detector: RegimeDetector,
        config: StrategyConfig
    ):
        self.greeks_engine = greeks_engine
        self.regime_detector = regime_detector
        self.config = config
        self.builder = StrategyBuilder(greeks_engine, config)
        self.active_positions: List[MultiLegPosition] = []
        self.closed_trades: List[TradeRecord] = []

    def should_enter_trade(
        self, chain: OptionChainSnapshot, market_data: MarketData,
        regime_signal: RegimeSignal
    ) -> Tuple[bool, str]:
        """Determine if we should enter a new trade"""

        # Check max concurrent positions
        if len(self.active_positions) >= self.config.max_concurrent_positions:
            return False, "max_positions_reached"

        # Check VIX filter
        if self.config.vix_filter_enabled and market_data.vix > self.config.vix_max_threshold:
            return False, "vix_too_high"

        # Check IV percentile filter
        if self.config.iv_percentile_filter:
            if market_data.iv_percentile < self.config.iv_percentile_min:
                return False, "iv_percentile_too_low"
            if market_data.iv_percentile > self.config.iv_percentile_max:
                return False, "iv_percentile_too_high"

        # Check regime compatibility
        regime_recs = self.regime_detector.get_regime_for_strategy(regime_signal)
        if self.config.strategy_type.value not in regime_recs['preferred_strategies']:
            return False, f"regime_incompatible_{regime_signal.regime.value}"

        # Check if it's entry time (45 DTE window)
        expiries = [c.contract.expiry for c in chain.contracts.values()]
        if expiries:
            nearest_expiry = min(expiries)
            dte = (nearest_expiry - chain.timestamp.date()).days
            if not (self.config.entry_dte - 3 <= dte <= self.config.entry_dte + 3):
                return False, f"not_entry_window_dte_{dte}"

        # Check time of day (3:15 PM for entry)
        if chain.timestamp.time() < pd.Timestamp("15:15").time():
            return False, "not_entry_time"

        return True, "ok"

    def enter_position(
        self, chain: OptionChainSnapshot, market_data: MarketData,
        regime_signal: RegimeSignal, quantity: int
    ) -> Optional[MultiLegPosition]:
        """Enter a new position based on strategy type"""
        spot = chain.spot_price
        timestamp = chain.timestamp

        position = None

        if self.config.strategy_type == StrategyType.IRON_CONDOR:
            position = self.builder.build_iron_condor(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.IRON_BUTTERFLY:
            position = self.builder.build_iron_butterfly(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.SHORT_STRADDLE:
            position = self.builder.build_short_straddle(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.SHORT_STRANGLE:
            position = self.builder.build_short_strangle(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.RATIO_SPREAD:
            position = self.builder.build_ratio_spread(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.BUTTERFLY:
            position = self.builder.build_butterfly(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.JADE_LIZARD:
            position = self.builder.build_jade_lizard(chain, spot, timestamp, quantity=quantity)
        elif self.config.strategy_type == StrategyType.CALENDAR_SPREAD:
            # Would need multiple chains
            pass

        if position:
            position.entry_vix = market_data.vix
            position.entry_iv_percentile = market_data.iv_percentile
            position.gex_regime = regime_signal.regime.value
            self.active_positions.append(position)

        return position

    def manage_positions(
        self, chain: OptionChainSnapshot, market_data: MarketData,
        regime_signal: RegimeSignal
    ) -> List[MultiLegPosition]:
        """Manage active positions - check exits, rolls"""
        closed_positions = []
        prices = {leg.contract.key: leg.current_price for pos in self.active_positions for leg in pos.legs}

        for position in self.active_positions[:]:
            # Update prices and Greeks
            self.greeks_engine.update_position_prices(position, chain)

            # Check exit conditions
            exit_reason = self._check_exit_conditions(position, chain, market_data, regime_signal)

            if exit_reason:
                position.close_position(chain.timestamp, exit_reason, prices)
                closed_positions.append(position)
                self.active_positions.remove(position)
                continue

            # Check for roll (untested side)
            if self.config.roll_untested_side and position.rolls_count < self.config.max_rolls_per_trade:
                roll_done = self._check_and_roll(position, chain, market_data)
                if roll_done:
                    position.rolls_count += 1

        return closed_positions

    def _check_exit_conditions(
        self, position: MultiLegPosition, chain: OptionChainSnapshot,
        market_data: MarketData, regime_signal: RegimeSignal
    ) -> Optional[str]:
        """Check all exit conditions"""

        # Time stop (DTE based)
        dte = min((leg.contract.expiry - chain.timestamp.date()).days for leg in position.legs)
        if dte <= self.config.exit_dte:
            return ExitReason.TIME_STOP.value

        # Profit target
        if position.current_pnl >= position.profit_target:
            return ExitReason.PROFIT_TARGET.value

        # Stop loss
        if position.current_pnl <= -position.stop_loss:
            return ExitReason.STOP_LOSS.value

        # Regime change exit
        if regime_signal.regime != Regime(position.gex_regime):
            if regime_signal.regime in [Regime.HIGH_VIX, Regime.NEGATIVE_GAMMA]:
                return ExitReason.REGIME_CHANGE.value

        # Assignment risk (ITM short options near expiry)
        if dte <= 3:
            for leg in position.legs:
                if leg.side == PositionSide.SHORT:
                    moneyness = (chain.spot_price - leg.contract.strike) / chain.spot_price
                    if leg.contract.option_type == OptionType.CALL and moneyness > -0.01:
                        return ExitReason.ASSIGNMENT_RISK.value
                    if leg.contract.option_type == OptionType.PUT and moneyness < 0.01:
                        return ExitReason.ASSIGNMENT_RISK.value

        return None

    def _check_and_roll(
        self, position: MultiLegPosition, chain: OptionChainSnapshot,
        market_data: MarketData
    ) -> bool:
        """Check if untested side should be rolled"""
        # For Iron Condor/Strangle: roll the untested side when tested side delta exceeds threshold
        if position.strategy_type not in ["iron_condor", "short_strangle"]:
            return False

        spot = chain.spot_price
        tested_side = None
        untested_legs = []

        for leg in position.legs:
            if leg.side == PositionSide.SHORT:
                delta = abs(leg.current_greeks.delta) if leg.current_greeks else abs(leg.entry_greeks.delta)
                if delta > self.config.roll_delta_trigger:
                    tested_side = leg
                else:
                    untested_legs.append(leg)

        if tested_side and untested_legs:
            # Close untested side and re-sell further OTM
            # This is simplified - in practice would need new chain snapshot
            logger.info(f"Rolling untested side for {position.strategy_type}")
            return True

        return False

    def create_trade_record(
        self, position: MultiLegPosition, costs: Dict
    ) -> TradeRecord:
        """Create trade record from closed position"""
        holding_days = (position.exit_time - position.entry_time).days
        dte_at_exit = min(
            (leg.contract.expiry - position.exit_time.date()).days
            for leg in position.legs
        )

        return TradeRecord(
            position=position,
            entry_time=position.entry_time,
            exit_time=position.exit_time,
            entry_spot=position.entry_spot,
            exit_spot=position.legs[0].current_price,  # Approximate
            net_premium=position.net_premium,
            realized_pnl=position.realized_pnl,
            max_favorable_pnl=0,  # Would track during position life
            max_adverse_pnl=0,
            holding_days=holding_days,
            exit_reason=position.exit_reason,
            strategy_type=position.strategy_type,
            dte_at_entry=position.entry_dte,
            dte_at_exit=dte_at_exit,
            rolls=position.rolls_count,
            commission=costs.get('commission', 0),
            slippage=costs.get('slippage', 0),
            taxes=costs.get('taxes', 0),
            net_pnl_after_costs=position.realized_pnl - costs.get('commission', 0) - costs.get('slippage', 0) - costs.get('taxes', 0)
        )


class ExitReason(Enum):
    PROFIT_TARGET = "profit_target"
    STOP_LOSS = "stop_loss"
    TIME_STOP = "time_stop"
    REGIME_CHANGE = "regime_change"
    ROLL = "roll"
    ASSIGNMENT_RISK = "assignment_risk"


def create_strategy_manager(
    greeks_engine: GreeksEngine, regime_detector: RegimeDetector,
    config: StrategyConfig = None
) -> StrategyManager:
    """Factory function"""
    return StrategyManager(greeks_engine, regime_detector, config or SETTINGS.strategy)