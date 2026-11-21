"""
GEX/DEX Regime Detection Engine
Implements Gamma Exposure, Delta Exposure, and Dealer Positioning Analysis
Based on research by Shintal Shah and others for Indian markets
"""
import numpy as np
import pandas as pd
from datetime import datetime, date, timedelta
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass
from enum import Enum
import logging

from ..config.models import OptionChainSnapshot, OptionContract, OptionType, MarketData, Greeks
from ..config.settings import SETTINGS

logger = logging.getLogger(__name__)


class Regime(Enum):
    POSITIVE_GAMMA = "positive_gamma"
    NEGATIVE_GAMMA = "negative_gamma"
    NEUTRAL = "neutral"
    HIGH_VIX = "high_vix"
    EVENT_DRIVEN = "event_driven"
    EXPIRY_WEEK = "expiry_week"


@dataclass
class GEXProfile:
    """Gamma Exposure profile for a single expiry"""
    expiry: date
    strikes: np.ndarray
    call_gamma: np.ndarray
    put_gamma: np.ndarray
    net_gamma: np.ndarray
    total_gex: float
    flip_strike: float
    max_gamma_strike: float
    call_wall: float
    put_wall: float
    timestamp: datetime


@dataclass
class DEXProfile:
    """Delta Exposure profile"""
    expiry: date
    strikes: np.ndarray
    call_delta: np.ndarray
    put_delta: np.ndarray
    net_delta: np.ndarray
    total_dex: float
    timestamp: datetime


@dataclass
class RegimeSignal:
    """Regime classification signal"""
    regime: Regime
    confidence: float
    gex_flip: float
    total_gex: float
    total_dex: float
    vix: float
    pcr: float
    distance_to_flip_pct: float
    signal_strength: float
    timestamp: datetime
    metadata: Dict = None


class GEXEngine:
    """
    Gamma Exposure Engine for Nifty/BankNifty
    Computes GEX from option chain OI and Greeks
    """

    def __init__(self, lot_size: int = 75):
        self.lot_size = lot_size
        self.gamma_flip_history: List[Tuple[datetime, float]] = []

    def compute_gex_profile(
        self, chain: OptionChainSnapshot, spot: float
    ) -> GEXProfile:
        """Compute GEX profile from option chain"""
        # Group by strike
        strikes_set = set()
        for contract in chain.contracts.values():
            strikes_set.add(contract.contract.strike)

        strikes = np.array(sorted(strikes_set))
        call_gamma = np.zeros(len(strikes))
        put_gamma = np.zeros(len(strikes))
        call_oi = np.zeros(len(strikes))
        put_oi = np.zeros(len(strikes))

        strike_to_idx = {s: i for i, s in enumerate(strikes)}

        for quote in chain.contracts.values():
            idx = strike_to_idx[quote.contract.strike]
            gamma = quote.gamma if quote.gamma else 0.0
            oi = quote.open_interest

            if quote.contract.option_type == OptionType.CALL:
                call_gamma[idx] = gamma
                call_oi[idx] = oi
            else:
                put_gamma[idx] = gamma
                put_oi[idx] = oi

        # GEX = OI * Gamma * Lot Size * Spot / 100 (for 1% move)
        # Positive GEX = Dealers long gamma (market makers short calls, long puts typically)
        # Convention: GEX_call = -OI_call * Gamma_call (dealers short calls)
        #            GEX_put = +OI_put * Gamma_put (dealers long puts)
        gex_call = -call_oi * call_gamma * self.lot_size * spot / 100
        gex_put = put_oi * put_gamma * self.lot_size * spot / 100
        net_gamma = gex_call + gex_put

        total_gex = np.sum(net_gamma)

        # Find gamma flip (zero crossing)
        flip_strike = self._find_gamma_flip(strikes, net_gamma, spot)

        # Find max gamma strike (gamma wall)
        max_gamma_idx = np.argmax(np.abs(net_gamma))
        max_gamma_strike = strikes[max_gamma_idx]

        # Call wall (highest call gamma) and Put wall (highest put gamma)
        call_wall = strikes[np.argmax(gex_call)] if np.any(gex_call > 0) else spot
        put_wall = strikes[np.argmin(gex_put)] if np.any(gex_put < 0) else spot

        return GEXProfile(
            expiry=list(chain.contracts.values())[0].contract.expiry if chain.contracts else date.today(),
            strikes=strikes,
            call_gamma=gex_call,
            put_gamma=gex_put,
            net_gamma=net_gamma,
            total_gex=total_gex,
            flip_strike=flip_strike,
            max_gamma_strike=max_gamma_strike,
            call_wall=call_wall,
            put_wall=put_wall,
            timestamp=chain.timestamp
        )

    def _find_gamma_flip(self, strikes: np.ndarray, net_gamma: np.ndarray, spot: float) -> float:
        """Find the strike where net GEX crosses zero"""
        # Look for sign changes
        signs = np.sign(net_gamma)
        zero_crossings = np.where(np.diff(signs))[0]

        if len(zero_crossings) == 0:
            # No crossing, return spot or nearest strike
            return spot

        # Find crossing nearest to spot
        cross_idx = zero_crossings[np.argmin(np.abs(strikes[zero_crossings] - spot))]

        # Linear interpolation
        if cross_idx < len(strikes) - 1:
            x1, x2 = strikes[cross_idx], strikes[cross_idx + 1]
            y1, y2 = net_gamma[cross_idx], net_gamma[cross_idx + 1]
            if y1 != y2:
                flip = x1 - y1 * (x2 - x1) / (y2 - y1)
                self.gamma_flip_history.append((datetime.now(), flip))
                return flip

        return strikes[cross_idx]

    def compute_multi_expiry_gex(
        self, chains: Dict[date, OptionChainSnapshot], spot: float
    ) -> Dict[date, GEXProfile]:
        """Compute GEX for multiple expiries"""
        profiles = {}
        for expiry, chain in chains.items():
            profiles[expiry] = self.compute_gex_profile(chain, spot)
        return profiles

    def aggregate_gex(self, profiles: Dict[date, GEXProfile], weights: Dict[date, float] = None) -> GEXProfile:
        """Aggregate GEX across expiries with optional weights"""
        if not profiles:
            return None

        if weights is None:
            # Weight by days to expiry (nearer expiries have more impact)
            today = date.today()
            weights = {}
            for exp, prof in profiles.items():
                dte = (exp - today).days
                weights[exp] = 1.0 / max(dte, 1)

        # Normalize weights
        total_weight = sum(weights.values())
        weights = {k: v/total_weight for k, v in weights.items()}

        # Aggregate on common strike grid
        all_strikes = set()
        for prof in profiles.values():
            all_strikes.update(prof.strikes)

        common_strikes = np.array(sorted(all_strikes))
        agg_net_gamma = np.zeros(len(common_strikes))

        for exp, prof in profiles.items():
            w = weights.get(exp, 1.0)
            # Interpolate to common grid
            interp_gamma = np.interp(common_strikes, prof.strikes, prof.net_gamma, left=0, right=0)
            agg_net_gamma += w * interp_gamma

        total_gex = np.sum(agg_net_gamma)
        flip_strike = self._find_gamma_flip(common_strikes, agg_net_gamma,
                                            np.mean([p.flip_strike for p in profiles.values()]))

        return GEXProfile(
            expiry=max(profiles.keys()),
            strikes=common_strikes,
            call_gamma=np.zeros(len(common_strikes)),
            put_gamma=np.zeros(len(common_strikes)),
            net_gamma=agg_net_gamma,
            total_gex=total_gex,
            flip_strike=flip_strike,
            max_gamma_strike=common_strikes[np.argmax(np.abs(agg_net_gamma))],
            call_wall=0, put_wall=0,
            timestamp=datetime.now()
        )


class DEXEngine:
    """Delta Exposure Engine"""

    def __init__(self, lot_size: int = 75):
        self.lot_size = lot_size

    def compute_dex_profile(self, chain: OptionChainSnapshot, spot: float) -> DEXProfile:
        """Compute Delta Exposure profile"""
        strikes_set = set()
        for contract in chain.contracts.values():
            strikes_set.add(contract.contract.strike)

        strikes = np.array(sorted(strikes_set))
        call_delta = np.zeros(len(strikes))
        put_delta = np.zeros(len(strikes))
        call_oi = np.zeros(len(strikes))
        put_oi = np.zeros(len(strikes))

        strike_to_idx = {s: i for i, s in enumerate(strikes)}

        for quote in chain.contracts.values():
            idx = strike_to_idx[quote.contract.strike]
            delta = quote.delta if quote.delta else 0.0
            oi = quote.open_interest

            if quote.contract.option_type == OptionType.CALL:
                call_delta[idx] = delta
                call_oi[idx] = oi
            else:
                put_delta[idx] = delta
                put_oi[idx] = oi

        # DEX = OI * Delta * Lot Size
        # Dealers short calls -> negative delta exposure, short puts -> positive delta exposure
        dex_call = -call_oi * call_delta * self.lot_size
        dex_put = -put_oi * put_delta * self.lot_size  # Dealers short puts have negative delta
        net_delta = dex_call + dex_put

        return DEXProfile(
            expiry=list(chain.contracts.values())[0].contract.expiry if chain.contracts else date.today(),
            strikes=strikes,
            call_delta=dex_call,
            put_delta=dex_put,
            net_delta=net_delta,
            total_dex=np.sum(net_delta),
            timestamp=chain.timestamp
        )


class VannaCharmEngine:
    """Vanna and Charm (second-order Greeks) for expiry week dynamics"""

    def __init__(self, lot_size: int = 75):
        self.lot_size = lot_size

    def compute_vanna_charm_profile(self, chain: OptionChainSnapshot, spot: float) -> Dict:
        """Compute Vanna and Charm exposure"""
        strikes_set = set()
        for contract in chain.contracts.values():
            strikes_set.add(contract.contract.strike)

        strikes = np.array(sorted(strikes_set))
        vanna_call = np.zeros(len(strikes))
        vanna_put = np.zeros(len(strikes))
        charm_call = np.zeros(len(strikes))
        charm_put = np.zeros(len(strikes))
        call_oi = np.zeros(len(strikes))
        put_oi = np.zeros(len(strikes))

        strike_to_idx = {s: i for i, s in enumerate(strikes)}

        for quote in chain.contracts.values():
            idx = strike_to_idx[quote.contract.strike]
            oi = quote.open_interest

            if quote.contract.option_type == OptionType.CALL:
                call_oi[idx] = oi
                vanna_call[idx] = quote.vanna if quote.vanna else 0.0
                charm_call[idx] = quote.charm if quote.charm else 0.0
            else:
                put_oi[idx] = oi
                vanna_put[idx] = quote.vanna if quote.vanna else 0.0
                charm_put[idx] = quote.charm if quote.charm else 0.0

        # Vanna exposure: dealers short calls, long puts typically
        # Vanna = dDelta/dVol = dVega/dSpot
        # Positive vanna: delta increases as vol increases
        total_vanna = np.sum(-call_oi * vanna_call * self.lot_size + put_oi * vanna_put * self.lot_size)
        total_charm = np.sum(-call_oi * charm_call * self.lot_size + put_oi * charm_put * self.lot_size)

        return {
            'strikes': strikes,
            'vanna': -call_oi * vanna_call + put_oi * vanna_put,
            'charm': -call_oi * charm_call + put_oi * charm_put,
            'total_vanna': total_vanna * self.lot_size,
            'total_charm': total_charm * self.lot_size,
            'vanna_peak_strike': strikes[np.argmax(np.abs(-call_oi * vanna_call + put_oi * vanna_put))],
            'charm_peak_strike': strikes[np.argmax(np.abs(-call_oi * charm_call + put_oi * charm_put))]
        }


class RegimeDetector:
    """
    Advanced Regime Detection combining GEX, DEX, VIX, PCR, and Price Action
    Based on research findings for Indian markets
    """

    def __init__(self, gex_engine: GEXEngine, dex_engine: DEXEngine, vanna_charm_engine: VannaCharmEngine):
        self.gex_engine = gex_engine
        self.dex_engine = dex_engine
        self.vanna_charm_engine = vanna_charm_engine
        self.regime_history: List[RegimeSignal] = []

    def detect_regime(
        self, chain: OptionChainSnapshot, spot: float, vix: float,
        pcr: float, realized_vol: float, timestamp: datetime
    ) -> RegimeSignal:
        """Comprehensive regime detection"""

        # Compute GEX profile
        gex_profile = self.gex_engine.compute_gex_profile(chain, spot)
        dex_profile = self.dex_engine.compute_dex_profile(chain, spot)
        vc_profile = self.vanna_charm_engine.compute_vanna_charm_profile(chain, spot)

        # Distance to gamma flip
        distance_to_flip = (spot - gex_profile.flip_strike) / spot * 100

        # GEX magnitude classification (from Shintal Shah's research)
        gex_magnitude = abs(gex_profile.total_gex)
        if gex_magnitude < 6500:  # 6500 Cr threshold
            gex_strength = "WEAK"
        elif gex_magnitude < 19000:
            gex_strength = "OPTIMAL"
        else:
            gex_strength = "COMPLACENT"

        # Determine regime
        regime, confidence, signal_strength = self._classify_regime(
            gex_profile, dex_profile, vc_profile, vix, pcr,
            realized_vol, distance_to_flip, gex_strength, spot
        )

        signal = RegimeSignal(
            regime=regime,
            confidence=confidence,
            gex_flip=gex_profile.flip_strike,
            total_gex=gex_profile.total_gex,
            total_dex=dex_profile.total_dex,
            vix=vix,
            pcr=pcr,
            distance_to_flip_pct=distance_to_flip,
            signal_strength=signal_strength,
            timestamp=timestamp,
            metadata={
                'gex_strength': gex_strength,
                'max_gamma_strike': gex_profile.max_gamma_strike,
                'call_wall': gex_profile.call_wall,
                'put_wall': gex_profile.put_wall,
                'vanna': vc_profile['total_vanna'],
                'charm': vc_profile['total_charm']
            }
        )

        self.regime_history.append(signal)
        return signal

    def _classify_regime(
        self, gex: GEXProfile, dex: DEXProfile, vc: Dict,
        vix: float, pcr: float, rv: float,
        dist_to_flip: float, gex_str: str, spot: float
    ) -> Tuple[Regime, float, float]:
        """Core regime classification logic"""

        # High VIX regime
        if vix > 25:
            return Regime.HIGH_VIX, 0.9, 1.0

        # Expiry week regime (5 DTE or less)
        dte = (gex.expiry - gex.timestamp.date()).days
        if dte <= 5:
            return Regime.EXPIRY_WEEK, 0.85, 1.2

        # GEX-based regime (primary classifier)
        if gex.total_gex > 0:
            # Positive GEX regime
            if gex_str == "OPTIMAL" and abs(dist_to_flip) < 1.0:
                # Strong pinning regime
                return Regime.POSITIVE_GAMMA, 0.85, 1.0
            elif dist_to_flip > 2.0:
                # Above flip, strong mean reversion
                return Regime.POSITIVE_GAMMA, 0.75, 0.8
            else:
                return Regime.POSITIVE_GAMMA, 0.65, 0.6
        else:
            # Negative GEX regime
            if gex_str == "WEAK":
                return Regime.NEGATIVE_GAMMA, 0.7, 1.3  # Higher signal strength = more risk
            else:
                return Regime.NEGATIVE_GAMMA, 0.8, 1.1

    def get_regime_for_strategy(self, regime_signal: RegimeSignal) -> Dict[str, any]:
        """Get strategy recommendations based on regime"""
        recommendations = {
            Regime.POSITIVE_GAMMA: {
                'preferred_strategies': ['iron_condor', 'short_straddle', 'short_strangle', 'butterfly'],
                'avoid_strategies': ['long_straddle', 'long_strangle', 'directional_buying'],
                'position_sizing': 'normal_to_increased',
                'profit_target': '50%',
                'stop_loss': '100%',
                'management': 'active_at_21_dte',
                'notes': 'Mean reversion favored, sell premium at extremes'
            },
            Regime.NEGATIVE_GAMMA: {
                'preferred_strategies': ['ratio_spreads', 'directional_spreads', 'long_options_defined_risk'],
                'avoid_strategies': ['short_straddle', 'short_strangle', 'naked_selling'],
                'position_sizing': 'reduced',
                'profit_target': '30-40%',
                'stop_loss': '50-75%',
                'management': 'tight_stops_no_rolls',
                'notes': 'Trend continuation likely, avoid short gamma'
            },
            Regime.HIGH_VIX: {
                'preferred_strategies': ['iron_condor_wide', 'ratio_spreads', 'calendar_spreads'],
                'avoid_strategies': ['short_atm_straddle', 'naked_short'],
                'position_sizing': 'reduced_50%',
                'profit_target': '40%',
                'stop_loss': '75%',
                'management': 'wait_for_iv_crush',
                'notes': 'High premium but high risk, wait for IV contraction'
            },
            Regime.EXPIRY_WEEK: {
                'preferred_strategies': ['0dte_defined_risk', 'gamma_scalping', 'expiry_day_straddle'],
                'avoid_strategies': ['overnight_undefined_risk'],
                'position_sizing': 'minimal',
                'profit_target': '25%',
                'stop_loss': '50%',
                'management': 'intraday_only',
                'notes': 'Gamma dominates, only defined risk intraday'
            },
            Regime.NEUTRAL: {
                'preferred_strategies': ['iron_condor', 'butterfly', 'calendar_spread'],
                'avoid_strategies': ['aggressive_directional'],
                'position_sizing': 'normal',
                'profit_target': '50%',
                'stop_loss': '100%',
                'management': 'standard',
                'notes': 'Balanced approach, monitor for regime change'
            }
        }

        return recommendations.get(regime_signal.regime, recommendations[Regime.NEUTRAL])

    def get_flip_levels(self, lookback: int = 20) -> Dict:
        """Get recent gamma flip levels for reference"""
        if not self.gex_engine.gamma_flip_history:
            return {}

        recent = self.gex_engine.gamma_flip_history[-lookback:]
        flips = [f[1] for f in recent]

        return {
            'current_flip': flips[-1] if flips else None,
            'avg_flip': np.mean(flips),
            'flip_std': np.std(flips),
            'min_flip': np.min(flips),
            'max_flip': np.max(flips),
            'trend': 'rising' if len(flips) > 5 and flips[-1] > np.mean(flips[-5:]) else 'falling'
        }


class MarketStructureAnalyzer:
    """Analyze market structure using OI, Volume, and Price Action"""

    @staticmethod
    def analyze_oi_structure(chain: OptionChainSnapshot) -> Dict:
        """Analyze Open Interest structure"""
        call_oi = {}
        put_oi = {}

        for quote in chain.contracts.values():
            strike = quote.contract.strike
            if quote.contract.option_type == OptionType.CALL:
                call_oi[strike] = quote.open_interest
            else:
                put_oi[strike] = quote.open_interest

        strikes = sorted(set(call_oi.keys()) | set(put_oi.keys()))

        # Max pain calculation
        max_pain = MarketStructureAnalyzer._calculate_max_pain(strikes, call_oi, put_oi)

        # Support/Resistance from OI
        call_wall = max(call_oi, key=call_oi.get) if call_oi else chain.spot_price
        put_wall = max(put_oi, key=put_oi.get) if put_oi else chain.spot_price

        # PCR by strike
        pcr_by_strike = {}
        for s in strikes:
            c = call_oi.get(s, 0)
            p = put_oi.get(s, 0)
            if c > 0:
                pcr_by_strike[s] = p / c

        return {
            'max_pain': max_pain,
            'call_wall': call_wall,
            'put_wall': put_wall,
            'pcr_by_strike': pcr_by_strike,
            'total_call_oi': sum(call_oi.values()),
            'total_put_oi': sum(put_oi.values()),
            'overall_pcr': sum(put_oi.values()) / max(sum(call_oi.values()), 1)
        }

    @staticmethod
    def _calculate_max_pain(strikes: List[float], call_oi: Dict, put_oi: Dict) -> float:
        """Calculate max pain strike"""
        min_pain = float('inf')
        max_pain_strike = strikes[0] if strikes else 0

        for test_strike in strikes:
            pain = 0
            for s in strikes:
                call_pain = max(call_oi.get(s, 0) * (test_strike - s), 0) if test_strike > s else 0
                put_pain = max(put_oi.get(s, 0) * (s - test_strike), 0) if test_strike < s else 0
                pain += call_pain + put_pain

            if pain < min_pain:
                min_pain = pain
                max_pain_strike = test_strike

        return max_pain_strike

    @staticmethod
    def analyze_volume_profile(chain: OptionChainSnapshot) -> Dict:
        """Analyze volume profile for liquidity assessment"""
        total_volume = sum(q.volume for q in chain.contracts.values())
        atm_strike = chain.get_atm_strike()

        atm_volume = sum(
            q.volume for q in chain.contracts.values()
            if abs(q.contract.strike - atm_strike) <= 100
        )

        return {
            'total_volume': total_volume,
            'atm_volume': atm_volume,
            'atm_volume_pct': atm_volume / max(total_volume, 1) * 100,
            'liquidity_score': min(total_volume / 100000, 1.0)
        }


def create_regime_detector(lot_size: int = 75) -> RegimeDetector:
    """Factory function to create complete regime detection system"""
    gex = GEXEngine(lot_size)
    dex = DEXEngine(lot_size)
    vc = VannaCharmEngine(lot_size)
    return RegimeDetector(gex, dex, vc)