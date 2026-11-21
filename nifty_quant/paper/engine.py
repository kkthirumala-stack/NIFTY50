"""
Paper Trading Engine
Simulates live trading with realistic fills, latency, and risk management
"""
import asyncio
import uuid
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Any, Callable
from dataclasses import dataclass, field
from enum import Enum
import logging
import random
from collections import deque

from ..config.models import (
    TradeRecord, MultiLegPosition, PositionLeg, PositionSide, 
    OptionContract, OptionType, OptionQuote, OptionChainSnapshot, Greeks
)
from ..config.settings import SETTINGS, StrategyConfig, RiskConfig
from ..bots.manager import BotConfig
from ..analytics.greeks import GreeksEngine
from ..analytics.regime import RegimeDetector
from ..strategies.factory import StrategyFactory
from ..risk.sizing import PositionSizer
from ..data.provider import DataManager, create_data_manager

logger = logging.getLogger(__name__)


class OrderStatus(Enum):
    PENDING = "pending"
    SUBMITTED = "submitted"
    PARTIAL = "partial"
    FILLED = "filled"
    REJECTED = "rejected"
    CANCELLED = "cancelled"


class OrderType(Enum):
    MARKET = "market"
    LIMIT = "limit"
    STOP = "stop"
    STOP_LIMIT = "stop_limit"


@dataclass
class Order:
    """Order representation"""
    order_id: str
    symbol: str
    contract: OptionContract
    side: PositionSide
    quantity: int
    order_type: OrderType
    limit_price: Optional[float] = None
    stop_price: Optional[float] = None
    status: OrderStatus = OrderStatus.PENDING
    filled_qty: int = 0
    avg_fill_price: float = 0.0
    created_at: datetime = field(default_factory=datetime.now)
    updated_at: datetime = field(default_factory=datetime.now)
    parent_order_id: Optional[str] = None  # For bracket orders
    tag: str = ""  # Strategy identifier


@dataclass
class Fill:
    """Order fill representation"""
    fill_id: str
    order_id: str
    symbol: str
    contract: OptionContract
    side: PositionSide
    quantity: int
    price: float
    timestamp: datetime
    commission: float = 0.0
    slippage: float = 0.0


@dataclass
class Account:
    """Paper trading account"""
    account_id: str
    cash: float
    initial_cash: float
    positions: Dict[str, MultiLegPosition] = field(default_factory=dict)
    orders: Dict[str, Order] = field(default_factory=dict)
    fills: List[Fill] = field(default_factory=list)
    daily_pnl: float = 0.0
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_equity: float = 0.0
    created_at: datetime = field(default_factory=datetime.now)
    
    @property
    def equity(self) -> float:
        """Current account equity"""
        position_value = sum(
            pos.current_pnl + pos.net_premium * pos.legs[0].quantity * pos.legs[0].contract.lot_size
            for pos in self.positions.values()
        ) if self.positions else 0
        return self.cash + position_value
    
    @property
    def unrealized_pnl(self) -> float:
        """Total unrealized P&L"""
        return sum(pos.unrealized_pnl for pos in self.positions.values())
    
    @property
    def realized_pnl(self) -> float:
        """Total realized P&L"""
        return sum(fill.price * fill.quantity * fill.contract.lot_size * (1 if fill.side == PositionSide.LONG else -1)
                   for fill in self.fills) - sum(f.commission for f in self.fills)


class SlippageModel:
    """Models realistic slippage for paper trading"""
    
    def __init__(
        self,
        base_slippage_bps: float = 1.0,
        volume_impact_factor: float = 0.1,
        spread_factor: float = 0.5
    ):
        self.base_slippage_bps = base_slippage_bps
        self.volume_impact_factor = volume_impact_factor
        self.spread_factor = spread_factor
    
    def calculate_slippage(
        self,
        quote: OptionQuote,
        quantity: int,
        side: PositionSide,
        lot_size: int = 75
    ) -> float:
        """Calculate slippage in price terms"""
        # Base slippage
        base_slip = quote.mid * self.base_slippage_bps / 10000
        
        # Volume impact
        notional = quote.mid * quantity * lot_size
        avg_volume = max(quote.volume, 1)
        volume_ratio = min((quantity * lot_size) / max(avg_volume, 1), 1.0)
        volume_impact = base_slip * volume_ratio * self.volume_impact_factor
        
        # Spread impact
        spread_impact = quote.spread * self.spread_factor if quote.spread > 0 else 0
        
        total_slippage = base_slip + volume_impact + spread_impact
        
        # Direction: buy pays more, sell receives less
        if side == PositionSide.LONG:
            return total_slippage
        else:
            return -total_slippage


class LatencySimulator:
    """Simulates network and exchange latency"""
    
    def __init__(
        self,
        base_latency_ms: float = 50,
        jitter_ms: float = 20,
        spike_probability: float = 0.01,
        spike_ms: float = 500
    ):
        self.base_latency_ms = base_latency_ms
        self.jitter_ms = jitter_ms
        self.spike_probability = spike_probability
        self.spike_ms = spike_ms
    
    def get_latency(self) -> float:
        """Get simulated latency in milliseconds"""
        latency = self.base_latency_ms + random.uniform(-self.jitter_ms, self.jitter_ms)
        latency = max(latency, 1)  # Minimum 1ms
        
        # Random spike
        if random.random() < self.spike_probability:
            latency += random.uniform(100, self.spike_ms)
        
        return latency


class PaperTradingEngine:
    """
    Paper trading engine with realistic simulation
    """
    
    def __init__(
        self,
        initial_cash: float = 10_00_000,
        data_manager: DataManager = None,
        greeks_engine: GreeksEngine = None,
        regime_detector: RegimeDetector = None,
        strategy_factory: StrategyFactory = None,
        position_sizer: PositionSizer = None,
        slippage_model: SlippageModel = None,
        latency_simulator: LatencySimulator = None,
        risk_config: RiskConfig = None
    ):
        self.account = Account(
            account_id=f"paper_{uuid.uuid4().hex[:8]}",
            cash=initial_cash,
            initial_cash=initial_cash,
            peak_equity=initial_cash
        )
        
        self.data_manager = data_manager or create_data_manager()
        self.greeks_engine = greeks_engine
        self.regime_detector = regime_detector
        self.strategy_factory = strategy_factory
        self.position_sizer = position_sizer
        self.risk_config = risk_config or SETTINGS.risk
        
        self.slippage_model = slippage_model or SlippageModel()
        self.latency_simulator = latency_simulator or LatencySimulator()
        
        # State
        self.running = False
        self.current_chain: Optional[OptionChainSnapshot] = None
        self.current_market_data = None
        self._task: Optional[asyncio.Task] = None
        
        # Callbacks
        self.on_fill: Optional[Callable[[Fill], None]] = None
        self.on_order_update: Optional[Callable[[Order], None]] = None
        self.on_position_update: Optional[Callable[[MultiLegPosition], None]] = None
        self.on_risk_alert: Optional[Callable[[str, Dict], None]] = None
        
        # History
        self.equity_curve: deque = deque(maxlen=10000)
        self.trade_log: List[TradeRecord] = []
        
        # Risk limits
        self.max_position_size = self.risk_config.max_lots
        self.max_daily_loss = self.risk_config.max_drawdown_pct
        self.max_portfolio_risk = self.risk_config.max_portfolio_risk_pct
    
    async def start(self):
        """Start the paper trading engine"""
        self.running = True
        self.account.peak_equity = self.account.equity
        self._task = asyncio.create_task(self._run_loop())
        logger.info(f"Paper trading engine started: {self.account.account_id}")
    
    async def stop(self):
        """Stop the engine"""
        self.running = False
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        logger.info("Paper trading engine stopped")
    
    async def _run_loop(self):
        """Main trading loop"""
        while self.running:
            try:
                await self._process_market_data()
                await self._manage_orders()
                await self._manage_positions()
                await self._check_risk_limits()
                await self._record_equity()
                await asyncio.sleep(1)  # 1 second loop
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Paper engine error: {e}")
                await asyncio.sleep(5)
    
    async def _process_market_data(self):
        """Fetch and process latest market data"""
        try:
            # Get latest chain for NIFTY
            expiries = self.data_manager.get_expiries("NIFTY", date.today(), date.today() + timedelta(days=60))
            target_expiry = min([e for e in expiries if e > date.today()])
            
            self.current_chain = self.data_manager.get_chain_at("NIFTY", target_expiry, datetime.now())
            
            # Update position prices
            for pos in self.account.positions.values():
                self.greeks_engine.update_position_prices(pos, self.current_chain)
                
        except Exception as e:
            logger.warning(f"Market data update failed: {e}")
    
    async def _manage_orders(self):
        """Process pending orders"""
        for order in list(self.account.orders.values()):
            if order.status in [OrderStatus.PENDING, OrderStatus.SUBMITTED]:
                await self._process_order(order)
    
    async def _process_order(self, order: Order):
        """Process a single order with latency and slippage"""
        # Simulate latency
        latency_ms = self.latency_simulator.get_latency()
        await asyncio.sleep(latency_ms / 1000)
        
        # Get current quote
        quote = self.current_chain.get_quote(order.contract) if self.current_chain else None
        if not quote:
            order.status = OrderStatus.REJECTED
            logger.warning(f"Order {order.order_id} rejected: no quote available")
            return
        
        # Determine fill price
        if order.order_type == OrderType.MARKET:
            # Market order fills at bid/ask with slippage
            if order.side == PositionSide.LONG:
                fill_price = quote.ask + self.slippage_model.calculate_slippage(quote, order.quantity, order.side)
            else:
                fill_price = quote.bid + self.slippage_model.calculate_slippage(quote, order.quantity, order.side)
        elif order.order_type == OrderType.LIMIT:
            # Limit order only fills if price is favorable
            if order.side == PositionSide.LONG and quote.ask <= order.limit_price:
                fill_price = min(order.limit_price, quote.ask)
            elif order.side == PositionSide.SHORT and quote.bid >= order.limit_price:
                fill_price = max(order.limit_price, quote.bid)
            else:
                return  # Not filled yet
        else:
            return
        
        # Calculate fill quantity (partial fill simulation)
        fill_qty = min(order.quantity - order.filled_qty, order.quantity)
        
        # Simulate partial fills for large orders
        if order.quantity > 5:
            fill_qty = random.randint(1, fill_qty)
        
        # Create fill
        fill = Fill(
            fill_id=f"fill_{uuid.uuid4().hex[:8]}",
            order_id=order.order_id,
            symbol=order.symbol,
            contract=order.contract,
            side=order.side,
            quantity=fill_qty,
            price=fill_price,
            timestamp=datetime.now(),
            commission=self._calculate_commission(fill_price, fill_qty, order.contract.lot_size),
            slippage=abs(fill_price - quote.mid)
        )
        
        # Update order
        order.filled_qty += fill_qty
        order.avg_fill_price = (
            (order.avg_fill_price * (order.filled_qty - fill_qty) + fill_price * fill_qty) 
            / order.filled_qty
        )
        order.updated_at = datetime.now()
        
        if order.filled_qty >= order.quantity:
            order.status = OrderStatus.FILLED
        else:
            order.status = OrderStatus.PARTIAL
        
        # Record fill
        self.account.fills.append(fill)
        
        # Update account cash
        notional = fill_price * fill_qty * order.contract.lot_size
        if order.side == PositionSide.LONG:
            self.account.cash -= notional + fill.commission
        else:
            self.account.cash += notional - fill.commission
        
        # Callbacks
        if self.on_fill:
            self.on_fill(fill)
        if self.on_order_update:
            self.on_order_update(order)
        
        logger.info(f"Fill: {order.symbol} {order.side.name} {fill_qty} @ {fill_price:.2f}")
    
    def _calculate_commission(self, price: float, qty: int, lot_size: int) -> float:
        """Calculate commission and taxes"""
        notional = price * qty * lot_size
        brokerage = SETTINGS.costs.brokerage_per_order
        stt = notional * SETTINGS.costs.stt_rate
        exchange = notional * SETTINGS.costs.exchange_charges_rate
        gst = (brokerage + exchange) * SETTINGS.costs.gst_rate
        sebi = notional * SETTINGS.costs.sebi_charges_rate
        stamp = notional * SETTINGS.costs.stamp_duty_rate
        return brokerage + stt + exchange + gst + sebi + stamp
    
    async def _manage_positions(self):
        """Update and manage open positions"""
        for pos_id, position in list(self.account.positions.items()):
            # Update Greeks
            if self.current_chain:
                self.greeks_engine.update_position_prices(position, self.current_chain)
            
            # Check exit conditions
            exit_reason = self._check_exit_conditions(position)
            if exit_reason:
                await self.close_position(position, exit_reason)
            
            # Callback
            if self.on_position_update:
                self.on_position_update(position)
    
    def _check_exit_conditions(self, position: MultiLegPosition) -> Optional[str]:
        """Check if position should be exited"""
        # Profit target
        if position.current_pnl >= position.profit_target:
            return "profit_target"
        
        # Stop loss
        if position.current_pnl <= -position.stop_loss:
            return "stop_loss"
        
        # Time stop (DTE)
        dte = min((leg.contract.expiry - date.today()).days for leg in position.legs)
        if dte <= 5:  # Exit at 5 DTE
            return "time_stop"
        
        # Assignment risk
        if dte <= 2:
            for leg in position.legs:
                if leg.side == PositionSide.SHORT:
                    # Check if ITM (simplified)
                    pass
        
        return None
    
    async def close_position(self, position: MultiLegPosition, reason: str):
        """Close a position by placing opposite orders"""
        logger.info(f"Closing position {position.strategy_type}: {reason}")
        
        for leg in position.legs:
            # Create closing order
            close_order = Order(
                order_id=f"close_{uuid.uuid4().hex[:8]}",
                symbol=leg.contract.symbol,
                contract=leg.contract,
                side=PositionSide.LONG if leg.side == PositionSide.SHORT else PositionSide.SHORT,
                quantity=leg.quantity,
                order_type=OrderType.MARKET,
                tag=f"close_{reason}"
            )
            
            self.account.orders[close_order.order_id] = close_order
        
        # Remove from positions (will be removed when fills complete)
        # For now, mark for closure
        position.exit_reason = reason
    
    async def _check_risk_limits(self):
        """Check portfolio risk limits"""
        equity = self.account.equity
        daily_loss = self.account.initial_cash - equity
        daily_loss_pct = daily_loss / self.account.initial_cash if self.account.initial_cash > 0 else 0
        
        # Update peak equity
        if equity > self.account.peak_equity:
            self.account.peak_equity = equity
        
        # Update max drawdown
        drawdown = (self.account.peak_equity - equity) / self.account.peak_equity if self.account.peak_equity > 0 else 0
        self.account.max_drawdown = max(self.account.max_drawdown, drawdown)
        
        # Daily loss limit
        if daily_loss_pct > self.max_daily_loss:
            if self.on_risk_alert:
                self.on_risk_alert("daily_loss_limit", {
                    "limit": self.max_daily_loss,
                    "current": daily_loss_pct,
                    "action": "stop_all"
                })
            await self.stop_all_trading()
    
    async def stop_all_trading(self):
        """Emergency stop all trading"""
        self.running = False
        # Cancel all pending orders
        for order in self.account.orders.values():
            if order.status in [OrderStatus.PENDING, OrderStatus.SUBMITTED]:
                order.status = OrderStatus.CANCELLED
        logger.warning("EMERGENCY STOP: All trading halted")
    
    async def _record_equity(self):
        """Record equity for curve"""
        self.equity_curve.append({
            'timestamp': datetime.now(),
            'equity': self.account.equity,
            'cash': self.account.cash,
            'unrealized_pnl': self.account.unrealized_pnl,
            'drawdown': (self.account.peak_equity - self.account.equity) / self.account.peak_equity if self.account.peak_equity > 0 else 0
        })
    
    # ============ Public API ============
    
    def place_order(
        self,
        symbol: str,
        contract: OptionContract,
        side: PositionSide,
        quantity: int,
        order_type: OrderType = OrderType.MARKET,
        limit_price: float = None,
        tag: str = ""
    ) -> Order:
        """Place a new order"""
        order = Order(
            order_id=f"ord_{uuid.uuid4().hex[:8]}",
            symbol=symbol,
            contract=contract,
            side=side,
            quantity=quantity,
            order_type=order_type,
            limit_price=limit_price,
            tag=tag
        )
        
        self.account.orders[order.order_id] = order
        order.status = OrderStatus.SUBMITTED
        
        if self.on_order_update:
            self.on_order_update(order)
        
        return order
    
    def cancel_order(self, order_id: str) -> bool:
        """Cancel a pending order"""
        if order_id in self.account.orders:
            order = self.account.orders[order_id]
            if order.status in [OrderStatus.PENDING, OrderStatus.SUBMITTED, OrderStatus.PARTIAL]:
                order.status = OrderStatus.CANCELLED
                if self.on_order_update:
                    self.on_order_update(order)
                return True
        return False
    
    def get_account_summary(self) -> Dict:
        """Get account summary"""
        return {
            "account_id": self.account.account_id,
            "cash": self.account.cash,
            "equity": self.account.equity,
            "unrealized_pnl": self.account.unrealized_pnl,
            "realized_pnl": self.account.realized_pnl,
            "total_pnl": self.account.total_pnl,
            "daily_pnl": self.account.daily_pnl,
            "max_drawdown": self.account.max_drawdown,
            "peak_equity": self.account.peak_equity,
            "open_positions": len(self.account.positions),
            "pending_orders": len([o for o in self.account.orders.values() if o.status in [OrderStatus.PENDING, OrderStatus.SUBMITTED]]),
            "total_fills": len(self.account.fills)
        }
    
    def get_positions(self) -> List[Dict]:
        """Get current positions"""
        return [
            {
                "position_id": pos_id,
                "strategy": pos.strategy_type,
                "entry_time": pos.entry_time.isoformat(),
                "entry_spot": pos.entry_spot,
                "current_pnl": pos.current_pnl,
                "unrealized_pnl": pos.unrealized_pnl,
                "net_premium": pos.net_premium,
                "delta": pos.delta,
                "gamma": pos.gamma,
                "theta": pos.theta,
                "vega": pos.vega,
                "legs": [
                    {
                        "symbol": leg.contract.symbol,
                        "expiry": leg.contract.expiry.isoformat(),
                        "strike": leg.contract.strike,
                        "type": leg.contract.option_type.value,
                        "side": leg.side.name,
                        "qty": leg.quantity,
                        "entry_price": leg.entry_price,
                        "current_price": leg.current_price,
                        "pnl": leg.unrealized_pnl
                    }
                    for leg in pos.legs
                ]
            }
            for pos_id, pos in self.account.positions.items()
        ]
    
    def get_trade_history(self) -> List[Dict]:
        """Get trade history"""
        return [
            {
                "fill_id": fill.fill_id,
                "order_id": fill.order_id,
                "symbol": fill.symbol,
                "strike": fill.contract.strike,
                "type": fill.contract.option_type.value,
                "side": fill.side.name,
                "quantity": fill.quantity,
                "price": fill.price,
                "timestamp": fill.timestamp.isoformat(),
                "commission": fill.commission,
                "slippage": fill.slippage
            }
            for fill in self.account.fills
        ]
    
    def get_equity_curve(self) -> List[Dict]:
        """Get equity curve data"""
        return list(self.equity_curve)


class PaperTradingBot:
    """High-level paper trading bot combining engine with strategy"""
    
    def __init__(
        self,
        config: BotConfig,
        engine: PaperTradingEngine
    ):
        self.config = config
        self.engine = engine
        self.strategy_factory = engine.strategy_factory
        
        # Setup callbacks
        engine.on_fill = self._on_fill
        engine.on_position_update = self._on_position_update
        engine.on_risk_alert = self._on_risk_alert
    
    async def start(self):
        """Start the bot"""
        await self.engine.start()
        logger.info(f"Paper trading bot {self.config.bot_id} started")
    
    async def stop(self):
        """Stop the bot"""
        await self.engine.stop()
        logger.info(f"Paper trading bot {self.config.bot_id} stopped")
    
    def _on_fill(self, fill: Fill):
        """Handle fill callback"""
        logger.info(f"Bot fill: {fill.symbol} {fill.side.name} {fill.quantity} @ {fill.price:.2f}")
    
    def _on_position_update(self, position: MultiLegPosition):
        """Handle position update"""
        pass
    
    def _on_risk_alert(self, alert_type: str, data: Dict):
        """Handle risk alert"""
        logger.warning(f"Risk alert: {alert_type} - {data}")


def create_paper_trading_engine(
    initial_cash: float = 10_00_000,
    data_manager: DataManager = None,
    greeks_engine: GreeksEngine = None,
    regime_detector: RegimeDetector = None,
    strategy_factory: StrategyFactory = None,
    position_sizer: PositionSizer = None,
    risk_config: RiskConfig = None
) -> PaperTradingEngine:
    """Factory function"""
    return PaperTradingEngine(
        initial_cash=initial_cash,
        data_manager=data_manager,
        greeks_engine=greeks_engine,
        regime_detector=regime_detector,
        strategy_factory=strategy_factory,
        position_sizer=position_sizer,
        risk_config=risk_config
    )