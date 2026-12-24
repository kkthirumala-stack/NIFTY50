"""
Advanced Position Sizing Module
Implements Kelly Criterion, Fractional Kelly, VIX Parity, Fixed Risk, and Hybrid approaches
"""
import numpy as np
import pandas as pd
from datetime import datetime, date
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass
from enum import Enum
import logging

from ..config.models import TradeRecord, MultiLegPosition
from ..config.settings import SETTINGS, RiskConfig

logger = logging.getLogger(__name__)


class SizingMethod(Enum):
    FIXED_RISK = "fixed_risk"
    KELLY = "kelly"
    HALF_KELLY = "half_kelly"
    QUARTER_KELLY = "quarter_kelly"
    VIX_PARITY = "vix_parity"
    VOLATILITY_PARITY = "volatility_parity"
    HYBRID = "hybrid"
    FIXED_LOTS = "fixed_lots"


@dataclass
class SizingParams:
    """Parameters for position sizing calculation"""
    method: SizingMethod = SizingMethod.QUARTER_KELLY
    capital: float = 10_00_000
    max_risk_per_trade: float = 0.02
    max_portfolio_risk: float = 0.10
    kelly_fraction: float = 0.25
    baseline_vix: float = 14.0
    min_lots: int = 1
    max_lots: int = 10
    lot_size: int = 65
    margin_per_lot: float = 1_50_000
    margin_buffer: float = 0.30
    win_rate: float = 0.60
    avg_win: float = 5000
    avg_loss: float = 4000
    current_vix: float = 15.0
    current_drawdown: float = 0.0
    max_drawdown_limit: float = 0.15
    correlation_adjustment: float = 1.0


@dataclass
class SizingResult:
    """Result of position sizing calculation"""
    lots: int
    risk_amount: float
    risk_pct: float
    margin_required: float
    margin_pct: float
    method_used: SizingMethod
    kelly_fraction: float
    vix_multiplier: float
    drawdown_multiplier: float
    correlation_multiplier: float
    final_multiplier: float
    warnings: List[str]


class KellyCalculator:
    """Kelly Criterion calculations with various fractions"""

    @staticmethod
    def full_kelly(win_rate: float, avg_win: float, avg_loss: float) -> float:
        """Calculate full Kelly fraction"""
        if avg_loss <= 0:
            return 0.0
        b = avg_win / avg_loss  # Win/loss ratio
        p = win_rate
        q = 1 - p
        f = (b * p - q) / b
        return max(0, f)

    @staticmethod
    def fractional_kelly(win_rate: float, avg_win: float, avg_loss: float, fraction: float = 0.25) -> float:
        """Calculate fractional Kelly"""
        full = KellyCalculator.full_kelly(win_rate, avg_win, avg_loss)
        return full * fraction

    @staticmethod
    def kelly_from_trades(trades: List[TradeRecord], fraction: float = 0.25) -> float:
        """Calculate Kelly from historical trades"""
        if not trades:
            return 0.0

        wins = [t for t in trades if t.win]
        losses = [t for t in trades if not t.win]

        if not wins or not losses:
            return 0.0

        win_rate = len(wins) / len(trades)
        avg_win = np.mean([t.net_pnl_after_costs for t in wins])
        avg_loss = abs(np.mean([t.net_pnl_after_costs for t in losses]))

        return KellyCalculator.fractional_kelly(win_rate, avg_win, avg_loss, fraction)

    @staticmethod
    def rolling_kelly(trades: List[TradeRecord], window: int = 50, fraction: float = 0.25) -> pd.Series:
        """Calculate rolling Kelly fraction"""
        if len(trades) < window:
            return pd.Series([0.0] * len(trades))

        kelly_values = []
        for i in range(len(trades)):
            if i < window:
                kelly_values.append(0.0)
            else:
                window_trades = trades[i-window:i]
                kelly = KellyCalculator.kelly_from_trades(window_trades, fraction)
                kelly_values.append(kelly)

        return pd.Series(kelly_values, index=range(len(trades)))


class VIXParitySizer:
    """VIX Parity position sizing - adjust size based on VIX level"""

    def __init__(self, baseline_vix: float = 14.0, min_mult: float = 0.5, max_mult: float = 1.5):
        self.baseline_vix = baseline_vix
        self.min_mult = min_mult
        self.max_mult = max_mult

    def get_multiplier(self, current_vix: float) -> float:
        """Calculate VIX parity multiplier"""
        if current_vix <= 0:
            return 1.0

        multiplier = self.baseline_vix / current_vix
        return np.clip(multiplier, self.min_mult, self.max_mult)

    def get_vix_regime(self, current_vix: float) -> str:
        """Classify VIX regime"""
        if current_vix < 12:
            return "COMPLACENT"
        elif current_vix < 16:
            return "NORMAL_LOW"
        elif current_vix < 22:
            return "NORMAL_HIGH"
        elif current_vix < 30:
            return "ELEVATED"
        else:
            return "CRISIS"


class VolatilityParitySizer:
    """Volatility Parity sizing using realized volatility"""

    def __init__(self, target_vol: float = 0.15, lookback: int = 20):
        self.target_vol = target_vol
        self.lookback = lookback

    def get_multiplier(self, realized_vol: float) -> float:
        """Calculate vol parity multiplier"""
        if realized_vol <= 0:
            return 1.0
        return np.clip(self.target_vol / realized_vol, 0.5, 2.0)


class DrawdownController:
    """Drawdown-based position size reduction"""

    def __init__(
        self, max_drawdown: float = 0.15,
        reduce_at: float = 0.05, halve_at: float = 0.10, stop_at: float = 0.15
    ):
        self.max_drawdown = max_drawdown
        self.reduce_at = reduce_at
        self.halve_at = halve_at
        self.stop_at = stop_at

    def get_multiplier(self, current_drawdown: float) -> float:
        """Calculate drawdown multiplier"""
        if current_drawdown <= self.reduce_at:
            return 1.0
        elif current_drawdown <= self.halve_at:
            # Linear reduction from 1.0 to 0.5
            progress = (current_drawdown - self.reduce_at) / (self.halve_at - self.reduce_at)
            return 1.0 - 0.5 * progress
        elif current_drawdown <= self.stop_at:
            # Linear reduction from 0.5 to 0.0
            progress = (current_drawdown - self.halve_at) / (self.stop_at - self.halve_at)
            return 0.5 - 0.5 * progress
        else:
            return 0.0


class MarginCalculator:
    """Calculate margin requirements for multi-leg positions"""

    def __init__(self, lot_size: int = 65):
        self.lot_size = lot_size

    def calculate_span_margin(self, position: MultiLegPosition, spot: float) -> float:
        """Simplified SPAN margin calculation"""
        # For defined risk strategies, margin ≈ max loss + premium
        # For undefined risk, use SPAN calculator (simplified here)

        if position.strategy_type in ["iron_condor", "iron_butterfly", "butterfly"]:
            # Defined risk: margin = max loss of spread
            return position.max_loss * 1.1  # 10% buffer

        elif position.strategy_type in ["short_straddle", "short_strangle"]:
            # Undefined risk: simplified SPAN
            # Approximate: 3 * ATM straddle premium for short straddle
            total_premium = abs(position.net_premium)
            return max(total_premium * 5, position.max_loss) * 1.2

        elif position.strategy_type in ["ratio_spread"]:
            # Ratio spread margin
            return position.max_loss * 1.3

        else:
            return position.max_loss * 1.2

    def calculate_exposure_margin(self, position: MultiLegPosition, spot: float) -> float:
        """Exposure margin (typically 3% of notional for short options)"""
        short_notional = 0
        for leg in position.legs:
            if leg.side.value == -1:  # Short
                short_notional += leg.current_price * leg.quantity * leg.contract.lot_size

        return short_notional * 0.03

    def total_margin(self, position: MultiLegPosition, spot: float) -> float:
        """Total margin required"""
        span = self.calculate_span_margin(position, spot)
        exposure = self.calculate_exposure_margin(position, spot)
        return span + exposure


class PositionSizer:
    """Main position sizing engine combining all methods"""

    def __init__(self, config: RiskConfig = None):
        self.config = config or SETTINGS.risk
        self.kelly = KellyCalculator()
        self.vix_parity = VIXParitySizer(self.config.baseline_vix)
        self.vol_parity = VolatilityParitySizer()
        self.drawdown_ctrl = DrawdownController(self.config.max_drawdown_pct)
        self.margin_calc = MarginCalculator(self.config.lot_size)
        self.trade_history: List[TradeRecord] = []

    def update_history(self, trades: List[TradeRecord]):
        """Update trade history for Kelly calculation"""
        self.trade_history = trades[-500:]  # Keep last 500 trades

    def calculate_size(
        self, position: MultiLegPosition, spot: float,
        current_vix: float, current_drawdown: float,
        realized_vol: float = 0.15,
        correlation_adj: float = 1.0,
        method: SizingMethod = None
    ) -> SizingResult:
        """Calculate a risk- and margin-constrained position size.

        A zero-lot result means the trade does not satisfy the configured
        risk/margin constraints. Never force a minimum lot past either cap.
        """
        method = method or (
            SizingMethod.QUARTER_KELLY
            if self.config.kelly_fraction > 0 else SizingMethod.FIXED_RISK
        )
        warnings: List[str] = []

        inputs = {
            "spot": spot,
            "current_vix": current_vix,
            "current_drawdown": current_drawdown,
            "realized_vol": realized_vol,
            "correlation_adj": correlation_adj,
            "capital": self.config.capital,
        }
        for name, value in inputs.items():
            if not np.isfinite(value):
                raise ValueError(f"{name} must be a finite number")
        if spot <= 0 or self.config.capital <= 0:
            raise ValueError("spot and capital must be greater than zero")
        if current_vix < 0 or realized_vol < 0:
            raise ValueError("VIX and realized volatility cannot be negative")
        if not 0 <= current_drawdown <= 1:
            raise ValueError("current_drawdown must be between 0 and 1")
        if not 0 <= correlation_adj <= 1:
            raise ValueError("correlation_adj must be between 0 and 1")
        for name in ("max_risk_per_trade_pct", "max_portfolio_risk_pct"):
            limit = float(getattr(self.config, name))
            if not np.isfinite(limit) or not 0 <= limit <= 1:
                raise ValueError(f"{name} must be between 0 and 1")

        margin_required = float(self.margin_calc.total_margin(position, spot))
        if not np.isfinite(margin_required) or margin_required < 0:
            raise ValueError("calculated margin must be finite and non-negative")
        margin_buffer_pct = float(self.config.margin_buffer_pct)
        if not np.isfinite(margin_buffer_pct) or margin_buffer_pct < 0:
            raise ValueError("margin_buffer_pct must be finite and non-negative")
        margin_per_lot = margin_required * (1 + margin_buffer_pct)

        try:
            risk_per_lot = float(position.max_loss)
        except (TypeError, ValueError):
            risk_per_lot = float("nan")
        if not np.isfinite(risk_per_lot) or risk_per_lot <= 0:
            warnings.append(
                "Sizing blocked: position has no finite, positive max_loss. "
                "Define and validate strategy risk before sizing."
            )
            return SizingResult(
                lots=0, risk_amount=0.0, risk_pct=0.0,
                margin_required=0.0, margin_pct=0.0,
                method_used=method, kelly_fraction=0.0,
                vix_multiplier=1.0, drawdown_multiplier=1.0,
                correlation_multiplier=correlation_adj,
                final_multiplier=1.0, warnings=warnings
            )

        if method == SizingMethod.FIXED_RISK:
            risk_budget = self.config.capital * self.config.max_risk_per_trade_pct
            lots = int(risk_budget / risk_per_lot)

        elif method in [SizingMethod.KELLY, SizingMethod.HALF_KELLY, SizingMethod.QUARTER_KELLY]:
            fraction = {
                SizingMethod.KELLY: 1.0,
                SizingMethod.HALF_KELLY: 0.5,
                SizingMethod.QUARTER_KELLY: 0.25
            }[method]
            if len(self.trade_history) >= 20:
                win_rate = sum(1 for t in self.trade_history if t.win) / len(self.trade_history)
                wins = [t for t in self.trade_history if t.win]
                losses = [t for t in self.trade_history if not t.win]
                avg_win = np.mean([t.net_pnl_after_costs for t in wins]) if wins else 5000
                avg_loss = abs(np.mean([t.net_pnl_after_costs for t in losses])) if losses else 4000
            else:
                win_rate, avg_win, avg_loss = 0.60, 5000, 4000
                warnings.append(
                    "Kelly sizing uses fallback assumptions because fewer than "
                    "20 completed trades are available."
                )
            kelly_f = self.kelly.fractional_kelly(win_rate, avg_win, avg_loss, fraction)
            lots = int((self.config.capital * kelly_f) / risk_per_lot)

        elif method == SizingMethod.VIX_PARITY:
            denominator = self.config.margin_per_lot * (1 + margin_buffer_pct)
            if not np.isfinite(denominator) or denominator <= 0:
                raise ValueError("margin_per_lot must be finite and greater than zero")
            base_lots = self.config.capital / denominator
            vix_mult = self.vix_parity.get_multiplier(current_vix)
            lots = int(base_lots * vix_mult)

        elif method == SizingMethod.HYBRID:
            if len(self.trade_history) >= 20:
                win_rate = sum(1 for t in self.trade_history if t.win) / len(self.trade_history)
                wins = [t for t in self.trade_history if t.win]
                losses = [t for t in self.trade_history if not t.win]
                avg_win = np.mean([t.net_pnl_after_costs for t in wins]) if wins else 5000
                avg_loss = abs(np.mean([t.net_pnl_after_costs for t in losses])) if losses else 4000
            else:
                win_rate, avg_win, avg_loss = 0.60, 5000, 4000
                warnings.append(
                    "Hybrid sizing uses fallback Kelly assumptions because fewer "
                    "than 20 completed trades are available."
                )
            kelly_f = self.kelly.fractional_kelly(win_rate, avg_win, avg_loss, 0.25)
            kelly_risk = self.config.capital * kelly_f
            vix_mult = self.vix_parity.get_multiplier(current_vix)
            dd_mult = self.drawdown_ctrl.get_multiplier(current_drawdown)
            corr_mult = correlation_adj
            final_mult = vix_mult * dd_mult * corr_mult
            lots = int((kelly_risk * final_mult) / risk_per_lot)

        else:
            lots = int(self.config.min_lots)

        raw_max_lots = float(self.config.max_lots)
        raw_min_lots = float(self.config.min_lots)
        if (not np.isfinite(raw_min_lots) or not np.isfinite(raw_max_lots)
            or not raw_min_lots.is_integer() or not raw_max_lots.is_integer()):
            raise ValueError("lot limits must be finite whole numbers")
        max_lots = int(raw_max_lots)
        min_lots = int(raw_min_lots)
        if min_lots < 1 or max_lots < min_lots:
            raise ValueError("lot limits must satisfy 1 <= min_lots <= max_lots")
        requested_lots = max(0, min(int(lots), max_lots))
        if 0 < requested_lots < min_lots:
            requested_lots = 0
            warnings.append("Calculated size is below min_lots; no position will be opened.")

        max_allowed_margin = self.config.capital * self.config.max_portfolio_risk_pct
        if not np.isfinite(max_allowed_margin) or max_allowed_margin < 0:
            raise ValueError("max_portfolio_risk_pct must produce a non-negative finite limit")
        if margin_per_lot > 0:
            affordable_lots = int(max_allowed_margin // margin_per_lot)
            allowed_lots = min(requested_lots, affordable_lots)
        else:
            allowed_lots = requested_lots

        if allowed_lots < requested_lots:
            warnings.append(
                f"Reduced size from {requested_lots} to {allowed_lots} lot(s) "
                "to respect the portfolio margin limit."
            )
        if 0 < allowed_lots < min_lots:
            allowed_lots = 0
            warnings.append("Margin limit cannot fund the configured minimum lot; trade blocked.")

        # Recompute all displayed values from the final allowed lot count.
        lots = int(allowed_lots)
        total_margin = margin_per_lot * lots
        risk_amount = risk_per_lot * lots
        risk_pct = risk_amount / self.config.capital
        margin_pct = total_margin / self.config.capital

        return SizingResult(
            lots=lots,
            risk_amount=risk_amount,
            risk_pct=risk_pct,
            margin_required=total_margin,
            margin_pct=margin_pct,
            method_used=method,
            kelly_fraction=kelly_f if "kelly_f" in locals() else 0.0,
            vix_multiplier=vix_mult if "vix_mult" in locals() else 1.0,
            drawdown_multiplier=dd_mult if "dd_mult" in locals() else 1.0,
            correlation_multiplier=corr_mult if "corr_mult" in locals() else 1.0,
            final_multiplier=final_mult if "final_mult" in locals() else 1.0,
            warnings=warnings
        )

    def calculate_kelly_metrics(self) -> Dict:
        """Calculate current Kelly metrics from history"""
        if len(self.trade_history) < 20:
            return {'kelly_fraction': 0, 'half_kelly': 0, 'quarter_kelly': 0, 'win_rate': 0, 'avg_win': 0, 'avg_loss': 0}

        wins = [t for t in self.trade_history if t.win]
        losses = [t for t in self.trade_history if not t.win]

        win_rate = len(wins) / len(self.trade_history)
        avg_win = np.mean([t.net_pnl_after_costs for t in wins]) if wins else 0
        avg_loss = abs(np.mean([t.net_pnl_after_costs for t in losses])) if losses else 0

        full_kelly = self.kelly.full_kelly(win_rate, avg_win, avg_loss)

        return {
            'full_kelly': full_kelly,
            'half_kelly': full_kelly * 0.5,
            'quarter_kelly': full_kelly * 0.25,
            'win_rate': win_rate,
            'avg_win': avg_win,
            'avg_loss': avg_loss,
            'profit_factor': (avg_win * win_rate) / (avg_loss * (1 - win_rate)) if avg_loss > 0 else 0,
            'expectancy': win_rate * avg_win - (1 - win_rate) * avg_loss
        }


def create_position_sizer(config: RiskConfig = None) -> PositionSizer:
    """Factory function"""
    return PositionSizer(config)