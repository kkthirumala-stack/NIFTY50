"""Run with: python -m nifty_quant.test_regressions"""
from datetime import date

from nifty_quant.backtest.engine import create_backtest_engine


def main():
    engine = create_backtest_engine()
    result = engine.run_backtest("NIFTY", date(2024, 1, 1), date(2024, 2, 29), progress_bar=False)
    assert engine.all_trades, "backtest opened no trades"
    assert not [p for p in engine.current_positions if not p.is_closed], "positions left open"
    assert all(isinstance(k, str) for k in result.monthly_returns), "report keys must be strings"
    print(f"OK: {len(engine.all_trades)} trades")


if __name__ == "__main__":
    main()
