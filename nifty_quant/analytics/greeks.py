"""
Advanced Greeks Calculator and IV Surface Modeling
Implements Black-Scholes, Binomial, and numerical Greeks with IV surface fitting
"""
import numpy as np
import pandas as pd
from datetime import datetime, date
from typing import Dict, List, Optional, Tuple, Callable
from dataclasses import dataclass
from scipy.stats import norm
from scipy.optimize import minimize_scalar, brentq
from scipy.interpolate import RegularGridInterpolator, griddata, SmoothBivariateSpline
import warnings
warnings.filterwarnings('ignore')

from ..config.models import OptionContract, OptionType, Greeks
from ..config.settings import SETTINGS
from ..config.models import OptionChainSnapshot, MultiLegPosition


@dataclass
class IVSurface:
    """Implied Volatility Surface representation"""
    expiries: np.ndarray  # days to expiry
    strikes: np.ndarray   # strike prices
    iv_grid: np.ndarray   # IV values [expiry_idx, strike_idx]
    spot: float
    timestamp: datetime
    interpolator: Optional[Callable] = None

    def get_iv(self, dte: float, strike: float) -> float:
        """Get interpolated IV for given DTE and strike"""
        if self.interpolator is None:
            self._build_interpolator()
        try:
            return float(self.interpolator(dte, strike))
        except:
            # Fallback to nearest neighbor
            exp_idx = np.argmin(np.abs(self.expiries - dte))
            strike_idx = np.argmin(np.abs(self.strikes - strike))
            return self.iv_grid[exp_idx, strike_idx]

    def _build_interpolator(self):
        """Build 2D interpolator for IV surface"""
        # Use griddata for scattered data interpolation
        points = []
        values = []
        for i, exp in enumerate(self.expiries):
            for j, strike in enumerate(self.strikes):
                if not np.isnan(self.iv_grid[i, j]):
                    points.append([exp, strike])
                    values.append(self.iv_grid[i, j])

        if len(points) < 4:
            self.interpolator = None
            return

        points = np.array(points)
        values = np.array(values)

        # Create regular grid for RegularGridInterpolator
        xi = np.linspace(self.expiries.min(), self.expiries.max(), 20)
        yi = np.linspace(self.strikes.min(), self.strikes.max(), 30)
        zi = griddata(points, values, (xi[:, None], yi[None, :]), method='cubic', fill_value=np.nan)

        # Fill NaN with nearest
        from scipy.ndimage import gaussian_filter
        zi = gaussian_filter(np.nan_to_num(zi, nan=np.nanmean(zi)), sigma=1)

        self.interpolator = RegularGridInterpolator(
            (xi, yi), zi, bounds_error=False, fill_value=np.nanmedian(zi)
        )


class BlackScholesCalculator:
    """High-performance Black-Scholes calculator with all Greeks"""

    @staticmethod
    def d1(S: float, K: float, T: float, r: float, sigma: float, q: float = 0.0) -> float:
        """Calculate d1 parameter"""
        if T <= 0 or sigma <= 0:
            return 0.0
        return (np.log(S / K) + (r - q + 0.5 * sigma**2) * T) / (sigma * np.sqrt(T))

    @staticmethod
    def d2(S: float, K: float, T: float, r: float, sigma: float, q: float = 0.0) -> float:
        """Calculate d2 parameter"""
        d1 = BlackScholesCalculator.d1(S, K, T, r, sigma, q)
        return d1 - sigma * np.sqrt(T) if T > 0 else 0.0

    @staticmethod
    def price(S: float, K: float, T: float, r: float, sigma: float, option_type: OptionType, q: float = 0.0) -> float:
        """Black-Scholes option price"""
        if T <= 0:
            if option_type == OptionType.CALL:
                return max(S - K, 0.0)
            else:
                return max(K - S, 0.0)

        if sigma <= 0:
            return max(S - K, 0.0) if option_type == OptionType.CALL else max(K - S, 0.0)

        d1 = BlackScholesCalculator.d1(S, K, T, r, sigma, q)
        d2 = BlackScholesCalculator.d2(S, K, T, r, sigma, q)

        if option_type == OptionType.CALL:
            return S * np.exp(-q * T) * norm.cdf(d1) - K * np.exp(-r * T) * norm.cdf(d2)
        else:
            return K * np.exp(-r * T) * norm.cdf(-d2) - S * np.exp(-q * T) * norm.cdf(-d1)

    @staticmethod
    def greeks(S: float, K: float, T: float, r: float, sigma: float, option_type: OptionType, q: float = 0.0) -> Greeks:
        """Calculate all Greeks"""
        if T <= 0 or sigma <= 0:
            return Greeks()

        d1 = BlackScholesCalculator.d1(S, K, T, r, sigma, q)
        d2 = BlackScholesCalculator.d2(S, K, T, r, sigma, q)

        sqrt_T = np.sqrt(T)
        n_d1 = norm.pdf(d1)
        N_d1 = norm.cdf(d1)
        N_d2 = norm.cdf(d2)

        discount_r = np.exp(-r * T)
        discount_q = np.exp(-q * T)

        if option_type == OptionType.CALL:
            delta = discount_q * N_d1
            theta = (-S * discount_q * n_d1 * sigma / (2 * sqrt_T)
                     - r * K * discount_r * N_d2
                     + q * S * discount_q * N_d1) / 365
            rho = K * T * discount_r * N_d2 / 100
        else:
            delta = -discount_q * norm.cdf(-d1)
            theta = (-S * discount_q * n_d1 * sigma / (2 * sqrt_T)
                     + r * K * discount_r * norm.cdf(-d2)
                     - q * S * discount_q * norm.cdf(-d1)) / 365
            rho = -K * T * discount_r * norm.cdf(-d2) / 100

        gamma = discount_q * n_d1 / (S * sigma * sqrt_T)
        vega = S * discount_q * n_d1 * sqrt_T / 100
        vomma = vega * d1 * d2 / sigma
        charm = -discount_q * (n_d1 * (2 * (r - q) * T - d2 * sigma * sqrt_T) / (2 * T * sigma * sqrt_T) + q * N_d1) / 365
        vanna = -n_d1 * d2 / sigma

        return Greeks(
            delta=delta,
            gamma=gamma,
            theta=theta,
            vega=vega,
            rho=rho,
            vomma=vomma,
            charm=charm,
            vanna=vanna
        )

    @staticmethod
    def implied_volatility(
        price: float, S: float, K: float, T: float, r: float,
        option_type: OptionType, q: float = 0.0,
        max_iter: int = 100, tol: float = 1e-6
    ) -> float:
        """Calculate implied volatility using Brent's method"""
        if T <= 0:
            return 0.0

        intrinsic = max(S - K, 0.0) if option_type == OptionType.CALL else max(K - S, 0.0)
        if price < intrinsic * 0.99:
            return 0.01

        def objective(sigma: float) -> float:
            if sigma <= 0:
                return price - intrinsic
            theoretical = BlackScholesCalculator.price(S, K, T, r, sigma, option_type, q)
            return theoretical - price

        try:
            # Bracket the root
            low, high = 0.001, 5.0
            f_low = objective(low)
            f_high = objective(high)

            # Expand bracket if needed
            while f_low * f_high > 0 and high < 10.0:
                high *= 2
                f_high = objective(high)

            if f_low * f_high > 0:
                return 0.20  # Default fallback

            return brentq(objective, low, high, xtol=tol, maxiter=max_iter)
        except:
            return 0.20

    @staticmethod
    def delta_from_strike(S: float, K: float, T: float, r: float, sigma: float, option_type: OptionType, q: float = 0.0) -> float:
        """Get delta for a given strike"""
        greeks = BlackScholesCalculator.greeks(S, K, T, r, sigma, option_type, q)
        return greeks.delta


class IVSurfaceBuilder:
    """Build IV surface from option chain snapshots"""

    def __init__(self, risk_free_rate: float = 0.065):
        self.r = risk_free_rate
        self.calculator = BlackScholesCalculator()

    def build_surface(
        self, chain: 'OptionChainSnapshot', spot: float, timestamp: datetime
    ) -> IVSurface:
        """Build IV surface from option chain"""
        # Group by expiry
        expiry_groups: Dict[date, List] = {}
        for quote in chain.contracts.values():
            exp = quote.contract.expiry
            if exp not in expiry_groups:
                expiry_groups[exp] = []
            expiry_groups[exp].append(quote)

        expiries = []
        strikes_set = set()
        iv_data = {}

        for expiry, quotes in expiry_groups.items():
            dte = (expiry - timestamp.date()).days
            if dte <= 0:
                continue

            expiries.append(dte)
            for quote in quotes:
                if quote.implied_volatility and quote.implied_volatility > 0.01:
                    strikes_set.add(quote.contract.strike)
                    key = (dte, quote.contract.strike)
                    if key not in iv_data:
                        iv_data[key] = []
                    iv_data[key].append(quote.implied_volatility)

        if not expiries:
            return self._empty_surface(spot, timestamp)

        expiries = np.array(sorted(expiries))
        strikes = np.array(sorted(strikes_set))

        # Build grid
        iv_grid = np.full((len(expiries), len(strikes)), np.nan)

        for i, exp in enumerate(expiries):
            for j, strike in enumerate(strikes):
                key = (exp, strike)
                if key in iv_data and iv_data[key]:
                    iv_grid[i, j] = np.median(iv_data[key])

        # Fill missing values using interpolation
        iv_grid = self._fill_iv_grid(iv_grid, expiries, strikes, spot)

        return IVSurface(
            expiries=expiries,
            strikes=strikes,
            iv_grid=iv_grid,
            spot=spot,
            timestamp=timestamp
        )

    def _fill_iv_grid(
        self, iv_grid: np.ndarray, expiries: np.ndarray, strikes: np.ndarray, spot: float
    ) -> np.ndarray:
        """Fill NaN values in IV grid using smoothing"""
        from scipy.ndimage import gaussian_filter

        # First pass: fill forward/backward along strikes
        for i in range(len(expiries)):
            row = iv_grid[i, :]
            mask = ~np.isnan(row)
            if mask.sum() >= 2:
                from scipy.interpolate import interp1d
                f = interp1d(strikes[mask], row[mask], kind='linear', bounds_error=False, fill_value='extrapolate')
                iv_grid[i, :] = f(strikes)

        # Second pass: fill across expiries
        for j in range(len(strikes)):
            col = iv_grid[:, j]
            mask = ~np.isnan(col)
            if mask.sum() >= 2:
                from scipy.interpolate import interp1d
                f = interp1d(expiries[mask], col[mask], kind='linear', bounds_error=False, fill_value='extrapolate')
                iv_grid[:, j] = f(expiries)

        # Final smoothing
        iv_grid = gaussian_filter(np.nan_to_num(iv_grid, nan=0.2), sigma=0.5)

        # Ensure reasonable bounds
        iv_grid = np.clip(iv_grid, 0.05, 2.0)

        return iv_grid

    def _empty_surface(self, spot: float, timestamp: datetime) -> IVSurface:
        """Create empty surface with flat IV"""
        expiries = np.array([7, 14, 30, 45, 60])
        strikes = np.array([spot * 0.8, spot * 0.9, spot, spot * 1.1, spot * 1.2])
        iv_grid = np.full((len(expiries), len(strikes)), 0.15)
        return IVSurface(expiries, strikes, iv_grid, spot, timestamp)

    def fit_smile(self, dte: float, strikes: np.ndarray, ivs: np.ndarray) -> Dict:
        """Fit volatility smile using SABR or polynomial"""
        # SABR model parameters: alpha, beta, rho, nu
        # Simplified: fit quadratic in log-moneyness
        moneyness = np.log(strikes / strikes[len(strikes)//2])
        valid = ~np.isnan(ivs) & (ivs > 0)
        if valid.sum() < 3:
            return {'alpha': ivs[valid].mean() if valid.any() else 0.2, 'beta': 0.5, 'rho': 0, 'nu': 0}

        coeffs = np.polyfit(moneyness[valid], ivs[valid], 2)
        atm_iv = coeffs[2]
        skew = coeffs[1]
        curvature = coeffs[0]

        return {
            'atm_iv': atm_iv,
            'skew': skew,
            'curvature': curvature,
            'moneyness': moneyness,
            'fitted_iv': np.polyval(coeffs, moneyness)
        }


class GreeksEngine:
    """High-performance Greeks calculation engine for portfolios"""

    def __init__(self, risk_free_rate: float = 0.065):
        self.r = risk_free_rate
        self.calculator = BlackScholesCalculator()
        self.iv_builder = IVSurfaceBuilder(risk_free_rate)
        self._iv_surface_cache: Dict[str, IVSurface] = {}

    def calculate_position_greeks(
        self, position: 'MultiLegPosition', spot: float, timestamp: datetime,
        iv_surface: Optional[IVSurface] = None
    ) -> Greeks:
        """Calculate aggregate Greeks for a multi-leg position"""
        total = Greeks()

        for leg in position.legs:
            contract = leg.contract
            dte = (contract.expiry - timestamp.date()).days
            T = max(dte / 365.0, 1/365)

            # Get IV for this contract
            if iv_surface:
                iv = iv_surface.get_iv(dte, contract.strike)
            elif leg.current_greeks and leg.current_greeks.delta != 0:
                # Use existing Greeks if available
                total += leg.current_greeks * leg.side.value * leg.quantity
                continue
            else:
                iv = 0.15  # Default

            greeks = self.calculator.greeks(
                spot, contract.strike, T, self.r, iv, contract.option_type
            )
            total += greeks * leg.side.value * leg.quantity

        return total

    def calculate_leg_greeks(
        self, contract: OptionContract, spot: float, timestamp: datetime,
        iv: float
    ) -> Greeks:
        """Calculate Greeks for a single leg"""
        dte = (contract.expiry - timestamp.date()).days
        T = max(dte / 365.0, 1/365)
        return self.calculator.greeks(spot, contract.strike, T, self.r, iv, contract.option_type)

    def update_position_prices(
        self, position: 'MultiLegPosition', chain: 'OptionChainSnapshot'
    ):
        """Update position with current market prices and Greeks"""
        for leg in position.legs:
            quote = chain.get_quote(leg.contract)
            if quote:
                leg.current_price = quote.mid
                if quote.implied_volatility:
                    dte = (leg.contract.expiry - chain.timestamp.date()).days
                    T = max(dte / 365.0, 1/365)
                    leg.current_greeks = self.calculator.greeks(
                        chain.spot_price, leg.contract.strike, T, self.r,
                        quote.implied_volatility, leg.contract.option_type
                    )

    def get_delta_neutral_hedge(self, position: 'MultiLegPosition', spot: float) -> Dict:
        """Calculate delta-neutral hedge requirements"""
        total_delta = position.delta
        hedge_qty = -total_delta / spot  # Futures contracts needed
        return {
            'delta': total_delta,
            'hedge_futures': round(hedge_qty, 2),
            'hedge_notional': round(hedge_qty * spot, 2)
        }

    def scenario_analysis(
        self, position: 'MultiLegPosition', spot: float,
        spot_shifts: List[float] = None, vol_shifts: List[float] = None,
        time_shifts: List[int] = None
    ) -> pd.DataFrame:
        """Run scenario analysis on position"""
        if spot_shifts is None:
            spot_shifts = np.linspace(-0.10, 0.10, 21)  # -10% to +10%
        if vol_shifts is None:
            vol_shifts = [-0.05, -0.02, 0, 0.02, 0.05]
        if time_shifts is None:
            time_shifts = [0, 1, 3, 5, 7]

        results = []
        base_spot = spot

        for d_spot in spot_shifts:
            new_spot = base_spot * (1 + d_spot)
            for d_vol in vol_shifts:
                for d_time in time_shifts:
                    pnl = 0
                    for leg in position.legs:
                        # Approximate PnL using Greeks
                        delta_pnl = leg.side.value * leg.quantity * leg.contract.lot_size * leg.entry_greeks.delta * (new_spot - base_spot) if leg.entry_greeks else 0
                        gamma_pnl = 0.5 * leg.side.value * leg.quantity * leg.contract.lot_size * (leg.entry_greeks.gamma if leg.entry_greeks else 0) * (new_spot - base_spot)**2
                        theta_pnl = leg.side.value * leg.quantity * leg.contract.lot_size * (leg.entry_greeks.theta if leg.entry_greeks else 0) * d_time
                        vega_pnl = leg.side.value * leg.quantity * leg.contract.lot_size * (leg.entry_greeks.vega if leg.entry_greeks else 0) * d_vol
                        pnl += delta_pnl + gamma_pnl + theta_pnl + vega_pnl

                    results.append({
                        'spot_shift_pct': d_spot * 100,
                        'vol_shift': d_vol,
                        'days_passed': d_time,
                        'spot': new_spot,
                        'pnl': pnl
                    })

        return pd.DataFrame(results)


def create_greeks_engine(risk_free_rate: float = None) -> GreeksEngine:
    """Factory function"""
    return GreeksEngine(risk_free_rate or SETTINGS.analytics.risk_free_rate)