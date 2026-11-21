"""
Analytics and Reporting Module
Comprehensive performance analysis, visualization, and report generation
"""
import numpy as np
import pandas as pd
from datetime import date, datetime
from typing import Dict, List, Optional, Any, Union, Callable
from dataclasses import dataclass, field
from enum import Enum
import json
import logging
from pathlib import Path
from functools import lru_cache

try:
    import matplotlib.pyplot as plt
    import matplotlib.dates as mdates
    import seaborn as sns
    PLOTTING_AVAILABLE = True
except ImportError:
    PLOTTING_AVAILABLE = False

try:
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    PLOTLY_AVAILABLE = True
except ImportError:
    PLOTLY_AVAILABLE = False

from ..config.models import BacktestResult, TradeRecord, MarketData
from ..config.settings import SETTINGS, AnalyticsConfig

logger = logging.getLogger(__name__)


# ============================================================
# ORIGINAL PERFORMANCE ANALYZER (restored)
# ============================================================

class PerformanceAnalyzer:
    """Comprehensive performance analysis"""

    def __init__(self, result: BacktestResult, config: AnalyticsConfig = None):
        self.result = result
        self.config = config or SETTINGS.analytics
        self.trades_df = self._trades_to_dataframe()

    def _trades_to_dataframe(self) -> pd.DataFrame:
        """Convert trades to DataFrame for analysis"""
        if not self.result.trades:
            return pd.DataFrame()

        data = []
        for t in self.result.trades:
            data.append({
                'entry_time': t.entry_time,
                'exit_time': t.exit_time,
                'entry_spot': t.entry_spot,
                'exit_spot': t.exit_spot,
                'pnl': t.net_pnl_after_costs,
                'return_pct': t.return_pct,
                'holding_days': t.holding_days,
                'exit_reason': t.exit_reason,
                'strategy': t.strategy_type,
                'dte_entry': t.dte_at_entry,
                'dte_exit': t.dte_at_exit,
                'rolls': t.rolls,
                'win': t.win
            })
        return pd.DataFrame(data)

    def calculate_advanced_metrics(self) -> Dict:
        """Calculate advanced performance metrics"""
        if self.trades_df.empty:
            return {}

        returns = self.trades_df['pnl']
        equity = np.array(self.result.equity_curve)
        daily_returns = np.diff(equity) / equity[:-1]

        metrics = {}

        # Basic
        metrics['total_trades'] = len(self.trades_df)
        metrics['win_rate'] = self.result.win_rate
        metrics['profit_factor'] = self.result.profit_factor
        metrics['expectancy'] = self.result.expectancy
        metrics['avg_win'] = self.result.avg_win
        metrics['avg_loss'] = self.result.avg_loss

        # Risk-adjusted
        metrics['sharpe'] = self.result.sharpe_ratio
        metrics['sortino'] = self.result.sortino_ratio
        metrics['calmar'] = self.result.calmar_ratio
        metrics['cagr'] = self.result.cagr

        # Drawdown
        metrics['max_drawdown'] = self.result.max_drawdown_pct
        metrics['max_drawdown_duration'] = self.result.max_drawdown_duration
        metrics['avg_drawdown'] = np.mean(self.result.drawdown_curve) * 100
        metrics['recovery_factor'] = self.result.total_return_pct / self.result.max_drawdown_pct if self.result.max_drawdown_pct > 0 else 0

        # Trade distribution
        metrics['best_trade'] = self.result.best_trade
        metrics['worst_trade'] = self.result.worst_trade
        metrics['avg_holding_days'] = self.result.avg_holding_days
        metrics['consecutive_wins'] = self.result.consecutive_wins
        metrics['consecutive_losses'] = self.result.consecutive_losses

        # Tail metrics
        metrics['var_95'] = np.percentile(returns, 5) if len(returns) > 0 else 0
        metrics['var_99'] = np.percentile(returns, 1) if len(returns) > 0 else 0
        metrics['cvar_95'] = returns[returns <= metrics['var_95']].mean() if len(returns[returns <= metrics['var_95']]) > 0 else 0
        metrics['skewness'] = pd.Series(returns).skew()
        metrics['kurtosis'] = pd.Series(returns).kurtosis()

        # Efficiency metrics
        metrics['system_quality_number'] = self._calculate_sqn()
        metrics['kelly_criterion'] = self._calculate_kelly()
        metrics['risk_of_ruin'] = self._calculate_ror()

        # Monthly stats
        if len(self.result.monthly_returns) > 0:
            monthly = pd.Series(self.result.monthly_returns)
            metrics['winning_months'] = (monthly > 0).sum()
            metrics['losing_months'] = (monthly < 0).sum()
            metrics['avg_winning_month'] = monthly[monthly > 0].mean() if (monthly > 0).any() else 0
            metrics['avg_losing_month'] = monthly[monthly < 0].mean() if (monthly < 0).any() else 0
            metrics['best_month'] = monthly.max()
            metrics['worst_month'] = monthly.min()

        # Exit reason analysis
        if 'exit_reason' in self.trades_df.columns:
            exit_stats = self.trades_df.groupby('exit_reason').agg(
                count=('pnl', 'count'),
                avg_pnl=('pnl', 'mean'),
                win_rate=('win', 'mean')
            ).to_dict()
            metrics['exit_reason_stats'] = exit_stats

        # Strategy breakdown (if multiple strategies)
        if 'strategy' in self.trades_df.columns:
            strategy_stats = self.trades_df.groupby('strategy').agg(
                count=('pnl', 'count'),
                total_pnl=('pnl', 'sum'),
                win_rate=('win', 'mean'),
                avg_pnl=('pnl', 'mean')
            ).to_dict()
            metrics['strategy_stats'] = strategy_stats

        return metrics

    def _calculate_sqn(self) -> float:
        """Calculate System Quality Number (Van Tharp)"""
        if self.trades_df.empty:
            return 0
        returns = self.trades_df['pnl']
        if len(returns) < 2:
            return 0
        mean_r = returns.mean()
        std_r = returns.std()
        if std_r == 0:
            return 0
        sqn = np.sqrt(len(returns)) * mean_r / std_r
        return sqn

    def _calculate_kelly(self) -> float:
        """Calculate Kelly criterion from trade history"""
        if self.trades_df.empty:
            return 0
        wins = self.trades_df[self.trades_df['win']]['pnl']
        losses = self.trades_df[~self.trades_df['win']]['pnl']
        if len(wins) == 0 or len(losses) == 0:
            return 0
        win_rate = len(wins) / len(self.trades_df)
        avg_win = wins.mean()
        avg_loss = abs(losses.mean())
        if avg_loss == 0:
            return 0
        b = avg_win / avg_loss
        kelly = (b * win_rate - (1 - win_rate)) / b
        return max(0, kelly)

    def _calculate_ror(self, risk_per_trade: float = 0.02) -> float:
        """Calculate Risk of Ruin (simplified)"""
        if self.trades_df.empty:
            return 0
        kelly = self._calculate_kelly()
        if kelly <= 0:
            return 1.0
        # Simplified: RoR ≈ exp(-2 * kelly * capital / risk_per_trade)
        # Using trade-level approximation
        win_rate = self.result.win_rate / 100
        avg_win = self.result.avg_win
        avg_loss = abs(self.result.avg_loss)
        if avg_loss == 0:
            return 0
        p = win_rate
        q = 1 - win_rate
        ror = ((q / p) ** (1 / risk_per_trade)) if p > 0 else 1
        return min(1, max(0, ror))

    def analyze_by_holding_period(self) -> pd.DataFrame:
        """Analyze performance by holding period"""
        if self.trades_df.empty:
            return pd.DataFrame()

        bins = [0, 1, 3, 5, 10, 20, 30, 100]
        labels = ['0-1', '1-3', '3-5', '5-10', '10-20', '20-30', '30+']
        self.trades_df['holding_bucket'] = pd.cut(self.trades_df['holding_days'], bins=bins, labels=labels)

        return self.trades_df.groupby('holding_bucket', observed=True).agg(
            count=('pnl', 'count'),
            avg_pnl=('pnl', 'mean'),
            win_rate=('win', 'mean'),
            total_pnl=('pnl', 'sum')
        ).reset_index()

    def analyze_by_dte(self) -> pd.DataFrame:
        """Analyze performance by DTE at entry"""
        if self.trades_df.empty:
            return pd.DataFrame()

        bins = [0, 10, 20, 30, 40, 50, 60, 100]
        labels = ['0-10', '10-20', '20-30', '30-40', '40-50', '50-60', '60+']
        self.trades_df['dte_bucket'] = pd.cut(self.trades_df['dte_entry'], bins=bins, labels=labels)

        return self.trades_df.groupby('dte_bucket', observed=True).agg(
            count=('pnl', 'count'),
            avg_pnl=('pnl', 'mean'),
            win_rate=('win', 'mean'),
            total_pnl=('pnl', 'sum')
        ).reset_index()

    def analyze_by_month(self) -> pd.DataFrame:
        """Monthly performance breakdown"""
        if self.trades_df.empty:
            return pd.DataFrame()

        self.trades_df['month'] = self.trades_df['entry_time'].dt.to_period('M')
        return self.trades_df.groupby('month').agg(
            trades=('pnl', 'count'),
            total_pnl=('pnl', 'sum'),
            win_rate=('win', 'mean'),
            avg_pnl=('pnl', 'mean')
        ).reset_index()


# ============================================================
# ORIGINAL REPORT GENERATOR (restored)
# ============================================================

class ReportGenerator:
    """Generate comprehensive backtest reports"""

    def __init__(self, result: BacktestResult, config: AnalyticsConfig = None):
        self.result = result
        self.config = config or SETTINGS.analytics
        self.analyzer = PerformanceAnalyzer(result, config)
        self.output_dir = Path(self.config.report_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def generate_text_report(self) -> str:
        """Generate detailed text report"""
        metrics = self.analyzer.calculate_advanced_metrics()

        report = []
        report.append("=" * 80)
        report.append("NIFTY QUANTITATIVE OPTIONS STRATEGY - BACKTEST REPORT")
        report.append("=" * 80)
        report.append(f"Generated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
        report.append(f"Config Hash: {self.result.config_hash}")
        report.append(f"Period: {self.result.start_date} to {self.result.end_date}")
        report.append("")

        # Capital
        report.append("CAPITAL SUMMARY")
        report.append("-" * 40)
        report.append(f"Initial Capital:      Rs.{self.result.initial_capital:,.0f}")
        report.append(f"Final Capital:        Rs.{self.result.final_capital:,.0f}")
        report.append(f"Total Return:         Rs.{self.result.total_return:,.0f} ({self.result.total_return_pct:.2f}%)")
        report.append(f"CAGR:                 {self.result.cagr:.2f}%")
        report.append("")

        # Risk Metrics
        report.append("RISK METRICS")
        report.append("-" * 40)
        report.append(f"Sharpe Ratio:         {self.result.sharpe_ratio:.3f}")
        report.append(f"Sortino Ratio:        {self.result.sortino_ratio:.3f}")
        report.append(f"Calmar Ratio:         {self.result.calmar_ratio:.3f}")
        report.append(f"Max Drawdown:         Rs.{self.result.max_drawdown:,.0f} ({self.result.max_drawdown_pct:.2f}%)")
        report.append(f"Max DD Duration:      {self.result.max_drawdown_duration} days")
        report.append(f"Recovery Factor:      {metrics.get('recovery_factor', 0):.2f}")
        report.append(f"System Quality Number: {metrics.get('system_quality_number', 0):.2f}")
        report.append(f"Kelly Criterion:      {metrics.get('kelly_criterion', 0):.3f}")
        report.append(f"Risk of Ruin:         {metrics.get('risk_of_ruin', 0):.2%}")
        report.append("")

        # Trade Statistics
        report.append("TRADE STATISTICS")
        report.append("-" * 40)
        report.append(f"Total Trades:         {self.result.total_trades}")
        report.append(f"Winning Trades:       {self.result.winning_trades}")
        report.append(f"Losing Trades:        {self.result.losing_trades}")
        report.append(f"Win Rate:             {self.result.win_rate:.2f}%")
        report.append(f"Profit Factor:        {self.result.profit_factor:.3f}")
        report.append(f"Expectancy:           Rs.{self.result.expectancy:,.0f}")
        report.append(f"Avg Win:              Rs.{self.result.avg_win:,.0f}")
        report.append(f"Avg Loss:             Rs.{self.result.avg_loss:,.0f}")
        report.append(f"Best Trade:           Rs.{self.result.best_trade:,.0f}")
        report.append(f"Worst Trade:          Rs.{self.result.worst_trade:,.0f}")
        report.append(f"Avg Holding Days:     {self.result.avg_holding_days:.1f}")
        report.append(f"Max Consecutive Wins: {self.result.consecutive_wins}")
        report.append(f"Max Consecutive Losses: {self.result.consecutive_losses}")
        report.append("")

        # Monthly Stats
        if 'winning_months' in metrics:
            report.append("MONTHLY STATISTICS")
            report.append("-" * 40)
            report.append(f"Winning Months:       {metrics['winning_months']}")
            report.append(f"Losing Months:        {metrics['losing_months']}")
            report.append(f"Avg Winning Month:    {metrics['avg_winning_month']:.2f}%")
            report.append(f"Avg Losing Month:     {metrics['avg_losing_month']:.2f}%")
            report.append(f"Best Month:           {metrics['best_month']:.2f}%")
            report.append(f"Worst Month:          {metrics['worst_month']:.2f}%")
            report.append("")

        # Exit Reason Analysis
        if 'exit_reason_stats' in metrics:
            report.append("EXIT REASON ANALYSIS")
            report.append("-" * 40)
            for reason, stats in metrics['exit_reason_stats']['count'].items():
                avg = metrics['exit_reason_stats']['avg_pnl'][reason]
                wr = metrics['exit_reason_stats']['win_rate'][reason] * 100
                report.append(f"  {reason:20s}: {stats:3d} trades, Avg PnL: Rs.{avg:>10,.0f}, WR: {wr:.1f}%")
            report.append("")

        # Tail Risk
        report.append("TAIL RISK METRICS")
        report.append("-" * 40)
        report.append(f"VaR (95%):            Rs.{metrics.get('var_95', 0):,.0f}")
        report.append(f"VaR (99%):            Rs.{metrics.get('var_99', 0):,.0f}")
        report.append(f"CVaR (95%):           Rs.{metrics.get('cvar_95', 0):,.0f}")
        report.append(f"Skewness:             {metrics.get('skewness', 0):.3f}")
        report.append(f"Kurtosis:             {metrics.get('kurtosis', 0):.3f}")
        report.append("")

        # Strategy Params
        report.append("STRATEGY PARAMETERS")
        report.append("-" * 40)
        for key, value in self.result.strategy_params.items():
            report.append(f"  {key}: {value}")

        report.append("")
        report.append("=" * 80)

        return "\n".join(report)

    def generate_json_report(self) -> Dict:
        """Generate JSON report for programmatic access"""
        metrics = self.analyzer.calculate_advanced_metrics()

        return {
            'metadata': {
                'generated_at': datetime.now().isoformat(),
                'config_hash': self.result.config_hash,
                'period': f"{self.result.start_date} to {self.result.end_date}"
            },
            'capital': {
                'initial': self.result.initial_capital,
                'final': self.result.final_capital,
                'total_return': self.result.total_return,
                'total_return_pct': self.result.total_return_pct,
                'cagr': self.result.cagr
            },
            'risk_metrics': {
                'sharpe': self.result.sharpe_ratio,
                'sortino': self.result.sortino_ratio,
                'calmar': self.result.calmar_ratio,
                'max_drawdown_pct': self.result.max_drawdown_pct,
                'max_drawdown_duration': self.result.max_drawdown_duration,
                'recovery_factor': metrics.get('recovery_factor', 0),
                'system_quality_number': metrics.get('system_quality_number', 0),
                'kelly_criterion': metrics.get('kelly_criterion', 0),
                'risk_of_ruin': metrics.get('risk_of_ruin', 0)
            },
            'trade_stats': {
                'total_trades': self.result.total_trades,
                'winning_trades': self.result.winning_trades,
                'losing_trades': self.result.losing_trades,
                'win_rate': self.result.win_rate,
                'profit_factor': self.result.profit_factor,
                'expectancy': self.result.expectancy,
                'avg_win': self.result.avg_win,
                'avg_loss': self.result.avg_loss,
                'best_trade': self.result.best_trade,
                'worst_trade': self.result.worst_trade,
                'avg_holding_days': self.result.avg_holding_days,
                'consecutive_wins': self.result.consecutive_wins,
                'consecutive_losses': self.result.consecutive_losses
            },
            'monthly_stats': {
                'winning_months': metrics.get('winning_months', 0),
                'losing_months': metrics.get('losing_months', 0),
                'avg_winning_month': metrics.get('avg_winning_month', 0),
                'avg_losing_month': metrics.get('avg_losing_month', 0),
                'best_month': metrics.get('best_month', 0),
                'worst_month': metrics.get('worst_month', 0)
            },
            'tail_risk': {
                'var_95': metrics.get('var_95', 0),
                'var_99': metrics.get('var_99', 0),
                'cvar_95': metrics.get('cvar_95', 0),
                'skewness': metrics.get('skewness', 0),
                'kurtosis': metrics.get('kurtosis', 0)
            },
            'exit_analysis': metrics.get('exit_reason_stats', {}),
            'strategy_analysis': metrics.get('strategy_stats', {}),
            'equity_curve': self.result.equity_curve,
            'drawdown_curve': self.result.drawdown_curve,
            'monthly_returns': self.result.monthly_returns,
            'yearly_returns': self.result.yearly_returns,
            'config': self.result.strategy_params
        }

    def save_reports(self, prefix: str = "backtest"):
        """Save all report formats"""
        # Text report
        text_report = self.generate_text_report()
        text_path = self.output_dir / f"{prefix}_report.txt"
        text_path.write_text(text_report)

        # JSON report
        json_report = self.generate_json_report()
        json_path = self.output_dir / f"{prefix}_report.json"
        json_path.write_text(json.dumps(json_report, indent=2, default=str))

        # CSV trades
        if self.config.save_trade_log and self.result.trades:
            trades_df = self.analyzer._trades_to_dataframe()
            csv_path = self.output_dir / f"{prefix}_trades.csv"
            trades_df.to_csv(csv_path, index=False)

        logger.info(f"Reports saved to {self.output_dir}")

        return {
            'text': str(text_path),
            'json': str(json_path),
            'csv': str(self.output_dir / f"{prefix}_trades.csv") if self.config.save_trade_log else None
        }


# ============================================================
# ORIGINAL PLOT GENERATOR (restored)
# ============================================================

class PlotGenerator:
    """Generate performance visualization charts"""

    def __init__(self, result: BacktestResult, config: AnalyticsConfig = None):
        self.result = result
        self.config = config or SETTINGS.analytics
        self.output_dir = Path(self.config.plot_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def plot_equity_curve(self, save: bool = True) -> str:
        """Plot equity curve with drawdown"""
        if not PLOTTING_AVAILABLE:
            return ""

        fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(12, 8), gridspec_kw={'height_ratios': [3, 1]}, sharex=True)

        # Equity curve
        equity = self.result.equity_curve
        dates = pd.date_range(self.result.start_date, periods=len(equity), freq='D')
        ax1.plot(dates, equity, 'b-', linewidth=1, label='Equity')
        ax1.axhline(y=self.result.initial_capital, color='k', linestyle='--', alpha=0.5, label='Initial Capital')
        ax1.fill_between(dates, equity, self.result.initial_capital,
                         where=(np.array(equity) >= self.result.initial_capital),
                         color='green', alpha=0.1)
        ax1.fill_between(dates, equity, self.result.initial_capital,
                         where=(np.array(equity) < self.result.initial_capital),
                         color='red', alpha=0.1)
        ax1.set_ylabel('Capital (Rs.)')
        ax1.set_title(f'Equity Curve - {self.result.config_hash} | Return: {self.result.total_return_pct:.1f}% | CAGR: {self.result.cagr:.1f}%')
        ax1.legend()
        ax1.grid(True, alpha=0.3)

        # Drawdown
        dd = np.array(self.result.drawdown_curve) * 100
        ax2.fill_between(dates, dd, 0, color='red', alpha=0.3)
        ax2.plot(dates, dd, 'r-', linewidth=0.5)
        ax2.set_ylabel('Drawdown (%)')
        ax2.set_xlabel('Date')
        ax2.set_title(f'Max Drawdown: {self.result.max_drawdown_pct:.1f}%')
        ax2.grid(True, alpha=0.3)
        ax2.invert_yaxis()

        plt.tight_layout()

        if save:
            path = self.output_dir / f"equity_curve_{self.result.config_hash}.png"
            plt.savefig(path, dpi=150, bbox_inches='tight')
            plt.close()
            return str(path)

        plt.show()
        return ""

    def plot_monthly_returns_heatmap(self, save: bool = True) -> str:
        """Plot monthly returns heatmap"""
        if not PLOTTING_AVAILABLE or not self.result.monthly_returns:
            return ""

        # Convert to DataFrame
        data = []
        for period_str, ret in self.result.monthly_returns.items():
            try:
                period = pd.Period(period_str, freq='M')
                data.append({'year': period.year, 'month': period.month, 'return': ret})
            except:
                continue

        if not data:
            return ""

        df = pd.DataFrame(data)
        pivot = df.pivot(index='year', columns='month', values='return')

        fig, ax = plt.subplots(figsize=(12, 6))
        sns.heatmap(pivot, annot=True, fmt='.1f', cmap='RdYlGn', center=0,
                    cbar_kws={'label': 'Return (%)'}, ax=ax)
        ax.set_title('Monthly Returns Heatmap (%)')
        ax.set_xlabel('Month')
        ax.set_ylabel('Year')

        plt.tight_layout()

        if save:
            path = self.output_dir / f"monthly_heatmap_{self.result.config_hash}.png"
            plt.savefig(path, dpi=150, bbox_inches='tight')
            plt.close()
            return str(path)

        plt.show()
        return ""

    def plot_trade_distribution(self, save: bool = True) -> str:
        """Plot trade PnL distribution"""
        if not PLOTTING_AVAILABLE or not self.result.trades:
            return ""

        pnls = [t.net_pnl_after_costs for t in self.result.trades]

        fig, axes = plt.subplots(2, 2, figsize=(12, 10))

        # Histogram
        axes[0, 0].hist(pnls, bins=50, edgecolor='black', alpha=0.7)
        axes[0, 0].axvline(x=0, color='red', linestyle='--')
        axes[0, 0].axvline(x=np.mean(pnls), color='blue', linestyle='--', label=f'Mean: Rs.{np.mean(pnls):.0f}')
        axes[0, 0].set_xlabel('PnL (Rs.)')
        axes[0, 0].set_ylabel('Frequency')
        axes[0, 0].set_title('Trade PnL Distribution')
        axes[0, 0].legend()
        axes[0, 0].grid(True, alpha=0.3)

        # Q-Q plot
        from scipy import stats
        stats.probplot(pnls, dist="norm", plot=axes[0, 1])
        axes[0, 1].set_title('Q-Q Plot (Normal)')
        axes[0, 1].grid(True, alpha=0.3)

        # Cumulative PnL
        cum_pnl = np.cumsum(pnls)
        axes[1, 0].plot(cum_pnl)
        axes[1, 0].set_xlabel('Trade Number')
        axes[1, 0].set_ylabel('Cumulative PnL (Rs.)')
        axes[1, 0].set_title('Cumulative PnL')
        axes[1, 0].grid(True, alpha=0.3)

        # Rolling Sharpe
        if len(pnls) > 20:
            returns = np.array(pnls)
            rolling_sharpe = pd.Series(returns).rolling(20).apply(
                lambda x: np.mean(x) / np.std(x) * np.sqrt(252) if np.std(x) > 0 else 0
            )
            axes[1, 1].plot(rolling_sharpe)
            axes[1, 1].axhline(y=0, color='k', linestyle='-', alpha=0.3)
            axes[1, 1].set_xlabel('Trade Number')
            axes[1, 1].set_ylabel('Rolling Sharpe (20-trade)')
            axes[1, 1].set_title('Rolling Sharpe Ratio')
            axes[1, 1].grid(True, alpha=0.3)

        plt.tight_layout()

        if save:
            path = self.output_dir / f"trade_distribution_{self.result.config_hash}.png"
            plt.savefig(path, dpi=150, bbox_inches='tight')
            plt.close()
            return str(path)

        plt.show()
        return ""

    def plot_regime_performance(self, save: bool = True) -> str:
        """Plot performance by regime"""
        if not PLOTTING_AVAILABLE or not self.result.regime_performance:
            return ""

        regimes = list(self.result.regime_performance.keys())
        metrics = ['win_rate', 'avg_pnl', 'total_pnl', 'trade_count']

        fig, axes = plt.subplots(2, 2, figsize=(12, 10))

        for i, metric in enumerate(metrics):
            ax = axes[i // 2, i % 2]
            values = [self.result.regime_performance[r].get(metric, 0) for r in regimes]
            bars = ax.bar(regimes, values)
            ax.set_title(f'Performance by Regime: {metric}')
            ax.set_ylabel(metric)
            ax.tick_params(axis='x', rotation=45)

            # Color bars
            for bar, val in zip(bars, values):
                bar.set_color('green' if val > 0 else 'red')

        plt.tight_layout()

        if save:
            path = self.output_dir / f"regime_performance_{self.result.config_hash}.png"
            plt.savefig(path, dpi=150, bbox_inches='tight')
            plt.close()
            return str(path)

        plt.show()
        return ""

    def generate_all_plots(self) -> Dict[str, str]:
        """Generate all standard plots"""
        paths = {}
        paths['equity'] = self.plot_equity_curve()
        paths['monthly_heatmap'] = self.plot_monthly_returns_heatmap()
        paths['trade_distribution'] = self.plot_trade_distribution()
        paths['regime_performance'] = self.plot_regime_performance()
        return paths


# ============================================================
# NEW FILTERING & STRATEGY COMPARISON CLASSES
# ============================================================

class FilterOperator(Enum):
    """Filter operators for strategy comparison"""
    EQ = "eq"           # Equal
    NE = "ne"           # Not equal
    GT = "gt"           # Greater than
    GTE = "gte"         # Greater than or equal
    LT = "lt"           # Less than
    LTE = "lte"         # Less than or equal
    IN = "in"           # In list
    NOT_IN = "not_in"   # Not in list
    BETWEEN = "between" # Between two values
    CONTAINS = "contains"  # String contains


@dataclass
class FilterCondition:
    """Single filter condition"""
    column: str
    operator: FilterOperator
    value: Any
    
    def apply(self, series: pd.Series) -> pd.Series:
        """Apply filter to a pandas Series"""
        if self.operator == FilterOperator.EQ:
            return series == self.value
        elif self.operator == FilterOperator.NE:
            return series != self.value
        elif self.operator == FilterOperator.GT:
            return series > self.value
        elif self.operator == FilterOperator.GTE:
            return series >= self.value
        elif self.operator == FilterOperator.LT:
            return series < self.value
        elif self.operator == FilterOperator.LTE:
            return series <= self.value
        elif self.operator == FilterOperator.IN:
            return series.isin(self.value)
        elif self.operator == FilterOperator.NOT_IN:
            return ~series.isin(self.value)
        elif self.operator == FilterOperator.BETWEEN:
            if isinstance(self.value, (list, tuple)) and len(self.value) == 2:
                return (series >= self.value[0]) & (series <= self.value[1])
            return pd.Series([True] * len(series), index=series.index)
        elif self.operator == FilterOperator.CONTAINS:
            return series.astype(str).str.contains(str(self.value), case=False, na=False)
        return pd.Series([True] * len(series), index=series.index)


@dataclass
class StrategyFilter:
    """Collection of filter conditions for strategy comparison"""
    conditions: List[FilterCondition] = field(default_factory=list)
    
    def add(self, column: str, operator: Union[FilterOperator, str], value: Any) -> 'StrategyFilter':
        """Add a filter condition (chainable)"""
        if isinstance(operator, str):
            operator = FilterOperator(operator)
        self.conditions.append(FilterCondition(column, operator, value))
        return self
    
    def apply(self, df: pd.DataFrame) -> pd.DataFrame:
        """Apply all filters to DataFrame"""
        if not self.conditions:
            return df
        
        mask = pd.Series([True] * len(df), index=df.index)
        for condition in self.conditions:
            mask &= condition.apply(df[condition.column])
        return df[mask]
    
    def clear(self) -> 'StrategyFilter':
        """Clear all filters"""
        self.conditions.clear()
        return self
    
    def to_dict(self) -> Dict:
        """Serialize to dictionary"""
        return {
            'conditions': [
                {
                    'column': c.column,
                    'operator': c.operator.value,
                    'value': c.value
                }
                for c in self.conditions
            ]
        }
    
    @classmethod
    def from_dict(cls, data: Dict) -> 'StrategyFilter':
        """Deserialize from dictionary"""
        filter_obj = cls()
        for c in data.get('conditions', []):
            filter_obj.conditions.append(FilterCondition(
                column=c['column'],
                operator=FilterOperator(c['operator']),
                value=c['value']
            ))
        return filter_obj


class StrategyComparisonTable:
    """Strategy comparison table with filtering and sorting"""
    
    # Column definitions with metadata
    COLUMNS = {
        'strategy': {'label': 'Strategy', 'type': 'string', 'sortable': True},
        'entry_exit_dte': {'label': 'Entry-Exit DTE', 'type': 'string', 'sortable': True},
        'trades': {'label': 'Trades', 'type': 'int', 'sortable': True, 'format': '{:,}'},
        'win_rate': {'label': 'Win Rate %', 'type': 'float', 'sortable': True, 'format': '{:.1f}%'},
        'total_pnl': {'label': 'Total P&L', 'type': 'float', 'sortable': True, 'format': '₹{:,.0f}'},
        'avg_pnl': {'label': 'Avg P&L', 'type': 'float', 'sortable': True, 'format': '₹{:,.0f}'},
        'max_dd': {'label': 'Max DD %', 'type': 'float', 'sortable': True, 'format': '{:.1f}%'},
        'sharpe': {'label': 'Sharpe', 'type': 'float', 'sortable': True, 'format': '{:.2f}'},
        'calmar': {'label': 'Calmar', 'type': 'float', 'sortable': True, 'format': '{:.2f}'},
        'sortino': {'label': 'Sortino', 'type': 'float', 'sortable': True, 'format': '{:.2f}'},
        'profit_factor': {'label': 'Profit Factor', 'type': 'float', 'sortable': True, 'format': '{:.2f}'},
        'cost_pct': {'label': 'Cost %', 'type': 'float', 'sortable': True, 'format': '{:.1f}%'},
        'longest_lose_streak': {'label': 'Longest Lose Streak', 'type': 'int', 'sortable': True, 'format': '{}'},
    }
    
    # Default column order for display
    DEFAULT_COLUMNS = [
        'strategy', 'entry_exit_dte', 'trades', 'win_rate', 'total_pnl', 
        'avg_pnl', 'max_dd', 'sharpe', 'calmar', 'sortino', 
        'profit_factor', 'cost_pct', 'longest_lose_streak'
    ]
    
    def __init__(self, results: List[BacktestResult] = None):
        self.results = results or []
        self._df: Optional[pd.DataFrame] = None
        self._filter = StrategyFilter()
        self._sort_column: Optional[str] = None
        self._sort_ascending: bool = True
        self._visible_columns = self.DEFAULT_COLUMNS.copy()
        self._rebuild_dataframe()
    
    def add_result(self, result: BacktestResult):
        """Add a backtest result"""
        self.results.append(result)
        self._rebuild_dataframe()
    
    def set_results(self, results: List[BacktestResult]):
        """Replace all results"""
        self.results = results
        self._rebuild_dataframe()
    
    def _rebuild_dataframe(self):
        """Rebuild internal DataFrame from results"""
        if not self.results:
            self._df = pd.DataFrame(columns=self.COLUMNS.keys())
            return
        
        rows = []
        for result in self.results:
            # Calculate cost percentage
            total_costs = sum(
                t.commission + t.slippage + t.taxes 
                for t in result.trades
            ) if result.trades else 0
            gross_credit = sum(
                abs(t.net_premium) for t in result.trades
            ) if result.trades else 1
            cost_pct = (total_costs / gross_credit * 100) if gross_credit > 0 else 0
            
            # Entry-Exit DTE string
            entry_dte = result.strategy_params.get('entry_dte', 'N/A')
            exit_dte = result.strategy_params.get('exit_dte', 'N/A')
            dte_str = f"{entry_dte}-{exit_dte}"
            
            row = {
                'strategy': result.strategy_params.get('strategy_type', 'Unknown'),
                'entry_exit_dte': dte_str,
                'trades': result.total_trades,
                'win_rate': result.win_rate,
                'total_pnl': result.total_return,
                'avg_pnl': result.expectancy,
                'max_dd': result.max_drawdown_pct,
                'sharpe': result.sharpe_ratio,
                'calmar': result.calmar_ratio,
                'sortino': result.sortino_ratio,
                'profit_factor': result.profit_factor,
                'cost_pct': cost_pct,
                'longest_lose_streak': result.consecutive_losses,
                # Additional hidden columns for filtering
                'config_hash': result.config_hash,
                'start_date': result.start_date,
                'end_date': result.end_date,
                'cagr': result.cagr,
                'total_return_pct': result.total_return_pct,
            }
            rows.append(row)
        
        self._df = pd.DataFrame(rows)
        # Apply current filter
        if self._filter.conditions:
            self._df = self._filter.apply(self._df)
        # Apply current sort
        if self._sort_column and self._sort_column in self._df.columns:
            self._df = self._df.sort_values(
                by=self._sort_column, 
                ascending=self._sort_ascending
            ).reset_index(drop=True)
    
    def filter(self, column: str, operator: Union[FilterOperator, str], value: Any) -> 'StrategyComparisonTable':
        """Add a filter (chainable)"""
        self._filter.add(column, operator, value)
        self._df = self._filter.apply(self._df)
        return self
    
    def filter_win_rate(self, min_wr: float = None, max_wr: float = None) -> 'StrategyComparisonTable':
        """Filter by win rate range"""
        if min_wr is not None:
            self._filter.add('win_rate', FilterOperator.GTE, min_wr)
        if max_wr is not None:
            self._filter.add('win_rate', FilterOperator.LTE, max_wr)
        self._df = self._filter.apply(self._df)
        return self
    
    def filter_sharpe(self, min_sharpe: float = None) -> 'StrategyComparisonTable':
        """Filter by minimum Sharpe ratio"""
        if min_sharpe is not None:
            self._filter.add('sharpe', FilterOperator.GTE, min_sharpe)
            self._df = self._filter.apply(self._df)
        return self
    
    def filter_max_dd(self, max_dd: float = None) -> 'StrategyComparisonTable':
        """Filter by maximum drawdown"""
        if max_dd is not None:
            self._filter.add('max_dd', FilterOperator.LTE, max_dd)
            self._df = self._filter.apply(self._df)
        return self
    
    def filter_profit_factor(self, min_pf: float = None) -> 'StrategyComparisonTable':
        """Filter by minimum profit factor"""
        if min_pf is not None:
            self._filter.add('profit_factor', FilterOperator.GTE, min_pf)
            self._df = self._filter.apply(self._df)
        return self
    
    def filter_trades(self, min_trades: int = None, max_trades: int = None) -> 'StrategyComparisonTable':
        """Filter by number of trades"""
        if min_trades is not None:
            self._filter.add('trades', FilterOperator.GTE, min_trades)
        if max_trades is not None:
            self._filter.add('trades', FilterOperator.LTE, max_trades)
        self._df = self._filter.apply(self._df)
        return self
    
    def filter_strategy_type(self, strategies: List[str]) -> 'StrategyComparisonTable':
        """Filter by strategy type(s)"""
        self._filter.add('strategy', FilterOperator.IN, strategies)
        self._df = self._filter.apply(self._df)
        return self
    
    def filter_dte_range(self, min_entry: int = None, max_entry: int = None) -> 'StrategyComparisonTable':
        """Filter by entry DTE range (parses entry_exit_dte string)"""
        # This would need custom parsing - simplified for now
        return self
    
    def clear_filters(self) -> 'StrategyComparisonTable':
        """Clear all filters"""
        self._filter.clear()
        self._rebuild_dataframe()
        return self
    
    def sort_by(self, column: str, ascending: bool = True) -> 'StrategyComparisonTable':
        """Sort by column"""
        if column in self._df.columns:
            self._sort_column = column
            self._sort_ascending = ascending
            self._df = self._df.sort_values(
                by=column, 
                ascending=ascending
            ).reset_index(drop=True)
        return self
    
    def set_visible_columns(self, columns: List[str]) -> 'StrategyComparisonTable':
        """Set visible columns"""
        valid = [c for c in columns if c in self.COLUMNS]
        self._visible_columns = valid
        return self
    
    def get_dataframe(self, filtered: bool = True) -> pd.DataFrame:
        """Get the DataFrame (filtered or unfiltered)"""
        if filtered:
            return self._df[self._visible_columns].copy()
        # Return unfiltered full dataframe
        return pd.DataFrame([
            {k: v for k, v in row.items() if k in self.COLUMNS}
            for _, row in pd.DataFrame([
                {**self._extract_row(r), 'config_hash': r.config_hash} 
                for r in self.results
            ]).iterrows()
        ])
    
    def _extract_row(self, result: BacktestResult) -> Dict:
        """Extract row data from result"""
        total_costs = sum(
            t.commission + t.slippage + t.taxes 
            for t in result.trades
        ) if result.trades else 0
        gross_credit = sum(
            abs(t.net_premium) for t in result.trades
        ) if result.trades else 1
        cost_pct = (total_costs / gross_credit * 100) if gross_credit > 0 else 0
        
        entry_dte = result.strategy_params.get('entry_dte', 'N/A')
        exit_dte = result.strategy_params.get('exit_dte', 'N/A')
        
        return {
            'strategy': result.strategy_params.get('strategy_type', 'Unknown'),
            'entry_exit_dte': f"{entry_dte}-{exit_dte}",
            'trades': result.total_trades,
            'win_rate': result.win_rate,
            'total_pnl': result.total_return,
            'avg_pnl': result.expectancy,
            'max_dd': result.max_drawdown_pct,
            'sharpe': result.sharpe_ratio,
            'calmar': result.calmar_ratio,
            'sortino': result.sortino_ratio,
            'profit_factor': result.profit_factor,
            'cost_pct': cost_pct,
            'longest_lose_streak': result.consecutive_losses,
        }
    
    def to_dict(self) -> Dict:
        """Export to dictionary"""
        return {
            'data': self._df[self._visible_columns].to_dict('records'),
            'columns': self._visible_columns,
            'filters': self._filter.to_dict(),
            'sort': {
                'column': self._sort_column,
                'ascending': self._sort_ascending
            },
            'total_strategies': len(self.results),
            'filtered_count': len(self._df)
        }
    
    def to_html_table(self, max_rows: int = 50) -> str:
        """Generate HTML table for display"""
        df = self._df[self._visible_columns].head(max_rows)
        
        html = ['<table class="strategy-table">']
        html.append('<thead><tr>')
        for col in self._visible_columns:
            meta = self.COLUMNS.get(col, {})
            label = meta.get('label', col)
            html.append(f'<th data-column="{col}">{label}</th>')
        html.append('</tr></thead>')
        
        html.append('<tbody>')
        for _, row in df.iterrows():
            html.append('<tr>')
            for col in self._visible_columns:
                val = row[col]
                meta = self.COLUMNS.get(col, {})
                fmt = meta.get('format', '{}')
                try:
                    formatted = fmt.format(val)
                except:
                    formatted = str(val)
                html.append(f'<td data-column="{col}">{formatted}</td>')
            html.append('</tr>')
        html.append('</tbody></table>')
        return '\n'.join(html)
    
    def to_csv(self, path: str, filtered: bool = True):
        """Export to CSV"""
        df = self.get_dataframe(filtered=filtered)
        df.to_csv(path, index=False)
    
    def summary_stats(self) -> Dict:
        """Get summary statistics of filtered results"""
        if self._df.empty:
            return {}
        
        return {
            'count': len(self._df),
            'avg_win_rate': self._df['win_rate'].mean(),
            'avg_sharpe': self._df['sharpe'].mean(),
            'avg_profit_factor': self._df['profit_factor'].mean(),
            'avg_max_dd': self._df['max_dd'].mean(),
            'best_sharpe': self._df['sharpe'].max(),
            'worst_sharpe': self._df['sharpe'].min(),
            'total_trades': self._df['trades'].sum(),
            'total_pnl': self._df['total_pnl'].sum(),
        }


class MultiStrategyBacktest:
    """Run multiple strategy backtests and compare"""
    
    def __init__(
        self,
        symbol: str = "NIFTY",
        start_date: date = None,
        end_date: date = None,
        capital: float = 10_00_000,
        data_source: str = "mock"
    ):
        self.symbol = symbol
        self.start_date = start_date or date(2023, 1, 1)
        self.end_date = end_date or date(2025, 12, 31)
        self.capital = capital
        self.data_source = data_source
        self.results: List[BacktestResult] = []
        self.comparison_table: Optional[StrategyComparisonTable] = None
    
    def run_strategies(
        self,
        strategies: List[Dict],
        progress_callback: Callable = None
    ) -> List[BacktestResult]:
        """Run multiple strategy backtests"""
        from ..config.settings import SETTINGS, StrategyType
        from ..data.provider import create_data_manager
        from ..analytics.greeks import create_greeks_engine
        from ..analytics.regime import create_regime_detector
        from ..strategies.engine import create_strategy_manager
        from ..risk.sizing import create_position_sizer
        from ..backtest.engine import create_backtest_engine
        
        self.results = []
        
        for i, strat_config in enumerate(strategies):
            if progress_callback:
                progress_callback(i + 1, len(strategies), strat_config.get('name', 'Unknown'))
            
            # Setup config
            SETTINGS.data.source = self.data_source
            SETTINGS.data.start_date = self.start_date.isoformat()
            SETTINGS.data.end_date = self.end_date.isoformat()
            SETTINGS.backtest.initial_capital = self.capital
            
            strategy_type = strat_config.get('type', 'iron_condor')
            SETTINGS.strategy.strategy_type = StrategyType(strategy_type)
            SETTINGS.strategy.entry_dte = strat_config.get('entry_dte', 45)
            SETTINGS.strategy.exit_dte = strat_config.get('exit_dte', 5)
            
            # Apply additional params
            for key, value in strat_config.get('params', {}).items():
                if hasattr(SETTINGS.strategy, key):
                    setattr(SETTINGS.strategy, key, value)
            
            # Create components
            dm = create_data_manager(SETTINGS.data)
            ge = create_greeks_engine()
            rd = create_regime_detector()
            sm = create_strategy_manager(ge, rd, SETTINGS.strategy)
            ps = create_position_sizer(SETTINGS.risk)
            
            engine = create_backtest_engine(
                data_manager=dm,
                config=SETTINGS.backtest,
                strategy_config=SETTINGS.strategy,
                risk_config=SETTINGS.risk
            )
            engine.greeks_engine = ge
            engine.regime_detector = rd
            engine.strategy_manager = sm
            engine.position_sizer = ps
            
            # Run backtest
            result = engine.run_backtest(self.symbol, self.start_date, self.end_date)
            result.strategy_params = strat_config  # Store config for reference
            
            self.results.append(result)
        
        # Build comparison table
        self.comparison_table = StrategyComparisonTable(self.results)
        return self.results
    
    def get_comparison_table(self) -> StrategyComparisonTable:
        """Get or create comparison table"""
        if self.comparison_table is None:
            self.comparison_table = StrategyComparisonTable(self.results)
        return self.comparison_table
    
    def save_results(self, output_dir: str):
        """Save all results and comparison"""
        from pathlib import Path
        Path(output_dir).mkdir(parents=True, exist_ok=True)
        
        # Save individual results
        for result in self.results:
            prefix = f"{result.strategy_params.get('strategy_type', 'unknown')}_{result.config_hash}"
            # Would use report generator here
            
        # Save comparison
        if self.comparison_table:
            table = self.comparison_table
            table.to_csv(f"{output_dir}/strategy_comparison.csv")
            
            # Save as JSON
            import json
            with open(f"{output_dir}/strategy_comparison.json", 'w') as f:
                json.dump(table.to_dict(), f, indent=2, default=str)


# Convenience functions
def create_strategy_comparison(results: List[BacktestResult]) -> StrategyComparisonTable:
    """Create a strategy comparison table from results"""
    return StrategyComparisonTable(results)


def create_multi_strategy_backtest(
    symbol: str = "NIFTY",
    start_date: date = None,
    end_date: date = None,
    capital: float = 10_00_000,
    data_source: str = "mock"
) -> MultiStrategyBacktest:
    """Factory function for multi-strategy backtest"""
    return MultiStrategyBacktest(symbol, start_date, end_date, capital, data_source)


# Predefined strategy configurations for quick testing
PREDEFINED_STRATEGIES = [
    {
        'name': 'Iron Condor Conservative',
        'type': 'iron_condor',
        'entry_dte': 45,
        'exit_dte': 5,
        'params': {'short_delta': 0.20, 'long_delta': 0.10, 'profit_target_pct': 0.50, 'stop_loss_pct': 1.00}
    },
    {
        'name': 'Iron Condor Standard',
        'type': 'iron_condor',
        'entry_dte': 45,
        'exit_dte': 5,
        'params': {'short_delta': 0.30, 'long_delta': 0.16, 'profit_target_pct': 0.50, 'stop_loss_pct': 1.00}
    },
    {
        'name': 'Iron Condor Aggressive',
        'type': 'iron_condor',
        'entry_dte': 45,
        'exit_dte': 5,
        'params': {'short_delta': 0.35, 'long_delta': 0.20, 'profit_target_pct': 0.50, 'stop_loss_pct': 1.50}
    },
    {
        'name': 'Iron Butterfly',
        'type': 'iron_butterfly',
        'entry_dte': 30,
        'exit_dte': 7,
        'params': {'wing_width': 100}
    },
    {
        'name': 'Short Straddle',
        'type': 'short_straddle',
        'entry_dte': 21,
        'exit_dte': 7,
    },
    {
        'name': 'Short Strangle 16-delta',
        'type': 'short_strangle',
        'entry_dte': 30,
        'exit_dte': 10,
    },
    {
        'name': 'Jade Lizard',
        'type': 'jade_lizard',
        'entry_dte': 30,
        'exit_dte': 10,
    },
    {
        'name': 'Optimized Symmetric 12-Leg',
        'type': 'custom',
        'entry_dte': 30,
        'exit_dte': 10,
        'params': {}
    },
]


def run_quick_comparison(
    strategies: List[Dict] = None,
    symbol: str = "NIFTY",
    start_date: date = None,
    end_date: date = None,
    capital: float = 10_00_000,
    data_source: str = "mock"
) -> StrategyComparisonTable:
    """Quick comparison of multiple strategies"""
    if strategies is None:
        strategies = PREDEFINED_STRATEGIES
    
    backtest = create_multi_strategy_backtest(symbol, start_date, end_date, capital, data_source)
    backtest.run_strategies(strategies)
    return backtest.get_comparison_table()


# ============================================================
# FACTORY FUNCTIONS
# ============================================================

def create_analyzer(result: BacktestResult, config: AnalyticsConfig = None) -> PerformanceAnalyzer:
    return PerformanceAnalyzer(result, config)


def create_report_generator(result: BacktestResult, config: AnalyticsConfig = None) -> ReportGenerator:
    return ReportGenerator(result, config)


def create_plot_generator(result: BacktestResult, config: AnalyticsConfig = None) -> PlotGenerator:
    return PlotGenerator(result, config)


def create_strategy_comparison(results: List[BacktestResult]) -> StrategyComparisonTable:
    """Create a strategy comparison table from results"""
    return StrategyComparisonTable(results)


def create_multi_strategy_backtest(
    symbol: str = "NIFTY",
    start_date: date = None,
    end_date: date = None,
    capital: float = 10_00_000,
    data_source: str = "mock"
) -> MultiStrategyBacktest:
    """Factory function for multi-strategy backtest"""
    return MultiStrategyBacktest(symbol, start_date, end_date, capital, data_source)


def run_quick_comparison(
    strategies: List[Dict] = None,
    symbol: str = "NIFTY",
    start_date: date = None,
    end_date: date = None,
    capital: float = 10_00_000,
    data_source: str = "mock"
) -> StrategyComparisonTable:
    """Quick comparison of multiple strategies"""
    if strategies is None:
        strategies = PREDEFINED_STRATEGIES
    
    backtest = create_multi_strategy_backtest(symbol, start_date, end_date, capital, data_source)
    backtest.run_strategies(strategies)
    return backtest.get_comparison_table()