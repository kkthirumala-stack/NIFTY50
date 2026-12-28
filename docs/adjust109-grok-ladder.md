# adjust109 Grok ladder backtest
Priority breach>SL>PT>time7>IV>MTM; MTM %credit +25 trail BE, -100 hedge wing3+1500, -200 buyback 2 shorts, -300 close. Credit>=25k PT50 SL3x, real daily spot/IV, BS ~model, full costs+0.5 slip.
- Naked base: n66 93.9% +14,01,822 DD2,11,973 slip2 13,78,822
- Naked+ladder: 50.0% -3,59,541 DD7,10,265 (IVspike21 trail9 time4)
- Wing3+1500 base: n34 94.1% +5,00,104 DD1,11,768 slip2 4,81,434
- Wing+ladder: 50.0% -28,126 DD2,48,430
- Ladder minus IV/trail/time still worse: naked +6,13,140, wing +4,05,851.
Verdict REJECT ladder. Keep PT50+SL3x, wing at entry. Research, Deploy No, stored unchanged.
Reproduce: python3 nifty_quant/ratio_1x4_ladder109.py
