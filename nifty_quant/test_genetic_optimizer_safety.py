"""adjust108 Grok optimizer audit step 1: genetic.py safety contract tests.

Defined-risk only, no silent mock, fitness after costs/slippage with
drawdown / worst-trade / credit-to-max-loss rejection, real walk-forward.
"""
import math
import os
import sys
import types

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import unittest
from datetime import date
from types import SimpleNamespace

# tqdm is a progress-bar nicety in the backtest engine; stub if absent so
# these safety tests run anywhere (CI installs requirements.txt).
if "tqdm" not in sys.modules:
    try:
        import tqdm  # noqa: F401
    except ImportError:
        stub = types.ModuleType("tqdm")
        stub.tqdm = lambda x, **kw: x
        sys.modules["tqdm"] = stub

from nifty_quant.optimizers.genetic import (  # noqa: E402
    DEFINED_RISK_STRATEGIES, GeneticOptimizer, ParameterSpace,
    StrategyOptimizer, create_strategy_optimizer,
)


def result(**kw):
    base = dict(total_trades=50, sharpe_ratio=1.2, sortino_ratio=1.5,
                calmar_ratio=0.8, cagr=0.12, total_return_pct=25.0,
                profit_factor=1.6, max_drawdown_pct=8.0, win_rate=0.78,
                worst_trade=-20000.0, avg_credit=9000.0,
                max_loss_per_trade=30000.0, total_costs=40000.0,
                total_slippage=12000.0)
    base.update(kw)
    return SimpleNamespace(**base)


class NoSilentMockTests(unittest.TestCase):
    def test_no_data_source_raises(self):
        with self.assertRaises(ValueError):
            StrategyOptimizer()
        with self.assertRaises(ValueError):
            create_strategy_optimizer()

    def test_mock_refused_unless_explicit(self):
        with self.assertRaises(ValueError):
            StrategyOptimizer(data_source="mock")
        opt = StrategyOptimizer(data_source="mock", allow_mock=True)
        self.assertTrue(opt.is_mock)

    def test_real_source_not_mock(self):
        opt = StrategyOptimizer(data_source="nse_bhavcopy")
        self.assertFalse(opt.is_mock)


class DefinedRiskOnlyTests(unittest.TestCase):
    def setUp(self):
        self.opt = StrategyOptimizer(data_source="nse_bhavcopy")

    def test_spaces_are_defined_risk_only(self):
        self.assertEqual(set(self.opt.default_spaces), set(DEFINED_RISK_STRATEGIES))

    def test_naked_strategies_refused(self):
        for name in ("short_strangle", "jade_lizard", "ratio_spread",
                     "short_straddle", "short_put"):
            with self.assertRaises(ValueError, msg=name):
                self.opt.optimize(name)
            with self.assertRaises(ValueError, msg=name):
                self.opt.create_fitness_function(name)
            with self.assertRaises(ValueError, msg=name):
                self.opt.walk_forward_optimize(name)

    def test_wing_inside_short_invalid(self):
        self.assertFalse(self.opt._params_valid(
            "iron_condor", {"short_delta": 0.20, "long_delta": 0.25}))
        self.assertTrue(self.opt._params_valid(
            "iron_condor", {"short_delta": 0.30, "long_delta": 0.16}))


class FitnessPenaltyTests(unittest.TestCase):
    def setUp(self):
        self.opt = StrategyOptimizer(data_source="nse_bhavcopy",
                                     capital=10_00_000, max_drawdown_pct=15.0)

    def test_good_result_finite_and_labelled(self):
        m = self.opt._fitness_from_result(result(), "sharpe", 10)
        self.assertTrue(math.isfinite(m["fitness"]))
        self.assertTrue(m["costs_included"] and m["slippage_included"])
        self.assertAlmostEqual(m["credit_to_max_loss"], 0.30)

    def test_drawdown_over_cap_rejected_not_scaled(self):
        m = self.opt._fitness_from_result(result(max_drawdown_pct=22.0), "sharpe", 10)
        self.assertEqual(m["fitness"], -math.inf)
        self.assertIn("drawdown", m["reject_reason"])

    def test_thin_credit_rejected(self):
        m = self.opt._fitness_from_result(
            result(avg_credit=1500.0, max_loss_per_trade=40000.0), "sharpe", 10)
        self.assertEqual(m["fitness"], -math.inf)
        self.assertIn("credit/max-loss", m["reject_reason"])

    def test_too_few_trades_rejected(self):
        m = self.opt._fitness_from_result(result(total_trades=3), "sharpe", 10)
        self.assertEqual(m["fitness"], -math.inf)

    def test_deeper_drawdown_scores_lower_same_sharpe(self):
        shallow = self.opt._fitness_from_result(result(max_drawdown_pct=4.0), "sharpe", 10)
        deep = self.opt._fitness_from_result(result(max_drawdown_pct=14.0), "sharpe", 10)
        self.assertLess(deep["fitness"], shallow["fitness"])

    def test_worse_worst_trade_scores_lower(self):
        mild = self.opt._fitness_from_result(result(worst_trade=-5000.0), "sharpe", 10)
        severe = self.opt._fitness_from_result(result(worst_trade=-90000.0), "sharpe", 10)
        self.assertLess(severe["fitness"], mild["fitness"])


class WalkForwardTests(unittest.TestCase):
    def test_too_short_range_raises_not_stub(self):
        opt = StrategyOptimizer(data_source="nse_bhavcopy",
                                start_date=date(2025, 1, 1), end_date=date(2025, 3, 1))
        with self.assertRaises(ValueError):
            opt.walk_forward_optimize("iron_condor", train_window=252, test_window=63)

    def test_walk_forward_folds_evaluate_unseen_test(self):
        # Monkeypatch fitness creation to a deterministic pure function so
        # the fold mechanics are tested without market data.
        opt = StrategyOptimizer(data_source="nse_bhavcopy",
                                start_date=date(2023, 1, 1), end_date=date(2025, 12, 31))
        calls = []

        def fake_create(strategy, metric="sharpe", min_trades=10,
                        start_date=None, end_date=None):
            calls.append((start_date, end_date))
            return lambda params: {"fitness": 1.0, "total_trades": 20}

        opt.create_fitness_function = fake_create
        folds = opt.walk_forward_optimize("iron_condor", train_window=252,
                                          test_window=63, population_size=6,
                                          max_generations=2)
        self.assertGreaterEqual(len(folds), 2)
        for fold in folds:
            self.assertLess(fold["train_end"], fold["test_end"])
            self.assertEqual(fold["test_start"], fold["train_end"])
            self.assertEqual(fold["test_fitness"], 1.0)
            self.assertFalse(fold["is_mock"])


class GeneticCoreTests(unittest.TestCase):
    def test_sequential_closure_fitness_runs(self):
        # Closure fitness is not picklable; n_jobs=1 must not use ProcessPool.
        spaces = {"x": ParameterSpace("x", 0.0, 1.0)}
        opt = GeneticOptimizer(spaces, lambda g: {"fitness": -abs(g["x"] - 0.7)},
                               population_size=10, elite_size=2,
                               max_generations=5, n_jobs=1)
        res = opt.optimize()
        self.assertGreater(res.best_individual.fitness, -0.3)
        self.assertGreater(res.total_evaluations, 0)


if __name__ == "__main__":
    unittest.main()
