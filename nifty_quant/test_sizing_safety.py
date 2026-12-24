"""Safety regression tests for position sizing.

Run with: python -m unittest nifty_quant.test_sizing_safety
"""
import unittest
from types import SimpleNamespace

from nifty_quant.config.settings import RiskConfig
from nifty_quant.risk.sizing import PositionSizer, SizingMethod


class PositionSizingSafetyTests(unittest.TestCase):
    def setUp(self):
        config = RiskConfig(
            capital=1_000_000,
            max_risk_per_trade_pct=0.20,
            max_portfolio_risk_pct=0.10,
            margin_buffer_pct=0.30,
            min_lots=1,
            max_lots=10,
            kelly_fraction=0.0,
        )
        self.sizer = PositionSizer(config)
        # Isolate sizing arithmetic from the simplified SPAN approximation.
        self.sizer.margin_calc.total_margin = lambda position, spot: position.margin

    def position(self, max_loss=10_000, margin=50_000):
        return SimpleNamespace(max_loss=max_loss, margin=margin)

    def test_margin_cap_reduces_lots_and_all_reported_metrics(self):
        result = self.sizer.calculate_size(
            self.position(max_loss=10_000, margin=50_000),
            spot=24_000, current_vix=15, current_drawdown=0,
            method=SizingMethod.FIXED_RISK,
        )
        # Two lots fit the trade-risk budget, but only one fits the
        # 100,000 portfolio margin cap after the 30% margin buffer.
        self.assertEqual(result.lots, 1)
        self.assertEqual(result.margin_required, 65_000)
        self.assertEqual(result.margin_pct, 0.065)
        self.assertEqual(result.risk_amount, 10_000)
        self.assertEqual(result.risk_pct, 0.01)
        self.assertTrue(result.warnings)

    def test_blocks_trade_when_minimum_lot_exceeds_margin_cap(self):
        result = self.sizer.calculate_size(
            self.position(max_loss=10_000, margin=100_000),
            spot=24_000, current_vix=15, current_drawdown=0,
            method=SizingMethod.FIXED_RISK,
        )
        self.assertEqual(result.lots, 0)
        self.assertEqual(result.margin_required, 0)
        self.assertEqual(result.risk_amount, 0)

    def test_blocks_position_with_missing_or_unbounded_max_loss(self):
        for max_loss in (None, 0, -1, float("inf"), float("nan")):
            with self.subTest(max_loss=max_loss):
                result = self.sizer.calculate_size(
                    self.position(max_loss=max_loss),
                    spot=24_000, current_vix=15, current_drawdown=0,
                    method=SizingMethod.FIXED_RISK,
                )
                self.assertEqual(result.lots, 0)
                self.assertTrue(result.warnings)


    def test_rejects_drawdown_and_risk_limits_outside_unit_interval(self):
        with self.assertRaisesRegex(ValueError, "current_drawdown"):
            self.sizer.calculate_size(
                self.position(), spot=24_000, current_vix=15,
                current_drawdown=1.01, method=SizingMethod.FIXED_RISK,
            )

        self.sizer.config.max_portfolio_risk_pct = 1.5
        with self.assertRaisesRegex(ValueError, "max_portfolio_risk_pct"):
            self.sizer.calculate_size(
                self.position(), spot=24_000, current_vix=15,
                current_drawdown=0, method=SizingMethod.FIXED_RISK,
            )

    def test_rejects_invalid_correlation_multiplier(self):
        with self.assertRaises(ValueError):
            self.sizer.calculate_size(
                self.position(), spot=24_000, current_vix=15,
                current_drawdown=0, correlation_adj=1.2,
                method=SizingMethod.FIXED_RISK,
            )


if __name__ == "__main__":
    unittest.main()
