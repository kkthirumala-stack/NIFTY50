"""
Risk Dashboard with Greeks Monitoring
Real-time risk analytics, Greeks tracking, and portfolio risk management
"""
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Any, Tuple
from typing import Callable
from dataclasses import dataclass, field
from enum import Enum
import numpy as np
import logging

from ..config.models import (
    MultiLegPosition, PositionLeg, PositionSide, OptionContract, 
    OptionType, OptionChainSnapshot, Greeks, TradeRecord
)
from ..analytics.greeks import GreeksEngine, BlackScholesCalculator
from ..analytics.regime import RegimeDetector, RegimeSignal, Regime
from ..config.settings import SETTINGS, RiskConfig

logger = logging.getLogger(__name__)


class AlertLevel(Enum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class RiskMetricType(Enum):
    DELTA = "delta"
    GAMMA = "gamma"
    THETA = "theta"
    VEGA = "vega"
    VANNA = "vanna"
    CHARM = "charm"
    PORTFOLIO_VAR = "portfolio_var"
    MARGIN_USAGE = "margin_usage"
    CONCENTRATION = "concentration"
    LIQUIDITY = "liquidity"
    DRAWDOWN = "drawdown"
    DAILY_LOSS = "daily_loss"


@dataclass
class RiskAlert:
    """Risk alert notification"""
    alert_id: str
    level: AlertLevel
    metric_type: RiskMetricType
    message: str
    current_value: float
    threshold: float
    position_id: Optional[str] = None
    strategy: Optional[str] = None
    timestamp: datetime = field(default_factory=datetime.now)
    acknowledged: bool = False


@dataclass
class GreeksSnapshot:
    """Greeks snapshot for a position or portfolio"""
    timestamp: datetime
    position_id: Optional[str] = None
    strategy: Optional[str] = None
    delta: float = 0.0
    gamma: float = 0.0
    theta: float = 0.0
    vega: float = 0.0
    vanna: float = 0.0
    charm: float = 0.0
    vomma: float = 0.0
    rho: float = 0.0
    
    # Derived metrics
    delta_dollars: float = 0.0  # Delta * spot
    gamma_dollars: float = 0.0  # Gamma * spot^2 * 0.01
    theta_dollars_per_day: float = 0.0
    vega_dollars_per_pct: float = 0.0  # Vega * 1%
    
    def to_dict(self) -> Dict:
        return {
            "timestamp": self.timestamp.isoformat(),
            "position_id": self.position_id,
            "strategy": self.strategy,
            "delta": self.delta,
            "gamma": self.gamma,
            "theta": self.theta,
            "vega": self.vega,
            "vanna": self.vanna,
            "charm": self.charm,
            "delta_dollars": self.delta_dollars,
            "gamma_dollars": self.gamma_dollars,
            "theta_dollars_per_day": self.theta_dollars_per_day,
            "vega_dollars_per_pct": self.vega_dollars_per_pct
        }


@dataclass
class PositionRiskProfile:
    """Comprehensive risk profile for a position"""
    position_id: str
    strategy: str
    entry_time: datetime
    current_spot: float
    
    # Greeks
    greeks: GreeksSnapshot
    
    # P&L
    unrealized_pnl: float
    realized_pnl: float
    max_favorable: float
    max_adverse: float
    
    # Risk metrics
    var_95: float
    var_99: float
    max_loss: float
    max_profit: float
    prob_profit: float
    
    # Greeks risk
    delta_risk: float  # Delta * spot * 0.01 (1% move)
    gamma_risk: float  # Gamma * spot^2 * 0.01^2
    vega_risk: float   # Vega * 1%
    theta_decay: float # Daily theta
    
    # Liquidity
    avg_bid_ask_spread: float
    total_volume: int
    total_oi: int
    
    # Concentration
    largest_leg_pct: float  # Largest leg as % of position
    leg_count: int
    
    # Time
    dte: int
    days_held: int
    
    def to_dict(self) -> Dict:
        return {
            "position_id": self.position_id,
            "strategy": self.strategy,
            "entry_time": self.entry_time.isoformat(),
            "current_spot": self.current_spot,
            "greeks": self.greeks.to_dict(),
            "unrealized_pnl": self.unrealized_pnl,
            "realized_pnl": self.realized_pnl,
            "max_favorable": self.max_favorable,
            "max_adverse": self.max_adverse,
            "var_95": self.var_95,
            "var_99": self.var_99,
            "max_loss": self.max_loss,
            "max_profit": self.max_profit,
            "prob_profit": self.prob_profit,
            "delta_risk": self.delta_risk,
            "gamma_risk": self.gamma_risk,
            "vega_risk": self.vega_risk,
            "theta_decay": self.theta_decay,
            "avg_bid_ask_spread": self.avg_bid_ask_spread,
            "total_volume": self.total_volume,
            "total_oi": self.total_oi,
            "largest_leg_pct": self.largest_leg_pct,
            "leg_count": self.leg_count,
            "dte": self.dte,
            "days_held": self.days_held
        }


@dataclass
class PortfolioRiskReport:
    """Comprehensive portfolio risk report"""
    timestamp: datetime
    total_equity: float
    cash: float
    unrealized_pnl: float
    realized_pnl: float
    
    # Portfolio Greeks
    portfolio_delta: float
    portfolio_gamma: float
    portfolio_theta: float
    portfolio_vega: float
    portfolio_vanna: float
    portfolio_charm: float
    
    # Risk metrics
    portfolio_var_95: float
    portfolio_var_99: float
    portfolio_var_99_10day: float
    expected_shortfall: float
    
    # Position-level
    position_risks: List[PositionRiskProfile]
    
    # Alerts
    active_alerts: List[RiskAlert]
    
    # Limits
    margin_used: float
    margin_available: float
    margin_utilization_pct: float
    
    # Concentration
    strategy_concentration: Dict[str, float]
    expiry_concentration: Dict[str, float]
    strike_concentration: Dict[str, float]
    
    def to_dict(self) -> Dict:
        return {
            "timestamp": self.timestamp.isoformat(),
            "total_equity": self.total_equity,
            "cash": self.cash,
            "unrealized_pnl": self.unrealized_pnl,
            "realized_pnl": self.realized_pnl,
            "portfolio_greeks": {
                "delta": self.portfolio_delta,
                "gamma": self.portfolio_gamma,
                "theta": self.portfolio_theta,
                "vega": self.portfolio_vega,
                "vanna": self.portfolio_vanna,
                "charm": self.portfolio_charm
            },
            "risk_metrics": {
                "var_95": self.portfolio_var_95,
                "var_99": self.portfolio_var_99,
                "var_99_10day": self.portfolio_var_99_10day,
                "expected_shortfall": self.expected_shortfall
            },
            "positions": [p.to_dict() for p in self.position_risks],
            "alerts": [
                {
                    "alert_id": a.alert_id,
                    "level": a.level.value,
                    "metric": a.metric_type.value,
                    "message": a.message,
                    "value": a.current_value,
                    "threshold": a.threshold,
                    "timestamp": a.timestamp.isoformat()
                }
                for a in self.active_alerts
            ],
            "margin": {
                "used": self.margin_used,
                "available": self.margin_available,
                "utilization_pct": self.margin_utilization_pct
            },
            "concentration": {
                "strategy": self.strategy_concentration,
                "expiry": self.expiry_concentration,
                "strike": self.strike_concentration
            }
        }


class RiskDashboard:
    """
    Real-time risk monitoring dashboard with Greeks tracking
    """
    
    def __init__(
        self,
        greeks_engine: GreeksEngine = None,
        regime_detector: RegimeDetector = None,
        risk_config: RiskConfig = None
    ):
        self.greeks_engine = greeks_engine
        self.regime_detector = regime_detector
        self.risk_config = risk_config or SETTINGS.risk
        
        # Alert thresholds
        self.thresholds = {
            RiskMetricType.DELTA: {"warning": 5000, "critical": 10000},  # Delta dollars
            RiskMetricType.GAMMA: {"warning": 100, "critical": 200},     # Gamma dollars
            RiskMetricType.VEGA: {"warning": 5000, "critical": 10000},   # Vega dollars per 1%
            RiskMetricType.THETA: {"warning": -5000, "critical": -10000}, # Theta per day
            RiskMetricType.PORTFOLIO_VAR: {"warning": 0.05, "critical": 0.10},  # 5%/10%
            RiskMetricType.MARGIN_USAGE: {"warning": 0.70, "critical": 0.85},   # 70%/85%
            RiskMetricType.DRAWDOWN: {"warning": 0.05, "critical": 0.10},        # 5%/10%
            RiskMetricType.DAILY_LOSS: {"warning": 0.02, "critical": 0.05},      # 2%/5%
            RiskMetricType.CONCENTRATION: {"warning": 0.40, "critical": 0.60},   # 40%/60%
        }
        
        # History
        self.alerts: List[RiskAlert] = []
        self.greeks_history: List[GreeksSnapshot] = []
        self.portfolio_history: List[Dict] = []
        
        # Callbacks
        self.on_alert: Optional[Callable[[RiskAlert], None]] = None
    
    def analyze_position(
        self,
        position: MultiLegPosition,
        chain: OptionChainSnapshot,
        spot: float,
        current_time: datetime = None
    ) -> PositionRiskProfile:
        """Comprehensive risk analysis for a single position"""
        current_time = current_time or datetime.now()
        
        # Update position Greeks
        if self.greeks_engine and chain:
            self.greeks_engine.update_position_prices(position, chain)
        
        # Get Greeks snapshot
        greeks = GreeksSnapshot(
            timestamp=current_time,
            position_id=id(position),
            strategy=position.strategy_type,
            delta=position.delta,
            gamma=position.gamma,
            theta=position.theta,
            vega=position.vega
        )
        
        # Calculate derived metrics
        greeks.delta_dollars = greeks.delta * spot
        greeks.gamma_dollars = greeks.gamma * spot * spot * 0.01  # 1% move
        greeks.theta_dollars_per_day = greeks.theta
        greeks.vega_dollars_per_pct = greeks.vega  # Per 1% vol change
        
        # Position metrics
        dte = min((leg.contract.expiry - date.today()).days for leg in position.legs)
        days_held = (current_time - position.entry_time).days
        
        # P&L
        unrealized = position.unrealized_pnl
        realized = position.realized_pnl
        
        # VaR calculation (simplified - using delta-gamma approximation)
        var_95 = self._calculate_var(position, spot, 0.95)
        var_99 = self._calculate_var(position, spot, 0.99)
        
        # Greeks risk
        delta_risk = abs(greeks.delta_dollars * 0.01)  # 1% spot move
        gamma_risk = 0.5 * abs(greeks.gamma_dollars * 0.01)  # 1% move, convexity
        vega_risk = abs(greeks.vega_dollars_per_pct)
        theta_decay = greeks.theta_dollars_per_day
        
        # Max loss/profit
        max_loss = position.max_loss if position.max_loss > 0 else abs(position.net_premium) * 2
        max_profit = position.max_profit if position.max_profit > 0 else abs(position.net_premium)
        
        # Probability of profit (simplified)
        prob_profit = self._estimate_prob_profit(position, spot)
        
        # Liquidity metrics
        avg_spread = np.mean([
            leg.contract.bid_ask_spread if hasattr(leg.contract, 'bid_ask_spread') else 0.0
            for leg in position.legs
        ]) if position.legs else 0
        
        # Concentration
        leg_notionals = [abs(leg.current_price * leg.quantity * leg.contract.lot_size) for leg in position.legs]
        total_notional = sum(leg_notionals)
        largest_leg_pct = max(leg_notionals) / total_notional if total_notional > 0 else 0
        
        return PositionRiskProfile(
            position_id=str(id(position)),
            strategy=position.strategy_type,
            entry_time=position.entry_time,
            current_spot=position.entry_spot,  # Would use current spot
            greeks=GreeksSnapshot(
                timestamp=current_time,
                position_id=str(id(position)),
                strategy=position.strategy_type,
                delta=position.delta,
                gamma=position.gamma,
                theta=position.theta,
                vega=position.vega
            ),
            unrealized_pnl=position.unrealized_pnl,
            realized_pnl=position.realized_pnl,
            max_favorable=0.0,  # Would track historically
            max_adverse=0.0,
            var_95=var_95,
            var_99=var_99,
            max_loss=max_loss,
            max_profit=max_profit,
            prob_profit=prob_profit,
            delta_risk=delta_risk,
            gamma_risk=gamma_risk,
            vega_risk=vega_risk,
            theta_decay=theta_decay,
            avg_bid_ask_spread=avg_spread,
            total_volume=0,  # Would get from chain
            total_oi=0,
            largest_leg_pct=largest_leg_pct,
            leg_count=len(position.legs),
            dte=min((leg.contract.expiry - date.today()).days for leg in position.legs) if position.legs else 0,
            days_held=(datetime.now() - position.entry_time).days
        )
    
    def _calculate_var(self, position: MultiLegPosition, spot: float, confidence: float) -> float:
        """Calculate VaR using delta-gamma approximation"""
        # Delta-gamma VaR: VaR = |delta| * z * sigma_spot + 0.5 * |gamma| * (z * sigma_spot)^2
        # Simplified
        z_score = {0.95: 1.645, 0.99: 2.326}[confidence]
        sigma_spot = 0.015  # 1.5% daily vol assumption
        
        delta_pnl = abs(position.delta) * z_score * sigma_spot * spot
        gamma_pnl = 0.5 * abs(position.gamma) * (z_score * sigma_spot * spot) ** 2
        vega_pnl = abs(position.vega) * 0.01 * 1.645  # 1% vol shock at 95%
        
        return delta_pnl + gamma_pnl + vega_pnl
    
    def _estimate_prob_profit(self, position: MultiLegPosition, spot: float) -> float:
        """Estimate probability of profit"""
        # Simplified: based on distance to breakevens
        if position.breakeven_upper > 0 and position.breakeven_lower > 0:
            # Assuming normal distribution of spot at expiry
            # This is a very rough approximation
            return 0.5  # Placeholder
        return 0.5
    
    def analyze_portfolio(
        self,
        positions: List[MultiLegPosition],
        chain: OptionChainSnapshot,
        spot: float,
        cash: float,
        equity: float,
        daily_pnl: float,
        peak_equity: float
    ) -> PortfolioRiskReport:
        """Generate comprehensive portfolio risk report"""
        current_time = datetime.now()
        
        # Analyze each position
        position_risks = []
        total_delta = total_gamma = total_theta = total_vega = 0.0
        total_unrealized = total_realized = 0.0
        
        for pos in positions:
            risk = self.analyze_position(pos, chain, spot)
            position_risks.append(risk)
            
            total_delta += risk.greeks.delta
            total_gamma += risk.greeks.gamma
            total_theta += risk.greeks.theta
            total_vega += risk.greeks.vega
            total_unrealized += risk.unrealized_pnl
            total_realized += risk.realized_pnl
        
        # Portfolio Greeks snapshot
        portfolio_greeks = GreeksSnapshot(
            timestamp=current_time,
            delta=total_delta,
            gamma=total_gamma,
            theta=total_theta,
            vega=total_vega,
            delta_dollars=total_delta * spot,
            gamma_dollars=total_gamma * spot * spot * 0.01,
            theta_dollars_per_day=total_theta,
            vega_dollars_per_pct=total_vega
        )
        self.greeks_history.append(portfolio_greeks)
        
        # VaR
        portfolio_var_95 = self._calculate_portfolio_var(position_risks, spot, 0.95)
        portfolio_var_99 = self._calculate_portfolio_var(position_risks, spot, 0.99)
        portfolio_var_99_10day = portfolio_var_99 * np.sqrt(10)
        expected_shortfall = portfolio_var_99 * 1.3  # Approximation
        
        # Margin (simplified)
        margin_used = sum(
            abs(p.net_premium) * 0.2 for p in positions  # Simplified margin
        ) if positions else 0
        margin_available = equity - margin_used
        margin_utilization = margin_used / equity if equity > 0 else 0
        
        # Concentration
        strategy_conc = {}
        expiry_conc = {}
        strike_conc = {}
        
        for pos in positions:
            notional = abs(pos.net_premium)
            strategy_conc[pos.strategy_type] = strategy_conc.get(pos.strategy_type, 0) + notional
            if pos.legs:
                expiry = pos.legs[0].contract.expiry.isoformat()
                expiry_conc[expiry] = expiry_conc.get(expiry, 0) + notional
                for leg in pos.legs:
                    strike_key = f"{leg.contract.option_type.value}{leg.contract.strike}"
                    strike_conc[strike_key] = strike_conc.get(strike_key, 0) + abs(leg.current_price * leg.quantity * leg.contract.lot_size)
        
        # Normalize concentrations
        total_notional = sum(strategy_conc.values())
        if total_notional > 0:
            strategy_conc = {k: v/total_notional for k, v in strategy_conc.items()}
            expiry_conc = {k: v/total_notional for k, v in expiry_conc.items()}
            strike_conc = {k: v/total_notional for k, v in strike_conc.items()}
        
        # Generate alerts
        alerts = self._generate_alerts(
            position_risks, total_unrealized, daily_pnl=0,  # Would pass actual daily P&L
            margin_utilization=margin_utilization,
            drawdown=(peak_equity - equity) / peak_equity if peak_equity > 0 else 0,
            equity=equity, peak_equity=peak_equity
        )
        
        return PortfolioRiskReport(
            timestamp=current_time,
            total_equity=equity,
            cash=0,  # Would pass actual
            unrealized_pnl=total_unrealized,
            realized_pnl=total_realized,
            portfolio_delta=total_delta,
            portfolio_gamma=total_gamma,
            portfolio_theta=total_theta,
            portfolio_vega=total_vega,
            portfolio_vanna=0.0,
            portfolio_charm=0.0,
            portfolio_var_95=portfolio_var_95,
            portfolio_var_99=portfolio_var_99,
            portfolio_var_99_10day=portfolio_var_99_10day,
            expected_shortfall=expected_shortfall,
            position_risks=position_risks,
            active_alerts=alerts,
            margin_used=margin_used,
            margin_available=margin_available,
            margin_utilization_pct=margin_utilization * 100,
            strategy_concentration=strategy_conc,
            expiry_concentration=expiry_conc,
            strike_concentration=strike_conc
        )
    
    def _calculate_portfolio_var(self, position_risks: List[PositionRiskProfile], spot: float, confidence: float) -> float:
        """Calculate portfolio VaR"""
        # Sum individual VaRs (conservative, ignores correlation)
        return sum(p.var_95 if confidence == 0.95 else p.var_99 for p in position_risks)
    
    def _generate_alerts(
        self,
        position_risks: List[PositionRiskProfile],
        total_unrealized: float,
        daily_pnl: float,
        margin_utilization: float,
        drawdown: float,
        equity: float,
        peak_equity: float
    ) -> List[RiskAlert]:
        """Generate risk alerts"""
        alerts = []
        current_time = datetime.now()
        
        # Portfolio Delta
        total_delta_dollars = sum(p.delta_risk for p in position_risks)
        self._check_threshold(alerts, RiskMetricType.DELTA, total_delta_dollars, current_time)
        
        # Portfolio Gamma
        total_gamma_dollars = sum(p.gamma_risk for p in position_risks)
        self._check_threshold(alerts, RiskMetricType.GAMMA, total_gamma_dollars, current_time)
        
        # Portfolio Vega
        total_vega = sum(p.vega_risk for p in position_risks)
        self._check_threshold(alerts, RiskMetricType.VEGA, total_vega, current_time)
        
        # Portfolio Theta
        total_theta = sum(p.theta_decay for p in position_risks)
        self._check_threshold(alerts, RiskMetricType.THETA, total_theta, current_time)
        
        # Margin Usage
        self._check_threshold(alerts, RiskMetricType.MARGIN_USAGE, margin_utilization, current_time)
        
        # Drawdown
        self._check_threshold(alerts, RiskMetricType.DRAWDOWN, drawdown, current_time)
        
        # Daily Loss
        if daily_pnl < 0:
            daily_loss_pct = abs(daily_pnl) / peak_equity if peak_equity > 0 else 0
            self._check_threshold(alerts, RiskMetricType.DAILY_LOSS, daily_loss_pct, current_time)
        
        # Concentration
        for pos in position_risks:
            if pos.largest_leg_pct > 0.5:
                alert = RiskAlert(
                    alert_id=f"conc_{pos.position_id}_{current_time.timestamp()}",
                    level=AlertLevel.WARNING,
                    metric_type=RiskMetricType.CONCENTRATION,
                    message=f"Position {pos.strategy} has concentrated leg ({pos.largest_leg_pct:.1%})",
                    current_value=pos.largest_leg_pct,
                    threshold=0.5,
                    position_id=pos.position_id,
                    strategy=pos.strategy,
                    timestamp=current_time
                )
                alerts.append(alert)
        
        # Store alerts
        self.alerts.extend(alerts)
        
        # Callback
        for alert in alerts:
            if self.on_alert:
                self.on_alert(alert)
        
        return alerts
    
    def _check_threshold(
        self,
        alerts: List[RiskAlert],
        metric: RiskMetricType,
        value: float,
        timestamp: datetime
    ):
        """Check if metric exceeds thresholds"""
        if metric not in self.thresholds:
            return
        
        thresholds = self.thresholds[metric]
        
        if value >= thresholds.get("critical", float('inf')):
            level = AlertLevel.CRITICAL
        elif value >= thresholds.get("warning", float('inf')):
            level = AlertLevel.WARNING
        else:
            return
        
        alert = RiskAlert(
            alert_id=f"{metric.value}_{timestamp.timestamp()}",
            level=level,
            metric_type=metric,
            message=f"{metric.value} threshold exceeded: {value:.2f}",
            current_value=value,
            threshold=thresholds["critical"] if level == AlertLevel.CRITICAL else thresholds["warning"],
            timestamp=timestamp
        )
        alerts.append(alert)
    
    def get_greeks_surface(
        self,
        position: MultiLegPosition,
        chain: OptionChainSnapshot,
        spot_range: Tuple[float, float] = None,
        vol_range: Tuple[float, float] = None,
        time_steps: List[int] = None
    ) -> Dict:
        """Generate Greeks surface for visualization"""
        return self.greeks_engine.scenario_analysis(
            position,
            chain.spot_price,
            spot_shifts=np.linspace(-0.15, 0.15, 31) if spot_range is None else np.linspace(spot_range[0], spot_range[1], 31),
            vol_shifts=np.linspace(-0.10, 0.10, 21) if vol_range is None else np.linspace(vol_range[0], vol_range[1], 21),
            time_shifts=time_steps or [0, 1, 3, 5, 7, 10, 15]
        )
    
    def get_historical_greeks(self, hours: int = 24) -> List[GreeksSnapshot]:
        """Get historical Greeks snapshots"""
        cutoff = datetime.now() - timedelta(hours=hours)
        return [g for g in self.greeks_history if g.timestamp >= cutoff]
    
    def get_alert_history(self, hours: int = 24, level: AlertLevel = None) -> List[RiskAlert]:
        """Get alert history"""
        cutoff = datetime.now() - timedelta(hours=hours)
        alerts = [a for a in self.alerts if a.timestamp >= cutoff]
        if level:
            alerts = [a for a in alerts if a.level == level]
        return alerts
    
    def acknowledge_alert(self, alert_id: str) -> bool:
        """Acknowledge an alert"""
        for alert in self.alerts:
            if alert.alert_id == alert_id:
                alert.acknowledged = True
                return True
        return False


class GreeksMonitor:
    """Real-time Greeks monitoring for a position or portfolio"""
    
    def __init__(self, greeks_engine: GreeksEngine, risk_dashboard: RiskDashboard):
        self.greeks_engine = greeks_engine
        self.risk_dashboard = risk_dashboard
        self.tracked_positions: Dict[str, MultiLegPosition] = {}
        self.snapshots: Dict[str, List[GreeksSnapshot]] = {}
    
    def track_position(self, position_id: str, position: MultiLegPosition):
        """Start tracking a position"""
        self.tracked_positions[position_id] = position
        self.snapshots[position_id] = []
    
    def untrack_position(self, position_id: str):
        """Stop tracking a position"""
        self.tracked_positions.pop(position_id, None)
        self.snapshots.pop(position_id, None)
    
    def update_snapshots(self, chain: OptionChainSnapshot, spot: float):
        """Update Greeks snapshots for all tracked positions"""
        current_time = datetime.now()
        
        for position_id, position in self.tracked_positions.items():
            # Update position prices
            self.greeks_engine.update_position_prices(position, chain)
            
            # Create snapshot
            snapshot = GreeksSnapshot(
                timestamp=current_time,
                position_id=position_id,
                strategy=position.strategy_type,
                delta=position.delta,
                gamma=position.gamma,
                theta=position.theta,
                vega=position.vega,
                delta_dollars=position.delta * spot,
                gamma_dollars=position.gamma * spot * spot * 0.01,
                theta_dollars_per_day=position.theta,
                vega_dollars_per_pct=position.vega
            )
            
            if position_id not in self.snapshots:
                self.snapshots[position_id] = []
            self.snapshots[position_id].append(snapshot)
            
            # Keep only last 1000 snapshots
            if len(self.snapshots[position_id]) > 1000:
                self.snapshots[position_id] = self.snapshots[position_id][-1000:]
    
    def get_greeks_chart_data(self, position_id: str, hours: int = 24) -> Dict:
        """Get Greeks time series for charting"""
        if position_id not in self.snapshots:
            return {}
        
        cutoff = datetime.now() - timedelta(hours=hours)
        snapshots = [s for s in self.snapshots[position_id] if s.timestamp >= cutoff]
        
        return {
            "timestamps": [s.timestamp.isoformat() for s in snapshots],
            "delta": [s.delta for s in snapshots],
            "gamma": [s.gamma for s in snapshots],
            "theta": [s.theta for s in snapshots],
            "vega": [s.vega for s in snapshots],
            "delta_dollars": [s.delta_dollars for s in snapshots],
            "theta_dollars": [s.theta_dollars_per_day for s in snapshots]
        }


def create_risk_dashboard(
    greeks_engine: GreeksEngine = None,
    regime_detector: RegimeDetector = None,
    risk_config: RiskConfig = None
) -> RiskDashboard:
    """Factory function"""
    return RiskDashboard(greeks_engine, regime_detector, risk_config)


def create_greeks_monitor(
    greeks_engine: GreeksEngine,
    risk_dashboard: RiskDashboard
) -> GreeksMonitor:
    """Factory function"""
    return GreeksMonitor(greeks_engine, risk_dashboard)