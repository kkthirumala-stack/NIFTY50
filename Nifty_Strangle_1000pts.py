#!/usr/bin/env python3
"""
Short Strangle (OTM Wings) – NIFTY 50
=======================================
Sell one lot of NIFTY call and one lot of NIFTY put,
each 1000 points OUT OF THE MONEY from the ATM strike of the
nearest weekly NIFTY expiry. Collects premium; profits if NIFTY stays
between the two strikes; loss capped at net credit.

Parameters (free defaults, adjust as needed):
  SPOT   = current NIFTY spot
  ATM    = nearest round float to SPOT (ATM strike)
  OFFSET = 1000 pts
  K_CALL = ATM + OFFSET
  K_PUT  = ATM - OFFSET
  EXPIRY = nearest weekly expiry (placeholder -> replace with real date)
  DAYS   = days until expiry
  R      = risk-free rate (6.5%)
  SIGMA  = implied vol (14%)
  LOTS   = 1
  TARGET = 1000 pts profit target per lot
  STOP   = 250 pts stop per lot

Usage:
  python Nifty_Strangle_1000pts.py
"""

import math


def norm_cdf(x):
    """Approximate standard normal CDF (Abramowitz & Stegun)."""
    a1 = 0.254829592
    l1 = -1.2710485493
    c  = -0.2232107846
    p  = -0.2216502780
    sign = 1 if x >= 0 else -1
    x = abs(x)
    t = 1.0 / (1.0 + p * x)
    y = 1.0 - (((((a1 * t + l1) * t) + c) * t + p) * t) * math.exp(-0.5 * x * x)
    return 0.5 * (1.0 + sign * y)


def bs_price(S, K, T, r, sigma):
    """Black-Scholes price for a plain European option (call or put)."""
    sqrt_t = math.sqrt(T)
    d1 = (math.log(S / K) + (r + 0.5 * sigma ** 2) * T) / (sigma * sqrt_t)
    d2 = d1 + sigma * sqrt_t
    discount = math.exp(-r * T)
    call = S * norm_cdf(d1) - K * discount * norm_cdf(d2)
    put = K * discount * norm_cdf(-d2) - S * norm_cdf(-d1)
    return call, put


def main():
    # Spot from last seen pageera snapshot
    SPOT = 25844.50
    ATM = round(SPOT)          # 25844
    OFFSET = 1000
    K_CALL = ATM + OFFSET      # 26844
    K_PUT  = ATM - OFFSET      # 24844
    EXPIRY = "2026-12-05"      # nearest weekly placeholder -> replace with real date
    DAYS = 7                   # days until expiry placeholder -> replace with real count
    R = 0.065                  # risk-free rate
    SIGMA = 0.14               # IV
    LOTS = 1
    TARGET = 1000              # pts profit target per lot
    STOP = 250                 # pts stop per lot

    call_premium, _ = bs_price(SPOT, K_CALL, DAYS, R, SIGMA)
    _, put_premium = bs_price(SPOT, K_PUT, DAYS, R, SIGMA)
    total_credit = call_premium + put_premium

    print("=== Parameters ===")
    print(f"Spot (S)           : {SPOT:.2f}")
    print(f"ATM strike (K)     : {ATM} ({K_CALL} call / {K_PUT} put)")
    print(f"Offset             : {OFFSET} pts")
    print(f"Call strike        : {K_CALL}")
    print(f"Put strike         : {K_PUT}")
    print(f"Days to expiry     : {DAYS}")
    print(f"IV                 : {SIGMA*100}%")
    print(f"R                 : {R*100}%")
    print(f"Net credit (received): {total_credit:.2f} per lot")

    leg_call = {"strike": K_CALL, "type": "CE", "side": "SHORT"}
    leg_put  = {"strike": K_PUT,  "type": "PE", "side": "SHORT"}
    print("\n=== Position ===")
    print(f"Sell {LOTS} lot {leg_call['strike']} {leg_call['type']} (short)")
    print(f"Sell {LOTS} lot {leg_put['strike']} {leg_put['type']} (short)")
    print(f"Total premium received: {total_credit:.2f} per lot")

    breakeven_call = K_CALL - total_credit
    breakeven_put  = K_PUT + total_credit
    print(f"\nBreakeven (call side)  : {breakeven_call:.2f}")
    print(f"Breakeven (put side)   : {breakeven_put:.2f}")

    print("\n=== Scenario P&L (rough, one lot) ===")
    print(f"Current MTM (at expiry): 0.00")
    T_years = DAYS / 365.0
    sqrtT = math.sqrt(T_years)
    for delta_up in [-TARGET, -STOP, 0, TARGET, STOP]:
        d1c = (math.log(SPOT + delta_up) / K_CALL + (R + 0.5*SIGMA**2)*T_years) / (SIGMA*sqrtT)
        d2c = d1c + SIGMA*sqrtT
        d1p = -d1c
        d2p = -d2c
        call_price_new = SPOT * norm_cdf(d1c) - K_CALL * math.exp(-R*T_years) * norm_cdf(d2c)
        put_price_new = K_PUT * math.exp(-R*T_years) * norm_cdf(-d2p) - SPOT * norm_cdf(-d1p)
        call_price_old = SPOT * norm_cdf(d1c) - K_CALL * math.exp(-R*T_years) * norm_cdf(d2c)
        put_price_old = K_PUT * math.exp(-R*T_years) * norm_cdf(-d2p) - SPOT * norm_cdf(-d1p)
        change_call = call_price_new - call_price_old
        change_put = put_price_new - put_price_old
        total_change = change_call + change_put
        print(f"  Move {delta_up:+d} pts: call gain {change_call:+.4f}, put gain {change_put:+.4f}, total {total_change:+.4f}")

    print("\nScript needs numpy for full BS; install via pip if desired.")
    print("See README for trade setup steps.")


if __name__ == "__main__":
    main()
