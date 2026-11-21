#!/usr/bin/env python
"""
Test and Verify 12-Leg Symmetric Workbench Strategy
"""
import sys
sys.path.insert(0, 'C:/Code_Project')

from nifty_quant import (
    create_greeks_engine, create_data_manager, 
    create_regime_detector
)
from nifty_quant.config.settings import SETTINGS
from nifty_quant.config.models import (
    OptionContract, OptionQuote, OptionChainSnapshot,
    MultiLegPosition, PositionLeg, PositionSide, OptionType, Greeks
)
from nifty_quant.strategies.engine import StrategyBuilder
from datetime import datetime, date
import numpy as np

# Setup
SETTINGS.data.source = "mock"
dm = create_data_manager(SETTINGS.data)
ge = create_greeks_engine()
rd = create_regime_detector()

# Get chain - use an expiry ~45 DTE after our timestamp
expiries = dm.get_expiries("NIFTY", date(2024, 1, 1), date(2024, 12, 31))
# Find expiry ~45 DTE after our entry timestamp
entry_time = datetime(2024, 1, 15, 15, 15)
target_dte = 45
valid_expiries = [e for e in expiries if e > entry_time.date()]
# Find closest to 45 DTE
target_expiry = min(valid_expiries, key=lambda e: abs((e - entry_time.date()).days - target_dte))
print(f"Using expiry: {target_expiry} (DTE: {(target_expiry - entry_time.date()).days} days)")

chain = dm.get_chain_at("NIFTY", target_expiry, entry_time)
spot = chain.spot_price
atm = chain.get_atm_strike()

print(f"Spot: {spot:.0f}, ATM: {atm:.0f}")

# ============================================================
# BUILD 12-LEG SYMMETRIC "WORKBENCH" STRATEGY
# ============================================================
position = MultiLegPosition()
position.strategy_type = "symmetric_12leg_workbench"
position.entry_time = datetime(2024, 1, 15, 15, 15)
position.entry_spot = spot
position.entry_dte = (expiries[0] - date(2024, 1, 15)).days
position.target_dte = 5

# 12-Leg Configuration with WIDER wings (within ±1000 range)
strikes_config = [
    # Short ATM Straddle (2 legs)
    (0, OptionType.CALL, PositionSide.SHORT, 2, "Short ATM Call x2"),
    (0, OptionType.PUT, PositionSide.SHORT, 2, "Short ATM Put x2"),
    # Long Wings ±300 (2 legs)
    (300, OptionType.CALL, PositionSide.LONG, 1, "Long Call +300"),
    (-300, OptionType.PUT, PositionSide.LONG, 1, "Long Put -300"),
    # Short Wings ±500 (2 legs)
    (500, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +500"),
    (-500, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -500"),
    # Long Tail Wings ±700 (2 legs) - within ±1000 range
    (700, OptionType.CALL, PositionSide.LONG, 1, "Long Call +700"),
    (-700, OptionType.PUT, PositionSide.LONG, 1, "Long Put -700"),
]

# Add legs
for offset, opt_type, side, qty, name in strikes_config:
    strike = atm + offset if opt_type == OptionType.CALL else atm - abs(offset)
    
    contract = None
    for q in chain.contracts.values():
        if q.contract.strike == strike and q.contract.option_type == opt_type:
            contract = q.contract
            break
    
    if not contract:
        print(f"Missing: {opt_type.value} {strike}")
        continue
    
    quote = chain.get_quote(contract)
    leg = PositionLeg(
        contract=contract,
        side=side,
        quantity=qty,
        entry_price=quote.mid,
        entry_time=position.entry_time,
        entry_greeks=ge.calculate_leg_greeks(contract, spot, position.entry_time, quote.implied_volatility or 0.15),
        current_price=quote.mid
    )
    position.add_leg(leg)
    print(f"  {name:25s} {opt_type.value} {strike:6.0f} {side.name:5s} x{qty} @ {quote.mid:7.2f}")

print(f"\nTotal legs: {len(position.legs)}")
print(f"Net Premium: Rs.{position.net_premium:,.0f}")

# ============================================================
# VERIFY POSITION MATH
# ============================================================
print("\n" + "="*60)
print("VERIFICATION")
print("="*60)

# Check delta neutrality
print(f"Net Delta: {position.delta:.4f} (target ~0)")
print(f"Net Gamma: {position.gamma:.6f}")
print(f"Net Theta: Rs.{position.theta:,.0f}/day")
print(f"Net Vega:  Rs.{position.vega:,.0f}/1% IV")

# Verify max loss is bounded
strikes = sorted([leg.contract.strike for leg in position.legs])
call_strikes = sorted([leg.contract.strike for leg in position.legs if leg.contract.option_type == OptionType.CALL])
put_strikes = sorted([leg.contract.strike for leg in position.legs if leg.contract.option_type == OptionType.PUT])

print(f"\nCall Strikes: {call_strikes}")
print(f"Put Strikes:  {put_strikes}")

# Max loss = (widest spread - net premium) * lot_size
# For calls: max loss at strikes beyond 300 or below 0
# For puts: max loss at strikes beyond 300 or below 0
widest_call_spread = max(call_strikes) - min(call_strikes)  # 300 - 0 = 300
widest_put_spread = max(put_strikes) - min(put_strikes)     # 300 - 0 = 300
max_loss_est = (widest_call_spread + widest_put_spread) * 75 - abs(position.net_premium)
print(f"\nEstimated Max Loss: Rs.{max_loss_est:,.0f}")
print(f"Net Premium Collected: Rs.{abs(position.net_premium):,.0f}")

# ============================================================
# PAYOFF ANALYSIS
# ============================================================
print("\n" + "="*60)
print("PAYOFF ANALYSIS")
print("="*60)

scenarios = ge.scenario_analysis(
    position, spot,
    spot_shifts=np.linspace(-0.15, 0.15, 31),
    vol_shifts=[-0.05, 0, 0.05],
    time_shifts=[0, 5, 10, 20]
)

payoff_0d = scenarios[(scenarios['vol_shift']==0) & (scenarios['days_passed']==0)]

print(f"\n{'Spot':>8} | {'P&L':>12} | {'% of Premium':>12}")
print("-"*45)
for _, row in payoff_0d.iterrows():
    if abs(row['spot_shift_pct']) % 0.025 < 0.001:  # Every 2.5%
        pct = row['pnl'] / abs(position.net_premium) * 100 if position.net_premium != 0 else 0
        print(f"Rs.{row['spot']:>7.0f} | Rs.{row['pnl']:>+11,.0f} | {pct:>+11.1f}%")

max_profit = payoff_0d['pnl'].max()
max_loss = payoff_0d['pnl'].min()
profitable = payoff_0d[payoff_0d['pnl'] > 0]
if len(profitable) > 0:
    be_lower = profitable['spot'].min()
    be_upper = profitable['spot'].max()
    print(f"\nMax Profit:     Rs.{max_profit:,.0f} at ATM")
    print(f"Max Loss:       Rs.{max_loss:,.0f}")
    print(f"Breakevens:     Rs.{be_lower:,.0f} - Rs.{be_upper:,.0f}")
    print(f"Profit Zone:    {be_lower:,.0f} to {be_upper:,.0f} ({be_upper - be_lower:,.0f} pts = {(be_upper - be_lower)/spot*100:.1f}%)")
    print(f"Prob Profit:    {len(profitable)/len(payoff_0d)*100:.0f}% of scenarios")

# Greeks
print(f"\nNet Greeks at Entry:")
print(f"  Delta: {position.delta:.4f}")
print(f"  Gamma: {position.gamma:.6f}")
print(f"  Theta: Rs.{position.theta:,.0f}/day (daily theta income)")
print(f"  Vega:  Rs.{position.vega:,.0f}/1% IV")

# Save
import pandas as pd
payoff_0d.to_csv('C:/Code_Project/results/payoff_12leg.csv', index=False)
print("\nSaved to C:/Code_Project/results/payoff_12leg.csv")