"""
Strategy Factory - Dynamic strategy creation and registration
Allows building custom multi-leg strategies programmatically
"""
from typing import Dict, List, Optional, Callable, Any, Type
from dataclasses import dataclass, field
from enum import Enum
from datetime import datetime, date
import inspect

from ..config.models import (
    OptionContract, OptionQuote, OptionChainSnapshot,
    MultiLegPosition, PositionLeg, PositionSide, OptionType, Greeks
)
from ..analytics.greeks import GreeksEngine
from ..config.settings import SETTINGS, StrategyConfig


@dataclass
class LegSpec:
    """Specification for a single option leg"""
    offset: float  # Strike offset from ATM (positive for calls, negative for puts)
    option_type: OptionType
    side: PositionSide
    quantity: int
    name: str = ""


@dataclass
class StrategyTemplate:
    """Template for a strategy with configurable parameters"""
    name: str
    description: str
    legs: List[LegSpec]
    params: Dict[str, Any] = field(default_factory=dict)
    required_params: List[str] = field(default_factory=list)
    category: str = "custom"
    tags: List[str] = field(default_factory=list)


class StrategyFactory:
    """
    Factory for creating and registering option strategies.
    Supports both predefined templates and dynamic leg-by-leg construction.
    """
    
    def __init__(self, greeks_engine: GreeksEngine, config: StrategyConfig = None):
        self.greeks_engine = greeks_engine
        self.config = config or SETTINGS.strategy
        self._templates: Dict[str, StrategyTemplate] = {}
        self._builders: Dict[str, Callable] = {}
        self._register_builtin_templates()
    
    def _register_builtin_templates(self):
        """Register built-in strategy templates"""
        
        # Iron Condor
        self.register_template(StrategyTemplate(
            name="iron_condor",
            description="Classic Iron Condor: Short Call/Put + Long Wings",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 1, "Short ATM Call"),
                LegSpec(0, OptionType.PUT, PositionSide.SHORT, 1, "Short ATM Put"),
                LegSpec(100, OptionType.CALL, PositionSide.LONG, 1, "Long Call +100"),
                LegSpec(-100, OptionType.PUT, PositionSide.LONG, 1, "Long Put -100"),
            ],
            params={"short_delta": 0.30, "long_delta": 0.16},
            category="credit_spread",
            tags=["theta_positive", "defined_risk", "neutral"]
        ))
        
        # Iron Butterfly
        self.register_template(StrategyTemplate(
            name="iron_butterfly",
            description="Iron Butterfly: Short ATM Straddle + Long Wings",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 1, "Short ATM Call"),
                LegSpec(0, OptionType.PUT, PositionSide.SHORT, 1, "Short ATM Put"),
                LegSpec(100, OptionType.CALL, PositionSide.LONG, 1, "Long Call +100"),
                LegSpec(-100, OptionType.PUT, PositionSide.LONG, 1, "Long Put -100"),
            ],
            params={"wing_width": 100},
            category="credit_spread",
            tags=["theta_positive", "defined_risk", "high_gamma"]
        ))
        
        # Short Straddle
        self.register_template(StrategyTemplate(
            name="short_straddle",
            description="Short ATM Straddle: Short Call + Short Put at ATM",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 1, "Short ATM Call"),
                LegSpec(0, OptionType.PUT, PositionSide.SHORT, 1, "Short ATM Put"),
            ],
            category="naked",
            tags=["theta_positive", "undefined_risk", "high_gamma"]
        ))
        
        # Short Strangle
        self.register_template(StrategyTemplate(
            name="short_strangle",
            description="Short Strangle: Short OTM Call + Short OTM Put",
            legs=[
                LegSpec(100, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +100"),
                LegSpec(-100, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -100"),
            ],
            params={"call_delta": 0.16, "put_delta": 0.16},
            category="naked",
            tags=["theta_positive", "undefined_risk"]
        ))
        
        # Jade Lizard
        self.register_template(StrategyTemplate(
            name="jade_lizard",
            description="Jade Lizard: Short Put + Short Call Spread (no upside risk)",
            legs=[
                LegSpec(-100, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -100"),
                LegSpec(100, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +100"),
                LegSpec(200, OptionType.CALL, PositionSide.LONG, 1, "Long Call +200"),
            ],
            category="credit_spread",
            tags=["theta_positive", "no_upside_risk", "bullish"]
        ))
        
        # Call Ratio Spread
        self.register_template(StrategyTemplate(
            name="call_ratio_spread",
            description="Call Ratio Spread: Long ATM Call + Short 2x OTM Call",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.LONG, 1, "Long ATM Call"),
                LegSpec(200, OptionType.CALL, PositionSide.SHORT, 2, "Short 2x Call +200"),
            ],
            category="ratio",
            tags=["bullish", "defined_risk"]
        ))
        
        # Put Ratio Spread
        self.register_template(StrategyTemplate(
            name="put_ratio_spread",
            description="Put Ratio Spread: Long ATM Put + Short 2x OTM Put",
            legs=[
                LegSpec(0, OptionType.PUT, PositionSide.LONG, 1, "Long ATM Put"),
                LegSpec(-200, OptionType.PUT, PositionSide.SHORT, 2, "Short 2x Put -200"),
            ],
            category="ratio",
            tags=["bearish", "defined_risk"]
        ))
        
        # Butterfly Spread
        self.register_template(StrategyTemplate(
            name="butterfly",
            description="Long Butterfly: Long ITM + Short 2x ATM + Long OTM",
            legs=[
                LegSpec(-100, OptionType.CALL, PositionSide.LONG, 1, "Long Call -100"),
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 2, "Short 2x ATM Call"),
                LegSpec(100, OptionType.CALL, PositionSide.LONG, 1, "Long Call +100"),
            ],
            params={"wing_width": 100},
            category="debit_spread",
            tags=["neutral", "high_gamma", "defined_risk"]
        ))
        
        # Calendar Spread
        self.register_template(StrategyTemplate(
            name="calendar_spread",
            description="Calendar Spread: Short near-term + Long far-term at same strike",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 1, "Short Near Call"),
                LegSpec(0, OptionType.PUT, PositionSide.SHORT, 1, "Short Near Put"),
                LegSpec(0, OptionType.CALL, PositionSide.LONG, 1, "Long Far Call"),
                LegSpec(0, OptionType.PUT, PositionSide.LONG, 1, "Long Far Put"),
            ],
            category="calendar",
            tags=["vega_positive", "theta_neutral"]
        ))
        
        # 12-Leg Symmetric Workbench
        self.register_template(StrategyTemplate(
            name="symmetric_12leg_workbench",
            description="12-Leg Symmetric Workbench: Multi-tier symmetric structure",
            legs=[
                LegSpec(0, OptionType.CALL, PositionSide.SHORT, 2, "Short ATM Call x2"),
                LegSpec(0, OptionType.PUT, PositionSide.SHORT, 2, "Short ATM Put x2"),
                LegSpec(300, OptionType.CALL, PositionSide.LONG, 1, "Long Call +300"),
                LegSpec(-300, OptionType.PUT, PositionSide.LONG, 1, "Long Put -300"),
                LegSpec(500, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +500"),
                LegSpec(-500, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -500"),
                LegSpec(700, OptionType.CALL, PositionSide.LONG, 1, "Long Call +700"),
                LegSpec(-700, OptionType.PUT, PositionSide.LONG, 1, "Long Put -700"),
            ],
            category="workbench",
            tags=["symmetric", "theta_positive", "complex"]
        ))
    
    def register_template(self, template: StrategyTemplate):
        """Register a strategy template"""
        self._templates[template.name] = template
    
    def register_builder(self, name: str, builder: Callable):
        """Register a custom builder function"""
        self._builders[name] = builder
    
    def create_strategy(
        self,
        name: str,
        chain: OptionChainSnapshot,
        entry_time: datetime,
        params: Dict[str, Any] = None,
        overrides: Dict[str, Any] = None
    ) -> Optional[MultiLegPosition]:
        """Create a strategy from template"""
        template = self._templates.get(name)
        if not template:
            raise ValueError(f"Template '{name}' not found")
        
        # Merge params
        merged_params = {**template.params, **(params or {})}
        if overrides:
            merged_params.update(overrides)
        
        # Check required params
        for req in template.required_params:
            if req not in merged_params:
                raise ValueError(f"Required parameter '{req}' missing for template '{name}'")
        
        # Delegate to specific builder
        if name in self._builders:
            return self._builders[name](self, chain, entry_time, merged_params)
        
        # Generic builder for simple templates
        return self._build_from_template(template, chain, entry_time, merged_params)
    
    def _build_from_template(
        self,
        template: StrategyTemplate,
        chain: OptionChainSnapshot,
        entry_time: datetime,
        params: Dict[str, Any]
    ) -> Optional[MultiLegPosition]:
        """Build position from template leg specifications"""
        spot = chain.spot_price
        atm = chain.get_atm_strike()
        
        position = MultiLegPosition()
        position.strategy_type = template.name
        position.entry_time = entry_time
        position.entry_spot = spot
        position.entry_dte = self.config.entry_dte
        position.target_dte = self.config.exit_dte
        
        for leg_spec in template.legs:
            # Calculate strike
            if leg_spec.option_type == OptionType.CALL:
                strike = atm + leg_spec.offset
            else:
                strike = atm - abs(leg_spec.offset)
            
            # Find contract
            contract = None
            for q in chain.contracts.values():
                if q.contract.strike == strike and q.contract.option_type == leg_spec.option_type:
                    contract = q.contract
                    break
            
            if not contract:
                print(f"Warning: Missing contract for {leg_spec.name} ({leg_spec.option_type.value} {strike})")
                return None
            
            quote = chain.get_quote(contract)
            if not quote:
                print(f"Warning: No quote for {contract.key}")
                return None
            
            leg = PositionLeg(
                contract=contract,
                side=leg_spec.side,
                quantity=leg_spec.quantity,
                entry_price=quote.mid,
                entry_time=entry_time,
                entry_greeks=self.greeks_engine.calculate_leg_greeks(
                    contract, spot, entry_time, quote.implied_volatility or 0.15
                ),
                current_price=quote.mid
            )
            position.add_leg(leg)
        
        # Calculate position metrics
        position.net_premium = sum(
            leg.entry_price * leg.side.value * leg.quantity for leg in position.legs
        )
        position.max_profit = abs(position.net_premium) * self.config.profit_target_pct
        position.max_loss = abs(position.net_premium) * self.config.stop_loss_pct
        position.profit_target = position.max_profit
        position.stop_loss = position.max_loss
        
        return position
    
    def create_custom_strategy(
        self,
        chain: OptionChainSnapshot,
        entry_time: datetime,
        legs: List[LegSpec],
        name: str = "custom"
    ) -> Optional[MultiLegPosition]:
        """Create a custom strategy from leg specifications"""
        template = StrategyTemplate(
            name=name,
            description="Custom strategy",
            legs=legs
        )
        return self._build_from_template(template, chain, entry_time, {})
    
    def list_templates(self) -> Dict[str, Dict]:
        """List all registered templates"""
        return {
            name: {
                "description": t.description,
                "legs": len(t.legs),
                "category": t.category,
                "tags": t.tags,
                "params": t.params
            }
            for name, t in self._templates.items()
        }
    
    def get_template(self, name: str) -> Optional[StrategyTemplate]:
        """Get template by name"""
        return self._templates.get(name)


# Predefined strategy configurations for quick access
PREDEFINED_STRATEGIES = {
    "iron_condor_conservative": {
        "template": "iron_condor",
        "params": {"short_delta": 0.20, "long_delta": 0.10},
        "description": "Conservative Iron Condor with wide wings"
    },
    "iron_condor_aggressive": {
        "template": "iron_condor",
        "params": {"short_delta": 0.35, "long_delta": 0.20},
        "description": "Aggressive Iron Condor with tight wings"
    },
    "iron_butterfly_weekly": {
        "template": "iron_butterfly",
        "params": {"wing_width": 50},
        "description": "Tight Iron Butterfly for weekly expiry"
    },
    "jade_lizard_bullish": {
        "template": "jade_lizard",
        "params": {},
        "description": "Bullish Jade Lizard with no upside risk"
    },
    "ratio_spread_bullish": {
        "template": "call_ratio_spread",
        "params": {},
        "description": "Bullish Call Ratio Spread"
    },
    "butterfly_neutral": {
        "template": "butterfly",
        "params": {"wing_width": 100},
        "description": "Neutral Butterfly for range-bound markets"
    },
    "calendar_spread_vega": {
        "template": "calendar_spread",
        "params": {},
        "description": "Long Calendar Spread for vega exposure"
    },
    "workbench_12leg": {
        "template": "symmetric_12leg_workbench",
        "params": {},
        "description": "12-Leg Symmetric Workbench"
    },
}


def create_strategy_factory(
    greeks_engine: GreeksEngine,
    config: StrategyConfig = None
) -> StrategyFactory:
    """Factory function to create StrategyFactory"""
    return StrategyFactory(greeks_engine, config)