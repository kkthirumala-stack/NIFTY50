"""
Data ingestion layer for Nifty options - supports multiple data sources
"""
from abc import ABC, abstractmethod
from datetime import datetime, date, timedelta
from typing import List, Dict, Optional, Iterator, Tuple
import pandas as pd
import numpy as np
import requests
import os
import logging
from pathlib import Path
import json
import pickle
from concurrent.futures import ThreadPoolExecutor, as_completed

from ..config.models import (
    OptionContract, OptionQuote, OptionChainSnapshot, OptionType, MarketData
)
from ..config.settings import SETTINGS, DataSource, DataConfig

logger = logging.getLogger(__name__)


class DataProvider(ABC):
    """Abstract base class for data providers"""

    @abstractmethod
    def get_expiries(self, symbol: str, from_date: date, to_date: date) -> List[date]:
        pass

    @abstractmethod
    def get_chain_snapshot(self, symbol: str, expiry: date, at: datetime) -> OptionChainSnapshot:
        pass

    @abstractmethod
    def get_candles(
        self, symbol: str, expiry: date, strike: float, option_type: OptionType,
        interval: str, from_dt: datetime, to_dt: datetime
    ) -> pd.DataFrame:
        pass

    @abstractmethod
    def get_spot_candles(self, symbol: str, interval: str, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        pass

    @abstractmethod
    def get_vix_data(self, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        pass


class MockDataProvider(DataProvider):
    """Mock data provider for testing and development"""

    def __init__(self, config: DataConfig):
        self.config = config
        self._spot_cache: Dict[str, pd.DataFrame] = {}
        self._vix_cache: Optional[pd.DataFrame] = None
        self._generate_mock_data()

    def _generate_mock_data(self):
        """Generate realistic mock data for 2 years"""
        np.random.seed(42)
        start = pd.Timestamp(self.config.start_date)
        end = pd.Timestamp(self.config.end_date)

        # Generate spot price data
        dates = pd.date_range(start, end, freq='1min')
        dates = dates[dates.indexer_between_time('09:15', '15:30')]
        dates = dates[dates.dayofweek < 5]

        n = len(dates)
        returns = np.random.normal(0.0000003, 0.0005, n)  # per-minute: ~15% a year
        spot = 22000 * np.exp(np.cumsum(returns))

        self._spot_df = pd.DataFrame({
            'timestamp': dates,
            'open': spot,
            'high': spot * (1 + np.abs(np.random.normal(0, 0.002, n))),
            'low': spot * (1 - np.abs(np.random.normal(0, 0.002, n))),
            'close': spot,
            'volume': np.random.randint(100000, 1000000, n)
        }).set_index('timestamp')

        # Generate VIX data
        vix_dates = pd.date_range(start, end, freq='1D')
        vix_dates = vix_dates[vix_dates.dayofweek < 5]
        vix_values = 14 + np.random.gamma(2, 3, len(vix_dates))
        self._vix_df = pd.DataFrame({
            'timestamp': vix_dates,
            'vix': np.clip(vix_values, 9, 45)
        }).set_index('timestamp')

        # Generate expiry calendar
        self._expiries = self._generate_expiry_calendar(start.date(), end.date())

    def _generate_expiry_calendar(self, start: date, end: date) -> List[date]:
        """Generate weekly and monthly expiry dates"""
        expiries = []
        current = start
        while current <= end:
            # Weekly expiries (Thursdays)
            if current.weekday() == 3:  # Thursday
                expiries.append(current)
            # Monthly expiries (last Thursday)
            if current.month != (current + timedelta(days=7)).month:
                if current.weekday() == 3:
                    expiries.append(current)
            current += timedelta(days=1)
        return sorted(set(expiries))

    def get_expiries(self, symbol: str, from_date: date, to_date: date) -> List[date]:
        return [e for e in self._expiries if from_date <= e <= to_date]

    def get_chain_snapshot(self, symbol: str, expiry: date, at: datetime) -> OptionChainSnapshot:
        """Generate mock option chain"""
        spot_row = self._spot_df.loc[:at].iloc[-1] if len(self._spot_df.loc[:at]) > 0 else self._spot_df.iloc[0]
        spot = spot_row['close']

        atm = round(spot / 50) * 50
        # Extend strike range to support wide strategies like 12-leg (needs ±2350)
        strikes = list(range(int(atm) - 2500, int(atm) + 2550, 50))
        contracts = {}
        vix = self._get_vix_at(at)
        days_to_expiry = (expiry - at.date()).days
        t = max(days_to_expiry / 365, 1/365)

        for strike in strikes:
            for opt_type in [OptionType.CALL, OptionType.PUT]:
                # Black-Scholes approximation for mock prices
                moneyness = strike / spot
                if opt_type == OptionType.CALL:
                    intrinsic = max(spot - strike, 0)
                    # Proper delta: ITM -> 1, ATM -> 0.5, OTM -> 0
                    d1 = (np.log(spot / strike) + (0.05 + 0.5 * (vix/100)**2) * t) / ((vix/100) * np.sqrt(t)) if t > 0 else 0
                    from scipy.stats import norm
                    delta = norm.cdf(d1) if t > 0 else (1.0 if strike < spot else 0.0)
                else:
                    intrinsic = max(strike - spot, 0)
                    # Proper delta for put: ITM -> -1, ATM -> -0.5, OTM -> 0
                    d1 = (np.log(spot / strike) + (0.05 + 0.5 * (vix/100)**2) * t) / ((vix/100) * np.sqrt(t)) if t > 0 else 0
                    from scipy.stats import norm
                    delta = norm.cdf(d1) - 1 if t > 0 else (-1.0 if strike > spot else 0.0)

                iv = vix / 100 * (0.9 + 0.2 * abs(moneyness - 1) * 5)
                # Better time value: higher for ATM, lower for far OTM/ITM
                # Use a more realistic formula
                if opt_type == OptionType.CALL:
                    time_value = max(0, spot * iv * np.sqrt(t) * 0.4 * np.exp(-0.5 * ((strike - spot) / (spot * 0.1))**2))
                else:
                    time_value = max(0, spot * iv * np.sqrt(t) * 0.4 * np.exp(-0.5 * ((strike - spot) / (spot * 0.1))**2))
                
                # Price = intrinsic + time value
                price = max(intrinsic + time_value, 0.5)

                gamma = 0.01 / spot * np.exp(-0.5 * ((strike - spot) / (spot * 0.05))**2) / (iv * np.sqrt(t))
                theta = -price * 0.02 / max(days_to_expiry, 1)
                vega = spot * np.sqrt(t) * 0.01 * np.exp(-0.5 * ((strike - spot) / (spot * 0.1))**2)

                contract = OptionContract(symbol, expiry, strike, opt_type)
                quote = OptionQuote(
                    contract=contract,
                    timestamp=at,
                    open=price * 0.99,
                    high=price * 1.02,
                    low=price * 0.98,
                    close=price,
                    volume=np.random.randint(100, 10000),
                    open_interest=np.random.randint(1000, 50000),
                    implied_volatility=iv,
                    delta=delta,
                    gamma=gamma,
                    theta=theta,
                    vega=vega,
                    bid=price * 0.995,
                    ask=price * 1.005
                )
                contracts[contract.key] = quote

        return OptionChainSnapshot(
            timestamp=at,
            spot_price=spot,
            contracts=contracts,
            india_vix=vix,
            atm_strike=atm
        )

    def _get_vix_at(self, dt: datetime) -> float:
        idx = self._vix_df.index[self._vix_df.index <= dt]
        if len(idx) > 0:
            return self._vix_df.loc[idx[-1], 'vix']
        return 15.0

    def get_candles(
        self, symbol: str, expiry: date, strike: float, option_type: OptionType,
        interval: str, from_dt: datetime, to_dt: datetime
    ) -> pd.DataFrame:
        # Generate mock intraday candles for a specific contract
        dates = pd.date_range(from_dt, to_dt, freq='1min')
        dates = dates[dates.indexer_between_time('09:15', '15:30')]
        dates = dates[dates.dayofweek < 5]

        n = len(dates)
        if n == 0:
            return pd.DataFrame()

        spot_slice = self._spot_df.loc[from_dt:to_dt]['close']
        if len(spot_slice) == 0:
            return pd.DataFrame()

        # Simulate option price based on spot movement
        base_price = 100 + np.random.normal(0, 20)
        returns = np.random.normal(0, 0.02, n)
        prices = base_price * np.exp(np.cumsum(returns))
        prices = np.maximum(prices, 0.05)

        return pd.DataFrame({
            'timestamp': dates,
            'open': prices,
            'high': prices * (1 + np.abs(np.random.normal(0, 0.01, n))),
            'low': prices * (1 - np.abs(np.random.normal(0, 0.01, n))),
            'close': prices,
            'volume': np.random.randint(100, 5000, n),
            'open_interest': np.random.randint(1000, 20000, n)
        }).set_index('timestamp')

    def get_spot_candles(self, symbol: str, interval: str, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        return self._spot_df.loc[from_dt:to_dt].copy()

    def get_vix_data(self, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        return self._vix_df.loc[from_dt:to_dt].copy()


class MoneyTicksProvider(DataProvider):
    """MoneyTicks API provider"""

    def __init__(self, config: DataConfig):
        self.config = config
        self.base_url = "https://api.moneyticks.com/api/v1/options"
        self.headers = {"Authorization": f"Bearer {config.api_key}"}
        self.cache_dir = Path(config.cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _cache_key(self, *parts) -> Path:
        key = "_".join(str(p) for p in parts)
        return self.cache_dir / f"{key}.parquet"

    def get_expiries(self, symbol: str, from_date: date, to_date: date) -> List[date]:
        cache_file = self._cache_key("expiries", symbol, from_date, to_date)
        if cache_file.exists():
            df = pd.read_parquet(cache_file)
            return df['date'].dt.date.tolist()

        url = f"{self.base_url}/{symbol}/expiries"
        params = {"from": from_date.isoformat(), "to": to_date.isoformat()}
        resp = requests.get(url, headers=self.headers, params=params)
        resp.raise_for_status()
        data = resp.json()
        expiries = [pd.Timestamp(e["date"]).date() for e in data["expiries"]]
        pd.DataFrame({"date": expiries}).to_parquet(cache_file)
        return expiries

    def get_chain_snapshot(self, symbol: str, expiry: date, at: datetime) -> OptionChainSnapshot:
        url = f"{self.base_url}/{symbol}/chain"
        params = {"expiry": expiry.isoformat(), "at": at.isoformat()}
        resp = requests.get(url, headers=self.headers, params=params)
        resp.raise_for_status()
        data = resp.json()

        contracts = {}
        for row in data["chain"]:
            strike = row["strike"]
            for opt_type_str, opt_data in [("CE", row.get("ce")), ("PE", row.get("pe"))]:
                if opt_data:
                    opt_type = OptionType(opt_type_str)
                    contract = OptionContract(symbol, expiry, strike, opt_type)
                    quote = OptionQuote(
                        contract=contract,
                        timestamp=at,
                        open=opt_data.get("open", opt_data["close"]),
                        high=opt_data.get("high", opt_data["close"]),
                        low=opt_data.get("low", opt_data["close"]),
                        close=opt_data["close"],
                        volume=opt_data.get("volume", 0),
                        open_interest=opt_data.get("oi", 0),
                        implied_volatility=opt_data.get("iv"),
                        delta=opt_data.get("delta"),
                        gamma=opt_data.get("gamma"),
                        theta=opt_data.get("theta"),
                        vega=opt_data.get("vega"),
                        bid=opt_data.get("bid"),
                        ask=opt_data.get("ask")
                    )
                    contracts[contract.key] = quote

        return OptionChainSnapshot(
            timestamp=at,
            spot_price=data["meta"]["spot"],
            contracts=contracts,
            india_vix=data["meta"].get("vix"),
            atm_strike=data["meta"].get("atm")
        )

    def get_candles(
        self, symbol: str, expiry: date, strike: float, option_type: OptionType,
        interval: str, from_dt: datetime, to_dt: datetime
    ) -> pd.DataFrame:
        cache_file = self._cache_key("candles", symbol, expiry, strike, option_type.value, interval, from_dt.date(), to_dt.date())
        if cache_file.exists():
            return pd.read_parquet(cache_file)

        url = f"{self.base_url}/{symbol}/candles"
        all_rows = []
        cursor = None
        while True:
            params = {
                "expiry": expiry.isoformat(),
                "strike": strike,
                "optionType": option_type.value,
                "interval": interval,
                "from": from_dt.isoformat(),
                "to": to_dt.isoformat()
            }
            if cursor:
                params["cursor"] = cursor

            resp = requests.get(url, headers=self.headers, params=params)
            resp.raise_for_status()
            payload = resp.json()
            all_rows.extend(payload["candles"])
            cursor = payload.get("nextCursor")
            if not cursor:
                break

        if not all_rows:
            return pd.DataFrame()

        df = pd.DataFrame(all_rows)
        df["ts"] = pd.to_datetime(df["ts"])
        df = df.set_index("ts").sort_index()
        df.to_parquet(cache_file)
        return df

    def get_spot_candles(self, symbol: str, interval: str, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        # Use futures or index data
        url = f"{self.base_url}/{symbol}/candles"
        params = {
            "expiry": "spot",
            "interval": interval,
            "from": from_dt.isoformat(),
            "to": to_dt.isoformat()
        }
        resp = requests.get(url, headers=self.headers, params=params)
        resp.raise_for_status()
        data = resp.json()
        df = pd.DataFrame(data["candles"])
        df["ts"] = pd.to_datetime(df["ts"])
        return df.set_index("ts").sort_index()

    def get_vix_data(self, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        # VIX data might be separate endpoint
        return pd.DataFrame()


class DataManager:
    """Central data management with caching and multi-source support"""

    def __init__(self, config: Optional[DataConfig] = None):
        self.config = config or SETTINGS.data
        self.provider = self._create_provider()
        self._expiry_cache: Dict[str, List[date]] = {}
        self._chain_cache: Dict[str, OptionChainSnapshot] = {}

    def _create_provider(self) -> DataProvider:
        if self.config.source == DataSource.MONEYTICKS:
            return MoneyTicksProvider(self.config)
        elif self.config.source == DataSource.MOCK:
            return MockDataProvider(self.config)
        else:
            logger.warning(f"Provider {self.config.source} not implemented, using mock")
            return MockDataProvider(self.config)

    def get_expiries(self, symbol: str, from_date: date, to_date: date) -> List[date]:
        key = f"{symbol}_{from_date}_{to_date}"
        if key not in self._expiry_cache:
            self._expiry_cache[key] = self.provider.get_expiries(symbol, from_date, to_date)
        return self._expiry_cache[key]

    def get_chain_at(self, symbol: str, expiry: date, at: datetime) -> OptionChainSnapshot:
        key = f"{symbol}_{expiry}_{at.isoformat()}"
        if key not in self._chain_cache:
            self._chain_cache[key] = self.provider.get_chain_snapshot(symbol, expiry, at)
        return self._chain_cache[key]

    def get_spot_series(self, symbol: str, from_dt: datetime, to_dt: datetime) -> pd.Series:
        df = self.provider.get_spot_candles(symbol, self.config.interval, from_dt, to_dt)
        return df['close'] if not df.empty else pd.Series(dtype=float)

    def get_vix_series(self, from_dt: datetime, to_dt: datetime) -> pd.Series:
        df = self.provider.get_vix_data(from_dt, to_dt)
        return df['vix'] if not df.empty else pd.Series(dtype=float)

    def get_option_series(
        self, symbol: str, expiry: date, strike: float, option_type: OptionType,
        from_dt: datetime, to_dt: datetime
    ) -> pd.DataFrame:
        return self.provider.get_candles(symbol, expiry, strike, option_type, self.config.interval, from_dt, to_dt)

    def build_market_data_series(self, symbol: str, from_dt: datetime, to_dt: datetime) -> pd.DataFrame:
        """Build comprehensive market data DataFrame with all regime indicators"""
        spot = self.get_spot_series(symbol, from_dt, to_dt)
        vix = self.get_vix_series(from_dt, to_dt)

        # Align on common index
        common_idx = spot.index.intersection(vix.index) if not vix.empty else spot.index
        if len(common_idx) == 0:
            common_idx = spot.index

        df = pd.DataFrame(index=common_idx)
        df['spot'] = spot.reindex(common_idx, method='ffill')
        df['vix'] = vix.reindex(common_idx, method='ffill') if not vix.empty else 15.0

        # Calculate returns and realized vol
        df['returns'] = df['spot'].pct_change()
        df['realized_vol_20'] = df['returns'].rolling(20).std() * np.sqrt(252 * 375)  # annualized

        # IV percentile (rolling)
        df['iv_percentile'] = df['vix'].rolling(252).rank(pct=True) * 100

        # PCR approximation from OI (would need actual data)
        df['pcr'] = 1.0  # placeholder

        # GEX/DEX would be computed from full chain
        df['gex_total'] = 0.0
        df['gex_flip'] = df['spot']
        df['dex_total'] = 0.0

        # Regime classification
        df['regime'] = self._classify_regime(df)
        df['trend'] = self._classify_trend(df)

        return df.dropna()

    def _classify_regime(self, df: pd.DataFrame) -> pd.Series:
        """Classify market regime based on GEX, VIX, trend"""
        regimes = []
        for _, row in df.iterrows():
            if row['vix'] > 25:
                regimes.append('HIGH_VIX')
            elif row['gex_total'] > 0:
                regimes.append('POSITIVE_GAMMA')
            elif row['gex_total'] < 0:
                regimes.append('NEGATIVE_GAMMA')
            else:
                regimes.append('NEUTRAL')
        return pd.Series(regimes, index=df.index)

    def _classify_trend(self, df: pd.DataFrame) -> pd.Series:
        """Classify trend using multiple timeframes"""
        trends = []
        sma_20 = df['spot'].rolling(20).mean()
        sma_50 = df['spot'].rolling(50).mean()
        for i in range(len(df)):
            if i < 50:
                trends.append('UNKNOWN')
            elif df['spot'].iloc[i] > sma_20.iloc[i] > sma_50.iloc[i]:
                trends.append('BULLISH')
            elif df['spot'].iloc[i] < sma_20.iloc[i] < sma_50.iloc[i]:
                trends.append('BEARISH')
            else:
                trends.append('SIDEWAYS')
        return pd.Series(trends, index=df.index)

    def clear_cache(self):
        self._expiry_cache.clear()
        self._chain_cache.clear()


def create_data_manager(config: Optional[DataConfig] = None) -> DataManager:
    """Factory function to create DataManager"""
    return DataManager(config)