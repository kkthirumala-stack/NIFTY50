"""Regression tests for entry/exit transaction cost accounting."""
import math
import unittest
from types import SimpleNamespace

from nifty_quant.backtest.engine import BacktestEngine
from nifty_quant.config.models import PositionSide
from nifty_quant.config.settings import BacktestConfig, CostConfig


class BacktestCostAccountingTests(unittest.TestCase):
    def setUp(self):
        self.engine = BacktestEngine.__new__(BacktestEngine)
        self.engine.config = BacktestConfig(include_costs=True, include_slippage=True)
        self.engine.cost_config = CostConfig(
            brokerage_per_order=20.0,
            stt_rate=0.0005,
            exchange_charges_rate=0.00053,
            gst_rate=0.18,
            sebi_charges_rate=0.000001,
            stamp_duty_rate=0.00003,
            slippage_bps=1.0,
        )

    @staticmethod
    def leg(side, entry, exit_price, quantity=1, lot_size=65):
        return SimpleNamespace(
            side=side,
            entry_price=entry,
            exit_price=exit_price,
            current_price=exit_price,
            quantity=quantity,
            contract=SimpleNamespace(lot_size=lot_size),
        )

    def test_costs_use_entry_and_exit_turnover_with_correct_tax_sides(self):
        position = SimpleNamespace(legs=[
            self.leg(PositionSide.LONG, entry=100, exit_price=80, quantity=1),
            self.leg(PositionSide.SHORT, entry=50, exit_price=70, quantity=2),
        ])

        costs = self.engine._calculate_costs(position)

        self.assertEqual(costs["commission"], 80.0)
        self.assertEqual(costs["buy_turnover"], 15_600.0)
        self.assertEqual(costs["sell_turnover"], 11_700.0)
        self.assertEqual(costs["total_turnover"], 27_300.0)
        self.assertTrue(math.isclose(costs["stt"], 5.85, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["exchange_charges"], 14.469, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["gst"], 17.00442, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["sebi"], 0.0273, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["stamp_duty"], 0.468, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["slippage"], 2.73, rel_tol=0, abs_tol=1e-9))
        self.assertTrue(math.isclose(costs["total"], 120.54872, rel_tol=0, abs_tol=1e-8))

    def test_zero_exit_price_is_not_replaced_by_current_or_entry_price(self):
        position = SimpleNamespace(legs=[
            self.leg(PositionSide.LONG, entry=10, exit_price=0, quantity=1),
        ])
        costs = self.engine._calculate_costs(position)
        self.assertEqual(costs["sell_turnover"], 0.0)
        self.assertEqual(costs["buy_turnover"], 650.0)



    def test_respects_include_costs_and_include_slippage_switches(self):
        position = SimpleNamespace(legs=[
            self.leg(PositionSide.LONG, entry=100, exit_price=80),
        ])

        self.engine.config.include_slippage = False
        without_slippage = self.engine._calculate_costs(position)
        self.assertEqual(without_slippage["slippage"], 0.0)
        self.assertGreater(without_slippage["total"], 0.0)

        self.engine.config.include_costs = False
        no_costs = self.engine._calculate_costs(position)
        for key in ("commission", "stt", "exchange_charges", "gst", "sebi", "stamp_duty", "slippage", "total"):
            self.assertEqual(no_costs[key], 0.0)
        self.assertGreater(no_costs["total_turnover"], 0.0)

    def test_rejects_non_finite_or_negative_prices(self):
        for entry, exit_price in ((float("nan"), 10), (10, float("inf")), (-1, 10)):
            with self.subTest(entry=entry, exit_price=exit_price):
                position = SimpleNamespace(legs=[
                    self.leg(PositionSide.LONG, entry=entry, exit_price=exit_price),
                ])
                with self.assertRaisesRegex(ValueError, "prices must be finite"):
                    self.engine._calculate_costs(position)

    def test_rejects_invalid_contract_lot_size(self):
        position = SimpleNamespace(legs=[
            self.leg(PositionSide.LONG, entry=10, exit_price=11, lot_size=0),
        ])
        with self.assertRaisesRegex(ValueError, "lot size"):
            self.engine._calculate_costs(position)


if __name__ == "__main__":
    unittest.main()
