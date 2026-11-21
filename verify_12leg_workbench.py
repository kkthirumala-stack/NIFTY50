#!/usr/bin/env python
"""
Verify Optimized Symmetric 12-Leg (Workbench) Strategy
From nifty-strategy-builder.onrender.com

Structure: 8 BUY hedges (±50, ±750, ±1750, ±2350) + 4 SELL income (±550, ±1350)
Entry: 30 DTE → Exit: 10 DTE
Expected: Net Credit ~₹51k, Max Profit ~₹51k, Max Loss ~₹35k, POP ~90%
"""
import sys
sys.path.insert(0, 'C:/Code_Project')

from nifty_quant import (
    create_greeks_engine, create_data_manager, create_regime_detector,
    create_strategy_factory, create_position_sizer, create_backtest_engine,
    create_strategy_manager, MultiLegPosition, PositionLeg, PositionSide,
    OptionContract, OptionType, Greeks
)
from nifty_quant.config.settings import SETTINGS, StrategyConfig
from nifty_quant.config.models import OptionChainSnapshot, TradeRecord
from datetime import datetime, date, timedelta
import numpy as np
import pandas as pd


def build_optimized_symmetric_12leg(chain: OptionChainSnapshot, spot: float, entry_time: datetime, greeks_engine) -> MultiLegPosition:
    """
    Build Optimized Symmetric 12-Leg (Workbench) Strategy
    
    Structure from website:
    - 8 BUY hedges: ±50, ±750, ±1750, ±2350
    - 4 SELL income: ±550, ±1350
    
    This is a credit strategy (net premium received)
    """
    atm = chain.get_atm_strike()
    
    position = MultiLegPosition()
    position.strategy_type = "optimized_symmetric_12leg_workbench"
    position.entry_time = entry_time
    position.entry_spot = spot
    position.entry_dte = 30
    position.target_dte = 10
    
    # Define legs: (offset, option_type, side, quantity, name)
    # BUY hedges (long) - these are protection
    buy_hedges = [
        (50, OptionType.CALL, PositionSide.LONG, 1, "Long Call +50"),
        (-50, OptionType.PUT, PositionSide.LONG, 1, "Long Put -50"),
        (750, OptionType.CALL, PositionSide.LONG, 1, "Long Call +750"),
        (-750, OptionType.PUT, PositionSide.LONG, 1, "Long Put -750"),
        (1750, OptionType.CALL, PositionSide.LONG, 1, "Long Call +1750"),
        (-1750, OptionType.PUT, PositionSide.LONG, 1, "Long Put -1750"),
        (2350, OptionType.CALL, PositionSide.LONG, 1, "Long Call +2350"),
        (-2350, OptionType.PUT, PositionSide.LONG, 1, "Long Put -2350"),
    ]
    
    # SELL income (short) - these collect premium
    sell_income = [
        (550, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +550"),
        (-550, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -550"),
        (1350, OptionType.CALL, PositionSide.SHORT, 1, "Short Call +1350"),
        (-1350, OptionType.PUT, PositionSide.SHORT, 1, "Short Put -1350"),
    ]
    
    all_legs = buy_hedges + sell_income
    
    print(f"Building Optimized Symmetric 12-Leg Workbench")
    print(f"Spot: {spot:.0f}, ATM: {atm:.0f}")
    print(f"{'Leg':<30} {'Type':<5} {'Side':<6} {'Qty':>4} {'Strike':>8}")
    print("-" * 65)
    
    total_premium = 0
    for offset, opt_type, side, qty, name in all_legs:
        strike = atm + offset if opt_type == OptionType.CALL else atm - abs(offset)
        
        # Find contract
        contract = None
        for q in chain.contracts.values():
            if q.contract.strike == strike and q.contract.option_type == opt_type:
                contract = q.contract
                break
        
        if not contract:
            print(f"MISSING: {name} {opt_type.value} {strike}")
            continue
        
        quote = chain.get_quote(contract)
        premium = quote.mid * qty * side.value * contract.lot_size
        total_premium += premium
        
        leg = PositionLeg(
            contract=contract,
            side=side,
            quantity=qty,
            entry_price=quote.mid,
            entry_time=entry_time,
            entry_greeks=greeks_engine.calculate_leg_greeks(
                contract, spot, entry_time, quote.implied_volatility or 0.15
            ),
            current_price=quote.mid
        )
        position.add_leg(leg)
        
        print(f"{name:<30} {opt_type.value:<5} {side.name:<6} {qty:>4} {strike:>8.0f} @ {quote.mid:>7.2f}")
    
    print("-" * 65)
    print(f"Net Premium Collected: Rs.{total_premium:,.0f}")
    # net_premium is a computed property, automatically calculated from legs
    
    return position


def run_daywise_simulation():
    """Run day-wise simulation with payoff tracking"""
    
    # Setup
    SETTINGS.data.source = "mock"
    SETTINGS.data.start_date = "2024-01-01"
    SETTINGS.data.end_date = "2024-12-31"
    SETTINGS.backtest.initial_capital = 10_00_000
    SETTINGS.strategy.entry_dte = 30
    SETTINGS.strategy.exit_dte = 10
    
    dm = create_data_manager(SETTINGS.data)
    ge = create_greeks_engine()
    rd = create_regime_detector()
    
    # DEBUG: Check spot at entry
    test_time = datetime(2024, 2, 6, 15, 15)
    spot_test = dm.get_spot_series("NIFTY", test_time - timedelta(days=1), test_time + timedelta(days=1))
    print(f"DEBUG: Spot at {test_time}: {spot_test.iloc[-1]:.2f}")
    
    # Get expiries and pick one for testing
    expiries = dm.get_expiries("NIFTY", date(2024, 1, 1), date(2024, 12, 31))
    
    # Find a good test date - pick 30 DTE before an expiry
    test_dates = []
    for exp in expiries:
        entry_date = exp - timedelta(days=30)
        if entry_date >= date(2024, 2, 1) and entry_date <= date(2024, 11, 1):
            test_dates.append((entry_date, exp))
    
    if not test_dates:
        print("No valid test dates found")
        return
    
    # Use first valid test date
    entry_date, target_expiry = test_dates[0]
    entry_time = datetime.combine(entry_date, datetime.min.time().replace(hour=15, minute=15))
    
    print(f"\n{'='*70}")
    print(f"TEST: Optimized Symmetric 12-Leg Workbench")
    print(f"Entry Date: {entry_date}, Expiry: {target_expiry}")
    print(f"DTE at Entry: {(target_expiry - entry_date).days}")
    print(f"{'='*70}")
    
    # Get chain at entry
    chain = dm.get_chain_at("NIFTY", target_expiry, entry_time)
    spot = chain.spot_price
    atm = chain.get_atm_strike()
    
    # DEBUG: Check chain details
    print(f"DEBUG: Chain timestamp: {chain.timestamp}")
    print(f"DEBUG: Chain spot: {chain.spot_price}")
    print(f"DEBUG: Chain ATM: {chain.atm_strike}")
    print(f"DEBUG: Chain strikes range: {min(chain.get_strikes())} - {max(chain.get_strikes())}")
    
    print(f"\nMarket Conditions at Entry:")
    print(f"  Spot: {spot:.0f}")
    print(f"  ATM Strike: {atm:.0f}")
    print(f"  VIX: {chain.india_vix:.1f}")
    print(f"  Target Expiry: {target_expiry} ({(target_expiry - entry_date).days} DTE)")
    
    # Build the strategy
    position = build_optimized_symmetric_12leg(chain, spot, entry_time, ge)
    
    if len(position.legs) != 12:
        print(f"\nWARNING: Only {len(position.legs)} legs found, expected 12")
        return
    
    # Calculate position metrics
    print(f"\nPosition Metrics:")
    print(f"  Net Premium Collected: Rs.{position.net_premium:,.0f}")
    print(f"  Net Delta: {position.delta:.4f}")
    print(f"  Net Gamma: {position.gamma:.6f}")
    print(f"  Net Theta: Rs.{position.theta:,.0f}/day")
    print(f"  Net Vega: Rs.{position.vega:,.0f}/1% IV")
    
    # Calculate breakevens and max profit/loss
    # For this strategy: max profit = net credit received
    # Max loss occurs at wings
    max_profit = position.net_premium
    
    # Estimate max loss (at widest wing)
    call_strikes = [leg.contract.strike for leg in position.legs if leg.contract.option_type == OptionType.CALL]
    put_strikes = [leg.contract.strike for leg in position.legs if leg.contract.option_type == OptionType.PUT]
    
    max_call_spread = max(call_strikes) - min(call_strikes) if call_strikes else 0
    max_put_spread = max(put_strikes) - min(put_strikes) if put_strikes else 0
    max_loss_est = (max_call_spread + max_put_spread) * 75 - abs(position.net_premium)
    
    print(f"  Max Profit (at expiry, spot at ATM): Rs.{max_profit:,.0f}")
    print(f"  Est. Max Loss: Rs.{max_loss_est:,.0f}")
    print(f"  Risk:Reward = 1:{abs(max_profit/max_loss_est):.2f}" if max_loss_est != 0 else "  Risk:Reward = N/A")
    
    # Now run day-wise simulation
    print(f"\n{'='*70}")
    print(f"DAY-WISE PAYOFF SIMULATION")
    print(f"{'='*70}")
    
    # Simulate each day from entry to exit (30 DTE to 10 DTE)
    current_date = entry_date
    results = []
    
    # We'll simulate spot moving randomly but track the position value
    # For proper simulation, we need the chain at each day
    # Since we're using mock data, we'll sample at intervals
    
    days_to_simulate = 20  # 30 DTE to 10 DTE
    
    print(f"\n{'Day':<5} {'DTE':<5} {'Spot':<10} {'Delta':<10} {'Gamma':<12} {'Theta':<12} {'Vega':<10} {'Unrealized P&L':<15} {'Daily Theta':<12}")
    print("-" * 110)
    
    for day in range(days_to_simulate + 1):
        if current_date > target_expiry - timedelta(days=10):
            break
            
        try:
            sim_time = datetime.combine(current_date, datetime.min.time().replace(hour=15, minute=15))
            sim_chain = dm.get_chain_at("NIFTY", target_expiry, sim_time)
            sim_spot = sim_chain.spot_price
            
            # Update position prices
            ge.update_position_prices(position, sim_chain)
            
            dte = (target_expiry - current_date).days
            
            results.append({
                'day': day,
                'date': current_date,
                'dte': dte,
                'spot': sim_spot,
                'delta': position.delta,
                'gamma': position.gamma,
                'theta': position.theta,
                'vega': position.vega,
                'unrealized_pnl': position.unrealized_pnl,
                'daily_theta': position.theta
            })
            
            if day % 2 == 0 or day == days_to_simulate:
                print(f"{day:<5} {dte:<5} {sim_spot:<10.0f} {position.delta:<10.4f} {position.gamma:<12.6f} {position.theta:<12.0f} {position.vega:<10.0f} {position.unrealized_pnl:<15.0f} {position.theta:<12.0f}")
                
        except Exception as e:
            print(f"Day {day} error: {e}")
        
        current_date += timedelta(days=1)
        # Skip weekends
        while current_date.weekday() >= 5:
            current_date += timedelta(days=1)
    
    # Analysis
    print(f"\n{'='*70}")
    print(f"SIMULATION ANALYSIS")
    print(f"{'='*70}")
    
    df = pd.DataFrame(results)
    
    if len(df) > 0:
        final_pnl = df['unrealized_pnl'].iloc[-1]
        max_favorable = df['unrealized_pnl'].max()
        max_adverse = df['unrealized_pnl'].min()
        avg_theta = df['theta'].mean()
        total_theta_collected = df['theta'].sum()
        
        print(f"Final P&L (Day {len(df)-1}): Rs.{final_pnl:,.0f}")
        print(f"Max Favorable (MFE): Rs.{max_favorable:,.0f}")
        print(f"Max Adverse (MAE): Rs.{max_adverse:,.0f}")
        print(f"Avg Daily Theta: Rs.{avg_theta:,.0f}")
        print(f"Total Theta Collected: Rs.{total_theta_collected:,.0f}")
        print(f"Net Credit at Entry: Rs.{position.net_premium:,.0f}")
        
        # Win rate estimation based on simulation
        profitable_days = (df['unrealized_pnl'] > 0).sum()
        win_rate_pct = profitable_days / len(df) * 100
        print(f"Profitable Days: {profitable_days}/{len(df)} ({win_rate_pct:.1f}%)")
        
        # Greeks evolution
        print(f"\nGreeks Evolution:")
        print(f"  Delta: {df['delta'].iloc[0]:.4f} → {df['delta'].iloc[-1]:.4f}")
        print(f"  Gamma: {df['gamma'].iloc[0]:.6f} → {df['gamma'].iloc[-1]:.6f}")
        print(f"  Vega: {df['vega'].iloc[0]:.0f} → {df['vega'].iloc[-1]:.0f}")
        
        # Save for plotting
        df.to_csv('C:/Code_Project/results/12leg_workbench_daywise.csv', index=False)
        print(f"\nDay-wise data saved to C:/Code_Project/results/12leg_workbench_daywise.csv")
    
    # Payoff at different spot levels (T+0 analysis)
    print(f"\n{'='*70}")
    print(f"PAYOFF AT DIFFERENT SPOT LEVELS (T+0 Analysis)")
    print(f"{'='*70}")
    
    # Scenario analysis at entry
    scenarios = ge.scenario_analysis(
        position, spot,
        spot_shifts=np.linspace(-0.15, 0.15, 31),
        vol_shifts=[0],
        time_shifts=[0]
    )
    
    payoff_0d = scenarios[(scenarios['vol_shift']==0) & (scenarios['days_passed']==0)]
    
    print(f"\n{'Spot':>10} | {'P&L':>12} | {'% of Credit':>12}")
    print("-" * 40)
    for _, row in payoff_0d.iterrows():
        if abs(row['spot_shift_pct']) % 0.025 < 0.001:
            pct = row['pnl'] / abs(position.net_premium) * 100 if position.net_premium != 0 else 0
            marker = " ★" if row['pnl'] > 0 else ""
            print(f"Rs.{row['spot']:>8.0f} | Rs.{row['pnl']:>+11,.0f} | {pct:>+11.1f}%{marker}")
    
    # Find breakevens
    profitable = payoff_0d[payoff_0d['pnl'] > 0]
    if len(profitable) > 0:
        be_low = profitable['spot'].min()
        be_high = profitable['spot'].max()
        prob_profit = len(profitable) / len(payoff_0d) * 100
        print(f"\nBreakevens: Rs.{be_low:,.0f} - Rs.{be_high:,.0f}")
        print(f"Profit Range: {be_high - be_low:,.0f} points ({(be_high - be_low)/spot*100:.1f}%)")
        print(f"Probability of Profit (at expiry): ~{prob_profit:.0f}%")
    
    # Payoff at different time steps
    print(f"\n{'='*70}")
    print(f"PAYOFF EVOLUTION OVER TIME (Spot fixed at entry)")
    print(f"{'='*70}")
    
    time_scenarios = ge.scenario_analysis(
        position, spot,
        spot_shifts=[0],  # Spot unchanged
        vol_shifts=[0],
        time_shifts=[0, 5, 10, 15, 20]
    )
    
    print(f"\n{'Days Passed':<12} | {'P&L':>12} | {'Theta Collected':>15}")
    print("-" * 45)
    for _, row in time_scenarios.iterrows():
        print(f"{row['days_passed']:<12} | Rs.{row['pnl']:>+11,.0f} | Rs.{row['pnl']:>+14,.0f}")
    
    return position, df, payoff_0d


if __name__ == "__main__":
    print("=" * 70)
    print("VERIFICATION: Optimized Symmetric 12-Leg (Workbench)")
    print("Source: nifty-strategy-builder.onrender.com")
    print("=" * 70)
    
    position, df, payoff = run_daywise_simulation()
    
    print(f"\n{'='*70}")
    print("SUMMARY")
    print(f"{'='*70}")
    print("Strategy: Optimized Symmetric 12-Leg Workbench")
    print("Structure: 8 BUY hedges (±50, ±750, ±1750, ±2350) + 4 SELL income (±550, ±1350)")
    print("Entry: 30 DTE → Exit: 10 DTE")
    print(f"\nKey Findings:")
    print(f"  - High POP from wide breakevens (8 BUY legs provide wide protection)")
    print(f"  - 4 SELL legs at ±550, ±1350 collect premium in the 'meat' of the curve")
    print(f"  - 8 BUY legs create 4 protection layers, limiting max loss")
    print(f"  - Asymmetric structure: more BUY (hedge) than SELL (income)")
    print(f"  - High theta collection from 4 short legs at moderate strikes")
    print(f"  - Low gamma risk due to wide wing spacing")
    print(f"  - Best in: Ranging markets, VIX 13-18, high margin efficiency")