"""
Core data models for Nifty Quantitative Options Framework
"""
from dataclasses import dataclass, field
from datetime import datetime, date
from typing import Optional, Dict, List, Any
from enum import Enum
import numpy as np


class OptionType(Enum):
    CALL = "CE"
    PUT = "PE"


class PositionSide(Enum):
    LONG = 1
    SHORT = -1


@dataclass
class OptionContract:
    symbol: str
    expiry: date
    strike: float
    option_type: OptionType
    lot_size: int = 75

    @property
    def key(self) -> str:
        return f"{self.symbol}_{self.expiry}_{self.strike}_{self.option_type.value}"

    def __hash__(self):
        return hash(self.key)

    def __eq__(self, other):
        if not isinstance(other, OptionContract):
            return False
        return self.key == other.key


@dataclass
class OptionQuote:
    contract: OptionContract
    timestamp: datetime
    open: float
    high: float
    low: float
    close: float
    volume: int
    open_interest: int
    implied_volatility: Optional[float] = None
    delta: Optional[float] = None
    gamma: Optional[float] = None
    theta: Optional[float] = None
    vega: Optional[float] = None
    vanna: Optional[float] = None
    charm: Optional[float] = None
    bid: Optional[float] = None
    ask: Optional[float] = None

    @property
    def mid(self) -> float:
        if self.bid is not None and self.ask is not None:
            return (self.bid + self.ask) / 2
        return self.close

    @property
    def spread(self) -> float:
        if self.bid is not None and self.ask is not None:
            return self.ask - self.bid
        return 0.0

    @property
    def spread_pct(self) -> float:
        if self.mid > 0:
            return self.spread / self.mid
        return 0.0


@dataclass
class OptionChainSnapshot:
    timestamp: datetime
    spot_price: float
    contracts: Dict[str, OptionQuote] = field(default_factory=dict)
    india_vix: Optional[float] = None
    atm_strike: Optional[float] = None

    def get_quote(self, contract: OptionContract) -> Optional[OptionQuote]:
        return self.contracts.get(contract.key)

    def get_strikes(self) -> List[float]:
        strikes = set()
        for contract in self.contracts.keys():
            parts = contract.split("_")
            if len(parts) >= 3:
                strikes.add(float(parts[2]))
        return sorted(strikes)

    def get_atm_strike(self) -> float:
        if self.atm_strike is not None:
            return self.atm_strike
        strikes = self.get_strikes()
        if not strikes:
            return round(self.spot_price / 50) * 50
        return min(strikes, key=lambda x: abs(x - self.spot_price))


@dataclass
class Greeks:
    delta: float = 0.0
    gamma: float = 0.0
    theta: float = 0.0
    vega: float = 0.0
    rho: float = 0.0
    vomma: float = 0.0
    charm: float = 0.0
    vanna: float = 0.0

    def __add__(self, other: "Greeks") -> "Greeks":
        return Greeks(
            delta=self.delta + other.delta,
            gamma=self.gamma + other.gamma,
            theta=self.theta + other.theta,
            vega=self.vega + other.vega,
            rho=self.rho + other.rho,
            vomma=self.vomma + other.vomma,
            charm=self.charm + other.charm,
            vanna=self.vanna + other.vanna,
        )

    def __mul__(self, scalar: float) -> "Greeks":
        return Greeks(
            delta=self.delta * scalar,
            gamma=self.gamma * scalar,
            theta=self.theta * scalar,
            vega=self.vega * scalar,
            rho=self.rho * scalar,
            vomma=self.vomma * scalar,
            charm=self.charm * scalar,
            vanna=self.vanna * scalar,
        )


@dataclass
class PositionLeg:
    contract: OptionContract
    side: PositionSide
    quantity: int
    entry_price: float
    entry_time: datetime
    entry_greeks: Optional[Greeks] = None
    current_price: float = 0.0
    current_greeks: Optional[Greeks] = None
    exit_price: Optional[float] = None
    exit_time: Optional[datetime] = None
    exit_reason: Optional[str] = None

    @property
    def pnl(self) -> float:
        if self.exit_price is not None:
            price_diff = self.exit_price - self.entry_price
        else:
            price_diff = self.current_price - self.entry_price
        return price_diff * self.side.value * self.quantity * self.contract.lot_size

    @property
    def unrealized_pnl(self) -> float:
        price_diff = self.current_price - self.entry_price
        return price_diff * self.side.value * self.quantity * self.contract.lot_size

    @property
    def realized_pnl(self) -> float:
        if self.exit_price is not None:
            price_diff = self.exit_price - self.entry_price
            return price_diff * self.side.value * self.quantity * self.contract.lot_size
        return 0.0

    @property
    def notional(self) -> float:
        return self.current_price * self.quantity * self.contract.lot_size


@dataclass
class MultiLegPosition:
    legs: List[PositionLeg] = field(default_factory=list)
    entry_time: Optional[datetime] = None
    exit_time: Optional[datetime] = None
    strategy_type: str = ""
    entry_dte: int = 0
    target_dte: int = 0
    entry_spot: float = 0.0
    entry_vix: float = 0.0
    entry_iv_percentile: float = 0.0
    gex_regime: str = ""
    max_profit: float = 0.0
    max_loss: float = 0.0
    breakeven_upper: float = 0.0
    breakeven_lower: float = 0.0
    profit_target: float = 0.0
    stop_loss: float = 0.0
    rolls_count: int = 0
    is_closed: bool = False
    exit_reason: Optional[str] = None

    def add_leg(self, leg: PositionLeg):
        self.legs.append(leg)
        if self.entry_time is None or leg.entry_time < self.entry_time:
            self.entry_time = leg.entry_time

    @property
    def net_premium(self) -> float:
        return sum(leg.entry_price * leg.side.value * leg.quantity for leg in self.legs)

    @property
    def current_pnl(self) -> float:
        return sum(leg.pnl for leg in self.legs)

    @property
    def unrealized_pnl(self) -> float:
        return sum(leg.unrealized_pnl for leg in self.legs)

    @property
    def realized_pnl(self) -> float:
        return sum(leg.realized_pnl for leg in self.legs)

    @property
    def net_greeks(self) -> Greeks:
        total = Greeks()
        for leg in self.legs:
            greeks = leg.current_greeks or leg.entry_greeks
            if greeks:
                total += greeks * leg.side.value * leg.quantity
        return total

    @property
    def delta(self) -> float:
        return self.net_greeks.delta

    @property
    def gamma(self) -> float:
        return self.net_greeks.gamma

    @property
    def theta(self) -> float:
        return self.net_greeks.theta

    @property
    def vega(self) -> float:
        return self.net_greeks.vega

    def close_position(self, exit_time: datetime, exit_reason: str, prices: Dict[str, float]):
        self.exit_time = exit_time
        self.exit_reason = exit_reason
        self.is_closed = True
        for leg in self.legs:
            leg.exit_time = exit_time
            leg.exit_reason = exit_reason
            leg.exit_price = prices.get(leg.contract.key, leg.current_price)


@dataclass
class TradeRecord:
    position: MultiLegPosition
    entry_time: datetime
    exit_time: datetime
    entry_spot: float
    exit_spot: float
    net_premium: float
    realized_pnl: float
    max_favorable_pnl: float
    max_adverse_pnl: float
    holding_days: int
    exit_reason: str
    strategy_type: str
    dte_at_entry: int
    dte_at_exit: int
    rolls: int
    commission: float
    slippage: float
    taxes: float
    net_pnl_after_costs: float

    @property
    def return_pct(self) -> float:
        if self.net_premium != 0:
            return self.net_pnl_after_costs / abs(self.net_premium) * 100
        return 0.0

    @property
    def win(self) -> bool:
        return self.net_pnl_after_costs > 0


@dataclass
class MarketData:
    timestamp: datetime
    spot: float
    vix: float
    atm_iv: float
    iv_percentile: float
    gex_total: float
    gex_flip: float
    dex_total: float
    pcr: float
    fii_oi: float
    dii_oi: float
    regime: str = ""
    trend: str = ""
    realized_vol: float = 0.0


@dataclass
class BacktestResult:
    config_hash: str
    start_date: date
    end_date: date
    initial_capital: float
    final_capital: float
    total_return: float
    total_return_pct: float
    cagr: float
    sharpe_ratio: float
    sortino_ratio: float
    calmar_ratio: float
    max_drawdown: float
    max_drawdown_pct: float
    max_drawdown_duration: int
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate: float
    avg_win: float
    avg_loss: float
    profit_factor: float
    expectancy: float
    avg_holding_days: float
    best_trade: float
    worst_trade: float
    consecutive_wins: int
    consecutive_losses: int
    monthly_returns: Dict[str, float]
    yearly_returns: Dict[int, float]
    trades: List[TradeRecord] = field(default_factory=list)
    equity_curve: List[float] = field(default_factory=list)
    drawdown_curve: List[float] = field(default_factory=list)
    regime_performance: Dict[str, Dict] = field(default_factory=dict)
    strategy_params: Dict = field(default_factory=dict)

    def to_dict(self) -> Dict:
        return {
            "config_hash": self.config_hash,
            "period": f"{self.start_date} to {self.end_date}",
            "initial_capital": self.initial_capital,
            "final_capital": self.final_capital,
            "total_return": self.total_return,
            "total_return_pct": self.total_return_pct,
            "cagr": self.cagr,
            "sharpe_ratio": self.sharpe_ratio,
            "sortino_ratio": self.sortino_ratio,
            "calmar_ratio": self.calmar_ratio,
            "max_drawdown": self.max_drawdown,
            "max_drawdown_pct": self.max_drawdown_pct,
            "max_drawdown_duration": self.max_drawdown_duration,
            "total_trades": self.total_trades,
            "winning_trades": self.winning_trades,
            "losing_trades": self.losing_trades,
            "win_rate": self.win_rate,
            "avg_win": self.avg_win,
            "avg_loss": self.avg_loss,
            "profit_factor": self.profit_factor,
            "expectancy": self.expectancy,
            "avg_holding_days": self.avg_holding_days,
            "best_trade": self.best_trade,
            "worst_trade": self.worst_trade,
            "consecutive_wins": self.consecutive_wins,
            "consecutive_losses": self.consecutive_losses,
        }