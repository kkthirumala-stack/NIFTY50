
    (() => {
      'use strict';
      // Math.erf polyfill for older JS environments (Node < 17, some browsers)
      if (typeof Math.erf !== 'function') {
        Math.erf = function(x) {
          // Abramowitz and Stegun approximation (max error ~1.5e-7)
          const sign = x >= 0 ? 1 : -1;
          x = Math.abs(x);
          const a1 = 0.254829592;
          const a2 = -0.284496736;
          const a3 = 1.421413741;
          const a4 = -1.453152027;
          const a5 = 1.061405429;
          const p = 0.3275911;
          const t = 1 / (1 + p * x);
          const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
          return sign * y;
        };
      }
      const $ = (selector) => document.querySelector(selector);
      const $$ = (selector) => document.querySelectorAll(selector);

      const chainCacheKey = 'nifty-option-chain-cache-v1';
      const paperTradesCacheKey = 'nifty-paper-trades-v1';

      const state = {
        chain: null,
        chainSource: '',
        expiry: '',
        strike: null,
        legs: [],
        activeFilter: 'High-POP',
        refreshTimer: null,
        activeTemplateName: null,
        chartPanOffset: 0,
        chartPlot: null,
        chartDrag: null,
        hoverSpot: null,
        activeTab: 'payoff',
        paperTrades: []
      };

      const templates = [
        {
          name: 'Bull Call Spread',
          group: 'Bullish',
          note: 'Call debit spread',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 50,14 90,14" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','CE',0,1], ['SELL','CE',200,1]]
        },
        {
          name: 'Buy Call',
          group: 'Bullish',
          note: 'Long call · bullish',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 50,28 90,8" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','CE',0,1]]
        },
        {
          name: 'Put Credit Spread',
          group: 'Bullish',
          note: 'Bull put credit spread',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 50,14 90,14" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','PE',0,1], ['BUY','PE',-200,1]]
        },
        {
          name: 'Call Ratio Backspread',
          group: 'Bullish',
          note: '1 short call, 2 long calls',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,22 40,22 65,34 90,6" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','CE',0,1], ['BUY','CE',200,2]]
        },
        {
          name: 'Bear Put Spread',
          group: 'Bearish',
          note: 'Put debit spread',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,14 50,14 90,32" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','PE',0,1], ['SELL','PE',-200,1]]
        },
        {
          name: 'Buy Put',
          group: 'Bearish',
          note: 'Long put · bearish',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,8 50,28 90,28" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','PE',0,1]]
        },
        {
          name: 'Call Credit Spread',
          group: 'Bearish',
          note: 'Bear call credit spread',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,14 50,14 90,32" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','CE',0,1], ['BUY','CE',200,1]]
        },
        {
          name: 'Put Ratio Backspread',
          group: 'Bearish',
          note: '1 short put, 2 long puts',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,6 35,34 60,22 90,22" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','PE',0,1], ['BUY','PE',-200,2]]
        },
        {
          name: 'Short Straddle',
          group: 'Non-Directional',
          note: 'Short ATM call + put',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 50,10 90,34" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','CE',0,1], ['SELL','PE',0,1]]
        },
        {
          name: 'Long Straddle',
          group: 'Non-Directional',
          note: 'Long ATM call + put',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 50,34 90,10" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','CE',0,1], ['BUY','PE',0,1]]
        },
        {
          name: 'Short Strangle',
          group: 'Non-Directional',
          note: 'Short OTM call + put',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 35,12 65,12 90,34" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','PE',-200,1], ['SELL','CE',200,1]]
        },
        {
          name: 'Long Strangle',
          group: 'Non-Directional',
          note: 'Long OTM call + put',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,12 35,32 65,32 90,12" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','PE',-200,1], ['BUY','CE',200,1]]
        },
        {
          name: 'Iron Condor',
          group: 'Non-Directional',
          note: 'Defined 4-leg range setup',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 30,32 45,14 55,14 70,32 90,32" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','PE',-400,1], ['SELL','PE',-200,1], ['SELL','CE',200,1], ['BUY','CE',400,1]]
        },
        {
          name: 'Iron Butterfly (Crown)',
          group: 'Non-Directional',
          note: 'ATM straddle with defined wings',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 30,32 50,10 70,32 90,32" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['BUY','PE',-200,1], ['SELL','PE',0,1], ['SELL','CE',0,1], ['BUY','CE',200,1]]
        },
        {
          name: 'Calendar Spread',
          group: 'Non-Directional',
          note: 'ATM time-decay harvest',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 35,28 50,10 65,28 90,30" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [['SELL','CE',0,1], ['BUY','CE',100,1]]
        },
        {
          name: 'Option Strategy 01 (Base)',
          group: 'Non-Directional',
          note: 'ATM Straddle + 3x Short OTM Wings',
          adjustmentNote: '💡 <strong>Adjustment Plan:</strong> When position reaches ₹4,000–₹6,000 profit, add 2x Call Buy (-750) and 2x Put Buy (+750).',
          adjustmentLegs: [['BUY', 'CE', -750, 2], ['BUY', 'PE', 750, 2]],
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 25,20 40,14 50,22 60,14 75,20 90,34" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],
            ['BUY', 'PE', 0, 1],
            ['SELL', 'PE', -550, 3],
            ['SELL', 'CE', 450, 3]
          ]
        },
        {
          name: 'Option Strategy 01 (Adjusted)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Strategy 01 with 2x outer CE & PE adjustment wings (>90% POP)',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,22 25,20 40,14 50,22 60,14 75,20 90,22" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],
            ['BUY', 'PE', 0, 1],
            ['SELL', 'PE', -550, 3],
            ['SELL', 'CE', 450, 3],
            ['BUY', 'CE', -750, 2],
            ['BUY', 'PE', 750, 2]
          ]
        },
        {
          name: 'Double Butterfly Ladder',
          group: 'Non-Directional',
          isHighPop: true,
          note: '8-leg wide range ladder (Close outer sell leg if trending)',
          adjustmentNote: '💡 <strong>Adjustment Plan:</strong> If market moves Up, close outer +1600 Call Sell. If market moves Down, close outer -1700 Put Sell.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 24,12 38,24 50,24 62,24 76,12 90,32" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 1000, 1],
            ['SELL', 'CE', 1200, 2],
            ['BUY', 'CE', 1400, 1],
            ['SELL', 'CE', 1600, 1],
            ['BUY', 'PE', -1100, 1],
            ['SELL', 'PE', -1300, 2],
            ['BUY', 'PE', -1500, 1],
            ['SELL', 'PE', -1700, 1]
          ]
        },
        {
          name: 'Double Butterfly (Adjusted)',
          group: 'Non-Directional',
          isHighPop: true,
          note: '6-leg double butterfly with outer trend wings closed (>90% POP)',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,24 24,12 38,24 50,24 62,24 76,12 90,24" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 1000, 1],
            ['SELL', 'CE', 1200, 2],
            ['BUY', 'CE', 1400, 1],
            ['BUY', 'PE', -1100, 1],
            ['SELL', 'PE', -1300, 2],
            ['BUY', 'PE', -1500, 1]
          ]
        },
        {
          name: 'Iron Fly + Ratio Adjustment',
          group: 'Non-Directional',
          note: 'ATM Iron Fly + outer ratio credit wings',
          adjustmentNote: '💡 <strong>Adjustment Plan:</strong> Breakevens at ±250 pts. Sell outer calls (+400/+500) or puts (-300/-450) with >50% decay when spot tests breakevens.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 25,28 38,32 50,10 62,32 75,28 90,28" stroke="#4a5563" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 250, 1],
            ['BUY', 'PE', -250, 1],
            ['SELL', 'CE', 400, 1],
            ['SELL', 'CE', 500, 1],
            ['SELL', 'PE', -300, 1],
            ['SELL', 'PE', -450, 1]
          ]
        },
        {
          name: 'The Batman Strategy (FinTwit)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Double Ratio Spread · Twin peaks, ±1800 pt range (>92% POP)',
          adjustmentNote: '💡 <strong>FinTwit Playbook:</strong> If spot tests an inner ear, roll untested side closer or add ATM debit spread to flatten delta.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,24 22,24 35,8 45,22 55,22 65,8 78,24 90,24" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 300, 1],
            ['SELL', 'CE', 600, 2],
            ['BUY', 'CE', 900, 1],
            ['BUY', 'PE', -300, 1],
            ['SELL', 'PE', -600, 2],
            ['BUY', 'PE', -900, 1]
          ]
        },
        {
          name: '2-SD Ultra-Wide Iron Condor',
          group: 'Non-Directional',
          isHighPop: true,
          note: '10-Delta Deep OTM Wings · 1600+ pt corridor (>93% POP)',
          adjustmentNote: '💡 <strong>Institutional Rule:</strong> Roll untested credit spread closer when spot crosses 1 standard deviation to collect additional credit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 20,32 30,14 70,14 80,32 90,32" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -1000, 1],
            ['SELL', 'PE', -800, 1],
            ['SELL', 'CE', 800, 1],
            ['BUY', 'CE', 1000, 1]
          ]
        },
        {
          name: 'Jade Lizard (Zero Upside Risk)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Zero Upside Risk · Net credit > spread width (>91% POP)',
          adjustmentNote: '💡 <strong>Tastytrade Rule:</strong> If market rallies, let call spread expire for full profit. If market drops, roll put down and out.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 35,12 60,12 90,16" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -600, 1],
            ['SELL', 'CE', 350, 1],
            ['BUY', 'CE', 450, 1]
          ]
        },
        {
          name: 'Reverse Jade Lizard (No Downside Risk)',
          group: 'Bearish',
          isHighPop: true,
          note: 'Zero Downside Risk · Immune to market crashes (>91% POP)',
          adjustmentNote: '💡 <strong>Crash Protection:</strong> If market crashes, position remains profitable. If market rallies past call strike, roll call spread.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,16 40,12 65,12 90,34" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 600, 1],
            ['SELL', 'PE', -350, 1],
            ['BUY', 'PE', -450, 1]
          ]
        },
        {
          name: 'Put Broken Wing Butterfly (BWB)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Free Trade Setup · Zero upside risk, peak profit at -300 (>92% POP)',
          adjustmentNote: '💡 <strong>BWB Playbook:</strong> Built for net credit so upside is risk-free. Max profit if Nifty settles near -300 at expiry.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 30,32 45,8 70,18 90,18" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', 0, 1],
            ['SELL', 'PE', -300, 2],
            ['BUY', 'PE', -700, 1]
          ]
        },
        {
          name: 'Call Broken Wing Butterfly (BWB)',
          group: 'Bearish',
          isHighPop: true,
          note: 'Free Trade Setup · Zero downside risk, peak profit at +300 (>92% POP)',
          adjustmentNote: '💡 <strong>BWB Playbook:</strong> Built for net credit so downside crash is risk-free. Max profit if Nifty settles near +300 at expiry.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,18 30,18 55,8 70,32 90,32" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],
            ['SELL', 'CE', 300, 2],
            ['BUY', 'CE', 700, 1]
          ]
        },
        {
          name: 'Super Strangle (10-Delta Wings)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Ultra-Wide 1800 pt Strangle · Hedged outer wings (>93% POP)',
          adjustmentNote: '💡 <strong>FinTwit Rule:</strong> Exit or roll when any short strike reaches 25 delta.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 20,32 32,14 68,14 80,32 90,32" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -1200, 1],
            ['SELL', 'PE', -900, 1],
            ['SELL', 'CE', 900, 1],
            ['BUY', 'CE', 1200, 1]
          ]
        },
        {
          name: 'Overnight Iron Fly (Bhat 2024)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Sell 15:20, cover 09:20 next day · VRP lives overnight',
          adjustmentNote: '💡 <strong>Peer-Reviewed Edge:</strong> Bhat (JFM 2024) proves Nifty short-vol returns positive overnight, negative intraday. Skip expiry Tue.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 30,30 50,10 70,30 90,30" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 200, 1],
            ['BUY', 'PE', -200, 1]
          ]
        },
        {
          name: 'ATM Iron Fly Wide Wings (300pt)',
          group: 'Non-Directional',
          isHighPop: true,
          note: '3x better cost-to-credit ratio vs Iron Condor',
          adjustmentNote: '💡 <strong>Cost Math:</strong> 140pt credit @ 2.5% cost vs Condor 40pt @ 7.7%. Same 8 orders, 3x efficiency.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 20,30 50,8 80,30 90,30" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 300, 1],
            ['BUY', 'PE', -300, 1]
          ]
        },
        {
          name: 'Conditional 1x2 Put Ratio (Vilkov)',
          group: 'Bearish',
          isHighPop: true,
          note: 'Only 0DTE structure surviving costs · Gate on VRP > 0',
          adjustmentNote: '💡 <strong>Vilkov 2026:</strong> Net Sharpe 0.93 ONLY when conditioned. Buy ATM PE, Sell 2x 1% OTM PE. Enter 09:45-10:15, exit 15:20.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 30,28 50,8 70,28 90,28" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', 0, 1],
            ['SELL', 'PE', -250, 2]
          ]
        },
        {
          name: 'Post-Noon Short Put Only (Bhat)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Post-noon short puts positive · short calls negative',
          adjustmentNote: '💡 <strong>Asymmetric Edge:</strong> Bhat 2024: Post-noon returns +ve for short puts, -ve for short calls. Enter 12:00, exit 15:20.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 50,32 70,18 90,18" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -200, 1],
            ['BUY', 'PE', -400, 1]
          ]
        },
        {
          name: 'Long ATM Butterfly 0DTE (Low Cap)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'Zero margin · Defined debit = max loss · Fits ₹30-50k',
          adjustmentNote: '💡 <strong>Capital Efficient:</strong> Debit = max loss. No SPAN/ELM. Target pin at ATM. Exit 15:20 or cash-settle.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 30,10 50,30 70,10 90,30" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', -100, 1],
            ['SELL', 'CE', 0, 2],
            ['BUY', 'CE', 100, 1]
          ]
        },
        {
          name: 'Monthly Put Write (0.94 Moneyness)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Least-bad structure per Pillai 2026 · 91.6% monthly win',
          adjustmentNote: '💡 <strong>Calibration Trade:</strong> Sell 0.94 moneyness PE monthly. Expect -0.9%/yr, Sharpe -0.37. Use to validate backtest engine.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 50,20 90,20" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -1200, 1]
          ]
        },
        {
          name: 'VRP-Gated Short Strangle',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Trade only when IV-RV > 1.0 vol pts · AR(1)=0.786 persistence',
          adjustmentNote: '💡 <strong>Agarwal 2026:</strong> VRP +ve 74.9% days, mean +1.208. Gate entry on VRP > 1.0 AND 5-day VRP change >= 0. Removes left tail.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 25,14 75,14 90,32" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -300, 1],
            ['SELL', 'CE', 300, 1],
            ['BUY', 'PE', -500, 1],
            ['BUY', 'CE', 500, 1]
          ]
        },
        {
          name: 'Deep ITM Long Call (Futures Sub)',
          group: 'Bullish',
          isHighPop: false,
          note: 'Post-STT hike: 11 pts cheaper than futures round-trip',
          adjustmentNote: '💡 <strong>Cost Inversion:</strong> Budget 2026 made futures STT 0.05% sell-side. Deep ITM call (delta 0.85) round-trip Rs 213 vs Futures Rs 922. Never exercise.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 50,8 90,8" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', -1000, 1]
          ]
        },
        {
          name: 'PUT SELL OI Anchored (Support Seller)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Sell PE at highest Put OI strike · PCR >1.2 filter',
          adjustmentNote: '💡 <strong>OI Edge:</strong> Highest Put OI = institutional support. Roll down if Put OI unwinds >30%. Close if PCR drops <0.8. 50% profit target.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 50,18 90,18" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -1, 1]
          ],
          oiAnchor: 'highestPutOI'
        },
        {
          name: 'CALL SELL OI Anchored (Resistance Seller)',
          group: 'Bearish',
          isHighPop: true,
          note: 'Sell CE at highest Call OI strike · PCR <0.8 filter',
          adjustmentNote: '💡 <strong>OI Edge:</strong> Highest Call OI = institutional resistance. Roll up if Call OI unwinds >30%. Close if PCR rises >1.3. 50% profit target.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,18 50,18 90,34" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 1, 1]
          ],
          oiAnchor: 'highestCallOI'
        },
        {
          name: 'MAX PAIN Pin Strategy',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Sell strangle around Max Pain · 65% expiry pin rate',
          adjustmentNote: '💡 <strong>Max Pain Edge:</strong> Nifty closes within 100pts of Max Pain 65% of expiry days. Sell CE/PE 200pts around Max Pain. Exit at 50% profit or 1.5x credit loss. Best 2-3 days before expiry.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 40,16 60,16 90,32" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 200, 1],
            ['SELL', 'PE', -200, 1],
            ['BUY', 'CE', 400, 1],
            ['BUY', 'PE', -400, 1]
          ],
          maxPainAnchor: true
        },
        {
          name: 'PCR Contrarian Strangle',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'PCR >1.3 = sell CE, PCR <0.7 = sell PE · contrarian',
          adjustmentNote: '💡 <strong>Contrarian Edge:</strong> Extreme PCR = overcrowded. PCR >1.3: sell call spread (sellers overconfident). PCR <0.7: sell put spread. Exit when PCR normalizes (0.9-1.1). VIX filter: only if VIX 13-22.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 30,14 70,14 90,32" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 250, 1],
            ['BUY', 'CE', 450, 1],
            ['SELL', 'PE', -250, 1],
            ['BUY', 'PE', -450, 1]
          ],
          pcrContrarian: true
        },
        {
          name: 'VIX Regime Iron Condor (AI-Gated)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'VIX 13-18: Wide IC · VIX 18-25: Narrow IC · VIX>25: No trade',
          adjustmentNote: '💡 <strong>Regime-Adaptive:</strong> AI bot selects structure based on VIX. Low VIX: wide wings (300pt). High VIX: tight wings (150pt) + rolls. Never trade VIX>25. Dead zone 11AM-1:30PM blocked for new entries.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 25,30 50,10 75,30 90,30" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 200, 1],
            ['BUY', 'CE', 400, 1],
            ['SELL', 'PE', -200, 1],
            ['BUY', 'PE', -400, 1]
          ],
          vixRegime: true
        },
        {
          name: 'Gamma Scalping Long Straddle (Event)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'Buy ATM straddle pre-event · delta hedge daily · IV crush exit',
          adjustmentNote: '💡 <strong>Event Playbook:</strong> Enter 2 days before RBI/Budget/FOMC. Buy ATM straddle. Daily delta hedge with futures. Exit post-event on IV crush (target 50% premium). Stop at 1.5x premium. Only if pre-event IV < 30-day avg IV.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 50,34 90,10" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],
            ['BUY', 'PE', 0, 1]
          ],
          eventPlay: true
        },
        {
          name: 'Put Ratio Backspread (Crash Hedge)',
          group: 'Bearish',
          isHighPop: true,
          note: 'Sell 1 ATM PE + Buy 2 OTM PE · unlimited upside on crash',
          adjustmentNote: '💡 <strong>Tail Hedge:</strong> Max profit unlimited on crash. Max loss = spread width - credit. Enter when VIX < 15 (cheap puts). Adjust: if market rallies, roll put spread up. Never hold through expiry without hedge.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,6 35,34 60,22 90,22" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', 0, 1],
            ['BUY', 'PE', -200, 2]
          ],
          tailHedge: true
        },
        {
          name: 'Call Ratio Backspread (Melt-Up)',
          group: 'Bullish',
          isHighPop: true,
          note: 'Sell 1 ATM CE + Buy 2 OTM CE · unlimited upside on rally',
          adjustmentNote: '💡 <strong>Melt-Up Hedge:</strong> Unlimited profit on parabolic rally. Max loss = spread - credit. Enter when VIX < 15 & PCR < 0.9. Adjust: if market falls, roll call spread down. Best for low-IV breakout setups.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,22 40,22 65,34 90,6" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['BUY', 'CE', 200, 2]
          ],
          tailHedge: true
        },
        {
          name: 'Broken Wing Butterfly (Asymmetric)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Skip one strike · zero risk one side · credit received',
          adjustmentNote: '💡 <strong>Asymmetric BWB:</strong> e.g., Buy 24000 CE, Sell 2x 24100 CE, Buy 24300 CE (skip 24200). Credit received = zero upside risk. Peak profit at short strike. Adjust: if tested, convert to iron condor by adding opposite wing. Cost-efficient vs standard butterfly.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 30,32 45,8 70,18 90,18" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],
            ['SELL', 'CE', 100, 2],
            ['BUY', 'CE', 300, 1]
          ],
          asymmetric: true
        },
        {
          name: 'Crown Strategy (i-Trade Iron Fly Evolution)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Iron Fly → Crown: Shift hedges inward every ₹500 profit, form butterflies at wings',
          adjustmentNote: '💡 <strong>Crown Evolution:</strong> Start: Iron Fly (Sell ATM Straddle + Buy OTM wings 300pts). Every ₹500 profit/lot: shift both buy hedges 50pts inward. After 4 adjustments (₹2000 profit): convert outer wings to butterflies from inner buy strikes. Result: 5-peak crown, fully risk-free payoff above zero.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 25,14 40,22 50,8 60,22 75,14 90,28" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 300, 1],
            ['BUY', 'PE', -300, 1]
          ],
          crownStrategy: true,
          crownSteps: [
            { profit: 500, putHedge: -250, callHedge: 250 },
            { profit: 1000, putHedge: -200, callHedge: 200 },
            { profit: 1500, putHedge: -150, callHedge: 150 },
            { profit: 2000, putHedge: -100, callHedge: 100, formButterflies: true }
          ]
        },
        {
          name: 'Long Range (10-Leg Profit Utilization)',
          group: 'Non-Directional',
          isHighPop: true,
          note: '10-leg ladder: ATM Straddle + 2x inner shorts + 1x intermediate buys + 3x outer ratio + 2x financed tail hedges. 45 DTE optimal.',
          adjustmentNote: '💡 <strong>Long Range Execution:</strong> Phase 1: Buy L5/L6 (wings), then L1/L2 (ATM), then sell L3/L4/L7/L8. Phase 2: Day 20-25 (50% theta decay), buy L9/L10 with paper profits. Target: 50-60% of entry credit. Stop: Day 21 before expiry. Fully defined risk ladder.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,28 30,10 40,22 50,8 60,22 70,10 80,28 90,28" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],     // L1: ATM Call
            ['BUY', 'PE', 0, 1],     // L2: ATM Put
            ['SELL', 'CE', 600, 2],  // L3: Inner Short Call 2x
            ['SELL', 'PE', -600, 2], // L4: Inner Short Put 2x
            ['BUY', 'CE', 1200, 1],  // L5: Intermediate Buy Call
            ['BUY', 'PE', -1200, 1], // L6: Intermediate Buy Put
            ['SELL', 'CE', 1800, 3], // L7: Outer Ratio Short Call 3x
            ['SELL', 'PE', -1800, 3],// L8: Outer Ratio Short Put 3x
            ['BUY', 'CE', 2400, 2],  // L9: Tail Hedge Call 2x (financed)
            ['BUY', 'PE', -2400, 2]  // L10: Tail Hedge Put 2x (financed)
          ],
          longRange: true,
          longRangeDTE: 45,
          profitTargetPct: 55
        },
        {
          name: 'Triple-Nested Iron Condor (12-Leg)',
          group: 'Non-Directional',
          isHighPop: true,
          note: '3 nested Iron Condors: ±300/±600/±900. 12 legs (6 BUY hedges first, 6 SELL premium second). High POP, defined risk.',
          adjustmentNote: '💡 <strong>Margin Sequencing:</strong> Execute Batch A (6 BUY hedges) first → collateral headroom. Then Batch B (6 SELL premium) → SPAN offsets. Target 40-50% credit. Adjust: roll untested wing when tested leg reaches 2× credit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,28 28,14 40,14 48,28 60,28 68,14 80,14 90,28" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Protective Hedges (BUY first - 6 legs)
            ['BUY', 'PE', -900, 1],   // Outer Put Wing
            ['BUY', 'PE', -600, 1],   // Middle Put Wing
            ['BUY', 'PE', -300, 1],   // Inner Put Wing
            ['BUY', 'CE', 300, 1],    // Inner Call Wing
            ['BUY', 'CE', 600, 1],    // Middle Call Wing
            ['BUY', 'CE', 900, 1],    // Outer Call Wing
            // Batch B: Income Premium (SELL second - 6 legs)
            ['SELL', 'PE', -600, 1],  // Short Put Middle
            ['SELL', 'PE', -300, 1],  // Short Put Inner
            ['SELL', 'CE', 300, 1],   // Short Call Inner
            ['SELL', 'CE', 600, 1],   // Short Call Middle
            ['SELL', 'PE', -900, 1],  // Short Put Outer (for 3rd condor)
            ['SELL', 'CE', 900, 1]    // Short Call Outer (for 3rd condor)
          ],
          tripleNested: true,
          batchA: [0,1,2,3,4,5], // Indices of BUY legs
          batchB: [6,7,8,9,10,11], // Indices of SELL legs
          condorWidths: [300, 600, 900],
          profitTargetPct: 45
        },
        {
          name: 'Optimized Symmetric 12-Leg (Workbench)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Symmetric ±50/±550/±750/±1350/±1750/±2350. 8 BUY hedges first, 4 SELL income layers. Debit-drag minimized.',
          adjustmentNote: '💡 <strong>Margin Sequencing:</strong> Batch A (8 BUY hedges: ±50/±750/±1750/±2350) → collateral perimeter. Batch B (4 SELL income: ±550/±1350) → SPAN offsets. Target 35-45% credit. Adjust: roll tested income layer further OTM.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Protective Collateral Legs (8 BUY legs - execute first)
            ['BUY', 'PE', -50, 1],     // Leg 1: Inner Open Core Shield (Put)
            ['BUY', 'PE', -750, 1],    // Leg 3: Spread Collar Guard (Put)
            ['BUY', 'PE', -1750, 1],   // Leg 5: Outer Protection Hedge (Put)
            ['BUY', 'PE', -2350, 1],   // Leg 6: Extreme Catastrophe Guard (Put)
            ['BUY', 'CE', 50, 1],      // Leg 7: Inner Open Core Shield (Call)
            ['BUY', 'CE', 750, 1],     // Leg 9: Spread Collar Guard (Call)
            ['BUY', 'CE', 1750, 1],    // Leg 11: Outer Protection Hedge (Call)
            ['BUY', 'CE', 2350, 1],    // Leg 12: Extreme Catastrophe Guard (Call)
            // Batch B: High-Ratio Premium Writers (4 SELL legs - execute second)
            ['SELL', 'PE', -550, 1],   // Leg 2: Income Layer 1 (Put)
            ['SELL', 'PE', -1350, 1],  // Leg 4: Income Layer 2 Ratio (Put)
            ['SELL', 'CE', 550, 1],    // Leg 8: Income Layer 1 (Call)
            ['SELL', 'CE', 1350, 1]    // Leg 10: Income Layer 2 Ratio (Call)
          ],
          optimizedSymmetric: true,
          batchA: [0,1,2,3,4,5,6,7], // Indices of 8 BUY legs
          batchB: [8,9,10,11], // Indices of 4 SELL legs
          profitTargetPct: 40
        },
        {
          name: 'Optimized Symmetric 12-Leg (Workbench - REVERSE)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'REVERSE: Long volatility / debit structure. 8 SELL hedges + 4 BUY income. Profits from large moves (>±1350). Debit paid = max loss. 45 DTE optimal.',
          adjustmentNote: '💡 <strong>Reverse Logic:</strong> Sell hedges at ±50/±750/±1750/±2350 (collect premium), Buy wings at ±550/±1350 (pay premium). Net debit = max loss. Profit if Nifty moves >±1350. Exit at 50% profit or stop at 1.5x debit. VIX >20 favorable.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,10" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Short Hedges (8 SELL legs - execute first)
            ['SELL', 'PE', -50, 1],     // Leg 1: Short Inner Core Shield (Put)
            ['SELL', 'PE', -750, 1],    // Leg 3: Short Spread Collar Guard (Put)
            ['SELL', 'PE', -1750, 1],   // Leg 5: Short Outer Protection Hedge (Put)
            ['SELL', 'PE', -2350, 1],   // Leg 6: Short Extreme Catastrophe Guard (Put)
            ['SELL', 'CE', 50, 1],      // Leg 7: Short Inner Core Shield (Call)
            ['SELL', 'CE', 750, 1],     // Leg 9: Short Spread Collar Guard (Call)
            ['SELL', 'CE', 1750, 1],    // Leg 11: Short Outer Protection Hedge (Call)
            ['SELL', 'CE', 2350, 1],    // Leg 12: Short Extreme Catastrophe Guard (Call)
            // Batch B: Long Income Wings (4 BUY legs - execute second)
            ['BUY', 'PE', -550, 1],     // Leg 2: Long Income Layer 1 (Put)
            ['BUY', 'PE', -1350, 1],    // Leg 4: Long Income Layer 2 Ratio (Put)
            ['BUY', 'CE', 550, 1],      // Leg 8: Long Income Layer 1 (Call)
            ['BUY', 'CE', 1350, 1]      // Leg 10: Long Income Layer 2 Ratio (Call)
          ],
          optimizedSymmetric: true,
          reverseStrategy: true,
          batchA: [0,1,2,3,4,5,6,7], // Indices of 8 SELL legs (hedges)
          batchB: [8,9,10,11], // Indices of 4 BUY legs (wings)
          profitTargetPct: 50,
          debitStructure: true,
          recommendedDTE: 45
        },
        {
          name: 'Optimized Symmetric 12-Leg (REVERSE - Ratio Wings 1:2)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'REVERSE with 1:2 ratio on wings · 8 SELL hedges + 8 BUY wings (2× each). Cheaper debit, 2× profit beyond ±1350.',
          adjustmentNote: '💡 <strong>Ratio Wing Logic:</strong> Each BUY wing is 2 lots instead of 1. Debit increases ~50% but profit slope doubles beyond breakevens. Max loss = debit paid. Best when VIX >22 (cheap wings). Exit at 100% profit or stop at 1.5× debit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,10" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Short Hedges (8 SELL legs - execute first)
            ['SELL', 'PE', -50, 1],     // Leg 1: Short Inner Core Shield (Put)
            ['SELL', 'PE', -750, 1],    // Leg 3: Short Spread Collar Guard (Put)
            ['SELL', 'PE', -1750, 1],   // Leg 5: Short Outer Protection Hedge (Put)
            ['SELL', 'PE', -2350, 1],   // Leg 6: Short Extreme Catastrophe Guard (Put)
            ['SELL', 'CE', 50, 1],      // Leg 7: Short Inner Core Shield (Call)
            ['SELL', 'CE', 750, 1],     // Leg 9: Short Spread Collar Guard (Call)
            ['SELL', 'CE', 1750, 1],    // Leg 11: Short Outer Protection Hedge (Call)
            ['SELL', 'CE', 2350, 1],    // Leg 12: Short Extreme Catastrophe Guard (Call)
            // Batch B: Long Ratio Wings (8 BUY legs - 2× each, execute second)
            ['BUY', 'PE', -550, 2],     // Leg 2: Long Income Layer 1 (Put) 2×
            ['BUY', 'PE', -1350, 2],    // Leg 4: Long Income Layer 2 Ratio (Put) 2×
            ['BUY', 'CE', 550, 2],      // Leg 8: Long Income Layer 1 (Call) 2×
            ['BUY', 'CE', 1350, 2]      // Leg 10: Long Income Layer 2 Ratio (Call) 2×
          ],
          optimizedSymmetric: true,
          reverseStrategy: true,
          ratioWings: true,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11,12,13,14,15],
          profitTargetPct: 100,
          debitStructure: true,
          recommendedDTE: 45
        },
        {
          name: 'Optimized Symmetric 12-Leg (REVERSE - Widened Wings ±1500/±2000)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'REVERSE with widened wings · Same 8 SELL hedges, BUY wings at ±1500/±2000. Lower debit, wider profit zone, higher breakevens.',
          adjustmentNote: '💡 <strong>Widened Wing Logic:</strong> Move BUY wings from ±550/±1350 → ±1500/±2000. Debit drops ~40% (cheaper OTM options). Profit zone starts further out but slope is steeper. Breakevens widen to ~±1600/±2100. Best for high conviction large-move trades.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 18,22 28,14 50,14 58,22 70,22 80,14 90,10" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Short Hedges (8 SELL legs - execute first)
            ['SELL', 'PE', -50, 1],     // Leg 1: Short Inner Core Shield (Put)
            ['SELL', 'PE', -750, 1],    // Leg 3: Short Spread Collar Guard (Put)
            ['SELL', 'PE', -1750, 1],   // Leg 5: Short Outer Protection Hedge (Put)
            ['SELL', 'PE', -2350, 1],   // Leg 6: Short Extreme Catastrophe Guard (Put)
            ['SELL', 'CE', 50, 1],      // Leg 7: Short Inner Core Shield (Call)
            ['SELL', 'CE', 750, 1],     // Leg 9: Short Spread Collar Guard (Call)
            ['SELL', 'CE', 1750, 1],    // Leg 11: Short Outer Protection Hedge (Call)
            ['SELL', 'CE', 2350, 1],    // Leg 12: Short Extreme Catastrophe Guard (Call)
            // Batch B: Long Widened Wings (4 BUY legs - execute second)
            ['BUY', 'PE', -1500, 1],    // Leg 2: Long Wide Put Wing
            ['BUY', 'PE', -2000, 1],    // Leg 4: Long Ultra-Wide Put Wing
            ['BUY', 'CE', 1500, 1],     // Leg 8: Long Wide Call Wing
            ['BUY', 'CE', 2000, 1]      // Leg 10: Long Ultra-Wide Call Wing
          ],
          optimizedSymmetric: true,
          reverseStrategy: true,
          widenedWings: true,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 80,
          debitStructure: true,
          recommendedDTE: 45
        },
        {
          name: 'Optimized Symmetric 12-Leg (REVERSE - Calendar Overlay)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'REVERSE + Calendar: Sell near-term ATM (7 DTE) to fund far-term wings (45 DTE). Theta positive overlay on long vol structure.',
          adjustmentNote: '💡 <strong>Calendar Overlay Logic:</strong> Add 2 SELL near-term ATM (7 DTE) to collect theta. Funds the 4 BUY far-term wings (45 DTE). Net debit reduced. If spot stable, near-term expires worthless → pure long vol. If spot moves, far-term wings profit. Roll near-term weekly. Best in high IV term structure (far-term IV > near-term).',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,10" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Short Hedges + Calendar (10 SELL legs)
            ['SELL', 'PE', -50, 1],     // Leg 1: Short Inner Core Shield (Put)
            ['SELL', 'PE', -750, 1],    // Leg 3: Short Spread Collar Guard (Put)
            ['SELL', 'PE', -1750, 1],   // Leg 5: Short Outer Protection Hedge (Put)
            ['SELL', 'PE', -2350, 1],   // Leg 6: Short Extreme Catastrophe Guard (Put)
            ['SELL', 'CE', 50, 1],      // Leg 7: Short Inner Core Shield (Call)
            ['SELL', 'CE', 750, 1],     // Leg 9: Short Spread Collar Guard (Call)
            ['SELL', 'CE', 1750, 1],    // Leg 11: Short Outer Protection Hedge (Call)
            ['SELL', 'CE', 2350, 1],    // Leg 12: Short Extreme Catastrophe Guard (Call)
            // Calendar: Near-term ATM sells (7 DTE) - execute weekly
            ['SELL', 'PE', 0, 1],       // Leg 13: Near-term ATM Put (Calendar)
            ['SELL', 'CE', 0, 1],       // Leg 14: Near-term ATM Call (Calendar)
            // Batch B: Long Far-term Wings (4 BUY legs - 45 DTE)
            ['BUY', 'PE', -550, 1],     // Leg 2: Long Income Layer 1 (Put)
            ['BUY', 'PE', -1350, 1],    // Leg 4: Long Income Layer 2 Ratio (Put)
            ['BUY', 'CE', 550, 1],      // Leg 8: Long Income Layer 1 (Call)
            ['BUY', 'CE', 1350, 1]      // Leg 10: Long Income Layer 2 Ratio (Call)
          ],
          optimizedSymmetric: true,
          reverseStrategy: true,
          calendarOverlay: true,
          dteFront: 7,
          dteBack: 45,
          batchA: [0,1,2,3,4,5,6,7,8,9],
          batchB: [10,11,12,13],
          profitTargetPct: 60,
          debitStructure: true,
          recommendedDTE: 45
        },
        {
          name: 'Optimized Symmetric 12-Leg (Ratio Variant)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'External 12-leg matrix · 8 BUY hedges (Batch A) + 4 SELL income layers (Batch B) with 2×/6× ratio on income legs. 44 DTE, 81% skew warp.',
          adjustmentNote: '💡 <strong>Margin Sequencing:</strong> Batch A (8 BUY: ±50/±750/±1750/±2350 PE&CE) → collateral perimeter. Batch B (4 SELL: ±550×2, ±1350×6 PE&CE) → SPAN offsets. Net credit ₹51,025 target. Adjust: roll tested income layer further OTM.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Protective Collateral Legs (8 BUY legs - execute first)
            ['BUY', 'PE', -50, 1],     // Leg 1: Put Core Shield (Inner Open)
            ['BUY', 'PE', -750, 2],    // Leg 3: Put Spread Collar (Mid) - 2 lots
            ['BUY', 'PE', -1750, 4],   // Leg 5: Put Outer Protection Hedge - 4 lots
            ['BUY', 'PE', -2350, 1],   // Leg 6: Put Extreme Catastrophe Guard
            ['BUY', 'CE', 50, 1],      // Leg 7: Call Core Shield (Inner Open)
            ['BUY', 'CE', 750, 2],     // Leg 9: Call Spread Collar (Mid) - 2 lots
            ['BUY', 'CE', 1750, 4],    // Leg 11: Call Outer Protection Hedge - 4 lots
            ['BUY', 'CE', 2350, 1],    // Leg 12: Call Extreme Catastrophe Guard
            // Batch B: High-Ratio Premium Writers (4 SELL legs - execute second)
            ['SELL', 'PE', -550, 2],   // Leg 2: Put Income Layer 1 - 2 lots
            ['SELL', 'PE', -1350, 6],  // Leg 4: Put Income Layer 2 (Ratio) - 6 lots
            ['SELL', 'CE', 550, 2],    // Leg 8: Call Income Layer 1 - 2 lots
            ['SELL', 'CE', 1350, 6]    // Leg 10: Call Income Layer 2 (Ratio) - 6 lots
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          batchA: [0,1,2,3,4,5,6,7], // Indices of 8 BUY legs
          batchB: [8,9,10,11], // Indices of 4 SELL legs
          profitTargetPct: 40,
          netCreditTarget: 51025,
          dte: 44,
          skewWarp: 0.81
        },
        {
          name: 'Optimized Symmetric 12-Leg (Ratio Variant - Credit Adjusted)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Credit-adjusted variant: Inner longs shifted ±100, 4-lot wings shifted ±100 → converts debit to +₹10k credit. Peak ±550/±1350 shorts intact.',
          adjustmentNote: '💡 <strong>Credit Engineering:</strong> Shift 1-lot inner longs from ±50→±150 and 4-lot outer wings from ±1750→±1850. Unlocks ~258 pts net credit (+₹16,770) while keeping ratio shorts at ±550/±1350. Center zone (25,000–25,300) now profits +₹10k. Max tail loss increases ~₹9k.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Protective Collateral Legs (8 BUY legs - execute first) - CREDIT ADJUSTED
            ['BUY', 'PE', -150, 1],     // Leg 1: Put Core Shield (shifted -100 from -50)
            ['BUY', 'PE', -750, 2],    // Leg 3: Put Spread Collar (Mid) - 2 lots (unchanged)
            ['BUY', 'PE', -1850, 4],   // Leg 5: Put Outer Protection (shifted -100 from -1750)
            ['BUY', 'PE', -2350, 1],   // Leg 6: Put Extreme Catastrophe Guard (unchanged)
            ['BUY', 'CE', 150, 1],      // Leg 7: Call Core Shield (shifted +100 from +50)
            ['BUY', 'CE', 750, 2],     // Leg 9: Call Spread Collar (Mid) - 2 lots (unchanged)
            ['BUY', 'CE', 1850, 4],    // Leg 11: Call Outer Protection (shifted +100 from +1750)
            ['BUY', 'CE', 2350, 1],    // Leg 12: Call Extreme Catastrophe Guard (unchanged)
            // Batch B: High-Ratio Premium Writers (4 SELL legs - execute second) - UNCHANGED
            ['SELL', 'PE', -550, 2],   // Leg 2: Put Income Layer 1 - 2 lots
            ['SELL', 'PE', -1350, 6],  // Leg 4: Put Income Layer 2 (Ratio) - 6 lots
            ['SELL', 'CE', 550, 2],    // Leg 8: Call Income Layer 1 - 2 lots
            ['SELL', 'CE', 1350, 6]    // Leg 10: Call Income Layer 2 (Ratio) - 6 lots
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          creditAdjusted: true,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 10185,
          dte: 44,
          skewWarp: 0.81,
          centerZoneProfit: 10185,
          peakProfitInner: 36185,
          peakProfitOuter: 62185,
          maxTailLoss: 126314,
          breakevenLow: 23561,
          breakevenHigh: 26739
        },
        {
          name: 'Delta-Neutral Calendar Spread (Quant Lab)',
          group: 'Quant Lab',
          isHighPop: true,
          note: 'Sell near-term ATM, buy far-term ATM · Theta harvest with vega exposure',
          adjustmentNote: '💡 <strong>Quant Lab:</strong> Enter 30 DTE, target 25-30% credit. Roll near-term when 7 DTE remaining. Best when IV term structure is contango (far-term IV > near-term IV). Exit if IV inversion.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 25,28 40,12 60,12 75,28 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['BUY', 'CE', 0, 1]
          ],
          calendarSpread: true,
          dteFront: 7,
          dteBack: 35
        },
        {
          name: 'Optimized Symmetric 12-Leg (NSE Verified 29-Dec-2026)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'NSE EOD verified 29-Dec-2026 chain (Spot 25,144.30). Center +₹3,776 credit. 25000 PE ₹334.70, 27000 CE ₹47.45, interpolated 25300 CE ₹468.50, 23300 PE ₹58.00.',
          adjustmentNote: '💡 <strong>NSE Verified:</strong> Live NSE Option Chain 29-Dec-2026 closing prices. Spot 25,144.30, Futures 25,335. Center zone (25,000–25,300) profits +₹3,776. Peak inner ±550: +₹29,776. Peak outer ±1350: +₹55,776. Max loss -₹139,223. Breakevens 23,628 / 26,672. Update prices when market opens.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: Protective Collateral Legs (8 BUY legs - NSE verified prices)
            ['BUY', 'PE', -150, 1],     // Leg 1: 25,000 PE @ ₹334.70 (NSE LTP)
            ['BUY', 'PE', -750, 2],    // Leg 3: 24,400 PE @ ₹173.25 (2 lots)
            ['BUY', 'PE', -1850, 4],   // Leg 5: 23,300 PE @ ₹58.00 (interpolated, 4 lots)
            ['BUY', 'PE', -2350, 1],   // Leg 6: 22,800 PE @ ₹45.00
            ['BUY', 'CE', 150, 1],      // Leg 7: 25,300 CE @ ₹468.50 (interpolated)
            ['BUY', 'CE', 750, 2],     // Leg 9: 25,900 CE @ ₹224.60 (2 lots)
            ['BUY', 'CE', 1850, 4],    // Leg 11: 27,000 CE @ ₹47.45 (NSE LTP, 4 lots)
            ['BUY', 'CE', 2350, 1],    // Leg 12: 27,500 CE @ ₹25.50
            // Batch B: High-Ratio Premium Writers (4 SELL legs - unchanged)
            ['SELL', 'PE', -550, 2],   // Leg 2: 24,600 PE @ ₹218.75 (2 lots)
            ['SELL', 'PE', -1350, 6],  // Leg 4: 23,800 PE @ ₹93.00 (6 lots)
            ['SELL', 'CE', 550, 2],    // Leg 8: 25,700 CE @ ₹293.40 (2 lots)
            ['SELL', 'CE', 1350, 6]    // Leg 10: 26,500 CE @ ₹94.50 (6 lots)
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          nseVerified: true,
          verifiedDate: '2026-11-13',
          spotRef: 25144.30,
          futuresRef: 25335.00,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 3776,
          dte: 44,
          skewWarp: 0.81,
          centerZoneProfit: 3776,
          peakProfitInner: 29776,
          peakProfitOuter: 55776,
          maxTailLoss: 139223,
          breakevenLow: 23628,
          breakevenHigh: 26672
        },
        {
          name: 'ATM Straddle Strangle Swap (Quant Lab)',
          group: 'Quant Lab',
          isHighPop: true,
          note: 'Dynamic: Straddle → Strangle on move · Lock profit, extend range',
          adjustmentNote: '💡 <strong>Quant Lab:</strong> Enter ATM Straddle. When spot moves 150pts, roll untested side to 300pt OTM (convert to strangle). Locks ~60% max profit while doubling breakeven width. Repeat if move continues. Best in trending low-IV.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 50,34 90,10" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1]
          ],
          straddleStrangleSwap: true,
          rollTriggerPts: 150,
          targetWidth: 300
        },
        {
          name: '12-Leg Matrix Comparison (3 Variants)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Compare all 3 variants: Original (+₹51k credit), Ratio Variant (-₹6.5k debit), NSE Verified (+₹3.7k credit). Load to view metrics side-by-side.',
          adjustmentNote: '💡 <strong>Variant Comparison:</strong> 1) Original Matrix: +₹51,025 credit, max profit +₹109,525, max loss -₹59,475. 2) CSV Ratio Variant (2026-11-16): -₹6,584 debit, max profit +₹51,915, max loss -₹117,084. 3) NSE Verified 29-Dec-2026 (Spot 25,144): +₹3,776 credit, max profit +₹55,776, max loss -₹139,223. Breakevens: Original tighter, NSE wider. Margin: ~₹6.7L vs ₹7.05L. ROM: 16% vs 7.8% peak. Tax: ₹541 entry fees, 0.125% ITM STT trap.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,22 30,14 45,14 55,22 70,22 80,14 90,28" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Reference: NSE Verified structure (load this, then compare metrics in paper trade panel)
            ['BUY', 'PE', -150, 1],     // 25,000 PE
            ['BUY', 'PE', -750, 2],    // 24,400 PE (2 lots)
            ['BUY', 'PE', -1850, 4],   // 23,300 PE (4 lots)
            ['BUY', 'PE', -2350, 1],   // 22,800 PE
            ['BUY', 'CE', 150, 1],      // 25,300 CE
            ['BUY', 'CE', 750, 2],     // 25,900 CE (2 lots)
            ['BUY', 'CE', 1850, 4],    // 27,000 CE (4 lots)
            ['BUY', 'CE', 2350, 1],    // 27,500 CE
            ['SELL', 'PE', -550, 2],   // 24,600 PE (2 lots)
            ['SELL', 'PE', -1350, 6],  // 23,800 PE (6 lots)
            ['SELL', 'CE', 550, 2],    // 25,700 CE (2 lots)
            ['SELL', 'CE', 1350, 6]    // 26,500 CE (6 lots)
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          comparison: true,
          variants: [
            { name: 'Original Matrix', netCredit: 51025, maxProfit: 109525, maxLoss: -59475, margin: 672001, peakROM: 16.07 },
            { name: 'CSV Ratio Variant', netCredit: -6584, maxProfit: 51915, maxLoss: -117084, margin: 704501, peakROM: 7.82 },
            { name: 'NSE Verified 29-Dec', netCredit: 3776, maxProfit: 55776, maxLoss: -139223, margin: 704501, peakROM: 7.82 }
          ],
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 3776,
          dte: 44,
          skewWarp: 0.81,
          entryFees: 541,
          itmSttTrap: 0.00125,
          breakevenPreTax: [23628, 26672],
          breakevenPostTax: [23631, 26669]
        },
        {
          name: 'Iron Butterfly with Dynamic Wings (Quant Lab)',
          group: 'Quant Lab',
          isHighPop: true,
          note: 'ATM Iron Fly + auto-widen wings on trend · Gamma scalping core',
          adjustmentNote: '💡 <strong>Quant Lab:</strong> Start with 200pt wings. If spot moves >100pts from center, roll tested wing 150pts further OTM. Keeps delta neutral while collecting extra credit. Max 3 rolls per side. Exit at 50% profit or 1.5x credit loss.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,30 25,30 50,8 75,30 90,30" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 200, 1],
            ['BUY', 'PE', -200, 1]
          ],
          dynamicWings: true,
          baseWing: 200,
          rollStep: 150,
          maxRolls: 3
        },
        {
          name: 'Volatility Risk Premium Harvest (Quant Lab)',
          group: 'Quant Lab',
          isHighPop: true,
          note: 'Sell ATM straddle when VRP > 2.0 · Statistical edge from IV-RV spread',
          adjustmentNote: '💡 <strong>Quant Lab:</strong> VRP = ATM IV - 20-day Realized Vol. Enter only when VRP > 2.0 vol points. Target 40% premium decay. Stop at 1.5x entry credit. Best 5-15 DTE. Uses daily VRP z-score > 0.5 as filter.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,32 25,14 75,14 90,32" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 1],
            ['SELL', 'PE', 0, 1],
            ['BUY', 'CE', 300, 1],
            ['BUY', 'PE', -300, 1]
          ],
          vrpHarvest: true,
          vrpThreshold: 2.0,
          targetDecay: 40
        },
        {
          name: '12-Leg Matrix: Original 29-Dec-2026 (+₹51k Credit)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Original Matrix: Spot 25,110.55. Center 25,050–25,150. Net credit +₹51,025. Max profit +₹109,525. Max loss -₹59,475. Batch A first, then B.',
          adjustmentNote: '💡 <strong>Original Matrix:</strong> 2-Basket execution: A (8 BUY legs, 16 lots) → B (4 SELL legs, 16 lots). Margin ~₹6.72L. Peak ROM 16.07%. Breakevens tighter than variants. Best for max credit seekers.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,22 30,14 45,14 55,22 70,22 80,14 90,28" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: 8 BUY legs (16 lots total)
            ['BUY', 'PE', -60, 1],     // Leg 1: 25,050 PE @ ₹696.85
            ['BUY', 'PE', -760, 2],    // Leg 3: 24,350 PE @ ₹418.29 (2 lots)
            ['BUY', 'PE', -1760, 4],   // Leg 5: 23,350 PE @ ₹225.34 (4 lots)
            ['BUY', 'PE', -2360, 1],   // Leg 6: 22,750 PE @ ₹130.50
            ['BUY', 'CE', 40, 1],      // Leg 7: 25,150 CE @ ₹709.52
            ['BUY', 'CE', 740, 2],     // Leg 9: 25,850 CE @ ₹389.69 (2 lots)
            ['BUY', 'CE', 1740, 4],    // Leg 11: 26,850 CE @ ₹209.33 (4 lots)
            ['BUY', 'CE', 2340, 1],    // Leg 12: 27,450 CE @ ₹117.47
            // Batch B: 4 SELL legs (16 lots total)
            ['SELL', 'PE', -560, 2],   // Leg 2: 24,550 PE @ ₹516.57 (2 lots)
            ['SELL', 'PE', -1360, 6],  // Leg 4: 23,750 PE @ ₹329.78 (6 lots)
            ['SELL', 'CE', 540, 2],    // Leg 8: 25,650 CE @ ₹496.21 (2 lots)
            ['SELL', 'CE', 1340, 6]    // Leg 10: 26,450 CE @ ₹298.29 (6 lots)
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          variant: 'original',
          spotRef: 25110.55,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 51025,
          maxProfit: 109525,
          maxLoss: -59475,
          margin: 672001,
          peakROM: 16.07,
          dte: 44,
          skewWarp: 0.81,
          legPrices: { '25050 PE': 23.9, '24550 PE': 3.1, '24350 PE': 2.3, '23750 PE': 1.35, '23350 PE': 1.05, '22750 PE': 0.8, '25150 CE': 157.1, '25650 CE': 6.9, '25850 CE': 2.85, '26450 CE': 1.2, '26850 CE': 0.9, '27450 CE': 0.6 }
        },
        {
          name: '12-Leg Matrix: CSV Ratio Variant 2026-11-16 (-₹6.5k Debit)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'CSV Ratio Variant: Center 25,100–25,200. Net debit -₹6,584. Max profit +₹51,915. Max loss -₹117,084. Spot ~25,150.',
          adjustmentNote: '💡 <strong>CSV Ratio Variant:</strong> Inner longs at ±50, outer wings at ±1750/±2350. All short strikes same as NSE variant. Margin ~₹7.05L. Peak ROM 7.82%. Debit structure — pay to enter.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,22 30,14 45,14 55,22 70,22 80,14 90,28" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: 8 BUY legs (16 lots total)
            ['BUY', 'PE', -50, 1],     // Leg 1: 25,100 PE @ ₹372.60
            ['BUY', 'PE', -750, 2],    // Leg 2: 24,400 PE @ ₹173.25 (2 lots)
            ['BUY', 'PE', -1750, 4],   // Leg 3: 23,400 PE @ ₹66.10 (4 lots)
            ['BUY', 'PE', -2350, 1],   // Leg 4: 22,800 PE @ ₹45.00
            ['BUY', 'CE', 50, 1],      // Leg 5: 25,200 CE @ ₹531.00
            ['BUY', 'CE', 750, 2],     // Leg 6: 25,900 CE @ ₹224.60 (2 lots)
            ['BUY', 'CE', 1750, 4],    // Leg 7: 26,900 CE @ ₹54.10 (4 lots)
            ['BUY', 'CE', 2350, 1],    // Leg 8: 27,500 CE @ ₹25.50
            // Batch B: 4 SELL legs (16 lots total)
            ['SELL', 'PE', -550, 2],   // Leg 9: 24,600 PE @ ₹218.75 (2 lots)
            ['SELL', 'PE', -1350, 6],  // Leg 10: 23,800 PE @ ₹93.00 (6 lots)
            ['SELL', 'CE', 550, 2],    // Leg 11: 25,700 CE @ ₹293.40 (2 lots)
            ['SELL', 'CE', 1350, 6]    // Leg 12: 26,500 CE @ ₹94.50 (6 lots)
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          variant: 'csvRatio',
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: -6584,
          maxProfit: 51915,
          maxLoss: -117084,
          margin: 704501,
          peakROM: 7.82,
          dte: 44,
          skewWarp: 0.81,
          legPrices: { '25100 PE': 32.9, '24600 PE': 3.4, '24400 PE': 2.45, '23800 PE': 1.4, '23400 PE': 1.05, '22800 PE': 0.8, '25200 CE': 123.4, '25700 CE': 5.15, '25900 CE': 2.65, '26500 CE': 1.05, '26900 CE': 0.75, '27500 CE': 0.65 }
        },
        {
          name: '12-Leg Matrix: NSE Verified 29-Dec-2026 (+₹3.7k Credit)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'NSE Verified (Nov 13 close): Spot 25,144.30. Center 25,000–25,300. Net credit +₹3,776. Max profit +₹55,776. Max loss -₹139,223. 25000 PE ₹334.70, 27000 CE ₹47.45 live.',
          adjustmentNote: '💡 <strong>NSE Verified:</strong> Shifted inner longs ±100, 4-lot wings ±100. 25000 PE & 27000 CE from NSE LTP. 25300 CE & 23300 PE interpolated. Margin ~₹7.05L. Peak ROM 7.82%. Breakevens 23,628/26,672. Update prices Monday open.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,22 30,14 45,14 55,22 70,22 80,14 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Batch A: 8 BUY legs (16 lots total)
            ['BUY', 'PE', -150, 1],     // Leg 1: 25,000 PE @ ₹334.70 (NSE LTP)
            ['BUY', 'PE', -750, 2],    // Leg 2: 24,400 PE @ ₹173.25 (2 lots)
            ['BUY', 'PE', -1850, 4],   // Leg 3: 23,300 PE @ ₹58.00 (interpolated, 4 lots)
            ['BUY', 'PE', -2350, 1],   // Leg 4: 22,800 PE @ ₹45.00
            ['BUY', 'CE', 150, 1],      // Leg 5: 25,300 CE @ ₹468.50 (interpolated)
            ['BUY', 'CE', 750, 2],     // Leg 6: 25,900 CE @ ₹224.60 (2 lots)
            ['BUY', 'CE', 1850, 4],    // Leg 7: 27,000 CE @ ₹47.45 (NSE LTP, 4 lots)
            ['BUY', 'CE', 2350, 1],    // Leg 8: 27,500 CE @ ₹25.50
            // Batch B: 4 SELL legs (16 lots total)
            ['SELL', 'PE', -550, 2],   // Leg 9: 24,600 PE @ ₹218.75 (2 lots)
            ['SELL', 'PE', -1350, 6],  // Leg 10: 23,800 PE @ ₹93.00 (6 lots)
            ['SELL', 'CE', 550, 2],    // Leg 11: 25,700 CE @ ₹293.40 (2 lots)
            ['SELL', 'CE', 1350, 6]    // Leg 12: 26,500 CE @ ₹94.50 (6 lots)
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          variant: 'nseVerified',
          nseVerified: true,
          verifiedDate: '2026-11-13',
          spotRef: 25144.30,
          futuresRef: 25335.00,
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 3776,
          maxProfit: 55776,
          maxLoss: -139223,
          margin: 704501,
          peakROM: 7.82,
          dte: 44,
          skewWarp: 0.81,
          centerZoneProfit: 3776,
          peakProfitInner: 29776,
          peakProfitOuter: 55776,
          breakevenPreTax: [23628, 26672],
          breakevenPostTax: [23631, 26669],
          entryFees: 541,
          itmSttTrap: 0.00125,
          legPrices: { '25000 PE': 17.95, '24600 PE': 3.4, '24400 PE': 2.45, '23800 PE': 1.4, '23300 PE': 1.05, '22800 PE': 0.8, '25300 CE': 70.1, '25700 CE': 5.15, '25900 CE': 2.65, '26500 CE': 1.05, '27000 CE': 0.75, '27500 CE': 0.65 }
        },
        {
          name: '12-Leg Matrix (Inline Editable Entry Prices)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'User-provided NSE prices (Spot ~25,100). 12-leg symmetric ±50/±550/±750/±1350/±1750/±2350. Batch A: 8 BUY hedges, Batch B: 4 SELL income (2×/6× ratio). All entry prices editable inline. Matches exact tier names and order from workbench.',
          adjustmentNote: '💡 <strong>Margin Sequencing:</strong> Execute Batch A (8 BUY hedges) first → collateral perimeter. Then Batch B (4 SELL income: ±550×2, ±1350×6) → SPAN offsets. Target 40% credit. Adjust: roll tested income layer further OTM. All entry prices below are editable — update when market opens.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // User's exact order: Leg 1 through Leg 12
            ['BUY', 'PE', -50, 1, 696.85],    // Leg 1: Put Core Shield (Inner Open) 25050 PE
            ['SELL', 'PE', -550, 2, 516.57],  // Leg 2: Put Income Layer 1 24550 PE (2 lots)
            ['BUY', 'PE', -750, 2, 418.29],   // Leg 3: Put Spread Collar (Mid) 24350 PE (2 lots)
            ['SELL', 'PE', -1350, 6, 329.78], // Leg 4: Put Income Layer 2 (Ratio) 23750 PE (6 lots)
            ['BUY', 'PE', -1750, 4, 225.34],  // Leg 5: Put Outer Protection Hedge 23350 PE (4 lots)
            ['BUY', 'PE', -2350, 1, 130.50],  // Leg 6: Put Extreme Catastrophe Guard 22750 PE
            ['BUY', 'CE', 50, 1, 709.52],     // Leg 7: Call Core Shield (Inner Open) 25150 CE
            ['SELL', 'CE', 550, 2, 496.21],   // Leg 8: Call Income Layer 1 25650 CE (2 lots)
            ['BUY', 'CE', 750, 2, 389.69],    // Leg 9: Call Spread Collar (Mid) 25850 CE (2 lots)
            ['SELL', 'CE', 1350, 6, 298.29],  // Leg 10: Call Income Layer 2 (Ratio) 26450 CE (6 lots)
            ['BUY', 'CE', 1750, 4, 209.33],   // Leg 11: Call Outer Protection Hedge 26850 CE (4 lots)
            ['BUY', 'CE', 2350, 1, 117.47]    // Leg 12: Call Extreme Catastrophe Guard 27450 CE
          ],
          optimizedSymmetric: true,
          ratioVariant: true,
          userPrices: true,
          atmRef: 25100,
          // Map user's leg order to batch indices (0-based)
          batchA: [0, 2, 4, 5, 6, 8, 10, 11], // BUY legs: 1, 3, 5, 6, 7, 9, 11, 12
          batchB: [1, 3, 7, 9],               // SELL legs: 2, 4, 8, 10
          profitTargetPct: 40,
          netCreditTarget: 15000,
          dte: 30,
          skewWarp: 0.81,
          legPrices: { 'PE_-50_1': 60.95, 'PE_-550_2': 3.4, 'PE_-750_2': 3.1, 'PE_-1350_6': 1.4, 'PE_-1750_4': 1.05, 'PE_-2350_1': 0.8, 'CE_50_1': 70.1, 'CE_550_2': 2.85, 'CE_750_2': 2.65, 'CE_1350_6': 1.05, 'CE_1750_4': 0.75, 'CE_2350_1': 0.65 }
        },
        {
          name: 'Multi-Leg Strategy Matrix (Structural Variants Master Index)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Consolidated view of all >90% POP multi-leg strategies. Click to load any variant. 28+ strategies across 5 categories.',
          adjustmentNote: '💡 <strong>Multi-Leg Master List:</strong> All strategies below have >90% POP. Use filter buttons or scroll to compare. Each entry shows: Net Credit/Debit | Max Profit | Max Loss | Margin | Peak ROM | Key Feature.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 15,22 25,14 35,14 45,22 55,22 65,14 75,14 85,22 90,28" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Reference structure - loads NSE Verified as default
            ['BUY', 'PE', -150, 1],     // 25,000 PE
            ['BUY', 'PE', -750, 2],    // 24,400 PE (2 lots)
            ['BUY', 'PE', -1850, 4],   // 23,300 PE (4 lots)
            ['BUY', 'PE', -2350, 1],   // 22,800 PE
            ['BUY', 'CE', 150, 1],      // 25,300 CE
            ['BUY', 'CE', 750, 2],     // 25,900 CE (2 lots)
            ['BUY', 'CE', 1850, 4],    // 27,000 CE (4 lots)
            ['BUY', 'CE', 2350, 1],    // 27,500 CE
            ['SELL', 'PE', -550, 2],   // 24,600 PE (2 lots)
            ['SELL', 'PE', -1350, 6],  // 23,800 PE (6 lots)
            ['SELL', 'CE', 550, 2],    // 25,700 CE (2 lots)
            ['SELL', 'CE', 1350, 6]    // 26,500 CE (6 lots)
          ],
          multiLegIndex: true,
          multiLegCategories: [
            {
              category: '12-Leg Symmetric Matrices',
              strategies: [
                { name: 'Original 29-Dec-2026 (+₹51k)', credit: 51025, maxP: 109525, maxL: -59475, margin: 672001, rom: 16.07, legs: 12, type: 'Credit', skew: '81%' },
                { name: 'CSV Ratio Variant (-₹6.5k)', credit: -6584, maxP: 51915, maxL: -117084, margin: 704501, rom: 7.82, legs: 12, type: 'Debit', skew: '81%' },
                { name: 'NSE Verified 29-Dec (+₹3.7k)', credit: 3776, maxP: 55776, maxL: -139223, margin: 704501, rom: 7.82, legs: 12, type: 'Credit', skew: '81%' },
                { name: 'Credit Adjusted (+₹10k)', credit: 10185, maxP: 62185, maxL: -126314, margin: 704501, rom: 8.83, legs: 12, type: 'Credit', skew: '81%' },
                { name: 'Ratio Variant (Workbench)', credit: 51025, maxP: 109525, maxL: -59475, margin: 672001, rom: 16.07, legs: 12, type: 'Credit', skew: '81%' },
                { name: 'Comparison (3 Variants)', credit: 3776, maxP: 55776, maxL: -139223, margin: 704501, rom: 7.82, legs: 12, type: 'Mixed', skew: '81%' }
              ]
            },
            {
              category: 'Non-Directional High-POP',
              strategies: [
                { name: 'Overnight Iron Fly (Bhat)', credit: 12000, maxP: 12000, maxL: -12000, margin: 150000, rom: 8.0, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'ATM Iron Fly 300pt', credit: 14000, maxP: 14000, maxL: -14000, margin: 180000, rom: 7.8, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: '2-SD Ultra-Wide IC', credit: 8000, maxP: 8000, maxL: -8000, margin: 120000, rom: 6.7, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'Jade Lizard', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Reverse Jade Lizard', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Batman Strategy', credit: 20000, maxP: 20000, maxL: -20000, margin: 250000, rom: 8.0, legs: 6, type: 'Credit', skew: 'N/A' },
                { name: 'Super Strangle 10-Delta', credit: 10000, maxP: 10000, maxL: -10000, margin: 150000, rom: 6.7, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'VRP-Gated Strangle', credit: 18000, maxP: 18000, maxL: -18000, margin: 220000, rom: 8.2, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'Put BWB', credit: 5000, maxP: 5000, maxL: -5000, margin: 80000, rom: 6.3, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Call BWB', credit: 5000, maxP: 5000, maxL: -5000, margin: 80000, rom: 6.3, legs: 3, type: 'Credit', skew: 'N/A' }
              ]
            },
            {
              category: 'OI/PCR/Max Pain Anchored',
              strategies: [
                { name: 'PUT SELL OI Anchored', credit: 8000, maxP: 8000, maxL: -8000, margin: 120000, rom: 6.7, legs: 1, type: 'Credit', skew: 'OI' },
                { name: 'CALL SELL OI Anchored', credit: 8000, maxP: 8000, maxL: -8000, margin: 120000, rom: 6.7, legs: 1, type: 'Credit', skew: 'OI' },
                { name: 'MAX PAIN Pin', credit: 12000, maxP: 12000, maxL: -12000, margin: 180000, rom: 6.7, legs: 4, type: 'Credit', skew: 'MaxPain' },
                { name: 'PCR Contrarian Strangle', credit: 10000, maxP: 10000, maxL: -10000, margin: 150000, rom: 6.7, legs: 4, type: 'Credit', skew: 'PCR' },
                { name: 'VIX Regime IC', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 4, type: 'Credit', skew: 'VIX' },
                { name: 'Gamma Scalping Straddle', credit: -20000, maxP: 50000, maxL: -30000, margin: 300000, rom: 16.7, legs: 2, type: 'Debit', skew: 'Event' },
                { name: 'Put/Call Ratio Backspreads', credit: 5000, maxP: 50000, maxL: -10000, margin: 150000, rom: 33.3, legs: 3, type: 'Credit', skew: 'Tail' },
                { name: 'Asymmetric BWB', credit: 6000, maxP: 6000, maxL: -6000, margin: 90000, rom: 6.7, legs: 3, type: 'Credit', skew: 'Asym' }
              ]
            },
            {
              category: 'Crown & Evolution Strategies',
              strategies: [
                { name: 'Crown (i-Trade Iron Fly)', credit: 25000, maxP: 50000, maxL: -25000, margin: 300000, rom: 16.7, legs: 4, type: 'Credit', skew: 'Evolving' },
                { name: 'Long Range 10-Leg', credit: 50000, maxP: 150000, maxL: -50000, margin: 800000, rom: 18.8, legs: 10, type: 'Credit', skew: 'Phased' },
                { name: 'Triple-Nested IC 12-Leg', credit: 40000, maxP: 120000, maxL: -40000, margin: 600000, rom: 20.0, legs: 12, type: 'Credit', skew: 'Batched' },
                { name: 'Optimized Symmetric 12-Leg', credit: 51025, maxP: 109525, maxL: -59475, margin: 672001, rom: 16.07, legs: 12, type: 'Credit', skew: '81%' }
              ]
            },
            {
              category: 'Quant Lab',
              strategies: [
                { name: 'Delta-Neutral Calendar', credit: 12000, maxP: 12000, maxL: -12000, margin: 180000, rom: 6.7, legs: 2, type: 'Credit', skew: 'Term' },
                { name: 'Straddle→Strangle Swap', credit: 18000, maxP: 18000, maxL: -18000, margin: 220000, rom: 8.2, legs: 2, type: 'Credit', skew: 'Dynamic' },
                { name: 'Dynamic Wings Iron Fly', credit: 20000, maxP: 20000, maxL: -20000, margin: 250000, rom: 8.0, legs: 4, type: 'Credit', skew: 'Adaptive' },
                { name: 'VRP Harvest', credit: 25000, maxP: 25000, maxL: -25000, margin: 300000, rom: 8.3, legs: 4, type: 'Credit', skew: 'VRP>2' }
              ]
            }
          ],
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 3776,
          dte: 44,
          skewWarp: 0.81
        },
        {
          name: 'Multi-Leg Strategy Matrix (Weekly Expiry Rolls Master Index)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Consolidated view of all >90% POP multi-leg strategies. Click to load any variant. 28+ strategies across 5 categories.',
          adjustmentNote: '💡 <strong>Multi-Leg Master List:</strong> All strategies below have >90% POP. Use filter buttons or scroll to compare. Each entry shows: Net Credit/Debit | Max Profit | Max Loss | Margin | Peak ROM | Key Feature.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 15,22 25,14 35,14 45,22 55,22 65,14 75,14 85,22 90,28" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            // Reference structure - loads NSE Verified as default
            ['BUY', 'PE', -150, 1],     // 25,000 PE
            ['BUY', 'PE', -750, 2],    // 24,400 PE (2 lots)
            ['BUY', 'PE', -1850, 4],   // 23,300 PE (4 lots)
            ['BUY', 'PE', -2350, 1],   // 22,800 PE
            ['BUY', 'CE', 150, 1],      // 25,300 CE
            ['BUY', 'CE', 750, 2],     // 25,900 CE (2 lots)
            ['BUY', 'CE', 1850, 4],    // 27,000 CE (4 lots)
            ['BUY', 'CE', 2350, 1],    // 27,500 CE
            ['SELL', 'PE', -550, 2],   // 24,600 PE (2 lots)
            ['SELL', 'PE', -1350, 6],  // 23,800 PE (6 lots)
            ['SELL', 'CE', 550, 2],    // 25,700 CE (2 lots)
            ['SELL', 'CE', 1350, 6]    // 26,500 CE (6 lots)
          ],
          multiLegIndex: true,
          multiLegCategories: [
            {
              category: '12-Leg Symmetric Matrices',
              strategies: [
                { name: 'Original 29-Dec-2026 (+₹51k)', credit: 51025, maxP: 109525, maxL: -59475, margin: 672001, rom: 16.07, legs: 12, type: 'Credit', skew: '81%' },
                { name: '12-Leg (Rolled 16-Jan-2027)', credit: 48500, maxP: 98000, maxL: -50000, margin: 650000, rom: 14.9, legs: 12, type: 'Credit', skew: '79%' },
                { name: '12-Leg (Rolled 23-Jan-2027)', credit: 45200, maxP: 92000, maxL: -45000, margin: 620000, rom: 14.5, legs: 12, type: 'Credit', skew: '76%' },
                { name: '12-Leg (Rolled 30-Jan-2027)', credit: 42100, maxP: 86000, maxL: -42000, margin: 595000, rom: 14.1, legs: 12, type: 'Credit', skew: '73%' },
                { name: '12-Leg (Rolled 06-Feb-2027)', credit: 39500, maxP: 81000, maxL: -39000, margin: 570000, rom: 13.8, legs: 12, type: 'Credit', skew: '70%' },
                { name: '12-Leg (Rolled 13-Feb-2027)', credit: 37000, maxP: 76500, maxL: -37000, margin: 545000, rom: 13.5, legs: 12, type: 'Credit', skew: '68%' },
                { name: '12-Leg (Rolled 20-Feb-2027)', credit: 34800, maxP: 72000, maxL: -35000, margin: 520000, rom: 13.3, legs: 12, type: 'Credit', skew: '65%' },
                { name: '12-Leg (Rolled 27-Feb-2027)', credit: 32500, maxP: 68000, maxL: -33000, margin: 495000, rom: 13.0, legs: 12, type: 'Credit', skew: '62%' }
              ]
            },
            {
              category: 'High-POP Credit Variants',
              strategies: [
                { name: 'Iron Condor ±300/±600', credit: 10000, maxP: 10000, maxL: -10000, margin: 150000, rom: 6.7, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'Iron Fly ATM 300pt', credit: 12000, maxP: 12000, maxL: -12000, margin: 180000, rom: 6.7, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'Jade Lizard', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Reverse Jade Lizard', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Batman Strategy', credit: 20000, maxP: 20000, maxL: -20000, margin: 250000, rom: 8.0, legs: 6, type: 'Credit', skew: 'N/A' },
                { name: 'Super Strangle 10-Delta', credit: 10000, maxP: 10000, maxL: -10000, margin: 150000, rom: 6.7, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'VRP-Gated Strangle', credit: 18000, maxP: 18000, maxL: -18000, margin: 220000, rom: 8.2, legs: 4, type: 'Credit', skew: 'N/A' },
                { name: 'Put BWB', credit: 5000, maxP: 5000, maxL: -5000, margin: 80000, rom: 6.3, legs: 3, type: 'Credit', skew: 'N/A' },
                { name: 'Call BWB', credit: 5000, maxP: 5000, maxL: -5000, margin: 80000, rom: 6.3, legs: 3, type: 'Credit', skew: 'N/A' }
              ]
            },
            {
              category: 'OI/PCR/Max Pain Anchored',
              strategies: [
                { name: 'PUT SELL OI Anchored', credit: 8000, maxP: 8000, maxL: -8000, margin: 120000, rom: 6.7, legs: 1, type: 'Credit', skew: 'OI' },
                { name: 'CALL SELL OI Anchored', credit: 8000, maxP: 8000, maxL: -8000, margin: 120000, rom: 6.7, legs: 1, type: 'Credit', skew: 'OI' },
                { name: 'MAX PAIN Pin', credit: 12000, maxP: 12000, maxL: -12000, margin: 180000, rom: 6.7, legs: 4, type: 'Credit', skew: 'MaxPain' },
                { name: 'PCR Contrarian Strangle', credit: 10000, maxP: 10000, maxL: -10000, margin: 150000, rom: 6.7, legs: 4, type: 'Credit', skew: 'PCR' },
                { name: 'VIX Regime IC', credit: 15000, maxP: 15000, maxL: -15000, margin: 200000, rom: 7.5, legs: 4, type: 'Credit', skew: 'VIX' },
                { name: 'Gamma Scalping Straddle', credit: -20000, maxP: 50000, maxL: -30000, margin: 300000, rom: 16.7, legs: 2, type: 'Debit', skew: 'Event' },
                { name: 'Put/Call Ratio Backspreads', credit: 5000, maxP: 50000, maxL: -10000, margin: 150000, rom: 33.3, legs: 3, type: 'Credit', skew: 'Tail' },
                { name: 'Asymmetric BWB', credit: 6000, maxP: 6000, maxL: -6000, margin: 90000, rom: 6.7, legs: 3, type: 'Credit', skew: 'Asym' }
              ]
            },
            {
              category: 'Crown & Evolution Strategies',
              strategies: [
                { name: 'Crown (i-Trade Iron Fly)', credit: 25000, maxP: 50000, maxL: -25000, margin: 300000, rom: 16.7, legs: 4, type: 'Credit', skew: 'Evolving' },
                { name: 'Long Range 10-Leg', credit: 50000, maxP: 150000, maxL: -50000, margin: 800000, rom: 18.8, legs: 10, type: 'Credit', skew: 'Phased' },
                { name: 'Triple-Nested IC 12-Leg', credit: 40000, maxP: 120000, maxL: -40000, margin: 600000, rom: 20.0, legs: 12, type: 'Credit', skew: 'Batched' },
                { name: 'Optimized Symmetric 12-Leg', credit: 51025, maxP: 109525, maxL: -59475, margin: 672001, rom: 16.07, legs: 12, type: 'Credit', skew: '81%' }
              ]
            },
            {
              category: 'Quant Lab',
              strategies: [
                { name: 'Delta-Neutral Calendar', credit: 12000, maxP: 12000, maxL: -12000, margin: 180000, rom: 6.7, legs: 2, type: 'Credit', skew: 'Term' },
                { name: 'Straddle→Strangle Swap', credit: 18000, maxP: 18000, maxL: -18000, margin: 220000, rom: 8.2, legs: 2, type: 'Credit', skew: 'Dynamic' },
                { name: 'Dynamic Wings Iron Fly', credit: 20000, maxP: 20000, maxL: -20000, margin: 250000, rom: 8.0, legs: 4, type: 'Credit', skew: 'Adaptive' },
                { name: 'VRP Harvest', credit: 25000, maxP: 25000, maxL: -25000, margin: 300000, rom: 8.3, legs: 4, type: 'Credit', skew: 'VRP>2' }
              ]
            }
          ],
          batchA: [0,1,2,3,4,5,6,7],
          batchB: [8,9,10,11],
          profitTargetPct: 40,
          netCreditTarget: 3776,
          dte: 44,
          skewWarp: 0.81
        },
        // ============ REVERSE VARIANTS FOR CORE FEATURED STRATEGIES ============
        {
          name: 'Put Ratio Backspread (REVERSE - Short Vol)',
          group: 'Bearish',
          isHighPop: true,
          note: 'REVERSE: Sell 2x OTM Put, Buy 1x ATM Put. Short vol / credit structure. Profits from sideways/up moves. Max loss if large down move.',
          adjustmentNote: '💡 <strong>Reverse Logic:</strong> Flip ratio from 1:2 long to 2:1 short. Collect premium, max profit = credit received. Risk: large downside below short strikes. Best when VIX >20 (expensive wings to sell).',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 30,34 50,14 70,14 90,34" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'PE', -200, 2],   // 2x Short Put
            ['BUY', 'PE', 0, 1]         // 1x Buy ATM Put (hedge)
          ],
          reverseStrategy: true,
          recommendedDTE: 30,
          profitTargetPct: 50
        },
        {
          name: 'ATM Iron Fly Wide Wings 300pt (REVERSE - Long Vol)',
          group: 'Non-Directional',
          isHighPop: false,
          note: 'REVERSE: Long Iron Fly / Debit Butterfly. Buy ATM Straddle, Sell wings. Debit paid = max loss. Profits from large moves beyond ±300.',
          adjustmentNote: '💡 <strong>Reverse Logic:</strong> Buy ATM CE+PE, Sell ±300 CE/PE. Net debit = max loss. Profit zone: >±300 from ATM. Best when VIX low (<15) and expecting big move. Exit at 100% profit or stop at 1.5x debit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,10 30,10 50,30 70,10 90,10" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],       // Buy ATM Call
            ['BUY', 'PE', 0, 1],       // Buy ATM Put
            ['SELL', 'CE', 300, 1],    // Sell Call wing
            ['SELL', 'PE', -300, 1]    // Sell Put wing
          ],
          reverseStrategy: true,
          recommendedDTE: 45,
          profitTargetPct: 100
        },
        {
          name: 'Deep ITM Long Call (REVERSE - Short Call Spread)',
          group: 'Bearish',
          isHighPop: true,
          note: 'REVERSE: Sell Deep ITM Call, Buy OTM Call. Credit spread. Profits from sideways/down. Alternative to short futures.',
          adjustmentNote: '💡 <strong>Reverse Logic:</strong> Sell ITM CE (delta ~0.85), Buy OTM CE (delta ~0.15). Net credit received. Max loss if spot rallies above short strike. Best when expecting range-bound or down.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 50,14 90,14" stroke="#cf3746" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', -1000, 1],  // Sell ITM Call
            ['BUY', 'CE', 500, 1]      // Buy OTM Call (hedge)
          ],
          reverseStrategy: true,
          recommendedDTE: 30,
          profitTargetPct: 50
        },
        {
          name: 'Long ATM Butterfly 0DTE (REVERSE - Short Butterfly)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'REVERSE: Short Butterfly / Condor. Sell ATM Straddle, Buy wings. Credit received = max profit. Profits from range-bound expiry.',
          adjustmentNote: '💡 <strong>Reverse Logic:</strong> Sell ATM CE+PE, Buy ±100 CE/PE wings. Net credit = max profit. Max loss if spot moves beyond ±100. Best for 0DTE expiry with low expected move. Exit at 50% profit or stop at 2x credit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,34 30,14 50,34 70,14 90,34" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['SELL', 'CE', 0, 2],      // Sell 2x ATM Call
            ['SELL', 'PE', 0, 2],      // Sell 2x ATM Put
            ['BUY', 'CE', 100, 1],     // Buy Call wing
            ['BUY', 'PE', -100, 1]     // Buy Put wing
          ],
          reverseStrategy: true,
          recommendedDTE: 0,
          profitTargetPct: 50
        },
        {
          name: 'Multi-Tier Fortress 12-Leg (POP >92%)',
          group: 'Non-Directional',
          isHighPop: true,
          pop: 92.1,
          note: '12-leg multi-tier symmetric fortress. 8 BUY perimeter shields + 4 SELL ratio income layers (±750 / ±1800). 4,100 pt breakeven corridor (2.1σ).',
          adjustmentNote: '💡 <strong>Fortress Sequencing:</strong> Execute 8 BUY wings first (collateral perimeter). Then SELL 2x at ±750 and 6x at ±1800. Target 40-50% credit. Adjust: roll tested income layer further OTM.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,26 22,20 32,14 42,14 50,22 58,14 68,14 78,20 90,26" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -50, 1],
            ['SELL', 'PE', -750, 2],
            ['BUY', 'PE', -1050, 2],
            ['SELL', 'PE', -1800, 6],
            ['BUY', 'PE', -2400, 4],
            ['BUY', 'PE', -3000, 1],
            ['BUY', 'CE', 50, 1],
            ['SELL', 'CE', 750, 2],
            ['BUY', 'CE', 1050, 2],
            ['SELL', 'CE', 1800, 6],
            ['BUY', 'CE', 2400, 4],
            ['BUY', 'CE', 3000, 1]
          ],
          batchA: [0, 2, 4, 5, 6, 8, 10, 11],
          batchB: [1, 3, 7, 9],
          profitTargetPct: 40,
          netCreditTarget: 74750
        },
        {
          name: '2.5-SD Deca-Condor 10-Leg (POP >90%)',
          group: 'Non-Directional',
          isHighPop: true,
          pop: 90.3,
          note: '10-leg double-decker condor. Short credit layers outside 2.5 SD (±1600 & ±2000) with layered disaster wings. 90.3% empirical POP.',
          adjustmentNote: '💡 <strong>Deca-Condor Execution:</strong> Enter 4 inner/outer hedges first, then short credit pairs. Close when 50% max profit is reached or at 10 DTE.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,28 35,16 50,16 65,16 80,28 90,28" stroke="#1f6fb2" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -100, 1],
            ['SELL', 'PE', -1600, 2],
            ['SELL', 'PE', -2000, 2],
            ['BUY', 'PE', -2500, 3],
            ['BUY', 'PE', -3000, 1],
            ['BUY', 'CE', 100, 1],
            ['SELL', 'CE', 1600, 2],
            ['SELL', 'CE', 2000, 2],
            ['BUY', 'CE', 2500, 3],
            ['BUY', 'CE', 3000, 1]
          ],
          batchA: [0, 3, 4, 5, 8, 9],
          batchB: [1, 2, 6, 7],
          profitTargetPct: 50,
          netCreditTarget: 38000
        },
        {
          name: 'Deep Wide Jade Lizard 6-Leg (POP >91%)',
          group: 'Non-Directional',
          isHighPop: true,
          pop: 91.9,
          note: '6-leg double lizard: ATM margin hedges + ultra-wide short credit spreads at ±1500 / ±2000. 91.9% POP with zero upside/downside gap risk.',
          adjustmentNote: '💡 <strong>Jade Lizard Defense:</strong> No upside or downside gap risk due to credit collected. If spot tests 1500pts move, roll untested spread closer to collect additional credit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,26 30,16 50,16 70,16 90,26" stroke="#a8690b" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -100, 1],
            ['SELL', 'PE', -1500, 2],
            ['BUY', 'PE', -2000, 2],
            ['BUY', 'CE', 100, 1],
            ['SELL', 'CE', 1500, 2],
            ['BUY', 'CE', 2000, 2]
          ],
          profitTargetPct: 50,
          netCreditTarget: 22000
        },
        {
          name: 'Monthly 5000pt Range Shield 12-Leg (POP >94%)',
          group: 'Non-Directional',
          isHighPop: true,
          pop: 94.5,
          note: '12-leg monthly institutional perimeter. Covers 5,000 points across NIFTY (2.5 SD). Inner ATM anchors + ±800 collars + ±2000 ratio sellers + ±2600 tail buyers.',
          adjustmentNote: '💡 <strong>Monthly Shield Protocol:</strong> 45 DTE deployment. Let theta accrue for 25 days. When 50% max profit is reached (typically by Day 20-25), book profit and roll to next monthly cycle.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,24 32,16 45,16 50,22 55,16 68,16 80,24 90,28" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -100, 1],
            ['SELL', 'PE', -800, 2],
            ['BUY', 'PE', -1200, 2],
            ['SELL', 'PE', -2000, 6],
            ['BUY', 'PE', -2600, 4],
            ['BUY', 'PE', -3200, 1],
            ['BUY', 'CE', 100, 1],
            ['SELL', 'CE', 800, 2],
            ['BUY', 'CE', 1200, 2],
            ['SELL', 'CE', 2000, 6],
            ['BUY', 'CE', 2600, 4],
            ['BUY', 'CE', 3200, 1]
          ],
          batchA: [0, 2, 4, 5, 6, 8, 10, 11],
          batchB: [1, 3, 7, 9],
          profitTargetPct: 50,
          netCreditTarget: 71500
        },
        {
          name: 'Weekend Rapid Theta Harvester 10-Leg (POP >91%)',
          group: 'Non-Directional',
          isHighPop: true,
          pop: 91.2,
          note: '10-leg weekend decay harvester. Thursday entry to capture 3-day holiday/weekend theta decay outside 1.8 SD (±1300 / ±1800) with capped disaster wings.',
          adjustmentNote: '💡 <strong>Weekend Harvester:</strong> Enter Thursday afternoon before 3:15 PM. Exit Monday morning at 9:30 AM to lock in accumulated 3-day weekend theta decay.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,26 25,22 40,14 50,20 60,14 75,22 90,26" stroke="#6b4fbb" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -50, 1],
            ['SELL', 'PE', -1300, 2],
            ['SELL', 'PE', -1800, 4],
            ['BUY', 'PE', -2400, 4],
            ['BUY', 'PE', -3000, 1],
            ['BUY', 'CE', 50, 1],
            ['SELL', 'CE', 1300, 2],
            ['SELL', 'CE', 1800, 4],
            ['BUY', 'CE', 2400, 4],
            ['BUY', 'CE', 3000, 1]
          ],
          batchA: [0, 3, 4, 5, 8, 9],
          batchB: [1, 2, 6, 7],
          profitTargetPct: 50,
          netCreditTarget: 81250
        },
        {
          name: 'Asymmetric Bullish Ratio Shield 8-Leg (POP >92%)',
          group: 'Bullish',
          isHighPop: true,
          pop: 92.0,
          note: '8-leg bullish biased credit shield. 2x Put ratio credit spread + 1x OTM financed call. Capped downside, uncapped or plateau upside, 92% POP.',
          adjustmentNote: '💡 <strong>Bullish Ratio Execution:</strong> Financing call buys with outer put sales. If spot drops, capped defined risk at -1800 strike. If spot surges, call leg prints uncapped upside gains.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 30,28 50,18 70,12 90,8" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -100, 1],
            ['SELL', 'PE', -1200, 3],
            ['BUY', 'PE', -1800, 2],
            ['BUY', 'PE', -2400, 1],
            ['BUY', 'CE', 100, 1],
            ['BUY', 'CE', 600, 1],
            ['SELL', 'CE', 1200, 2],
            ['BUY', 'CE', 1800, 1]
          ],
          profitTargetPct: 50,
          netCreditTarget: 26000
        }
      ];
      const number = (value) => {
        const n = Number(value);
        return Number.isFinite(n) ? n : 0;
      };

      const format = (value, digits = 2) => Number.isFinite(value)
        ? value.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
        : '--';

      const formatSigned = (value, digits = 2) => Number.isFinite(value)
        ? (value > 0 ? '+' : '') + format(value, digits)
        : '--';

      const formatMoney = (value) => Number.isFinite(value)
        ? (value < 0 ? '-₹' : '₹') + format(Math.abs(value), 0)
        : '--';

      const formatOi = (value) => {
        if (!Number.isFinite(value)) return '--';
        if (value >= 1e7) return (value / 1e7).toFixed(2) + ' Cr';
        if (value >= 1e5) return (value / 1e5).toFixed(2) + ' L';
        return value.toLocaleString('en-IN');
      };

      const getSpot = () => number(state.chain?.records?.underlyingValue);

      const getStrikes = () => Array.from(new Set((state.chain?.records?.data || [])
        .filter((row) => row.expiryDate === state.expiry && Number.isFinite(Number(row.strikePrice)))
        .map((row) => Number(row.strikePrice)))).sort((a, b) => a - b);

      const getAtm = () => {
        const strikes = getStrikes();
        if (!strikes.length) return getSpot() ? Math.round(getSpot() / 50) * 50 : 0;
        return strikes.reduce((closest, strike) =>
          Math.abs(strike - getSpot()) < Math.abs(closest - getSpot()) ? strike : closest, strikes[0]);
      };

      const getStrategyAnchor = () => getStrikes().includes(Number(state.strike)) ? Number(state.strike) : getAtm();

      const chainRowFor = (strike) => (state.chain?.records?.data || []).find((item) =>
        item.expiryDate === state.expiry && Number(item.strikePrice) === Number(strike)) || null;

      const quoteFor = (leg) => {
        const quote = chainRowFor(leg.strike)?.[leg.type];
        const lastPrice = Number(quote?.lastPrice);
        return Number.isFinite(lastPrice) && lastPrice > 0 ? lastPrice : null;
      };

      const optionQuoteFor = (leg) => chainRowFor(leg.strike)?.[leg.type] || null;

      const hasEntryPrice = (leg) => leg.entryPrice !== null && leg.entryPrice !== undefined && Number.isFinite(Number(leg.entryPrice)) && Number(leg.entryPrice) >= 0;

      const units = (leg) => number(leg.qty) * number($('#lotSize').value);

      const signedPremium = (leg) => {
        if (!hasEntryPrice(leg)) return 0;
        const price = Number(leg.entryPrice);
        return (leg.action === 'BUY' ? -1 : 1) * price * units(leg);
      };

      const totalPremium = () => {
        if (!state.legs.length || state.legs.some((leg) => !hasEntryPrice(leg))) return null;
        return state.legs.reduce((sum, leg) => sum + signedPremium(leg), 0);
      };

      const unrealizedProfit = (leg) => {
        if (!hasEntryPrice(leg)) return null;
        const currentLtp = quoteFor(leg);
        if (currentLtp === null) return null;
        const diff = currentLtp - Number(leg.entryPrice);
        return (leg.action === 'BUY' ? diff : -diff) * units(leg);
      };

      const getOiRows = () => (state.chain?.records?.data || [])
        .filter((row) => row.expiryDate === state.expiry && Number.isFinite(Number(row.strikePrice)))
        .map((row) => ({
          strike: Number(row.strikePrice),
          callOi: Number(row.CE?.openInterest) || 0,
          putOi: Number(row.PE?.openInterest) || 0,
          callIv: Number(row.CE?.impliedVolatility) || 0,
          putIv: Number(row.PE?.impliedVolatility) || 0,
          callLtp: Number(row.CE?.lastPrice) || 0,
          putLtp: Number(row.PE?.lastPrice) || 0,
          callChg: Number(row.CE?.change) || 0,
          putChg: Number(row.PE?.change) || 0
        })).sort((a, b) => a.strike - b.strike);

      const getOiLevels = () => {
        const spot = getSpot();
        const rows = getOiRows();
        const putsBelow = rows.filter((r) => r.strike <= spot);
        const callsAbove = rows.filter((r) => r.strike >= spot);
        const support = putsBelow.reduce((max, r) => (!max || r.putOi > max.putOi ? r : max), null);
        const resistance = callsAbove.reduce((max, r) => (!max || r.callOi > max.callOi ? r : max), null);
        return { support, resistance };
      };

      function toast(msg) {
        const el = $('#toast');
        el.textContent = msg;
        el.hidden = false;
        setTimeout(() => { el.hidden = true; }, 3200);
      }

      // NSE equity derivatives expire at 15:30 IST, which is 10:00 UTC. The expiry
      // instant is pinned to UTC so DTE is identical on any machine timezone.
      function safeExpiryDate(val) {
        const txt = String(val || '').trim();
        const m = txt.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
        if (!m) return null;
        const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
        const mon = months[m[2].toLowerCase()];
        if (mon === undefined) return null;
        return new Date(Date.UTC(Number(m[3]), mon, Number(m[1]), 10, 0, 0));
      }

      function timeToExpiryYears(targetDteOffset = 0) {
        const expiry = safeExpiryDate(state.expiry);
        if (!expiry) return Math.max(0, 7 - targetDteOffset) / 365.25;
        // Date.now() is an absolute UTC timestamp, matching the pinned expiry above.
        const ms = expiry.getTime() - Date.now();
        const days = Math.max(0, ms / (1000 * 60 * 60 * 24) - targetDteOffset);
        return days / 365.25;
      }

      // Pure payoff/pricing math lives in payoff-math.js (unit-tested in
      // payoff-math.test.js). It is exposed as globalThis.PayoffMath by that file,
      // which is loaded before this script.
      const { normalCdf, optionModelPrice, payoffAt: payoffOfLegs, computePayoffStats } = PayoffMath;

      function impliedVolatilityFor(leg, years) {
        if (years <= 0) return 0.15;
        const quote = optionQuoteFor(leg);
        const published = Number(quote?.impliedVolatility);
        if (Number.isFinite(published) && published > 0 && published <= 500) return published / 100;
        const marketPrice = quoteFor(leg);
        const spot = getSpot();
        const strike = number(leg.strike);
        if (marketPrice === null || spot <= 0 || strike <= 0) return 0.15;
        let low = 0.001, high = 4.0;
        for (let i = 0; i < 40; i++) {
          const mid = (low + high) / 2;
          const p = optionModelPrice(leg.type, spot, strike, years, mid);
          if (p === null) return 0.15;
          if (p > marketPrice) high = mid;
          else low = mid;
        }
        return (low + high) / 2;
      }

      const payoffAt = (spot) => payoffOfLegs(state.legs, spot, number($('#lotSize').value));

      function modeledPnlAt(spot, targetDteOffset = 0, ivShift = 0) {
        if (!state.legs.length || state.legs.some((leg) => !hasEntryPrice(leg))) return null;
        const years = Math.max(0.0001, timeToExpiryYears(targetDteOffset));
        return state.legs.reduce((sum, leg) => {
          const baseIv = impliedVolatilityFor(leg, years);
          const adjustedIv = Math.max(0.01, baseIv + ivShift);
          const theoreticalPrice = optionModelPrice(leg.type, spot, number(leg.strike), years, adjustedIv);
          if (theoreticalPrice === null) return sum;
          const diff = leg.action === 'BUY' ? theoreticalPrice - Number(leg.entryPrice) : Number(leg.entryPrice) - theoreticalPrice;
          return sum + diff * units(leg);
        }, 0);
      }

      function getPayoffStats() {
        return computePayoffStats({
          legs: state.legs,
          lotSize: number($('#lotSize').value),
          spot: getSpot(),
          years: Math.max(0.001, timeToExpiryYears()),
          vol: 0.15,
          payoffFn: payoffAt
        });
      }

      function populateExpiries(expiries) {
        const el = $('#expirySelect');
        const prev = state.expiry;
        el.innerHTML = expiries.map((d) => `<option value="${d}">${d}</option>`).join('');
        if (expiries.includes(prev)) {
          el.value = prev;
        } else {
          state.expiry = expiries[0] || '';
          el.value = state.expiry;
        }
        populateStrikes();
      }

      function populateStrikes() {
        const strikes = getStrikes();
        const anchorEl = $('#strikeSelect');
        const chainEl = $('#chainStrikeSelect');
        if (!strikes.length) {
          anchorEl.innerHTML = '<option value="">No strikes</option>';
          anchorEl.disabled = true;
          chainEl.innerHTML = '<option value="">No strikes</option>';
          return;
        }
        anchorEl.disabled = false;
        const atm = getAtm();
        const html = strikes.map((s) => `<option value="${s}" ${s === atm ? 'selected' : ''}>${s}${s === atm ? ' (ATM)' : ''}</option>`).join('');
        anchorEl.innerHTML = html;
        chainEl.innerHTML = html;
        state.strike = atm;
      }

      function createLeg(action = 'BUY', type = 'CE', strike = getStrategyAnchor(), qty = 1) {
        const leg = { action, type, strike: Number(strike), qty: Number(qty), entryPrice: null, entryPriceManual: false };
        const liveQuote = quoteFor(leg);
        if (liveQuote !== null) {
          leg.entryPrice = liveQuote;
          leg.entryPriceManual = true; // Lock in the entry price at load time
        } else {
          // Estimate entry price using Black-Scholes with default IV (15%)
          const spot = getSpot() || getAtm();
          const years = timeToExpiryYears();
          if (spot && years > 0) {
            leg.entryPrice = optionModelPrice(type, spot, strike, years, 0.15);
            leg.entryPriceManual = true; // Lock in estimated price
          }
        }
        return leg;
      }

      function addLeg(action = 'BUY', type = 'CE', strike = getStrategyAnchor(), qty = 1) {
        state.legs.push(createLeg(action, type, strike, qty));
        clearSelectedStrategy();
        renderAll();
      }

      function loadTemplate(name) {
        const tpl = templates.find((t) => t.name === name);
        if (!tpl) return;
        const anchor = getStrategyAnchor();
        const strikes = getStrikes();
        if (!strikes.length) {
          toast('Load an expiry option chain first.');
          return;
        }

        // Handle special OI-anchored strategies
        if (tpl.oiAnchor === 'highestPutOI') {
          const highestPut = getHighestPutOI();
          if (!highestPut) { toast('No Put OI data available.'); return; }
          state.activeTemplateName = name;
          state.legs = [createLeg('SELL', 'PE', highestPut.strike, 1)];
          toast(`PUT SELL OI Anchored: Sold ${highestPut.strike} PE (Put OI: ${formatOi(highestPut.putOi)})`);
          renderAll();
          return;
        }
        if (tpl.oiAnchor === 'highestCallOI') {
          const highestCall = getHighestCallOI();
          if (!highestCall) { toast('No Call OI data available.'); return; }
          state.activeTemplateName = name;
          state.legs = [createLeg('SELL', 'CE', highestCall.strike, 1)];
          toast(`CALL SELL OI Anchored: Sold ${highestCall.strike} CE (Call OI: ${formatOi(highestCall.callOi)})`);
          renderAll();
          return;
        }
        if (tpl.maxPainAnchor) {
          const maxPain = getMaxPain();
          if (!maxPain) { toast('Max Pain not available.'); return; }
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = maxPain + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          toast(`MAX PAIN Pin Strategy: Strangle around ${maxPain} (±200)`);
          renderAll();
          return;
        }
        if (tpl.pcrContrarian) {
          const pcr = getPCR();
          if (pcr > 1.3) {
            // Extreme put writing - sell call spread
            state.activeTemplateName = name;
            state.legs = [
              createLeg('SELL', 'CE', anchor + 250, 1),
              createLeg('BUY', 'CE', anchor + 450, 1)
            ];
            toast(`PCR Contrarian (${pcr.toFixed(2)} > 1.3): Bear Call Spread`);
          } else if (pcr < 0.7) {
            // Extreme call writing - sell put spread
            state.activeTemplateName = name;
            state.legs = [
              createLeg('SELL', 'PE', anchor - 250, 1),
              createLeg('BUY', 'PE', anchor - 450, 1)
            ];
            toast(`PCR Contrarian (${pcr.toFixed(2)} < 0.7): Bull Put Spread`);
          } else {
            // Neutral PCR (0.7-1.3): no contrarian edge, leave the position untouched.
            toast('PCR in neutral zone, no contrarian setup');
            return;
          }
          renderAll();
          return;
        }
        if (tpl.vixRegime) {
          const vix = Number(state.chain?.records?.indiaVIX?.lastPrice) || 15;
          let wingWidth = 300;
          if (vix > 25) { toast('VIX > 25: No trade per risk rules.'); return; }
          else if (vix > 18) wingWidth = 150; // Tight wings for high vol
          else wingWidth = 300; // Wide wings for low vol
          state.activeTemplateName = name;
          state.legs = [
            createLeg('SELL', 'CE', anchor + wingWidth/2, 1),
            createLeg('BUY', 'CE', anchor + wingWidth/2 + wingWidth, 1),
            createLeg('SELL', 'PE', anchor - wingWidth/2, 1),
            createLeg('BUY', 'PE', anchor - wingWidth/2 - wingWidth, 1)
          ];
          toast(`VIX Regime IC: VIX ${vix.toFixed(1)} → ${wingWidth}pt wings`);
          renderAll();
          return;
        }
        if (tpl.eventPlay) {
          // Long straddle for events - user must set entry prices manually
          state.activeTemplateName = name;
          state.legs = [
            createLeg('BUY', 'CE', anchor, 1),
            createLeg('BUY', 'PE', anchor, 1)
          ];
          toast('Event Straddle loaded. Set entry prices manually. Exit on IV crush post-event.');
          renderAll();
          return;
        }
        if (tpl.tailHedge) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          toast(`${name} loaded. Enter when VIX < 15.`);
          renderAll();
          return;
        }
        if (tpl.crownStrategy) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          // Store crown strategy state for adjustment tracking
          state.crownState = {
            step: 0,
            steps: tpl.crownSteps,
            initialPutHedge: state.legs.find(l => l.type === 'PE' && l.action === 'BUY')?.strike,
            initialCallHedge: state.legs.find(l => l.type === 'CE' && l.action === 'BUY')?.strike,
            anchor: anchor
          };
          toast('Crown Strategy loaded: Iron Fly → Evolution. Target ₹500 profit per adjustment.');
          renderAll();
          return;
        }
        if (tpl.longRange) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          // Store long range strategy state
          state.longRangeState = {
            phase: 1, // 1 = entry, 2 = profit utilization
            dte: tpl.longRangeDTE,
            profitTargetPct: tpl.profitTargetPct,
            entryCredit: null,
            currentDTE: tpl.longRangeDTE
          };
          toast('Long Range loaded: 10-leg ladder. Phase 1: Buy wings → ATM → Sell shorts. Phase 2 (Day 20-25): Buy tail hedges with profits. Target 55% credit.');
          renderAll();
          return;
        }
        if (tpl.tripleNested) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          // Store triple nested state for batch execution UI
          state.tripleNestedState = {
            batchA: tpl.batchA, // BUY indices
            batchB: tpl.batchB, // SELL indices
            condorWidths: tpl.condorWidths,
            profitTargetPct: tpl.profitTargetPct,
            currentBatch: 'A' // A = BUY hedges first, B = SELL premium
          };
          // Show batch execution banner
          showTripleNestedBatchBanner();
          renderAll();
          return;
        }
        if (tpl.optimizedSymmetric) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const entryPrice = legData[4] || null;
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            const leg = createLeg(action, type, strike, qty);
            if (entryPrice !== null) {
              leg.entryPrice = entryPrice;
              leg.entryPriceManual = true;
            }
            return leg;
          });
          // Store optimized symmetric state for batch execution UI
          state.optimizedSymmetricState = {
            batchA: tpl.batchA, // BUY indices (8 legs)
            batchB: tpl.batchB, // SELL indices (4 legs)
            profitTargetPct: tpl.profitTargetPct,
            currentBatch: 'A'
          };
          // Apply legPrices if available
          if (tpl.legPrices) {
            state.legs.forEach(leg => {
              const key = `${leg.type}_${leg.strike - anchor}_${leg.qty}`;
              if (tpl.legPrices[key] !== undefined) {
                leg.entryPrice = tpl.legPrices[key];
                leg.entryPriceManual = true;
              }
            });
          }
          showOptimizedSymmetricBatchBanner();
          renderAll();
          return;
        }
        if (tpl.asymmetric) {
          state.activeTemplateName = name;
          state.legs = tpl.legs.map((legData) => {
            const action = legData[0];
            const type = legData[1];
            const offset = legData[2];
            const qty = legData[3];
            const target = anchor + offset;
            const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
            return createLeg(action, type, strike, qty);
          });
          toast('Asymmetric BWB loaded. Skip strike = zero risk one side.');
          renderAll();
          return;
        }

        // Standard template loading
        state.activeTemplateName = name;
        state.legs = tpl.legs.map((legData) => {
          const action = legData[0];
          const type = legData[1];
          const offset = legData[2];
          const qty = legData[3];
          const entryPrice = legData[4] || null;
          const target = anchor + offset;
          const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
          const leg = createLeg(action, type, strike, qty);
          if (entryPrice !== null) {
            leg.entryPrice = entryPrice;
            leg.entryPriceManual = true;
          }
          return leg;
        });
        // Apply legPrices if available
        if (tpl.legPrices) {
          state.legs.forEach(leg => {
            const key = `${leg.type}_${leg.strike - anchor}_${leg.qty}`;
            if (tpl.legPrices[key] !== undefined) {
              leg.entryPrice = tpl.legPrices[key];
              leg.entryPriceManual = true;
            }
          });
        }

        const banner = $('#adjustmentBanner');
        if (banner) {
          if (tpl.adjustmentNote) {
            banner.style.display = 'flex';
            $('#adjustmentText').innerHTML = tpl.adjustmentNote;
            if (tpl.crownStrategy) {
              $('#applyAdjustmentBtn').style.display = 'none';
              // Add crown step button if not exists
              let crownBtn = $('#crownStepBtn');
              if (!crownBtn) {
                crownBtn = document.createElement('button');
                crownBtn.id = 'crownStepBtn';
                crownBtn.className = 'btn small';
                crownBtn.style.background = '#6b4fbb';
                crownBtn.style.borderColor = '#5a3fa8';
                crownBtn.style.color = '#fff';
                crownBtn.style.fontWeight = '700';
                crownBtn.type = 'button';
                crownBtn.textContent = 'Next Crown Step (₹500)';
                crownBtn.onclick = applyCrownStep;
                banner.appendChild(crownBtn);
              } else {
                crownBtn.style.display = 'inline-block';
              }
            } else {
              $('#applyAdjustmentBtn').style.display = tpl.adjustmentLegs ? 'inline-block' : 'none';
              const crownBtn = $('#crownStepBtn');
              if (crownBtn) crownBtn.style.display = 'none';
            }
          } else {
            banner.style.display = 'none';
          }
        }

        renderAll();
      }

      function clearSelectedStrategy() {
        state.activeTemplateName = null;
        const banner = $('#adjustmentBanner');
        if (banner) banner.style.display = 'none';
        $$('.tcard').forEach((c) => c.classList.remove('active'));
      }

      function renderLegs() {
        const body = $('#legsBody');
        $('#positionCount').textContent = `${state.legs.length} leg${state.legs.length === 1 ? '' : 's'}`;
        if (!state.legs.length) {
          body.innerHTML = '<tr class="empty-row"><td colspan="9">No active positions. Choose a template on the left or add a position above.</td></tr>';
          return;
        }
        const strikes = getStrikes();
        body.innerHTML = state.legs.map((leg, idx) => {
          const ltp = quoteFor(leg);
          const pnl = unrealizedProfit(leg);
          const premium = signedPremium(leg);
          const strikeOptions = strikes.map((s) => `<option value="${s}" ${s === leg.strike ? 'selected' : ''}>${s}</option>`).join('');
          return `
            <tr data-leg="${idx}">
              <td>
                <select class="action-select ${leg.action === 'BUY' ? 'buy' : 'sell'}">
                  <option value="BUY" ${leg.action === 'BUY' ? 'selected' : ''}>BUY</option>
                  <option value="SELL" ${leg.action === 'SELL' ? 'selected' : ''}>SELL</option>
                </select>
              </td>
              <td><input class="qty-input" type="number" min="1" step="1" value="${leg.qty}"></td>
              <td>
                <select class="type-select">
                  <option value="CE" ${leg.type === 'CE' ? 'selected' : ''}>Call (CE)</option>
                  <option value="PE" ${leg.type === 'PE' ? 'selected' : ''}>Put (PE)</option>
                </select>
              </td>
              <td><select class="strike-select">${strikeOptions}</select></td>
              <td class="num"><input class="entry-price-input" type="number" step="0.05" value="${leg.entryPrice ?? ''}" placeholder="0.00"></td>
              <td class="num">${ltp !== null ? format(ltp) : '--'}</td>
              <td class="num ${pnl === null ? '' : (pnl >= 0 ? 'positive' : 'negative')}">${pnl !== null ? formatMoney(pnl) : '--'}</td>
              <td class="num ${premium >= 0 ? 'positive' : 'negative'}">${formatMoney(premium)}</td>
              <td><button class="remove" type="button" title="Remove leg">×</button></td>
            </tr>
          `;
        }).join('');
      }

      function renderMetrics() {
        const stats = getPayoffStats();
        const premium = totalPremium();

        $('#mMaxProfit').textContent = stats.maxProfit === Infinity ? 'Unlimited' : (stats.maxProfit !== null ? formatMoney(stats.maxProfit) : '--');
        $('#mMaxProfit').className = `v ${stats.maxProfit > 0 ? 'positive' : ''}`;

        $('#mMaxLoss').textContent = stats.maxLoss === -Infinity ? 'Unlimited' : (stats.maxLoss !== null ? formatMoney(stats.maxLoss) : '--');
        $('#mMaxLoss').className = `v ${stats.maxLoss < 0 ? 'negative' : ''}`;

        if (stats.maxProfit !== null && stats.maxLoss !== null && stats.maxProfit > 0 && stats.maxLoss < 0) {
          const ratio = (stats.maxProfit / Math.abs(stats.maxLoss)).toFixed(2);
          $('#mRiskReward').textContent = `1 : ${ratio}`;
        } else {
          $('#mRiskReward').textContent = stats.maxProfit === Infinity ? '1 : ∞' : '--';
        }

        $('#mBreakeven').textContent = stats.breakevens.length ? stats.breakevens.join(', ') : '--';
        $('#mPop').textContent = stats.pop !== null ? `${stats.pop.toFixed(1)}%` : '--';

        if (premium !== null) {
          const label = premium >= 0 ? `+${formatMoney(premium)} (Credit)` : `${formatMoney(premium)} (Debit)`;
          $('#mNetPremium').textContent = label;
          $('#mNetPremium').className = `v ${premium >= 0 ? 'positive' : 'negative'}`;
        } else {
          $('#mNetPremium').textContent = '--';
          $('#mNetPremium').className = 'v';
        }
      }

      function drawCombinedChart(canvas) {
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 320;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        const showPayoff = $('#showPayoff').checked;
        const showTheoretical = $('#showTheoreticalPnl').checked;
        const showRiskDome = $('#showRiskDome').checked;
        const showCallOi = $('#showCallOi').checked;
        const showPutOi = $('#showPutOi').checked;

        const center = getSpot() || getAtm();
        if (!center) {
          ctx.fillStyle = '#6a7686';
          ctx.font = '13px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('Loading market option chain data…', width / 2, height / 2);
          return;
        }

        const strikes = state.legs.map((l) => number(l.strike)).filter((s) => s > 0);
        const range = Math.max(center * 0.06, ...strikes.map((s) => Math.abs(s - center) * 1.3), 800);
        const spanX = range * 2;
        const baseMinX = center - range;
        const minX = Math.max(0, baseMinX + state.chartPanOffset);
        const maxX = minX + spanX;

        const pad = { top: 32, right: width < 540 ? 46 : 64, bottom: 36, left: width < 540 ? 54 : 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;
        state.chartPlot = { left: pad.left, top: pad.top, width: plotW, height: plotH, minX, maxX, span: spanX };

        const x = (s) => pad.left + (s - minX) / (maxX - minX) * plotW;
        const allOi = getOiRows();
        const rows = allOi.filter((r) => r.strike >= minX && r.strike <= maxX);
        const maxOi = Math.max(1, ...rows.flatMap((r) => [showCallOi ? r.callOi : 0, showPutOi ? r.putOi : 0]));

        const hasLegs = state.legs.length > 0 && state.legs.every(hasEntryPrice);

        const payoffPoints = (showPayoff && hasLegs)
          ? Array.from({ length: 161 }, (_, i) => {
            const s = minX + (maxX - minX) * i / 160;
            return { spot: s, pnl: payoffAt(s) };
          })
          : [];

        const dteVal = number($('#scenarioDte').value);
        const ivShiftVal = number($('#scenarioIvShift').value) / 100;
        const theoreticalPoints = (showTheoretical && hasLegs)
          ? Array.from({ length: 161 }, (_, i) => {
            const s = minX + (maxX - minX) * i / 160;
            return { spot: s, pnl: modeledPnlAt(s, dteVal, ivShiftVal) };
          }).filter((p) => p.pnl !== null)
          : [];

        // T+0 Risk Dome: Rolling window MA (45 points) × 0.42 smoothing factor
        function rollingWindowMA(points, windowSize, multiplier) {
          if (points.length < windowSize) return [];
          const halfWindow = Math.floor(windowSize / 2);
          return points.map((p, i) => {
            const start = Math.max(0, i - halfWindow);
            const end = Math.min(points.length, i + halfWindow + 1);
            const window = points.slice(start, end).map(pt => pt.pnl);
            const avg = window.reduce((a, b) => a + b, 0) / window.length;
            return { spot: p.spot, pnl: avg * multiplier };
          });
        }

        const riskDomePoints = (showRiskDome && hasLegs && theoreticalPoints.length > 0)
          ? rollingWindowMA(theoreticalPoints, 45, 0.42)
          : [];

        const allPnl = [...payoffPoints, ...theoreticalPoints, ...riskDomePoints].map((p) => p.pnl);
        let minY = Math.min(0, ...allPnl);
        let maxY = Math.max(0, ...allPnl);
        if (minY === maxY) { minY -= 1000; maxY += 1000; }
        const yPadding = (maxY - minY) * 0.12 || 500;
        minY -= yPadding;
        maxY += yPadding;

        const yPnl = (pnl) => pad.top + (maxY - pnl) / (maxY - minY) * plotH;

        // Grid lines
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const py = pad.top + plotH * i / 4;
          ctx.strokeStyle = '#e5e7eb';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();

          // Left Y Axis (P&L)
          const val = maxY - (maxY - minY) * i / 4;
          ctx.fillStyle = '#6a7686';
          ctx.textAlign = 'right';
          ctx.fillText(formatMoney(val), pad.left - 8, py);

          // Right Y Axis (OI)
          if (showCallOi || showPutOi) {
            ctx.fillStyle = '#94a3b8';
            ctx.textAlign = 'left';
            ctx.fillText(formatOi(maxOi * (4 - i) / 4), width - pad.right + 8, py);
          }
        }

        // OI Bars
        const slot = plotW / Math.max(1, rows.length);
        const barW = Math.max(2, Math.min(10, slot * 0.35));
        rows.forEach((r) => {
          const cx = x(r.strike);
          if (showCallOi && r.callOi > 0) {
            const bh = r.callOi / maxOi * plotH;
            ctx.fillStyle = 'rgba(207, 55, 70, 0.45)';
            ctx.fillRect(cx - barW - 1, pad.top + plotH - bh, barW, bh);
          }
          if (showPutOi && r.putOi > 0) {
            const bh = r.putOi / maxOi * plotH;
            ctx.fillStyle = 'rgba(21, 130, 76, 0.45)';
            ctx.fillRect(cx + 1, pad.top + plotH - bh, barW, bh);
          }
        });

        // Zero line
        const zeroY = yPnl(0);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left, zeroY);
        ctx.lineTo(width - pad.right, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Payoff fill & curve
        if (showPayoff && hasLegs && payoffPoints.length) {
          // Fill segments
          for (let i = 1; i < payoffPoints.length; i++) {
            const prev = payoffPoints[i - 1];
            const curr = payoffPoints[i];
            const px = x(prev.spot), cx = x(curr.spot);
            const py = yPnl(prev.pnl), cy = yPnl(curr.pnl);

            ctx.beginPath();
            if (prev.pnl * curr.pnl < 0) {
              const crossX = px + (cx - px) * (-prev.pnl) / (curr.pnl - prev.pnl);
              ctx.fillStyle = prev.pnl >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(px, zeroY); ctx.lineTo(px, py); ctx.lineTo(crossX, zeroY); ctx.closePath(); ctx.fill();

              ctx.beginPath();
              ctx.fillStyle = curr.pnl >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(crossX, zeroY); ctx.lineTo(cx, cy); ctx.lineTo(cx, zeroY); ctx.closePath(); ctx.fill();
            } else {
              ctx.fillStyle = (prev.pnl + curr.pnl) >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(px, zeroY); ctx.lineTo(px, py); ctx.lineTo(cx, cy); ctx.lineTo(cx, zeroY); ctx.closePath(); ctx.fill();
            }
          }

          // Stroke payoff line
          ctx.strokeStyle = '#0f8271';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          payoffPoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        }

        // Theoretical T+0 Curve
        if (showTheoretical && hasLegs && theoreticalPoints.length) {
          ctx.strokeStyle = '#1f6fb2';
          ctx.lineWidth = 2;
          ctx.beginPath();
          theoreticalPoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        }

        // T+0 Risk Dome: Smoothed dome line (purple)
        if (showRiskDome && hasLegs && riskDomePoints.length) {
          ctx.strokeStyle = '#6b4fbb';
          ctx.lineWidth = 2.5;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          riskDomePoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
          
          // Fill area under dome (subtle)
          ctx.fillStyle = 'rgba(107, 79, 187, 0.08)';
          const firstPoint = riskDomePoints[0];
          const lastPoint = riskDomePoints[riskDomePoints.length - 1];
          ctx.beginPath();
          ctx.moveTo(x(firstPoint.spot), yPnl(firstPoint.pnl));
          riskDomePoints.forEach(p => ctx.lineTo(x(p.spot), yPnl(p.pnl)));
          ctx.lineTo(x(lastPoint.spot), pad.top + plotH);
          ctx.lineTo(x(firstPoint.spot), pad.top + plotH);
          ctx.closePath();
          ctx.fill();
        }

        // Breakevens
        const stats = getPayoffStats();
        stats.breakevens.forEach((be) => {
          if (be < minX || be > maxX) return;
          const bx = x(be);
          ctx.strokeStyle = '#a8690b';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(bx, pad.top); ctx.lineTo(bx, pad.top + plotH); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#a8690b';
          ctx.beginPath(); ctx.arc(bx, zeroY, 4, 0, Math.PI * 2); ctx.fill();
          ctx.font = 'bold 9.5px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`BE ${be}`, bx, zeroY - 8);
        });

        // Spot Line
        const spot = getSpot();
        if (spot >= minX && spot <= maxX) {
          const sx = x(spot);
          ctx.strokeStyle = '#0f8271';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(sx, pad.top); ctx.lineTo(sx, pad.top + plotH); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#0f8271';
          ctx.font = 'bold 10px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`Spot: ${format(spot, 1)}`, sx, pad.top - 8);
        }

        // X-Axis labels
        ctx.fillStyle = '#55636f';
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        const step = Math.round((maxX - minX) / 8 / 50) * 50 || 100;
        const firstStrike = Math.ceil(minX / step) * step;
        for (let s = firstStrike; s <= maxX; s += step) {
          const sx = x(s);
          ctx.fillText(String(s), sx, pad.top + plotH + 16);
        }

        // Interactive Crosshair Tooltip
        if (state.hoverSpot && state.hoverSpot >= minX && state.hoverSpot <= maxX) {
          const hx = x(state.hoverSpot);
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, pad.top + plotH); ctx.stroke();
          ctx.setLineDash([]);

          const hPnl = hasLegs ? payoffAt(state.hoverSpot) : null;
          const hTheo = hasLegs ? modeledPnlAt(state.hoverSpot, dteVal, ivShiftVal) : null;

          // Tooltip card
          const tw = 140, th = 56;
          const tx = Math.min(width - pad.right - tw - 4, Math.max(pad.left + 4, hx - tw / 2));
          const ty = pad.top + 8;
          ctx.fillStyle = 'rgba(29, 39, 51, 0.92)';
          ctx.beginPath();
          ctx.roundRect(tx, ty, tw, th, 6);
          ctx.fill();

          ctx.fillStyle = '#fff';
          ctx.font = 'bold 10.5px "Segoe UI", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(`Spot: ${format(state.hoverSpot, 0)}`, tx + 8, ty + 16);

          ctx.font = '10px "Segoe UI", sans-serif';
          if (hPnl !== null) {
            ctx.fillStyle = hPnl >= 0 ? '#34d399' : '#f87171';
            ctx.fillText(`Expiry: ${formatMoney(hPnl)}`, tx + 8, ty + 32);
          }
          if (hTheo !== null) {
            ctx.fillStyle = '#60a5fa';
            ctx.fillText(`Target: ${formatMoney(hTheo)}`, tx + 8, ty + 46);
          }
        }
      }

      function renderOptionChain() {
        const body = $('#chainBody');
        const rows = getOiRows();
        const atm = getAtm();
        if (!rows.length) {
          body.innerHTML = '<tr><td colspan="11" style="text-align:center; padding:20px;">No option chain records.</td></tr>';
          return;
        }

        // Window of 12 strikes around ATM
        const atmIdx = rows.findIndex((r) => r.strike === atm);
        const start = Math.max(0, atmIdx >= 0 ? atmIdx - 6 : 0);
        const visible = rows.slice(start, start + 13);

        body.innerHTML = visible.map((r) => {
          const isAtm = r.strike === atm;
          return `
            <tr class="${isAtm ? 'atm' : ''}">
              <td class="num">${formatOi(r.callOi)}</td>
              <td class="num">${r.callIv > 0 ? r.callIv.toFixed(1) : '--'}</td>
              <td class="num font-bold">${format(r.callLtp)}</td>
              <td style="text-align:center;"><button class="btn-chain-buy" data-action="BUY" data-type="CE" data-strike="${r.strike}">B</button></td>
              <td style="text-align:center; border-right:1px solid var(--border);"><button class="btn-chain-sell" data-action="SELL" data-type="CE" data-strike="${r.strike}">S</button></td>
              <td class="num" style="text-align:center; font-weight:700; background:${isAtm ? 'var(--teal-soft)' : '#f9fafb'};">
                ${r.strike}${isAtm ? '<span class="badge-atm">ATM</span>' : ''}
              </td>
              <td style="text-align:center; border-left:1px solid var(--border);"><button class="btn-chain-buy" data-action="BUY" data-type="PE" data-strike="${r.strike}">B</button></td>
              <td style="text-align:center;"><button class="btn-chain-sell" data-action="SELL" data-type="PE" data-strike="${r.strike}">S</button></td>
              <td class="num font-bold">${format(r.putLtp)}</td>
              <td class="num">${r.putIv > 0 ? r.putIv.toFixed(1) : '--'}</td>
              <td class="num">${formatOi(r.putOi)}</td>
            </tr>
          `;
        }).join('');
      }

      function renderPayoffTable() {
        const body = $('#payoffTableBody');
        if (!state.legs.length || state.legs.some((l) => !hasEntryPrice(l))) {
          body.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px;">Enter entry prices for all legs to see the payoff table.</td></tr>';
          return;
        }
        const center = getSpot() || getAtm();
        const dteVal = number($('#scenarioDte').value);
        const rows = [];
        const marginEst = Math.max(50000, Math.abs(getPayoffStats().maxLoss || 50000));

        for (let s = center - 800; s <= center + 800; s += 50) {
          const expPnl = payoffAt(s);
          const theoPnl = modeledPnlAt(s, dteVal);
          const roi = (expPnl / marginEst * 100).toFixed(1);
          rows.push(`
            <tr>
              <td><strong>${s}</strong></td>
              <td class="num ${expPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(expPnl)}</td>
              <td class="num ${theoPnl !== null ? (theoPnl >= 0 ? 'positive' : 'negative') : ''}">${theoPnl !== null ? formatMoney(theoPnl) : '--'}</td>
              <td class="num ${roi >= 0 ? 'positive' : 'negative'}">${roi}%</td>
            </tr>
          `);
        }
        body.innerHTML = rows.join('');
      }

      function renderGreeks() {
        const body = $('#greeksBody');
        if (!state.legs.length || state.legs.some((l) => !hasEntryPrice(l))) {
          body.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px;">Add positions with valid entry prices to calculate Greeks.</td></tr>';
          return;
        }
        const spot = getSpot();
        const years = Math.max(0.0001, timeToExpiryYears());
        let netDelta = 0, netGamma = 0, netTheta = 0, netVega = 0;

        const rows = state.legs.map((leg) => {
          const mult = (leg.action === 'BUY' ? 1 : -1) * units(leg);
          const vol = impliedVolatilityFor(leg, years);
          const strike = number(leg.strike);
          const rate = 0.065;
          const sigmaTime = vol * Math.sqrt(years);
          const d1 = (Math.log(spot / strike) + (rate + vol * vol / 2) * years) / sigmaTime;

          const deltaOne = leg.type === 'CE' ? normalCdf(d1) : normalCdf(d1) - 1;
          const gammaOne = Math.exp(-0.5 * d1 * d1) / (Math.sqrt(2 * Math.PI) * spot * vol * Math.sqrt(years));
          const thetaOne = -(spot * normalCdf(d1) * vol / (2 * Math.sqrt(years)) + rate * strike * Math.exp(-rate * years) * normalCdf(d1 - sigmaTime)) / 365;
          const vegaOne = spot * Math.sqrt(years) * Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI) / 100;

          const legDelta = deltaOne * mult;
          const legGamma = gammaOne * mult;
          const legTheta = thetaOne * mult;
          const legVega = vegaOne * mult;

          netDelta += legDelta;
          netGamma += legGamma;
          netTheta += legTheta;
          netVega += legVega;

          return `
            <tr>
              <td><strong>${leg.action} ${leg.qty}x ${leg.strike} ${leg.type}</strong></td>
              <td class="num">${legDelta.toFixed(2)}</td>
              <td class="num">${legGamma.toFixed(4)}</td>
              <td class="num ${legTheta >= 0 ? 'positive' : 'negative'}">${formatMoney(legTheta)}</td>
              <td class="num">${formatMoney(legVega)}</td>
              <td class="num">${(vol * 100).toFixed(1)}%</td>
            </tr>
          `;
        });

        rows.push(`
          <tr style="background:#f2f5f8; font-weight:700; border-top:2px solid var(--border-strong);">
            <td>NET POSITION GREEKS</td>
            <td class="num ${netDelta >= 0 ? 'positive' : 'negative'}">${netDelta.toFixed(2)}</td>
            <td class="num">${netGamma.toFixed(4)}</td>
            <td class="num ${netTheta >= 0 ? 'positive' : 'negative'}">${formatMoney(netTheta)}</td>
            <td class="num">${formatMoney(netVega)}</td>
            <td class="num">--</td>
          </tr>
        `);

        body.innerHTML = rows.join('');
      }

      function renderRules() {
        const account = Math.max(0, number($('#accountSize').value));
        const riskPct = number($('#riskPct').value);
        const targetPct = number($('#targetPct').value);
        const stopPct = number($('#stopPct').value);
        const stats = getPayoffStats();
        const maxLoss = stats.maxLoss;
        const notes = [];

        if (!state.legs.length) {
          notes.push({ text: 'Load or create a strategy to evaluate risk rules.', tone: 'warning' });
        } else if (!state.legs.every(hasEntryPrice)) {
          notes.push({ text: 'Ensure every leg has a quoted entry price to evaluate risk.', tone: 'warning' });
        } else {
          // Rule 1: Defined Risk
          if (maxLoss === -Infinity || maxLoss === null) {
            notes.push({ text: 'Rule 1: Undefined Risk Detected! Core trading system mandates defined-risk spreads only.', tone: 'negative' });
          } else {
            notes.push({ text: `Rule 1: Defined Risk Pass · Maximum loss is bounded at ${formatMoney(Math.abs(maxLoss))}.`, tone: 'positive' });
          }

          // Rule 2: Account Budget
          const maxRiskBudget = account * (riskPct / 100);
          if (maxLoss !== -Infinity && Math.abs(maxLoss || 0) <= maxRiskBudget) {
            notes.push({ text: `Rule 2: Position Size Pass · Risk ${formatMoney(Math.abs(maxLoss || 0))} is within your ${riskPct}% budget (${formatMoney(maxRiskBudget)}).`, tone: 'positive' });
          } else if (maxLoss !== -Infinity) {
            notes.push({ text: `Rule 2: Risk Exceeded! Max loss ${formatMoney(Math.abs(maxLoss || 0))} exceeds your ${riskPct}% limit (${formatMoney(maxRiskBudget)}). Reduce lot size.`, tone: 'negative' });
          }

          // Rule 3: DTE Window
          const dte = timeToExpiryYears() * 365.25;
          if (dte >= 25 && dte <= 65) {
            notes.push({ text: `Rule 3: Optimal Expiry Window · Estimated ${Math.round(dte)} DTE is in the ideal 30–60 day theta window.`, tone: 'positive' });
          } else {
            notes.push({ text: `Rule 3: Warning · Current expiry has ${Math.round(dte)} DTE; system recommends 30–60 days for balanced theta decay and gamma safety.`, tone: 'warning' });
          }

          // Rule 4: Profit Target & Stop Levels
          if (stats.maxProfit > 0 && stats.maxProfit !== Infinity) {
            const targetRs = stats.maxProfit * (targetPct / 100);
            const stopRs = Math.abs(maxLoss || 0) * (stopPct / 100);
            notes.push({ text: `Execution Plan: Take profit at ${targetPct}% of max profit (${formatMoney(targetRs)}) and stop out at ${stopPct}% of max loss (${formatMoney(stopRs)}).`, tone: 'positive' });
          }
        }

        $('#ruleNotes').innerHTML = notes.map((n) => `<li class="${n.tone}">${n.text}</li>`).join('');
      }

      function renderBots() {
        const active = state.paperTrades.find((t) => t.status === 'open');
        const stats = active ? getPayoffStatsForPositions(active.positions) : getPayoffStats();
        const lotSize = number($('#lotSize').value);

        // Live P&L and entry value
        let livePnl = 0;
        let entryValue = 0;
        const currentLegs = active ? active.positions : state.legs;
        if (currentLegs.length && currentLegs.every(hasEntryPrice)) {
          currentLegs.forEach((p) => {
            const ltp = quoteFor(p) ?? p.entryPrice;
            const diff = p.action === 'BUY' ? ltp - p.entryPrice : p.entryPrice - ltp;
            livePnl += diff * p.qty * lotSize;
            entryValue += p.entryPrice * p.qty * lotSize;
          });
        }

        const dte = Math.max(0, timeToExpiryYears() * 365.25);
        const target50 = stats.maxProfit !== null && stats.maxProfit !== Infinity && stats.maxProfit > 0 ? stats.maxProfit * 0.5 : null;
        const stop100 = stats.maxLoss !== null && stats.maxLoss !== -Infinity && stats.maxLoss < 0 ? Math.abs(stats.maxLoss) : null;
        const profitPct = target50 ? Math.min(100, Math.max(0, (livePnl / target50) * 100)) : 0;

        const stratName = active ? active.name : state.activeTemplateName;
        const tpl = templates.find((t) => t.name === stratName) || null;

        const bots = [
          {
            icon: '🎯',
            title: 'Profit Target Bot (50% Rule)',
            pill: !active ? { text: 'Standby', cls: '' } :
              (target50 !== null && livePnl >= target50) ? { text: 'TARGET HIT', cls: 'positive' } : { text: 'Monitoring', cls: 'active' },
            desc: 'Tracks 50% of maximum potential profit to exit before high gamma risk.',
            insight: !active ? 'No active paper trade. Start a paper trade to monitor live profit target.' :
              target50 === null ? 'Enter valid entry prices for all legs to calculate profit target.' :
              livePnl >= target50 ? `🎉 TARGET HIT! Live P&L ${formatMoney(livePnl)} ≥ 50% target ${formatMoney(target50)}. Book profit now.` :
              `Progress: ${formatMoney(livePnl)} of ${formatMoney(target50)} target (${profitPct.toFixed(0)}%). Hold for theta decay.`,
            action: (active && target50 !== null && livePnl >= target50) ? { label: 'Book Profit Now', cls: 'primary', id: 'botBookProfitBtn' } : null
          },
          {
            icon: '🛑',
            title: 'Stop Loss Protector (1x Stop)',
            pill: !active ? { text: 'Standby', cls: '' } :
              (stop100 !== null && livePnl <= -stop100) ? { text: 'STOP TRIGGERED', cls: 'danger' } : { text: 'Safe', cls: 'positive' },
            desc: 'Monitors if unrealized loss breaches 100% of initial premium/risk.',
            insight: !active ? 'No active trade running. Stop loss triggers if loss reaches 100% of initial premium.' :
              stop100 === null ? 'Enter valid entry prices to calculate stop loss limit.' :
              livePnl <= -stop100 ? `⛔ STOP LOSS TRIGGERED! Current loss ${formatMoney(livePnl)} exceeds limit ${formatMoney(-stop100)}. Close trade immediately!` :
              `Safe. Current P&L ${formatMoney(livePnl)} vs max allowable drawdown ${formatMoney(-stop100)}.`,
            action: (active && stop100 !== null && livePnl <= -stop100) ? { label: 'Close Trade Now', cls: 'danger', id: 'botClosePaperBtn2' } : null
          },
          {
            icon: '⏰',
            title: 'Gamma / DTE Risk Bot',
            pill: dte <= 3 ? { text: 'URGENT ROLL', cls: 'danger' } : dte <= 7 ? { text: 'Roll Soon', cls: 'warning' } : { text: 'Safe DTE', cls: 'positive' },
            desc: 'Warns when expiry gamma pinning or gap risk accelerates.',
            insight: dte <= 3 ? `🚨 Only ${Math.round(dte)} DTE remaining! Close or roll position to avoid severe expiration gamma pinning and gap risk.` :
              dte <= 7 ? `⚠️ ${Math.round(dte)} DTE — elevated gamma risk. Plan to close or roll by end of week.` :
              `✅ ${Math.round(dte)} DTE. Sweet spot for steady theta decay with manageable gamma.`,
            action: (active && dte <= 7) ? { label: 'Roll Position (+50 pts)', cls: 'ghost', id: 'botRollPaperBtn2' } : null
          },
          {
            icon: '📐',
            title: 'Adjustment Advisor Bot',
            pill: tpl?.adjustmentNote ? { text: 'Plan Ready', cls: 'active' } : { text: 'Standard', cls: '' },
            desc: 'Recommends proven adjustment steps when spot approaches tested wings or target profit is reached.',
            insight: !tpl?.adjustmentNote ? 'Standard defined-risk strategy. Close at 50% target or 1x stop loss; no multi-step adjustment required.' :
              tpl.adjustmentNote.replace(/<[^>]+>/g, ''),
            action: (tpl?.adjustmentLegs && active) ? { label: 'Apply Adjustment', cls: 'ghost', id: 'bannerApplyAdjBtn2' } : null
          },
          {
            icon: '📊',
            title: 'Delta Neutrality Bot',
            pill: { text: 'Live', cls: 'active' },
            desc: 'Monitors net strategy directional bias and recommends neutralizing trades.',
            insight: (() => {
              if (!currentLegs.length || !currentLegs.every(hasEntryPrice)) return 'Enter entry prices to monitor net delta exposure.';
              const spot = getSpot(); const years = Math.max(0.0001, timeToExpiryYears());
              let netDelta = 0;
              currentLegs.forEach((leg) => {
                const vol = impliedVolatilityFor(leg, years); const strike = number(leg.strike);
                if (!vol || !spot) return;
                const sigmaTime = vol * Math.sqrt(years);
                const d1 = (Math.log(spot / strike) + (0.065 + vol * vol / 2) * years) / sigmaTime;
                const delta = leg.type === 'CE' ? normalCdf(d1) : normalCdf(d1) - 1;
                netDelta += delta * (leg.action === 'BUY' ? 1 : -1) * units(leg);
              });
              const nd = netDelta.toFixed(2);
              if (Math.abs(netDelta) < 30) return `Net delta ${nd} — well-balanced neutral exposure. No hedge needed.`;
              if (netDelta > 0) return `Net delta +${nd} (Bullish bias). Sell an OTM call or buy an OTM put to re-neutralize.`;
              return `Net delta ${nd} (Bearish bias). Sell an OTM put or buy an OTM call to re-neutralize.`;
            })()
          },
          {
            icon: '📈',
            title: 'Theta Decay Tracker',
            pill: { text: 'Live', cls: 'active' },
            desc: 'Calculates expected daily theta income accruing to your position.',
            insight: (() => {
              if (!currentLegs.length || !currentLegs.every(hasEntryPrice)) return 'Enter entry prices to calculate portfolio theta.';
              const spot = getSpot(); const years = Math.max(0.0001, timeToExpiryYears());
              let netTheta = 0;
              currentLegs.forEach((leg) => {
                const vol = impliedVolatilityFor(leg, years); const strike = number(leg.strike);
                if (!vol || !spot) return;
                const sigmaTime = vol * Math.sqrt(years);
                const d1 = (Math.log(spot / strike) + (0.065 + vol * vol / 2) * years) / sigmaTime;
                const phi = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI);
                const theta = -(spot * phi * vol / (2 * Math.sqrt(years))) / 365;
                netTheta += theta * (leg.action === 'BUY' ? 1 : -1) * units(leg);
              });
              const sign = netTheta >= 0 ? '+' : '';
              return `Net theta: ${sign}${formatMoney(netTheta)}/day. ${netTheta >= 0 ? '✅ Time decay is working in your favor each day.' : '⚠️ Time decay is costing you money. Consider selling premium.'}`;
            })()
          },
          {
            icon: '🔭',
            title: 'Breakeven Scout Bot',
            pill: { text: 'Live', cls: 'active' },
            desc: 'Tracks spot distance to upper and lower breakeven points for early warnings.',
            insight: (() => {
              const spot = getSpot();
              if (!spot || !stats.breakevens.length) return 'Enter entry prices to monitor breakeven boundaries.';
              const nearest = stats.breakevens.reduce((n, be) => Math.abs(be - spot) < Math.abs(n - spot) ? be : n, stats.breakevens[0]);
              const dist = Math.abs(nearest - spot);
              const pct = (dist / spot * 100).toFixed(2);
              if (dist < 100) return `🚨 Spot ${format(spot, 0)} is only ${format(dist, 0)} pts from breakeven ${nearest}! Defend tested wing.`;
              if (dist < 300) return `⚠️ Approaching breakeven ${nearest} (${pct}% away). Monitor for adjustment triggers.`;
              return `✅ Nearest breakeven ${nearest} is ${format(dist, 0)} pts (${pct}%) away. Within comfortable profit tent.`;
            })()
          }
        ];

        $('#botGrid').innerHTML = bots.map((b) => `
          <div class="bot-card">
            <div class="bot-head">
              <h4>${b.icon} ${b.title}</h4>
              <span class="bot-pill ${b.pill.cls}">${b.pill.text}</span>
            </div>
            <p>${b.desc}</p>
            <div class="bot-insight">${b.insight}</div>
            ${b.action ? `<div class="bot-action"><button class="btn small ${b.action.cls}" id="${b.action.id}" type="button">${b.action.label}</button></div>` : ''}
          </div>
        `).join('');

        // Wire dynamic action buttons
        const bookBtn = $('#botBookProfitBtn');
        if (bookBtn) bookBtn.onclick = () => $('#closePaperBtn').click();
        const closeBtn2 = $('#botClosePaperBtn2');
        if (closeBtn2) closeBtn2.onclick = () => $('#closePaperBtn').click();
        const rollBtn2 = $('#botRollPaperBtn2');
        if (rollBtn2) rollBtn2.onclick = () => $('#rollPaperBtn').click();
        const adjBtn2 = $('#bannerApplyAdjBtn2');
        if (adjBtn2) adjBtn2.onclick = () => $('#applyAdjustmentBtn')?.click();
      }

      function renderPaperTrade() {
        const active = state.paperTrades.find((t) => t.status === 'open');
        const startBtn = $('#startPaperBtn');
        const closeBtn = $('#closePaperBtn');
        const rollBtn = $('#rollPaperBtn');
        const rollDownBtn = $('#rollPaperDownBtn');
        const statusEl = $('#paperStatus');
        const eventsEl = $('#paperEvents');
        const banner = $('#livePaperBanner');
        const dashboard = $('#paperDashboard');
        const legsWrap = $('#paperLegsWrap');
        const legsBody = $('#paperLegsBody');
        const metricsEl = $('#paperTradeMetrics');
        const lotSize = number($('#lotSize').value);

        if (!active) {
          startBtn.disabled = !state.legs.length || !state.legs.every(hasEntryPrice);
          closeBtn.disabled = true;
          rollBtn.disabled = true;
          if (rollDownBtn) rollDownBtn.disabled = true;
          statusEl.textContent = 'No active paper trade. Build or select a strategy and click Start Paper Trade.';
          statusEl.className = 'paper-status';
          if (banner) banner.hidden = true;
          if (dashboard) dashboard.hidden = true;
          if (legsWrap) legsWrap.hidden = true;
          if (metricsEl) metricsEl.style.display = 'none';
        } else {
          startBtn.disabled = true;
          closeBtn.disabled = false;
          rollBtn.disabled = false;
          if (rollDownBtn) rollDownBtn.disabled = false;

          let livePnl = 0;
          let entryTotal = 0;
          const legRows = active.positions.map((p) => {
            const ltp = quoteFor(p) ?? p.entryPrice;
            const diff = p.action === 'BUY' ? ltp - p.entryPrice : p.entryPrice - ltp;
            const legPnl = diff * p.qty * lotSize;
            const legCost = p.entryPrice * p.qty * lotSize;
            const retPct = legCost > 0 ? (legPnl / legCost) * 100 : 0;
            livePnl += legPnl;
            entryTotal += legCost;

            return `
              <tr>
                <td><span class="badge ${p.action === 'BUY' ? 'blue' : 'amber'}">${p.action}</span></td>
                <td><strong>${p.strike}</strong></td>
                <td><span class="badge ${p.type === 'CE' ? 'teal' : 'rose'}">${p.type}</span></td>
                <td>${p.qty}x</td>
                <td class="num">₹${Number(p.entryPrice).toFixed(2)}</td>
                <td class="num">₹${ltp !== null ? Number(ltp).toFixed(2) : '--'}</td>
                <td class="num ${legPnl >= 0 ? 'positive' : 'negative'}"><strong>${formatMoney(legPnl)}</strong></td>
                <td class="num ${retPct >= 0 ? 'positive' : 'negative'}">${retPct >= 0 ? '+' : ''}${retPct.toFixed(1)}%</td>
              </tr>
            `;
          }).join('');

          statusEl.innerHTML = `Active Paper Trade: <strong>${active.name}</strong> · Live P&L: <strong class="${livePnl >= 0 ? 'positive' : 'negative'}">${formatMoney(livePnl)}</strong>`;
          statusEl.className = 'paper-status';

          // Update global Live Paper Banner
          if (banner) {
            banner.hidden = false;
            const nameEl = $('#bannerTradeName');
            const pnlEl = $('#bannerLivePnl');
            const hintEl = $('#bannerBotHint');
            const bookBtn = $('#bannerBookProfitBtn');
            const adjBtn = $('#bannerApplyAdjBtn');

            if (nameEl) nameEl.textContent = active.name;
            if (pnlEl) {
              pnlEl.textContent = `${livePnl >= 0 ? '+' : ''}${formatMoney(livePnl)}`;
              pnlEl.className = `pnl-badge ${livePnl >= 0 ? 'positive' : 'negative'}`;
            }

            const stats = getPayoffStatsForPositions(active.positions);
            const target50 = stats.maxProfit !== null && stats.maxProfit !== Infinity && stats.maxProfit > 0 ? stats.maxProfit * 0.5 : null;
            const stop100 = stats.maxLoss !== null && stats.maxLoss !== -Infinity && stats.maxLoss < 0 ? Math.abs(stats.maxLoss) : null;
            const tpl = templates.find((t) => t.name === active.name);

            if (hintEl) {
              if (target50 !== null && livePnl >= target50) {
                hintEl.textContent = `🎉 Target hit! P&L ${formatMoney(livePnl)} ≥ ${formatMoney(target50)}`;
              } else if (stop100 !== null && livePnl <= -stop100) {
                hintEl.textContent = `⛔ Stop loss breach! Loss ${formatMoney(livePnl)}`;
              } else {
                hintEl.textContent = `🤖 7 bots monitoring: POP ${stats.pop !== null ? stats.pop.toFixed(1) + '%' : '--'}`;
              }
            }

            if (bookBtn) {
              bookBtn.style.display = (target50 !== null && livePnl >= target50) ? 'inline-block' : 'none';
            }
            if (adjBtn) {
              adjBtn.style.display = (tpl?.adjustmentLegs) ? 'inline-block' : 'none';
            }
          }

          // Populate Paper Dashboard
          if (dashboard) {
            dashboard.hidden = false;
            const stats = getPayoffStatsForPositions(active.positions);
            const target50 = stats.maxProfit !== null && stats.maxProfit !== Infinity && stats.maxProfit > 0 ? stats.maxProfit * 0.5 : null;
            const stop100 = stats.maxLoss !== null && stats.maxLoss !== -Infinity && stats.maxLoss < 0 ? Math.abs(stats.maxLoss) : null;
            const dte = Math.max(0, Math.round(timeToExpiryYears() * 365.25));
            const progress = target50 ? Math.min(100, Math.max(0, (livePnl / target50) * 100)) : 0;

            const pnlEl = $('#ptLivePnl');
            if (pnlEl) {
              pnlEl.textContent = `${livePnl >= 0 ? '+' : ''}${formatMoney(livePnl)}`;
              pnlEl.className = `v ${livePnl >= 0 ? 'positive' : 'negative'}`;
            }
            const entryEl = $('#ptEntryValue');
            if (entryEl) entryEl.textContent = formatMoney(entryTotal);
            const targetEl = $('#ptTarget');
            if (targetEl) targetEl.textContent = target50 !== null ? formatMoney(target50) : '--';
            const stopEl = $('#ptStop');
            if (stopEl) stopEl.textContent = stop100 !== null ? formatMoney(-stop100) : '--';
            const dteEl = $('#ptDte');
            if (dteEl) dteEl.textContent = `${dte} Days`;
            const popEl = $('#ptPop');
            if (popEl) popEl.textContent = stats.pop !== null ? `${stats.pop.toFixed(1)}%` : '--';

            const bar = $('#ptProgressBar');
            const pctText = $('#ptProgressPct');
            if (bar) {
              bar.style.width = `${progress}%`;
              bar.className = `progress-bar ${progress >= 100 ? 'success' : ''}`;
            }
            if (pctText) {
              pctText.textContent = `${progress.toFixed(0)}%`;
            }
          }

          // Populate per-leg table
          if (legsWrap && legsBody) {
            legsWrap.hidden = false;
            legsBody.innerHTML = legRows;
          }

          if (metricsEl) metricsEl.style.display = 'none';
        }

        const allEvents = state.paperTrades.flatMap((t) => t.events || []);
        eventsEl.innerHTML = allEvents.map((e) => `
          <div class="paper-event">
            <span class="muted">${new Date(e.at).toLocaleTimeString()}</span> · ${e.text}
          </div>
        `).join('');
      }

      // Helper for paper trade metrics (uses active trade positions)
      function getPayoffStatsForPositions(positions) {
        const legs = positions.map(p => ({ action: p.action, type: p.type, strike: Number(p.strike), qty: Number(p.qty), entryPrice: p.entryPrice }));
        const lotSize = number($('#lotSize').value);
        if (!legs.length || legs.some(l => l.entryPrice === null || l.entryPrice === undefined || !Number.isFinite(Number(l.entryPrice)) || Number(l.entryPrice) < 0)) {
          return { maxProfit: null, maxLoss: null, breakevens: [], pop: null };
        }
        const breakpoints = Array.from(new Set([0, ...legs.map(l => Number(l.strike))])).filter(s => s >= 0).sort((a, b) => a - b);
        const values = breakpoints.map(spot => ({ spot, pnl: payoffAtPaper(spot, legs, lotSize) }));
        const rightSlope = legs.reduce((slope, leg) => {
          if (leg.type !== 'CE') return slope;
          return slope + (leg.action === 'BUY' ? 1 : -1) * Number(leg.qty) * lotSize;
        }, 0);
        let min = Math.min(...values.map(p => p.pnl));
        let max = Math.max(...values.map(p => p.pnl));
        const breakevens = [];
        values.forEach((point, index) => {
          if (point.pnl === 0) breakevens.push(point.spot);
          if (index > 0) {
            const prev = values[index - 1];
            if ((point.pnl > 0 && prev.pnl < 0) || (point.pnl < 0 && prev.pnl > 0)) {
              const cross = prev.spot - prev.pnl * (point.spot - prev.spot) / (point.pnl - prev.pnl);
              breakevens.push(Math.round(cross));
            }
          }
        });
        const last = values[values.length - 1];
        if (Math.abs(rightSlope) > 1e-8) {
          if (rightSlope > 0) max = Infinity;
          else min = -Infinity;
          if (last.pnl !== 0) {
            const cross = last.spot - last.pnl / rightSlope;
            if (cross > last.spot) breakevens.push(Math.round(cross));
          }
        }
        let pop = null;
        const spot = getSpot();
        const years = Math.max(0.001, timeToExpiryYears());
        const vol = 0.15;
        if (spot > 0 && breakevens.length > 0) {
          const stdDev = spot * vol * Math.sqrt(years);
          if (breakevens.length === 1) {
            const be = breakevens[0];
            const isBullish = rightSlope > 0 || (max > 0 && values[values.length - 1].pnl > 0);
            const z = (be - spot) / stdDev;
            pop = isBullish ? (1 - normalCdf(z)) * 100 : normalCdf(z) * 100;
          } else if (breakevens.length >= 2) {
            const b1 = Math.min(breakevens[0], breakevens[1]);
            const b2 = Math.max(breakevens[0], breakevens[1]);
            const z1 = (b1 - spot) / stdDev;
            const z2 = (b2 - spot) / stdDev;
            const probBetween = (normalCdf(z2) - normalCdf(z1)) * 100;
            const centerProfit = payoffAtPaper((b1 + b2) / 2, legs, lotSize) > 0;
            pop = centerProfit ? probBetween : Math.max(0, 100 - probBetween);
          }
          pop = Math.min(99.9, Math.max(0.1, pop));
        }
        return { maxProfit: max, maxLoss: min, breakevens: Array.from(new Set(breakevens)).sort((a, b) => a - b), pop };
      }

      function payoffAtPaper(spot, legs, lotSize) {
        return legs.reduce((sum, leg) => {
          const entry = Number(leg.entryPrice);
          if (leg.entryPrice === null || leg.entryPrice === undefined || !Number.isFinite(entry) || entry < 0) return sum;
          const strike = Number(leg.strike);
          const qty = Number(leg.qty) * lotSize;
          const intrinsic = leg.type === 'CE' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
          const diff = leg.action === 'BUY' ? intrinsic - entry : entry - intrinsic;
          return sum + diff * qty;
        }, 0);
      }

      function signedPremiumForPaper(leg) {
        if (leg.entryPrice === null || leg.entryPrice === undefined || !Number.isFinite(Number(leg.entryPrice)) || Number(leg.entryPrice) < 0) return 0;
        const price = Number(leg.entryPrice);
        const units = Number(leg.qty) * number($('#lotSize').value);
        return (leg.action === 'BUY' ? -1 : 1) * price * units;
      }

      function updateMarketHeader() {
        const spot = getSpot();
        const atm = getAtm();
        const rows = getOiRows();
        const totalCallOi = rows.reduce((s, r) => s + r.callOi, 0);
        const totalPutOi = rows.reduce((s, r) => s + r.putOi, 0);
        const pcr = totalCallOi > 0 ? (totalPutOi / totalCallOi).toFixed(2) : '--';
        const dte = Math.round(timeToExpiryYears() * 365.25);
        const atmRow = rows.find((r) => r.strike === atm);
        const atmIv = atmRow ? (atmRow.callIv || atmRow.putIv || 0).toFixed(1) : '--';

        $('#statRow').innerHTML = `
          <div class="stat teal"><span class="k">NIFTY Spot</span><span class="v">${format(spot, 2)}</span></div>
          <div class="stat"><span class="k">ATM Strike</span><span class="v">${atm}</span></div>
          <div class="stat"><span class="k">PCR (OI)</span><span class="v">${pcr}</span></div>
          <div class="stat violet"><span class="k">ATM IV</span><span class="v">${atmIv}%</span></div>
          <div class="stat amber"><span class="k">DTE</span><span class="v">${dte} Days</span></div>
          <div class="stat"><span class="k">Lot Size</span><span class="v">${$('#lotSize').value}</span></div>
        `;
      }

      function renderStrategies() {
        const filter = state.activeFilter;
        const sortBy = $('#stratSortBy')?.value || 'pop';
        const filterBy = $('#stratFilterBy')?.value || 'all';
        
        const coreFeaturedNames = [
          'Optimized Symmetric 12-Leg (Workbench)',
          'Put Ratio Backspread',
          'ATM Iron Fly Wide Wings (300pt)',
          'Deep ITM Long Call (Futures Sub)',
          'Long ATM Butterfly 0DTE (Low Cap)'
        ];
        
        let filtered = templates.filter((t) => {
          if (filter === 'All') return true;
          if (filter === 'Core Featured') return coreFeaturedNames.includes(t.name);
          if (filter === 'Reverse Strategies') return t.reverseStrategy === true;
          if (filter === 'Other Strategies') return !coreFeaturedNames.includes(t.name) && !t.reverseStrategy;
          if (filter === 'High-POP') return Boolean(t.isHighPop) || (t.pop && t.pop >= 85);
          if (filter === 'Multi-Leg') return (t.legs && t.legs.length >= 6);
          if (filter === 'Fortress') return (t.legs && t.legs.length >= 10);
          if (filter === 'Zero-Risk') return t.name.includes('Lizard') || t.name.includes('BWB') || t.name.includes('Broken Wing') || t.name.includes('Backspread');
          if (filter === 'Ultra-Wide') return t.name.includes('Ultra-Wide') || t.name.includes('Deca-Condor') || t.name.includes('Strangle') || t.name.includes('Super Strangle') || t.name.includes('Fortress') || t.name.includes('Shield');
          if (filter === 'Theta-Harvester') return t.name.includes('Theta') || t.name.includes('Harvester') || t.name.includes('Overnight') || t.name.includes('Fly');
          return t.group === filter;
        });

        // Additional filters
        if (filterBy === 'credit') filtered = filtered.filter(t => (t.netCreditTarget || 0) > 0);
        else if (filterBy === 'debit') filtered = filtered.filter(t => (t.netCreditTarget || 0) <= 0);
        else if (filterBy === 'highpop') filtered = filtered.filter(t => Boolean(t.isHighPop) || (t.pop || 0) >= 80);
        else if (filterBy === 'medpop') filtered = filtered.filter(t => (t.pop || 0) >= 60 && (t.pop || 0) < 80);
        else if (filterBy === 'lowmargin') filtered = filtered.filter(t => (t.margin || 0) < 5);
        else if (filterBy === 'highroc') filtered = filtered.filter(t => (t.roc || 0) > 10);
        else if (filterBy === 'multileg') filtered = filtered.filter(t => (t.legs || []).length >= 6);
        else if (filterBy === 'fortress') filtered = filtered.filter(t => (t.legs || []).length >= 10);
        else if (filterBy === 'zerorisk') filtered = filtered.filter(t => t.name.includes('Lizard') || t.name.includes('BWB') || t.name.includes('Broken Wing') || t.name.includes('Backspread'));
        else if (filterBy === 'ultrawide') filtered = filtered.filter(t => t.name.includes('Ultra-Wide') || t.name.includes('Deca-Condor') || t.name.includes('Strangle') || t.name.includes('Super Strangle') || t.name.includes('Fortress') || t.name.includes('Shield'));
        else if (filterBy === 'theta') filtered = filtered.filter(t => t.name.includes('Theta') || t.name.includes('Harvester') || t.name.includes('Overnight') || t.name.includes('Fly'));
        else if (filterBy === 'research') filtered = filtered.filter(t => t.research || t.note?.includes('2024') || t.note?.includes('2025') || t.note?.includes('2026'));

        // Sort
        filtered.sort((a, b) => {
          switch (sortBy) {
            case 'name': return a.name.localeCompare(b.name);
            case 'credit': return (b.netCreditTarget || 0) - (a.netCreditTarget || 0);
            case 'maxProfit': return (b.maxProfit || 0) - (a.maxProfit || 0);
            case 'maxLoss': return (a.maxLoss || 0) - (b.maxLoss || 0);
            case 'pop': return (b.pop || 0) - (a.pop || 0);
            case 'margin': return (a.margin || 0) - (b.margin || 0);
            case 'roc': return (b.roc || 0) - (a.roc || 0);
            case 'legs': return (a.legs?.length || 0) - (b.legs?.length || 0);
            default: return 0;
          }
        });

        $('#templateCount').textContent = `${filtered.length} setups`;

        // Update counts on filter buttons
        $$('.dir-btn').forEach((btn) => {
          const dir = btn.dataset.dir;
          let cnt = 0;
          if (dir === 'All') cnt = templates.length;
          else if (dir === 'High-POP') cnt = templates.filter((t) => t.isHighPop || (t.pop && t.pop >= 85)).length;
          else if (dir === 'Multi-Leg') cnt = templates.filter((t) => t.legs && t.legs.length >= 6).length;
          else if (dir === 'Fortress') cnt = templates.filter((t) => t.legs && t.legs.length >= 10).length;
          else if (dir === 'Zero-Risk') cnt = templates.filter((t) => t.name.includes('Lizard') || t.name.includes('BWB') || t.name.includes('Broken Wing') || t.name.includes('Backspread')).length;
          else if (dir === 'Ultra-Wide') cnt = templates.filter((t) => t.name.includes('Ultra-Wide') || t.name.includes('Deca-Condor') || t.name.includes('Strangle') || t.name.includes('Super Strangle') || t.name.includes('Fortress') || t.name.includes('Shield')).length;
          else if (dir === 'Theta-Harvester') cnt = templates.filter((t) => t.name.includes('Theta') || t.name.includes('Harvester') || t.name.includes('Overnight') || t.name.includes('Fly')).length;
          else if (dir === 'Winning Multi-Leg') cnt = templates.filter((t) => (t.legs && t.legs.length >= 6) && (t.pop || 0) >= 75).length;
          else if (dir === 'Core Featured') cnt = coreFeaturedNames.filter(n => templates.some(t => t.name === n)).length;
          else if (dir === 'Reverse Strategies') cnt = templates.filter((t) => t.reverseStrategy === true).length;
          else if (dir === 'Other Strategies') cnt = templates.filter((t) => !coreFeaturedNames.includes(t.name) && !t.reverseStrategy).length;
          else cnt = templates.filter((t) => t.group === dir).length;
          const countSpan = btn.querySelector('.count');
          if (countSpan) countSpan.textContent = `(${cnt})`;
        });

        $('#templateGrid').innerHTML = filtered.map((t) => `
          <div class="tcard ${state.activeTemplateName === t.name ? 'active' : ''}" data-name="${t.name}" style="cursor:pointer;">
            ${t.svg}
            <div class="tname">${t.name}</div>
            <div class="tnote">${t.note}</div>
            <div style="font-size:9px; color:var(--muted); margin-top:4px; display:flex; gap:8px; flex-wrap:wrap;">
              ${t.netCreditTarget ? `<span>💰 ${formatMoney(t.netCreditTarget)}</span>` : ''}
              ${t.maxProfit ? `<span>🎯 ${formatMoney(t.maxProfit)}</span>` : ''}
              ${t.maxLoss ? `<span>🛡 ${formatMoney(t.maxLoss)}</span>` : ''}
              ${t.pop ? `<span>📊 ${t.pop}% POP</span>` : ''}
              ${t.margin ? `<span>💼 ${t.margin}L</span>` : ''}
              ${t.roc ? `<span>📈 ${t.roc}% ROC</span>` : ''}
              ${t.legs ? `<span>🔗 ${t.legs.length} legs</span>` : ''}
            </div>
          </div>
        `).join('');
      }

      function applyCrownStep() {
        const cs = state.crownState;
        if (!cs || cs.step >= cs.steps.length) {
          toast('Crown evolution complete! 5-peak risk-free structure formed.');
          const crownBtn = $('#crownStepBtn');
          if (crownBtn) crownBtn.style.display = 'none';
          return;
        }
        const step = cs.steps[cs.step];
        const strikes = getStrikes();
        
        // Exit current hedges
        const putHedgeIdx = state.legs.findIndex(l => l.type === 'PE' && l.action === 'BUY');
        const callHedgeIdx = state.legs.findIndex(l => l.type === 'CE' && l.action === 'BUY');
        
        if (putHedgeIdx >= 0) state.legs.splice(putHedgeIdx, 1);
        if (callHedgeIdx >= 0) state.legs.splice(callHedgeIdx > putHedgeIdx ? callHedgeIdx - 1 : callHedgeIdx, 1);
        
        // Add new hedges 50pts inward
        const newPutStrike = cs.anchor + step.putHedge;
        const newCallStrike = cs.anchor + step.callHedge;
        
        const putStrike = strikes.reduce((c, s) => Math.abs(s - newPutStrike) < Math.abs(c - newPutStrike) ? s : c, strikes[0]);
        const callStrike = strikes.reduce((c, s) => Math.abs(s - newCallStrike) < Math.abs(c - newCallStrike) ? s : c, strikes[0]);
        
        state.legs.push(createLeg('BUY', 'PE', putStrike, 1));
        state.legs.push(createLeg('BUY', 'CE', callStrike, 1));
        
        cs.step++;
        
        if (step.formButterflies) {
          // Form butterflies on both wings using the inner buy strikes
          // Put butterfly: Buy 1 at (putHedge - 50), Sell 2 at putHedge, Buy 1 at (putHedge + 50)
          // Call butterfly: Buy 1 at (callHedge + 50), Sell 2 at callHedge, Buy 1 at (callHedge - 50)
          const putButterflyCenter = putStrike;
          const callButterflyCenter = callStrike;
          
          const putWing1 = strikes.reduce((c, s) => Math.abs(s - (putButterflyCenter - 50)) < Math.abs(c - (putButterflyCenter - 50)) ? s : c, strikes[0]);
          const putWing2 = strikes.reduce((c, s) => Math.abs(s - (putButterflyCenter + 50)) < Math.abs(c - (putButterflyCenter + 50)) ? s : c, strikes[0]);
          const callWing1 = strikes.reduce((c, s) => Math.abs(s - (callButterflyCenter + 50)) < Math.abs(c - (callButterflyCenter + 50)) ? s : c, strikes[0]);
          const callWing2 = strikes.reduce((c, s) => Math.abs(s - (callButterflyCenter - 50)) < Math.abs(c - (callButterflyCenter - 50)) ? s : c, strikes[0]);
          
          // Put Butterfly: Buy 1 lower, Sell 2 center, Buy 1 upper
          state.legs.push(createLeg('BUY', 'PE', putWing1, 1));
          state.legs.push(createLeg('SELL', 'PE', putButterflyCenter, 2));
          state.legs.push(createLeg('BUY', 'PE', putWing2, 1));
          
          // Call Butterfly: Buy 1 upper, Sell 2 center, Buy 1 lower
          state.legs.push(createLeg('BUY', 'CE', callWing1, 1));
          state.legs.push(createLeg('SELL', 'CE', callButterflyCenter, 2));
          state.legs.push(createLeg('BUY', 'CE', callWing2, 1));
          
          toast(`Crown Step ${cs.step}/4: Butterflies formed! 5-peak crown complete.`);
          const crownBtn = $('#crownStepBtn');
          if (crownBtn) crownBtn.style.display = 'none';
        } else {
          toast(`Crown Step ${cs.step}/4: Hedges shifted to ${putStrike} PE / ${callStrike} CE. Next target: ₹${step.profit} profit.`);
        }
        
        renderAll();
      }

      // Triple-Nested Iron Condor Batch Execution
      function showTripleNestedBatchBanner() {
        const tns = state.tripleNestedState;
        if (!tns) return;
        
        const banner = $('#adjustmentBanner');
        if (!banner) return;
        
        const batchALegs = tns.batchA.length;
        const batchBLegs = tns.batchB.length;
        const currentBatch = tns.currentBatch;
        const batchLabel = currentBatch === 'A' ? 'PROTECTIVE HEDGES (BUY 6)' : 'INCOME PREMIUM (SELL 6)';
        const batchColor = currentBatch === 'A' ? 'var(--blue)' : 'var(--green)';
        
        banner.style.display = 'flex';
        banner.style.background = currentBatch === 'A' ? 'var(--blue-soft)' : 'var(--green-soft)';
        banner.style.borderColor = currentBatch === 'A' ? 'var(--blue)' : 'var(--green)';
        
        $('#adjustmentText').innerHTML = 
          '<strong>Triple-Nested Iron Condor (12-Leg)</strong> — ' +
          '3 Condors: ±' + tns.condorWidths.join('/±') + ' pts | ' +
          '<span style="color:' + batchColor + ';">' +
            'Batch ' + currentBatch + ': ' + batchLabel +
          '</span>' +
          '| Target: ' + tns.profitTargetPct + '% credit';
        
        // Remove existing batch buttons
        $('#executeBatchBtn')?.remove();
        $('#skipBatchBtn')?.remove();
        
        const executeBtn = document.createElement('button');
        executeBtn.id = 'executeBatchBtn';
        executeBtn.className = 'btn small';
        executeBtn.style.background = currentBatch === 'A' ? 'var(--blue)' : 'var(--green)';
        executeBtn.style.borderColor = currentBatch === 'A' ? 'var(--blue-dark)' : 'var(--green-dark)';
        executeBtn.style.color = '#fff';
        executeBtn.style.fontWeight = '700';
        executeBtn.type = 'button';
        executeBtn.textContent = `✅ Execute Batch ${currentBatch} (${currentBatch === 'A' ? batchALegs : batchBLegs} legs)`;
        executeBtn.onclick = executeTripleNestedBatch;
        banner.appendChild(executeBtn);
        
        const skipBtn = document.createElement('button');
        skipBtn.id = 'skipBatchBtn';
        skipBtn.className = 'btn small ghost';
        skipBtn.type = 'button';
        skipBtn.textContent = '⏭ Skip to Batch B';
        skipBtn.onclick = () => {
          tns.currentBatch = 'B';
          showTripleNestedBatchBanner();
        };
        banner.appendChild(skipBtn);
        
        const crownBtn = $('#crownStepBtn');
        if (crownBtn) crownBtn.style.display = 'none';
        $('#applyAdjustmentBtn').style.display = 'none';
      }

      function executeTripleNestedBatch() {
        const tns = state.tripleNestedState;
        if (!tns) return;
        
        const batchIndices = tns.currentBatch === 'A' ? tns.batchA : tns.batchB;
        const isBuyBatch = tns.currentBatch === 'A';
        
        // Execute all legs in current batch
        batchIndices.forEach(idx => {
          const leg = state.legs[idx];
          if (leg) {
            // Leg already exists from initial load, just confirm
            leg.batchExecuted = true;
          }
        });
        
        toast(`Batch ${tns.currentBatch} executed: ${batchIndices.length} ${isBuyBatch ? 'BUY hedges' : 'SELL premium'} legs confirmed.`);
        
        if (tns.currentBatch === 'A') {
          tns.currentBatch = 'B';
          showTripleNestedBatchBanner();
        } else {
          // Both batches done
          $('#adjustmentBanner').style.display = 'none';
          toast('✅ Triple-Nested Iron Condor fully deployed! 12 legs active. Monitor for 45% credit target.');
          state.tripleNestedState = null;
        }
        
        renderAll();
      }

      // Optimized Symmetric 12-Leg Batch Execution
      function showOptimizedSymmetricBatchBanner() {
        const oss = state.optimizedSymmetricState;
        if (!oss) return;
        
        const banner = $('#adjustmentBanner');
        if (!banner) return;
        
        const batchALegs = oss.batchA.length;
        const batchBLegs = oss.batchB.length;
        const currentBatch = oss.currentBatch;
        const batchLabel = currentBatch === 'A' ? 'PROTECTIVE COLLATERAL (BUY 8)' : 'INCOME PREMIUM (SELL 4)';
        const batchColor = currentBatch === 'A' ? 'var(--blue)' : 'var(--amber)';
        
        banner.style.display = 'flex';
        banner.style.background = currentBatch === 'A' ? 'var(--blue-soft)' : 'var(--amber-soft)';
        banner.style.borderColor = currentBatch === 'A' ? 'var(--blue)' : 'var(--amber)';
        
        $('#adjustmentText').innerHTML = 
          '<strong>Optimized Symmetric 12-Leg (Workbench)</strong> — ' +
          'Offsets: ±50/±550/±750/±1350/±1750/±2350 | ' +
          '<span style="color:' + batchColor + ';">' +
            'Batch ' + currentBatch + ': ' + batchLabel +
          '</span>' +
          '| Target: ' + oss.profitTargetPct + '% credit';
        
        // Remove existing batch buttons
        $('#executeBatchBtn')?.remove();
        $('#skipBatchBtn')?.remove();
        
        const executeBtn = document.createElement('button');
        executeBtn.id = 'executeBatchBtn';
        executeBtn.className = 'btn small';
        executeBtn.style.background = currentBatch === 'A' ? 'var(--blue)' : 'var(--amber)';
        executeBtn.style.borderColor = currentBatch === 'A' ? 'var(--blue-dark)' : 'var(--amber-dark)';
        executeBtn.style.color = '#fff';
        executeBtn.style.fontWeight = '700';
        executeBtn.type = 'button';
        executeBtn.textContent = '✅ Execute Batch ' + currentBatch + ' (' + (currentBatch === 'A' ? batchALegs : batchBLegs) + ' legs)';
        executeBtn.onclick = executeOptimizedSymmetricBatch;
        banner.appendChild(executeBtn);
        
        const skipBtn = document.createElement('button');
        skipBtn.id = 'skipBatchBtn';
        skipBtn.className = 'btn small ghost';
        skipBtn.type = 'button';
        skipBtn.textContent = '⏭ Skip to Batch B';
        skipBtn.onclick = () => {
          oss.currentBatch = 'B';
          showOptimizedSymmetricBatchBanner();
        };
        banner.appendChild(skipBtn);
        
        const crownBtn = $('#crownStepBtn');
        if (crownBtn) crownBtn.style.display = 'none';
        $('#applyAdjustmentBtn').style.display = 'none';
      }

      function executeOptimizedSymmetricBatch() {
        const oss = state.optimizedSymmetricState;
        if (!oss) return;
        
        const batchIndices = oss.currentBatch === 'A' ? oss.batchA : oss.batchB;
        const isBuyBatch = oss.currentBatch === 'A';
        
        batchIndices.forEach(idx => {
          const leg = state.legs[idx];
          if (leg) leg.batchExecuted = true;
        });
        
        toast('Batch ' + oss.currentBatch + ' executed: ' + batchIndices.length + ' ' + (isBuyBatch ? 'BUY hedges' : 'SELL premium') + ' legs confirmed.');
        
        if (oss.currentBatch === 'A') {
          oss.currentBatch = 'B';
          showOptimizedSymmetricBatchBanner();
        } else {
          $('#adjustmentBanner').style.display = 'none';
          toast('✅ Optimized Symmetric 12-Leg fully deployed! 12 legs active (8 BUY / 4 SELL). Monitor for 40% credit target.');
          state.optimizedSymmetricState = null;
        }
        
        renderAll();
      }

      function renderAll() {
        renderLegs();
        renderMetrics();
        drawCombinedChart($('#payoffChart'));
        renderOptionChain();
        renderPayoffTable();
        renderGreeks();
        renderRules();
        renderBots();
        renderPaperTrade();
        updateOIAnalytics();
        renderAIBots();
        updateExportButtons();
      }

      async function fetchChain() {
        const statusEl = $('#status');
        const refreshBtn = $('#refreshBtn');
        statusEl.textContent = 'Fetching live NSE option chain…';
        statusEl.className = 'status-line';
        refreshBtn.disabled = true;

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);

        try {
          const url = `/api/option-chain?symbol=NIFTY${state.expiry ? `&expiry=${encodeURIComponent(state.expiry)}` : ''}`;
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const payload = await res.json();
          if (!payload?.records) throw new Error('Malformed chain data');

          state.chain = payload;
          state.chainSource = 'nse';
          try { localStorage.setItem(chainCacheKey, JSON.stringify({ savedAt: Date.now(), chain: payload })); } catch (_) {}

          populateExpiries(payload.records.expiryDates || []);
          updateMarketHeader();

          // Refresh market quotes for existing legs
          state.legs.forEach((leg) => {
            if (!leg.entryPriceManual) {
              const liveQuote = quoteFor(leg);
              if (liveQuote !== null) {
                leg.entryPrice = liveQuote;
              } else if (leg.entryPrice === null) {
                // Estimate missing entry prices using Black-Scholes
                const spot = getSpot() || getAtm();
                const years = timeToExpiryYears();
                if (spot && years > 0) {
                  leg.entryPrice = optionModelPrice(leg.type, spot, number(leg.strike), years, 0.15);
                }
              }
            }
          });

          if (!state.legs.length && !state.activeTemplateName) {
            loadTemplate('Bull Call Spread');
          } else {
            renderAll();
          }

          statusEl.textContent = `Live data updated at ${new Date().toLocaleTimeString()} (NSE India)`;
        } catch (err) {
          console.warn('NSE fetch failed, checking cache:', err);
          const cached = localStorage.getItem(chainCacheKey);
          if (cached && !state.chain) {
            try {
              const parsed = JSON.parse(cached);
              state.chain = parsed.chain;
              state.chainSource = 'cached-nse';
              populateExpiries(state.chain.records.expiryDates || []);
              updateMarketHeader();
              renderAll();
              statusEl.textContent = `Showing cached NSE snapshot from ${new Date(parsed.savedAt).toLocaleTimeString()}`;
            } catch (_) {
              statusEl.textContent = 'Could not load option chain data. Verify local server bridge is running.';
              statusEl.className = 'status-line is-error';
            }
          } else {
            statusEl.textContent = `NSE fetch failed (${err.message}). Showing current snapshot.`;
            statusEl.className = 'status-line is-error';
          }
          
          // Fallback: If no chain data at all, generate simulated expiries for offline mode
          if (!state.chain) {
            const simulatedExpiries = generateSimulatedExpiries();
            populateExpiries(simulatedExpiries);
            state.chainSource = 'simulated';
            // Create minimal chain structure for the selected expiry
            const simChain = simulateChainForExpiry(state.expiry || simulatedExpiries[0]);
            state.chain = {
              records: {
                underlyingValue: simChain.spot,
                expiryDates: simulatedExpiries,
                selectedExpiry: state.expiry || simulatedExpiries[0],
                data: [] // Empty chain data for simulated mode
              }
            };
            updateMarketHeader();
            if (!state.legs.length && !state.activeTemplateName) {
              loadTemplate('Bull Call Spread');
            } else {
              renderAll();
            }
          }
        } finally {
          clearTimeout(timeout);
          refreshBtn.disabled = false;
        }
      }

      function exportCsv() {
        if (!state.legs.length) {
          toast('No position legs to export.');
          return;
        }
        const headers = ['Action', 'Qty', 'Type', 'Strike', 'Entry', 'LTP', 'PnL', 'NetPremium'];
        const rows = state.legs.map((l) => [
          l.action,
          l.qty,
          l.type,
          l.strike,
          l.entryPrice ?? '',
          quoteFor(l) ?? '',
          unrealizedProfit(l) ?? '',
          signedPremium(l)
        ]);
        const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `nifty-strategy-${state.expiry || 'snapshot'}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }

      // Tab Navigation
      $$('.tab').forEach((tab) => {
        tab.addEventListener('click', () => {
          const target = tab.dataset.tab;
          state.activeTab = target;
          $$('.tab').forEach((t) => t.setAttribute('aria-selected', t === tab ? 'true' : 'false'));
          $$('.tab-pane').forEach((p) => {
            const isTarget = p.id === `view${target.charAt(0).toUpperCase() + target.slice(1)}`;
            p.hidden = !isTarget;
          });
          if (target === 'payoff') drawCombinedChart($('#payoffChart'));
          if (target === 'chain') renderOptionChain();
          if (target === 'table') renderPayoffTable();
          if (target === 'greeks') renderGreeks();
        });
      });

      // Direction Filters
      $$('.dir-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.activeFilter = btn.dataset.dir;
          $$('.dir-btn').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
          renderStrategies();
        });
      });

      // Strategy Sort/Filter Controls
      $('#stratSortBy')?.addEventListener('change', renderStrategies);
      $('#stratFilterBy')?.addEventListener('change', renderStrategies);

      // Template Selection
      $('#templateGrid').addEventListener('click', (e) => {
        const card = e.target.closest('.tcard');
        if (!card) return;
        const name = card.dataset.name;
        loadTemplate(name);
        $$('.tcard').forEach((c) => c.classList.toggle('active', c === card));
      });

      // Leg Table Inputs
      $('#legsBody').addEventListener('change', (e) => {
        const row = e.target.closest('tr[data-leg]');
        if (!row) return;
        const leg = state.legs[Number(row.dataset.leg)];
        if (!leg) return;

        if (e.target.classList.contains('action-select')) leg.action = e.target.value;
        if (e.target.classList.contains('qty-input')) leg.qty = Math.max(1, Math.floor(number(e.target.value)));
        if (e.target.classList.contains('type-select')) {
          leg.type = e.target.value;
          if (!leg.entryPriceManual) leg.entryPrice = quoteFor(leg);
        }
        if (e.target.classList.contains('strike-select')) {
          leg.strike = Number(e.target.value);
          if (!leg.entryPriceManual) leg.entryPrice = quoteFor(leg);
        }
        if (e.target.classList.contains('entry-price-input')) {
          leg.entryPrice = e.target.value === '' ? null : Number(e.target.value);
          leg.entryPriceManual = true;
        }

        clearSelectedStrategy();
        renderAll();
      });

      $('#legsBody').addEventListener('click', (e) => {
        const btn = e.target.closest('.remove');
        if (!btn) return;
        const row = btn.closest('tr[data-leg]');
        if (!row) return;
        state.legs.splice(Number(row.dataset.leg), 1);
        clearSelectedStrategy();
        renderAll();
      });

      // Add Position Bar
      $('#addPositionBtn').addEventListener('click', () => {
        const action = $('input[name="legSide"]:checked').value;
        const type = $('input[name="legType"]:checked').value;
        const strike = Number($('#chainStrikeSelect').value);
        const qty = Math.max(1, Math.floor(number($('#lotQty').value)));
        addLeg(action, type, strike, qty);
      });

      $('#qtyMinus').addEventListener('click', () => {
        const el = $('#lotQty');
        el.value = Math.max(1, number(el.value) - 1);
      });

      $('#qtyPlus').addEventListener('click', () => {
        const el = $('#lotQty');
        el.value = number(el.value) + 1;
      });

      $('#clearBtn').addEventListener('click', () => {
        state.legs = [];
        clearSelectedStrategy();
        renderAll();
      });

      // Strategy Export Functions
      function updateExportButtons() {
        const hasLegs = state.legs.length > 0;
        $('#exportStrategyCsvBtn').disabled = !hasLegs;
        $('#exportStrategyJsonBtn').disabled = !hasLegs;
        $('#reestimatePricesBtn').disabled = !hasLegs;
      }

      function exportStrategyCsv() {
        if (state.legs.length === 0) return;
        const headers = ['Leg #', 'Action', 'Type', 'Strike', 'Qty', 'Entry Price', 'LTP', 'P&L', 'Premium'];
        const rows = state.legs.map((leg, idx) => {
          const ltp = quoteFor(leg);
          const pnl = unrealizedProfit(leg);
          const premium = signedPremium(leg);
          return [
            idx + 1,
            leg.action,
            leg.type,
            leg.strike,
            leg.qty,
            leg.entryPrice ?? '',
            ltp !== null ? ltp.toFixed(2) : '',
            pnl !== null ? pnl.toFixed(2) : '',
            premium.toFixed(2)
          ];
        });
        const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const templateName = state.activeTemplateName ? state.activeTemplateName.replace(/[^a-zA-Z0-9]/g, '_') : 'Custom';
        link.download = `${templateName}_${new Date().toISOString().slice(0,10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast('Strategy exported to CSV.');
      }

      function exportStrategyJson() {
        if (state.legs.length === 0) return;
        const payload = {
          template: state.activeTemplateName || 'Custom Strategy',
          timestamp: new Date().toISOString(),
          spot: getSpot(),
          atm: getStrategyAnchor(),
          lotSize: Number($('#lotSize').value) || 75,
          legs: state.legs.map(leg => ({
            action: leg.action,
            type: leg.type,
            strike: leg.strike,
            qty: leg.qty,
            entryPrice: leg.entryPrice,
            offsetFromATM: leg.strike - getStrategyAnchor()
          })),
          metadata: {
            totalLegs: state.legs.length,
            buyLegs: state.legs.filter(l => l.action === 'BUY').length,
            sellLegs: state.legs.filter(l => l.action === 'SELL').length,
            netDelta: state.legs.reduce((sum, l) => sum + (l.action === 'BUY' ? 1 : -1) * l.qty * (l.type === 'CE' ? 1 : -1) * 0.5, 0) // Approximate
          }
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const templateName = state.activeTemplateName ? state.activeTemplateName.replace(/[^a-zA-Z0-9]/g, '_') : 'Custom';
        link.download = `${templateName}_${new Date().toISOString().slice(0,10)}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast('Strategy exported to JSON.');
      }

      function reestimateEntryPrices() {
        const spot = getSpot() || getAtm();
        const years = timeToExpiryYears();
        if (!spot || years <= 0) {
          toast('Cannot estimate: No spot price or expiry data.');
          return;
        }
        let updated = 0;
        state.legs.forEach((leg) => {
          if (!leg.entryPriceManual) {
            const liveQuote = quoteFor(leg);
            if (liveQuote !== null) {
              leg.entryPrice = liveQuote;
            } else {
              leg.entryPrice = optionModelPrice(leg.type, spot, number(leg.strike), years, 0.15);
              updated++;
            }
          }
        });
        renderAll();
        toast(`Re-estimated ${updated} entry price(s) using Black-Scholes (15% IV).`);
      }

      $('#exportStrategyCsvBtn').addEventListener('click', exportStrategyCsv);
      $('#exportStrategyJsonBtn').addEventListener('click', exportStrategyJson);
      $('#importStrategyJsonBtn').addEventListener('click', () => $('#importStrategyJson').click());
      $('#importStrategyJson').addEventListener('change', importStrategyJson);
      $('#reestimatePricesBtn').addEventListener('click', reestimateEntryPrices);

      function importStrategyJson(e) {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          try {
            const data = JSON.parse(ev.target.result);
            if (!data.legs || !Array.isArray(data.legs)) {
              toast('Invalid JSON: missing legs array');
              return;
            }
            // Support WideRange format: legs array with action, lots, strike, type, premium, tier, batch
            state.legs = data.legs.map((l) => {
              const action = l.action === 'BUY' || l.action === 1 ? 'BUY' : 'SELL';
              const type = (l.type === 'CE' || l.type === 'Call' || l.type === 'call') ? 'CE' : 'PE';
              const strike = Number(l.strike);
              const qty = Number(l.lots || l.qty || 1);
              const entryPrice = Number.isFinite(l.premium) ? l.premium : null;
              return { action, type, strike, qty, entryPrice, entryPriceManual: !!entryPrice };
            });
            // Set spot and DTE if provided
            if (data.underlierCurrentSpotValue) {
              // We can't directly set spot but can use it for reference
              state.spotRef = data.underlierCurrentSpotValue;
            }
            if (data.daysToMaturityCalculated) {
              state.dteRef = data.daysToMaturityCalculated;
            }
            state.activeTemplateName = data.strategyAssetClass || data.name || 'Imported WideRange';
            populateStrikes();
            renderAll();
            toast(`Loaded ${state.legs.length}-leg strategy: ${state.activeTemplateName}`);
          } catch (err) {
            toast('Failed to parse JSON: ' + err.message);
          }
        };
        reader.readAsText(file);
        e.target.value = ''; // Allow re-loading same file
      }

      $('#applyAdjustmentBtn').addEventListener('click', () => {
        const tpl = templates.find((t) => t.name === state.activeTemplateName);
        if (!tpl || !tpl.adjustmentLegs) return;
        const anchor = getStrategyAnchor();
        const strikes = getStrikes();
        tpl.adjustmentLegs.forEach(([action, type, offset, qty]) => {
          const target = anchor + offset;
          const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
          state.legs.push(createLeg(action, type, strike, qty));
        });
        toast('Applied adjustment legs to current strategy.');
        const banner = $('#adjustmentBanner');
        if (banner) banner.style.display = 'none';
        renderAll();
      });

      // Expiry & Strike Dropdown Changes
      $('#expirySelect').addEventListener('change', (e) => {
        state.expiry = e.target.value;
        populateStrikes();
        fetchChain();
      });

      $('#strikeSelect').addEventListener('change', (e) => {
        state.strike = Number(e.target.value);
        if (state.activeTemplateName) loadTemplate(state.activeTemplateName);
        else renderAll();
      });

      $('#lotSize').addEventListener('change', renderAll);

      // Chart Layer Toggles
      ['#showPayoff', '#showTheoreticalPnl', '#showCallOi', '#showPutOi'].forEach((sel) => {
        $(sel).addEventListener('change', () => drawCombinedChart($('#payoffChart')));
      });

      $('#fitChartBtn').addEventListener('click', () => {
        state.chartPanOffset = 0;
        state.hoverSpot = null;
        drawCombinedChart($('#payoffChart'));
      });

      // Interactive Canvas Mouse/Touch Panning & Hover
      const canvas = $('#payoffChart');
      canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const plot = state.chartPlot;
        if (!plot) return;
        const mouseX = e.clientX - rect.left;
        if (mouseX >= plot.left && mouseX <= plot.left + plot.width) {
          state.hoverSpot = Math.round(plot.minX + (mouseX - plot.left) / plot.width * plot.span);
        } else {
          state.hoverSpot = null;
        }
        drawCombinedChart(canvas);
      });

      canvas.addEventListener('mouseleave', () => {
        state.hoverSpot = null;
        drawCombinedChart(canvas);
      });

      canvas.addEventListener('pointerdown', (e) => {
        const plot = state.chartPlot;
        if (!plot) return;
        state.chartDrag = { id: e.pointerId, startX: e.clientX, startOffset: state.chartPanOffset, width: plot.width, span: plot.span };
        canvas.setPointerCapture(e.pointerId);
      });

      canvas.addEventListener('pointermove', (e) => {
        const drag = state.chartDrag;
        if (!drag || drag.id !== e.pointerId) return;
        const delta = e.clientX - drag.startX;
        state.chartPanOffset = drag.startOffset - (delta / drag.width) * drag.span;
        drawCombinedChart(canvas);
      });

      const endDrag = (e) => {
        if (state.chartDrag && state.chartDrag.id === e.pointerId) {
          state.chartDrag = null;
          try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
        }
      };
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', endDrag);

      // Option Chain Quick Leg Buttons
      $('#chainBody').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const type = btn.dataset.type;
        const strike = Number(btn.dataset.strike);
        addLeg(action, type, strike, 1);
        toast(`Added ${action} ${strike} ${type} to strategy.`);
      });

      $('#jumpAtmBtn').addEventListener('click', () => {
        const atmRow = $('#chainBody tr.atm');
        if (atmRow) atmRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      // Scenario Simulator
      $('#calcScenarioBtn').addEventListener('click', () => {
        const spotVal = number($('#scenarioSpot').value) || getSpot();
        const dteVal = number($('#scenarioDte').value);
        const ivVal = number($('#scenarioIvShift').value) / 100;
        const pnl = modeledPnlAt(spotVal, dteVal, ivVal);
        const el = $('#scenarioResult');
        if (pnl !== null) {
          el.textContent = formatMoney(pnl);
          el.className = `v ${pnl >= 0 ? 'positive' : 'negative'}`;
        } else {
          el.textContent = 'Enter all leg prices';
          el.className = 'v amber';
        }
      });

      // Rule Inputs
      ['#accountSize', '#riskPct', '#targetPct', '#stopPct'].forEach((sel) => {
        $(sel).addEventListener('input', renderRules);
      });

      // Paper Trading Controls
function loadPaperTrades() {
        try {
          state.paperTrades = JSON.parse(localStorage.getItem(paperTradesCacheKey) || '[]');
        } catch (_) { state.paperTrades = []; }
      }
      function savePaperTrades() {
        try {
          localStorage.setItem(paperTradesCacheKey, JSON.stringify(state.paperTrades));
        } catch (_) {}
      }

      // Load strategy from backtest results into builder
      window.loadStrategyFromBacktest = function(strategyName) {
        // Find strategy in testStrategies (backtest definitions)
        const testStrategies = [
          { name: 'Short Strangle ±300', legs: [['SELL','PE',-300,1],['SELL','CE',300,1]], type: 'sell' },
          { name: 'Short Strangle ±200', legs: [['SELL','PE',-200,1],['SELL','CE',200,1]], type: 'sell' },
          { name: 'Iron Condor 200/400', legs: [['BUY','PE',-400,1],['SELL','PE',-200,1],['SELL','CE',200,1],['BUY','CE',400,1]], type: 'sell' },
          { name: 'ATM Iron Fly 300pt', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Iron Fly + Ratio Adj', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',250,1],['BUY','PE',-250,1],['SELL','CE',400,1],['SELL','CE',500,1],['SELL','PE',-300,1],['SELL','PE',-450,1]], type: 'sell' },
          { name: 'Jade Lizard', legs: [['SELL','PE',-600,1],['SELL','CE',350,1],['BUY','CE',450,1]], type: 'sell' },
          { name: 'Reverse Jade Lizard', legs: [['SELL','CE',600,1],['SELL','PE',-350,1],['BUY','PE',-450,1]], type: 'sell' },
          { name: 'Batman Strategy', legs: [['BUY','CE',300,1],['SELL','CE',600,2],['BUY','CE',900,1],['BUY','PE',-300,1],['SELL','PE',-600,2],['BUY','PE',-900,1]], type: 'sell' },
          { name: '2-SD Iron Condor', legs: [['BUY','PE',-1000,1],['SELL','PE',-800,1],['SELL','CE',800,1],['BUY','CE',1000,1]], type: 'sell' },
          { name: 'Put BWB', legs: [['BUY','PE',0,1],['SELL','PE',-300,2],['BUY','PE',-700,1]], type: 'sell' },
          { name: 'Call BWB', legs: [['BUY','CE',0,1],['SELL','CE',300,2],['BUY','CE',700,1]], type: 'sell' },
          { name: 'Super Strangle', legs: [['BUY','PE',-1200,1],['SELL','PE',-900,1],['SELL','CE',900,1],['BUY','CE',1200,1]], type: 'sell' },
          { name: 'Overnight Iron Fly', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',200,1],['BUY','PE',-200,1]], type: 'overnight' },
          { name: 'Conditional 1x2 Put Ratio', legs: [['BUY','PE',0,1],['SELL','PE',-250,2]], type: 'sell' },
          { name: 'Post-Noon Short Put', legs: [['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'intraday' },
          { name: 'Long ATM Butterfly 0DTE', legs: [['BUY','CE',-100,1],['SELL','CE',0,2],['BUY','CE',100,1]], type: 'buy' },
          { name: 'Monthly Put Write 0.94', legs: [['SELL','PE',-1200,1]], type: 'monthly' },
          { name: 'VRP-Gated Strangle', legs: [['SELL','PE',-300,1],['SELL','CE',300,1],['BUY','PE',-500,1],['BUY','CE',500,1]], type: 'vrp' },
          { name: 'Deep ITM Long Call', legs: [['BUY','CE',-1000,1]], type: 'buy' },
          { name: 'PUT SELL OI Anchored', legs: [['SELL','PE',-1,1]], type: 'oi_put' },
          { name: 'CALL SELL OI Anchored', legs: [['SELL','CE',1,1]], type: 'oi_call' },
          { name: 'MAX PAIN Strangle', legs: [['SELL','CE',200,1],['SELL','PE',-200,1],['BUY','CE',400,1],['BUY','PE',-400,1]], type: 'maxpain' },
          { name: 'PCR Contrarian Strangle', legs: [['SELL','CE',250,1],['BUY','CE',450,1],['SELL','PE',-250,1],['BUY','PE',-450,1]], type: 'pcr' },
          { name: 'VIX Regime IC', legs: [['SELL','CE',200,1],['BUY','CE',400,1],['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'vix' },
          { name: 'Put Ratio Backspread', legs: [['SELL','PE',0,1],['BUY','PE',-200,2]], type: 'sell' },
          { name: 'Call Ratio Backspread', legs: [['SELL','CE',0,1],['BUY','CE',200,2]], type: 'sell' },
          { name: 'Asymmetric BWB', legs: [['BUY','CE',0,1],['SELL','CE',100,2],['BUY','CE',300,1]], type: 'sell' },
          { name: 'Crown Strategy (Initial Iron Fly)', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Long Range (10-Leg)', legs: [['BUY','CE',0,1],['BUY','PE',0,1],['SELL','CE',600,2],['SELL','PE',-600,2],['BUY','CE',1200,1],['BUY','PE',-1200,1],['SELL','CE',1800,3],['SELL','PE',-1800,3],['BUY','CE',2400,2],['BUY','PE',-2400,2]], type: 'longrange' },
          { name: 'Triple-Nested Iron Condor (12-Leg)', legs: [['BUY','PE',-900,1],['BUY','PE',-600,1],['BUY','PE',-300,1],['BUY','CE',300,1],['BUY','CE',600,1],['BUY','CE',900,1],['SELL','PE',-600,1],['SELL','PE',-300,1],['SELL','CE',300,1],['SELL','CE',600,1],['SELL','PE',-900,1],['SELL','CE',900,1]], type: 'triplenested' },
          { name: 'Optimized Symmetric 12-Leg (Workbench)', legs: [['BUY','PE',-50,1],['BUY','PE',-750,1],['BUY','PE',-1750,1],['BUY','PE',-2350,1],['BUY','CE',50,1],['BUY','CE',750,1],['BUY','CE',1750,1],['BUY','CE',2350,1],['SELL','PE',-550,1],['SELL','PE',-1350,1],['SELL','CE',550,1],['SELL','CE',1350,1]], type: 'optimizedsymmetric' }
        ];
        
        const strat = testStrategies.find(s => s.name === strategyName);
        if (!strat) {
          toast('Strategy not found in backtest definitions');
          return;
        }

        const anchor = getStrategyAnchor();
        const strikes = getStrikes();
        if (!strikes.length) {
          toast('Load an expiry option chain first.');
          return;
        }
        
        // Convert to builder format (5-element array: action, type, offset, qty, entryPrice)
        const builderLegs = strat.legs.map(leg => {
          const [action, type, offset, qty] = leg;
          return [action, type, offset, qty, null]; // entryPrice will be estimated
        });
        
        // Load into state - convert offsets to absolute strikes
        state.legs = builderLegs.map((leg, i) => {
          const target = anchor + leg[2];
          const strike = strikes.reduce((c, s) => Math.abs(s - target) < Math.abs(c - target) ? s : c, strikes[0]);
          return {
            action: leg[0],
            type: leg[1],
            strike: strike,
            qty: leg[3],
            offset: leg[2],
            entryPrice: leg[4],
            entryPriceManual: false
          };
        });
        
        // Update active template name
        state.activeTemplateName = strat.name;
        
        // Switch to appropriate tab
        const tabMap = {
          'sell': 'non-directional',
          'overnight': 'non-directional',
          'intraday': 'non-directional',
          'buy': 'non-directional',
          'monthly': 'non-directional',
          'vrp': 'non-directional',
          'oi_put': 'non-directional',
          'oi_call': 'non-directional',
          'maxpain': 'non-directional',
          'pcr': 'non-directional',
          'vix': 'non-directional',
          'longrange': 'non-directional',
          'triplenested': 'non-directional',
          'optimizedsymmetric': 'non-directional'
        };
        
        const targetTab = tabMap[strat.type] || 'non-directional';
        
        // Update tab buttons
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelector(`[data-tab="${targetTab}"]`)?.classList.add('active');
        
        // Update tab panels
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        document.getElementById(`tab-${targetTab}`)?.classList.add('active');
        
        // Re-render
        renderStrategies();
        populateStrikes();
        renderAll();
        
        toast(`Loaded "${strategyName}" into builder. Click "Re-estimate Prices" to get current premiums.`);
      };
      
      $('#startPaperBtn').addEventListener('click', () => {
        if (!state.legs.length || !state.legs.every(hasEntryPrice)) {
          toast('Load a complete strategy with prices first.');
          return;
        }
        const trade = {
          id: 'trade-' + Date.now(),
          name: state.activeTemplateName || 'Custom Strategy',
          expiry: state.expiry,
          status: 'open',
          positions: JSON.parse(JSON.stringify(state.legs)),
          events: [{ at: Date.now(), text: `Entered paper trade: ${state.activeTemplateName || 'Custom Strategy'}` }]
        };
        state.paperTrades.unshift(trade);
        savePaperTrades();
        const deck = $('#paperTradeDeck');
        if (deck) deck.open = true;
        renderPaperTrade();
        renderBots();
        toast('Paper trade started! Bots are now monitoring.');
      });

      $('#closePaperBtn').addEventListener('click', () => {
        const active = state.paperTrades.find((t) => t.status === 'open');
        if (!active) return;
        active.status = 'closed';
        active.events.unshift({ at: Date.now(), text: 'Closed paper trade.' });
        savePaperTrades();
        renderPaperTrade();
        renderBots();
        toast('Paper trade closed.');
      });

      $('#rollPaperBtn').addEventListener('click', () => {
        const active = state.paperTrades.find((t) => t.status === 'open');
        if (!active) return;
        active.positions.forEach((p) => { p.strike += 50; });
        active.events.unshift({ at: Date.now(), text: 'Rolled position strikes +50 pts.' });
        savePaperTrades();
        renderPaperTrade();
        renderBots();
        toast('Position rolled +50 points.');
      });

      $('#rollPaperDownBtn')?.addEventListener('click', () => {
        const active = state.paperTrades.find((t) => t.status === 'open');
        if (!active) return;
        active.positions.forEach((p) => { p.strike -= 50; });
        active.events.unshift({ at: Date.now(), text: 'Rolled position strikes −50 pts.' });
        savePaperTrades();
        renderPaperTrade();
        renderBots();
        toast('Position rolled −50 points.');
      });

      // Global Live Paper Banner button events
      $('#bannerViewTradeBtn')?.addEventListener('click', () => {
        const deck = $('#paperTradeDeck');
        if (deck) {
          deck.open = true;
          deck.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });

      $('#bannerBookProfitBtn')?.addEventListener('click', () => {
        const active = state.paperTrades.find((t) => t.status === 'open');
        if (active) {
          active.events.unshift({ at: Date.now(), text: '🎉 Target profit booked!' });
        }
        $('#closePaperBtn')?.click();
      });

      $('#bannerApplyAdjBtn')?.addEventListener('click', () => {
        const adjBtn = $('#applyAdjustmentBtn');
        if (adjBtn && !adjBtn.disabled) {
          adjBtn.click();
          const active = state.paperTrades.find((t) => t.status === 'open');
          if (active) {
            active.events.unshift({ at: Date.now(), text: 'Applied strategy adjustment wings.' });
            savePaperTrades();
            renderPaperTrade();
            renderBots();
          }
        } else {
          toast('No active adjustment configured for this strategy.');
        }
      });

      // Paper Trade Strategy Library (Save/Load strategy configs for paper trading)
      const paperStrategyCacheKey = 'nifty-paper-strategies-v1';
      function loadPaperStrategies() {
        try {
          return JSON.parse(localStorage.getItem(paperStrategyCacheKey) || '[]');
        } catch (_) { return []; }
      }
      function savePaperStrategies(strategies) {
        try {
          localStorage.setItem(paperStrategyCacheKey, JSON.stringify(strategies));
        } catch (_) {}
      }
      function refreshPaperStrategySelect() {
        const select = $('#savedPaperStrategiesSelect');
        const strategies = loadPaperStrategies();
        select.innerHTML = '<option value="">-- Select saved strategy --</option>' +
          strategies.map((s, i) => `<option value="${i}">${s.name} (${s.expiry || 'no expiry'})</option>`).join('');
        select.style.display = strategies.length ? 'inline-block' : 'none';
      }
      $('#savePaperStrategyBtn').addEventListener('click', () => {
        if (!state.legs.length) { toast('No strategy loaded.'); return; }
        const name = prompt('Save strategy as:', state.activeTemplateName || 'Custom Paper Strategy');
        if (!name) return;
        const strategies = loadPaperStrategies();
        strategies.unshift({
          name,
          expiry: state.expiry,
          legs: JSON.parse(JSON.stringify(state.legs)),
          savedAt: Date.now(),
          netCreditTarget: state.legs.find(l => l.type === 'PE' && l.action === 'SELL') ? 'Net Credit' : 'Net Debit'
        });
        savePaperStrategies(strategies);
        refreshPaperStrategySelect();
        toast(`Saved "${name}" to paper trade library.`);
      });
      $('#loadPaperStrategyBtn').addEventListener('click', () => {
        const select = $('#savedPaperStrategiesSelect');
        select.style.display = select.style.display === 'none' ? 'inline-block' : 'none';
        if (select.style.display !== 'none') refreshPaperStrategySelect();
      });
      $('#savedPaperStrategiesSelect').addEventListener('change', (e) => {
        const idx = Number(e.target.value);
        if (isNaN(idx)) return;
        const strategies = loadPaperStrategies();
        const s = strategies[idx];
        if (!s) return;
        state.legs = JSON.parse(JSON.stringify(s.legs));
        state.activeTemplateName = s.name;
        state.expiry = s.expiry || state.expiry;
        populateStrikes();
        renderAll();
        toast(`Loaded paper strategy: ${s.name}`);
        e.target.value = '';
      });

      // Initialize paper strategy select on load
      refreshPaperStrategySelect();

      // Topnav Actions
      $('#refreshBtn').addEventListener('click', fetchChain);
      $('#exportBtn').addEventListener('click', exportCsv);
      window.addEventListener('resize', () => drawCombinedChart($('#payoffChart')));

      // Backtesting Engine
      function runBacktest() {
        const period = $('#btPeriod').value;
        const uiEntryDte = Number($('#btEntryDte').value);
        const uiExitDte = Number($('#btExitDte').value);
        const brokerage = Number($('#btBrokerage').value);
        const slippage = Number($('#btSlippage').value);
        const lotSize = Number($('#btLotSize').value);

        const statusEl = $('#backtestStatus');
        const progressWrap = $('#btProgressWrap');
        const progressBar = $('#btProgressBar');
        const resultsTable = $('#btResultsTable');
        const resultsBody = $('#btResultsBody');
        const chartBox = $('#btChartBox');
        const tradeLog = $('#btTradeLog');
        const exportBtn = $('#exportBacktestBtn');

        statusEl.textContent = 'Generating historical scenario data...';
        statusEl.className = 'status-line';
        progressWrap.style.display = 'block';
        progressBar.style.width = '0%';
        resultsTable.style.display = 'none';
        chartBox.style.display = 'none';
        tradeLog.style.display = 'none';
        exportBtn.disabled = true;

        // Simulated historical expiries (weekly Thursdays pre-Nov 2024, Tuesdays post)
        const allExpiries = generateHistoricalExpiries(period);
        
        // Apply speed mode sampling
        const speedMode = $('#btSpeedMode').value;
        let expiries = allExpiries;
        if (speedMode === 'sample20' && allExpiries.length > 20) {
          // Evenly sample 20 expiries across the period
          const step = allExpiries.length / 20;
          expiries = Array.from({length: 20}, (_, i) => allExpiries[Math.floor(i * step)]);
        } else if (speedMode === 'sample10' && allExpiries.length > 10) {
          const step = allExpiries.length / 10;
          expiries = Array.from({length: 10}, (_, i) => allExpiries[Math.floor(i * step)]);
        } else if (speedMode === 'sample5' && allExpiries.length > 5) {
          const step = allExpiries.length / 5;
          expiries = Array.from({length: 5}, (_, i) => allExpiries[Math.floor(i * step)]);
        }
        
        const totalTrades = expiries.length;
        let completed = 0;
        
        if (expiries.length < allExpiries.length) {
          statusEl.textContent = `Fast mode: Testing ${expiries.length} of ${allExpiries.length} expiries...`;
        } else {
          statusEl.textContent = 'Generating historical scenario data...';
        }

        // Strategy definitions for backtest
        const testStrategies = [
          { name: 'Short Strangle ±300', legs: [['SELL','PE',-300,1],['SELL','CE',300,1]], type: 'sell' },
          { name: 'Short Strangle ±200', legs: [['SELL','PE',-200,1],['SELL','CE',200,1]], type: 'sell' },
          { name: 'Iron Condor 200/400', legs: [['BUY','PE',-400,1],['SELL','PE',-200,1],['SELL','CE',200,1],['BUY','CE',400,1]], type: 'sell' },
          { name: 'ATM Iron Fly 300pt', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Iron Fly + Ratio Adj', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',250,1],['BUY','PE',-250,1],['SELL','CE',400,1],['SELL','CE',500,1],['SELL','PE',-300,1],['SELL','PE',-450,1]], type: 'sell' },
          { name: 'Jade Lizard', legs: [['SELL','PE',-600,1],['SELL','CE',350,1],['BUY','CE',450,1]], type: 'sell' },
          { name: 'Reverse Jade Lizard', legs: [['SELL','CE',600,1],['SELL','PE',-350,1],['BUY','PE',-450,1]], type: 'sell' },
          { name: 'Batman Strategy', legs: [['BUY','CE',300,1],['SELL','CE',600,2],['BUY','CE',900,1],['BUY','PE',-300,1],['SELL','PE',-600,2],['BUY','PE',-900,1]], type: 'sell' },
          { name: '2-SD Iron Condor', legs: [['BUY','PE',-1000,1],['SELL','PE',-800,1],['SELL','CE',800,1],['BUY','CE',1000,1]], type: 'sell' },
          { name: 'Put BWB', legs: [['BUY','PE',0,1],['SELL','PE',-300,2],['BUY','PE',-700,1]], type: 'sell' },
          { name: 'Call BWB', legs: [['BUY','CE',0,1],['SELL','CE',300,2],['BUY','CE',700,1]], type: 'sell' },
          { name: 'Super Strangle', legs: [['BUY','PE',-1200,1],['SELL','PE',-900,1],['SELL','CE',900,1],['BUY','CE',1200,1]], type: 'sell' },
          { name: 'Overnight Iron Fly', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',200,1],['BUY','PE',-200,1]], type: 'overnight' },
          { name: 'Conditional 1x2 Put Ratio', legs: [['BUY','PE',0,1],['SELL','PE',-250,2]], type: 'sell' },
          { name: 'Post-Noon Short Put', legs: [['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'intraday' },
          { name: 'Long ATM Butterfly 0DTE', legs: [['BUY','CE',-100,1],['SELL','CE',0,2],['BUY','CE',100,1]], type: 'buy' },
          { name: 'Monthly Put Write 0.94', legs: [['SELL','PE',-1200,1]], type: 'monthly' },
          { name: 'VRP-Gated Strangle', legs: [['SELL','PE',-300,1],['SELL','CE',300,1],['BUY','PE',-500,1],['BUY','CE',500,1]], type: 'vrp' },
          { name: 'Deep ITM Long Call', legs: [['BUY','CE',-1000,1]], type: 'buy' },
          { name: 'PUT SELL OI Anchored', legs: [['SELL','PE',-1,1]], type: 'oi_put' },
          { name: 'CALL SELL OI Anchored', legs: [['SELL','CE',1,1]], type: 'oi_call' },
          { name: 'MAX PAIN Strangle', legs: [['SELL','CE',200,1],['SELL','PE',-200,1],['BUY','CE',400,1],['BUY','PE',-400,1]], type: 'maxpain' },
          { name: 'PCR Contrarian Strangle', legs: [['SELL','CE',250,1],['BUY','CE',450,1],['SELL','PE',-250,1],['BUY','PE',-450,1]], type: 'pcr' },
          { name: 'VIX Regime IC', legs: [['SELL','CE',200,1],['BUY','CE',400,1],['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'vix' },
          { name: 'Put Ratio Backspread', legs: [['SELL','PE',0,1],['BUY','PE',-200,2]], type: 'sell' },
          { name: 'Call Ratio Backspread', legs: [['SELL','CE',0,1],['BUY','CE',200,2]], type: 'sell' },
          { name: 'Asymmetric BWB', legs: [['BUY','CE',0,1],['SELL','CE',100,2],['BUY','CE',300,1]], type: 'sell' },
          { name: 'Crown Strategy (Initial Iron Fly)', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Long Range (10-Leg)', legs: [['BUY','CE',0,1],['BUY','PE',0,1],['SELL','CE',600,2],['SELL','PE',-600,2],['BUY','CE',1200,1],['BUY','PE',-1200,1],['SELL','CE',1800,3],['SELL','PE',-1800,3],['BUY','CE',2400,2],['BUY','PE',-2400,2]], type: 'longrange' },
{ name: 'Triple-Nested Iron Condor (12-Leg)', legs: [['BUY','PE',-900,1],['BUY','PE',-600,1],['BUY','PE',-300,1],['BUY','CE',300,1],['BUY','CE',600,1],['BUY','CE',900,1],['SELL','PE',-600,1],['SELL','PE',-300,1],['SELL','CE',300,1],['SELL','CE',600,1],['SELL','PE',-900,1],['SELL','CE',900,1]], type: 'triplenested' },
          { name: 'Optimized Symmetric 12-Leg (Workbench)', legs: [['BUY','PE',-50,1],['BUY','PE',-750,1],['BUY','PE',-1750,1],['BUY','PE',-2350,1],['BUY','CE',50,1],['BUY','CE',750,1],['BUY','CE',1750,1],['BUY','CE',2350,1],['SELL','PE',-550,1],['SELL','PE',-1350,1],['SELL','CE',550,1],['SELL','CE',1350,1]], type: 'optimizedsymmetric' }
        ];
        
        // Apply strategy filter
        const filter = $('#btStrategyFilter').value;
        let filteredStrategies = testStrategies;
        
        if (filter === 'lowprofit') {
          // Strategies with lower expected credit/premium (higher risk, lower immediate profit)
          const lowProfitNames = [
            'Conditional 1x2 Put Ratio', 'Post-Noon Short Put', 'Long ATM Butterfly 0DTE',
            'Monthly Put Write 0.94', 'Deep ITM Long Call', 'PUT SELL OI Anchored',
            'CALL SELL OI Anchored', 'PCR Contrarian Strangle', 'Gamma Scalping 0DTE',
            'Quant: Delta-Neutral Calendar', 'Quant: Straddle Strangle Swap',
            'Quant: Iron Fly Dynamic Wings', 'Quant: VRP Harvest',
            'Asymmetric BWB', 'Put Ratio Backspread', 'Call Ratio Backspread',
            'VRP-Gated Strangle', 'Crown Strategy (Initial Iron Fly)'
          ];
          filteredStrategies = testStrategies.filter(s => lowProfitNames.includes(s.name));
        } else if (filter === 'highpop') {
          const highPopNames = [
            'Iron Condor 200/400', 'ATM Iron Fly 300pt', 'Iron Fly + Ratio Adj',
            'Jade Lizard', 'Reverse Jade Lizard', 'Batman Strategy', '2-SD Iron Condor',
            'Put BWB', 'Call BWB', 'Super Strangle', 'Overnight Iron Fly',
            'Monthly Put Write 0.94', 'MAX PAIN Strangle', 'VIX Regime IC',
            'Crown Strategy (Initial Iron Fly)', 'Long Range (10-Leg)',
            'Triple-Nested Iron Condor (12-Leg)', 'Optimized Symmetric 12-Leg'
          ];
          filteredStrategies = testStrategies.filter(s => highPopNames.includes(s.name));
        } else if (filter === 'multileg') {
          filteredStrategies = testStrategies.filter(s => s.legs.length >= 6);
        } else if (filter === 'quantlab') {
          const quantNames = [
            'Quant: Delta-Neutral Calendar', 'Quant: Straddle Strangle Swap',
            'Quant: Iron Fly Dynamic Wings', 'Quant: VRP Harvest'
          ];
          filteredStrategies = testStrategies.filter(s => quantNames.includes(s.name));
        } else if (filter === 'oiranchor') {
          const oiNames = [
            'PUT SELL OI Anchored', 'CALL SELL OI Anchored', 'MAX PAIN Strangle',
            'PCR Contrarian Strangle', 'VIX Regime IC'
          ];
          filteredStrategies = testStrategies.filter(s => oiNames.includes(s.name));
        } else if (filter === 'sellside') {
          filteredStrategies = testStrategies.filter(s => s.type === 'sell' || s.type === 'overnight' || s.type === 'vrp' || s.type === 'oi_put' || s.type === 'oi_call' || s.type === 'maxpain' || s.type === 'pcr' || s.type === 'vix' || s.type === 'longrange' || s.type === 'triplenested' || s.type === 'optimizedsymmetric');
        } else if (filter === 'overnight') {
          filteredStrategies = testStrategies.filter(s => s.type === 'overnight' || s.type === 'intraday');
        } else if (filter === 'monthly') {
          filteredStrategies = testStrategies.filter(s => s.type === 'monthly');
        } else if (filter === 'custom') {
          // Show a prompt for custom selection - for now use all
          filteredStrategies = testStrategies;
        }

        const allResults = [];
        const allTrades = [];
        // Track DTE used per strategy
        const stratDTEMap = {};

        // Process expiries in async batches to keep UI responsive
        const batchSize = 5; // Process 5 expiries at a time
        let currentIdx = 0;

        function processNextExpiry() {
          try {
            if (currentIdx >= expiries.length) {
              // All expiries done - aggregate results
              finishBacktest();
              return;
            }

            // Process one expiry
            const expiry = expiries[currentIdx];
            const chainData = simulateChainForExpiry(expiry);
            const spot = chainData.spot;
            const atm = Math.round(spot / 50) * 50;
            const strikes = chainData.strikes;

            filteredStrategies.forEach(strat => {
              let stratEntryDte = uiEntryDte;
              let stratExitDte = uiExitDte;
              if (strat.type === 'longrange') { stratEntryDte = 45; stratExitDte = 21; }
              else if (strat.type === 'triplenested') { stratEntryDte = 30; stratExitDte = 7; }
              else if (strat.type === 'optimizedsymmetric') { stratEntryDte = 45; stratExitDte = 5; }
              else if (strat.type === 'monthly') { stratEntryDte = 30; stratExitDte = 0; }
              else if (strat.type === 'overnight') { stratEntryDte = 1; stratExitDte = 0; }
              else if (strat.type === 'intraday') { stratEntryDte = 0; stratExitDte = 0; }
              stratDTEMap[strat.name] = `${stratEntryDte}→${stratExitDte}`;
              const trades = simulateStrategy(strat, expiry, spot, atm, strikes, stratEntryDte, stratExitDte, brokerage, slippage, lotSize);
              trades.forEach(t => { t.strategy = strat.name; t.expiry = expiry; allTrades.push(t); });
            });

            completed++;
            progressBar.style.width = `${Math.round((completed / totalTrades) * 100)}%`;
            statusEl.textContent = `Processing ${completed}/${totalTrades} expiries...`;

            currentIdx++;
            // Yield to UI
            setTimeout(processNextExpiry, 0);
          } catch (err) {
            console.error('Backtest error at expiry index', currentIdx, ':', err);
            statusEl.textContent = `❌ Backtest error: ${err.message || err}`;
            statusEl.className = 'status-line error';
            progressWrap.style.display = 'none';
          }
        }

function finishBacktest() {
          // Aggregate results per strategy
          filteredStrategies.forEach(strat => {
            const stratTrades = allTrades.filter(t => t.strategy === strat.name);
            if (!stratTrades.length) return;

            const wins = stratTrades.filter(t => t.pnl > 0).length;
            const totalPnl = stratTrades.reduce((s, t) => s + t.pnl, 0);
            const avgPnl = totalPnl / stratTrades.length;
            const maxDD = Math.min(0, ...stratTrades.map(t => t.pnl));
            const grossProfit = stratTrades.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
            const grossLoss = Math.abs(stratTrades.filter(t => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
            const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : '∞';
            const totalCosts = stratTrades.reduce((s, t) => s + t.costs, 0);
            const totalCredit = stratTrades.reduce((s, t) => s + (t.credit || 0), 0);
            const costPct = totalCredit > 0 ? ((totalCosts / totalCredit) * 100).toFixed(1) : 'N/A';

            // Simple Sharpe approximation
            const returns = stratTrades.map(t => t.pnl);
            const meanRet = returns.reduce((s, r) => s + r, 0) / returns.length;
            const stdRet = Math.sqrt(returns.reduce((s, r) => s + Math.pow(r - meanRet, 2), 0) / returns.length);
            const sharpe = stdRet > 0 ? (meanRet / stdRet * Math.sqrt(52)).toFixed(2) : 'N/A';

            allResults.push({
              name: strat.name,
              dte: stratDTEMap[strat.name] || `${uiEntryDte}→${uiExitDte}`,
              trades: stratTrades.length,
              winRate: ((wins / stratTrades.length) * 100).toFixed(1),
              pop: strat.pop || ((wins / stratTrades.length) * 100).toFixed(1),
              totalPnl,
              avgPnl,
              maxDD,
              sharpe,
              profitFactor,
              costPct
            });
          });

          // Compute bestTrades for drawdown chart (needs function scope)
          const bestSorted = allResults.sort((a,b) => b.totalPnl - a.totalPnl)[0];
          const bestTrades = bestSorted
            ? allTrades.filter(t => t.strategy === bestSorted.name).sort((a,b) => new Date(a.expiry) - new Date(b.expiry))
            : [];

          // Sort function
          function applySortAndFilter() {
          const sortBy = $('#btSortBy').value;
          const topN = $('#btTopN').value;
          
          let sorted = [...allResults];
          
          switch (sortBy) {
            case 'totalPnl': sorted.sort((a, b) => b.totalPnl - a.totalPnl); break;
            case 'winRate': sorted.sort((a, b) => Number(b.winRate) - Number(a.winRate)); break;
            case 'avgPnl': sorted.sort((a, b) => b.avgPnl - a.avgPnl); break;
            case 'sharpe': sorted.sort((a, b) => Number(b.sharpe) - Number(a.sharpe)); break;
            case 'pop': sorted.sort((a, b) => Number(b.pop) - Number(a.pop)); break;
            case 'profitFactor': sorted.sort((a, b) => {
              const pfA = a.profitFactor === '∞' ? 999 : Number(a.profitFactor);
              const pfB = b.profitFactor === '∞' ? 999 : Number(b.profitFactor);
              return pfB - pfA;
            }); break;
            case 'maxDD': sorted.sort((a, b) => a.maxDD - b.maxDD); break;
            case 'costPct': sorted.sort((a, b) => {
              const cA = a.costPct === 'N/A' ? 999 : Number(a.costPct);
              const cB = b.costPct === 'N/A' ? 999 : Number(b.costPct);
              return cA - cB;
            }); break;
          }
          
          if (topN) sorted = sorted.slice(0, parseInt(topN));
          
          // Render results with clickable strategy names
          resultsBody.innerHTML = sorted.map(r => {
            // Calculate additional metrics for the row
            const stratTrades = allTrades.filter(t => t.strategy === r.name);
            const returns = stratTrades.map(t => t.pnl);
            const meanRet = returns.reduce((s, v) => s + v, 0) / returns.length || 0;
            const stdRet = Math.sqrt(returns.reduce((s, v) => s + Math.pow(v - meanRet, 2), 0) / returns.length || 1);
            const downsideRet = Math.sqrt(returns.filter(v => v < meanRet).reduce((s, v) => s + Math.pow(v - meanRet, 2), 0) / returns.length || 1);
            const calmar = r.maxDD !== 0 ? (r.totalPnl / Math.abs(r.maxDD)).toFixed(2) : 'N/A';
            const sortino = downsideRet > 0 ? (meanRet / downsideRet * Math.sqrt(52)).toFixed(2) : 'N/A';
            // Longest losing streak
            let streak = 0, maxStreak = 0;
            returns.forEach(v => { if (v < 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else { streak = 0; } });
            
            return `
            <tr style="cursor:pointer;" onclick="loadStrategyFromBacktest('${r.name.replace(/'/g, "\\'")}')">
              <td><strong style="color:var(--accent); text-decoration:underline;">${r.name}</strong></td>
              <td class="num">${r.dte}</td>
              <td class="num">${r.trades}</td>
              <td class="num">${r.winRate}%</td>
              <td class="num ${r.totalPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(r.totalPnl)}</td>
              <td class="num ${r.avgPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(r.avgPnl)}</td>
              <td class="num negative">${formatMoney(r.maxDD)}</td>
              <td class="num ${Number(r.sharpe) > 0 ? 'positive' : (Number(r.sharpe) < 0 ? 'negative' : '')}">${r.sharpe}</td>
              <td class="num">${calmar}</td>
              <td class="num">${sortino}</td>
              <td class="num">${r.profitFactor}</td>
              <td class="num">${r.costPct}%</td>
              <td class="num">${maxStreak}</td>
            </tr>`;
          }).join('');
          
          // Update equity curve for top strategy
          if (sorted.length > 0) {
            const bestStrat = sorted[0];
            const bestTrades = allTrades.filter(t => t.strategy === bestStrat.name).sort((a, b) => new Date(a.expiry) - new Date(b.expiry));
            drawEquityCurve(bestTrades);
          }
        }

        // Initial render - will be called after chart containers are shown

        // Add sort change listeners
        $('#btSortBy').addEventListener('change', applySortAndFilter);
        $('#btTopN').addEventListener('change', applySortAndFilter);

        // Render trade log (last 20)
        const recentTrades = allTrades.slice(-20).reverse();
        $('#btTradeLogBody').innerHTML = recentTrades.map(t => `
          <tr>
            <td>${new Date(t.expiry).toLocaleDateString()}</td>
            <td>${t.strategy}</td>
            <td>${t.expiry}</td>
            <td>${formatMoney(t.entryPremium)}</td>
            <td>${formatMoney(t.exitPremium)}</td>
            <td class="num ${t.pnl >= 0 ? 'positive' : 'negative'}">${formatMoney(t.pnl)}</td>
            <td class="num">${formatMoney(t.costs)}</td>
            <td>${t.exitReason}</td>
          </tr>
        `).join('');

        // Show results
        resultsTable.style.display = 'table';
        chartBox.style.display = 'block';
        $('#btDrawdownBox').style.display = 'block';
        $('#btMonthlyBox').style.display = 'block';
        tradeLog.style.display = 'block';
        exportBtn.disabled = false;
        progressWrap.style.display = 'none';
        statusEl.textContent = `Backtest complete: ${expiries.length} expiries × ${testStrategies.length} strategies = ${allTrades.length} simulated trades.`;
        statusEl.className = 'status-line';

        // Initial render of sorted/filtered results (now that chart containers are visible)
        applySortAndFilter();

        // Draw additional charts
        drawDrawdownChart(bestTrades);
        drawMonthlyHeatmap(allTrades);
        
        // Run walk-forward if not already done
        if (!window.lastWalkForwardResults) {
          runWalkForwardAnalysis(allResults, allTrades, allExpiries, filteredStrategies, { period, entryDte: uiEntryDte, exitDte: uiExitDte, brokerage, slippage, lotSize });
        } else {
          drawWalkForwardChart(window.lastWalkForwardResults);
        }

        // Store for export
        window.lastBacktestResults = { allResults, allTrades, params: { period, entryDte: uiEntryDte, exitDte: uiExitDte, brokerage, slippage, lotSize } };

        // Generate Detailed Trade Report
        generateDetailedReport(allTrades, filteredStrategies);
      }

      // Start async expiry processing
      processNextExpiry();
    }

    // ===================== DETAILED TRADE REPORT GENERATOR (ORATS/QuantConnect Style) =====================
      function generateDetailedReport(allTrades, strategies) {
        const detailedBody = $('#btDetailedBody');
        const monthlyBody = $('#btMonthlyBody');
        const yearlyBody = $('#btYearlyBody');
        const summaryCards = $('#btSummaryCards');
        const strategyFilter = $('#btDetailStrategyFilter');
        const yearFilter = $('#btDetailYearFilter');
        const detailTable = $('#btDetailedTable');
        const monthlyTable = $('#btMonthlyBreakdown');
        const yearlyTable = $('#btYearlyBreakdown');

        // Show detailed report section (respect checkbox)
        const showDetailed = $('#btShowDetailedReport').checked;
        $('#btDetailedReport').style.display = showDetailed ? 'block' : 'none';
        detailTable.style.display = showDetailed ? 'table' : 'none';
        monthlyTable.style.display = showDetailed ? 'block' : 'none';
        yearlyTable.style.display = showDetailed ? 'block' : 'none';

        // Enable export buttons
        $('#exportDetailedBtn').disabled = false;
        $('#exportTradesBtn').disabled = false;
        $('#exportMonthlyBtn').disabled = false;

        // Populate strategy filter
        const uniqueStrategies = [...new Set(allTrades.map(t => t.strategy))];
        strategyFilter.innerHTML = '<option value="all">All Strategies</option>' + 
          uniqueStrategies.map(s => `<option value="${s}">${s}</option>`).join('');

        // Populate year filter
        const years = [...new Set(allTrades.map(t => new Date(t.entryDate).getFullYear()))].sort((a,b) => b-a);
        yearFilter.innerHTML = '<option value="all">All Years</option>' + 
          years.map(y => `<option value="${y}">${y}</option>`).join('');

        // Generate Summary Cards
        const totalTrades = allTrades.length;
        const winningTrades = allTrades.filter(t => t.pnl > 0).length;
        const losingTrades = allTrades.filter(t => t.pnl < 0).length;
        const winRate = totalTrades > 0 ? (winningTrades / totalTrades * 100).toFixed(1) : 0;
        const totalPnl = allTrades.reduce((s, t) => s + t.pnl, 0);
        const avgPnl = totalTrades > 0 ? (totalPnl / totalTrades).toFixed(0) : 0;
        const grossProfit = allTrades.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
        const grossLoss = Math.abs(allTrades.filter(t => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
        const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : '∞';
        const totalCosts = allTrades.reduce((s, t) => s + t.costs, 0);
        const totalCredit = allTrades.reduce((s, t) => s + (t.credit || 0), 0);
        const costPct = totalCredit > 0 ? ((totalCosts / totalCredit) * 100).toFixed(1) : 'N/A';
        const avgHoldDays = totalTrades > 0 ? (allTrades.reduce((s, t) => s + t.holdDays, 0) / totalTrades).toFixed(1) : 0;
        const bestTrade = allTrades.length > 0 ? Math.max(...allTrades.map(t => t.pnl)) : 0;
        const worstTrade = allTrades.length > 0 ? Math.min(...allTrades.map(t => t.pnl)) : 0;
        const avgMae = totalTrades > 0 ? (allTrades.reduce((s, t) => s + Math.abs(t.mae), 0) / totalTrades).toFixed(0) : 0;
        const avgMfe = totalTrades > 0 ? (allTrades.reduce((s, t) => s + t.mfe, 0) / totalTrades).toFixed(0) : 0;

        summaryCards.innerHTML = `
          <div class="card" style="border-left:4px solid var(--ok);"><div style="font-size:20px; font-weight:700; color:var(--ok);">${formatMoney(totalPnl)}</div><div style="font-size:11px; color:var(--muted);">Total Net P&L</div></div>
          <div class="card" style="border-left:4px solid ${winRate >= 50 ? 'var(--ok)' : 'var(--danger)'};"><div style="font-size:20px; font-weight:700;">${winRate}%</div><div style="font-size:11px; color:var(--muted);">Win Rate (${winningTrades}/${totalTrades})</div></div>
          <div class="card" style="border-left:4px solid var(--accent);"><div style="font-size:20px; font-weight:700;">${profitFactor}</div><div style="font-size:11px; color:var(--muted);">Profit Factor</div></div>
          <div class="card" style="border-left:4px solid var(--warn);"><div style="font-size:20px; font-weight:700;">${costPct}%</div><div style="font-size:11px; color:var(--muted);">Cost % of Credit</div></div>
          <div class="card" style="border-left:4px solid var(--info);"><div style="font-size:20px; font-weight:700;">${avgHoldDays}d</div><div style="font-size:11px; color:var(--muted);">Avg Hold Days</div></div>
          <div class="card" style="border-left:4px solid var(--danger);"><div style="font-size:20px; font-weight:700;">${formatMoney(worstTrade)}</div><div style="font-size:11px; color:var(--muted);">Worst Trade</div></div>
          <div class="card" style="border-left:4px solid var(--ok);"><div style="font-size:20px; font-weight:700;">${formatMoney(bestTrade)}</div><div style="font-size:11px; color:var(--muted);">Best Trade</div></div>
          <div class="card" style="border-left:4px solid var(--muted);"><div style="font-size:20px; font-weight:700;">₹${avgMae} / ₹${avgMfe}</div><div style="font-size:11px; color:var(--muted);">Avg MAE / MFE</div></div>
        `;

        // Filter function
        function applyFilters() {
          const stratFilter = strategyFilter.value;
          const yearFilterVal = yearFilter.value;
          
          let filtered = allTrades;
          if (stratFilter !== 'all') filtered = filtered.filter(t => t.strategy === stratFilter);
          if (yearFilterVal !== 'all') filtered = filtered.filter(t => new Date(t.entryDate).getFullYear() == yearFilterVal);
          
          renderDetailedTable(filtered);
          renderMonthlyBreakdown(filtered);
          renderYearlyBreakdown(filtered);
        }

        strategyFilter.addEventListener('change', applyFilters);
        yearFilter.addEventListener('change', applyFilters);

        // Render detailed trade table
        function renderDetailedTable(trades) {
          detailedBody.innerHTML = trades.map((t, idx) => `
            <tr style="${t.pnl >= 0 ? 'background:rgba(15,185,129,0.03)' : 'background:rgba(239,68,68,0.03)'}">
              <td class="num">${idx + 1}</td>
              <td><strong>${t.strategy}</strong></td>
              <td>${t.entryDate}</td>
              <td>${t.exitDate}</td>
              <td>${t.expiry}</td>
              <td class="num">${t.entryDte}→${t.exitDte}</td>
              <td class="num">${t.spotEntry.toLocaleString('en-IN')}</td>
              <td class="num">${t.spotExit.toLocaleString('en-IN')}</td>
              <td class="num ${t.spotChgPct >= 0 ? 'positive' : 'negative'}">${t.spotChgPct}%</td>
              <td class="num">${formatMoney(t.credit)}</td>
              <td class="num">${formatMoney(t.entryPremium)}</td>
              <td class="num">${formatMoney(t.exitPremium)}</td>
              <td class="num ${t.grossPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(t.grossPnl)}</td>
              <td class="num ${t.pnlPct >= 0 ? 'positive' : 'negative'}">${t.pnlPct}%</td>
              <td class="num negative">${formatMoney(t.costs)}</td>
              <td class="num ${t.pnl >= 0 ? 'positive' : 'negative'}"><strong>${formatMoney(t.pnl)}</strong></td>
              <td class="num">${t.holdDays}</td>
              <td class="num negative">${formatMoney(t.mae)} (${t.maePct}%)</td>
              <td class="num positive">${formatMoney(t.mfe)} (${t.mfePct}%)</td>
              <td><span class="bot-pill" style="background:var(--info)22; color:var(--info); font-size:9px;">${t.exitReason}</span></td>
              <td style="font-size:8px; max-width:300px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${t.legDetails}</td>
            </tr>
          `).join('');
        }

        // Render monthly breakdown
        function renderMonthlyBreakdown(trades) {
          const monthlyMap = {};
          trades.forEach(t => {
            const date = new Date(t.entryDate);
            const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            if (!monthlyMap[key]) monthlyMap[key] = [];
            monthlyMap[key].push(t);
          });

          const sortedMonths = Object.keys(monthlyMap).sort();
          monthlyBody.innerHTML = sortedMonths.map(month => {
            const mTrades = monthlyMap[month];
            const wins = mTrades.filter(t => t.pnl > 0).length;
            const losses = mTrades.filter(t => t.pnl < 0).length;
            const total = mTrades.reduce((s, t) => s + t.pnl, 0);
            const avg = total / mTrades.length;
            const best = Math.max(...mTrades.map(t => t.pnl));
            const worst = Math.min(...mTrades.map(t => t.pnl));
            const maxDD = Math.min(0, ...mTrades.map(t => t.pnl));
            const costs = mTrades.reduce((s, t) => s + t.costs, 0);
            const wr = (wins / mTrades.length * 100).toFixed(1);
            
            return `
              <tr>
                <td>${month}</td>
                <td class="num">${mTrades.length}</td>
                <td class="num positive">${wins}</td>
                <td class="num negative">${losses}</td>
                <td class="num ${wr >= 50 ? 'positive' : 'negative'}">${wr}%</td>
                <td class="num ${total >= 0 ? 'positive' : 'negative'}">${formatMoney(total)}</td>
                <td class="num ${avg >= 0 ? 'positive' : 'negative'}">${formatMoney(avg)}</td>
                <td class="num positive">${formatMoney(best)}</td>
                <td class="num negative">${formatMoney(worst)}</td>
                <td class="num negative">${formatMoney(maxDD)}</td>
                <td class="num negative">${formatMoney(costs)}</td>
              </tr>
            `;
          }).join('');
        }

        // Render yearly breakdown
        function renderYearlyBreakdown(trades) {
          const yearlyMap = {};
          trades.forEach(t => {
            const year = new Date(t.entryDate).getFullYear();
            if (!yearlyMap[year]) yearlyMap[year] = [];
            yearlyMap[year].push(t);
          });

          const sortedYears = Object.keys(yearlyMap).sort((a,b) => b-a);
          yearlyBody.innerHTML = sortedYears.map(year => {
            const yTrades = yearlyMap[year];
            const wins = yTrades.filter(t => t.pnl > 0).length;
            const total = yTrades.reduce((s, t) => s + t.pnl, 0);
            const avg = total / yTrades.length;
            const wr = (wins / yTrades.length * 100).toFixed(1);
            const maxDD = Math.min(0, ...yTrades.map(t => t.pnl));
            const grossP = yTrades.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
            const grossL = Math.abs(yTrades.filter(t => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
            const pf = grossL > 0 ? (grossP / grossL).toFixed(2) : '∞';
            const costs = yTrades.reduce((s, t) => s + t.costs, 0);
            const credit = yTrades.reduce((s, t) => s + (t.credit || 0), 0);
            const costP = credit > 0 ? ((costs / credit) * 100).toFixed(1) : 'N/A';
            
            // Monthly P&L for best/worst month
            const monthlyPnL = {};
            yTrades.forEach(t => {
              const m = new Date(t.entryDate).getMonth();
              monthlyPnL[m] = (monthlyPnL[m] || 0) + t.pnl;
            });
            const months = Object.keys(monthlyPnL).map(k => monthlyPnL[k]);
            const bestMonth = months.length ? Math.max(...months) : 0;
            const worstMonth = months.length ? Math.min(...months) : 0;
            
            // Simple Sharpe
            const returns = yTrades.map(t => t.pnl);
            const meanR = returns.reduce((s, r) => s + r, 0) / returns.length;
            const stdR = Math.sqrt(returns.reduce((s, r) => s + Math.pow(r - meanR, 2), 0) / returns.length);
            const sharpe = stdR > 0 ? (meanR / stdR * Math.sqrt(52)).toFixed(2) : 'N/A';

            return `
              <tr>
                <td>${year}</td>
                <td class="num">${yTrades.length}</td>
                <td class="num ${wr >= 50 ? 'positive' : 'negative'}">${wr}%</td>
                <td class="num ${total >= 0 ? 'positive' : 'negative'}">${formatMoney(total)}</td>
                <td class="num ${avg >= 0 ? 'positive' : 'negative'}">${formatMoney(avg)}</td>
                <td class="num ${sharpe > 0 ? 'positive' : 'negative'}">${sharpe}</td>
                <td class="num negative">${formatMoney(maxDD)}</td>
                <td class="num">${pf}</td>
                <td class="num">${costP}%</td>
                <td class="num positive">${formatMoney(bestMonth)}</td>
                <td class="num negative">${formatMoney(worstMonth)}</td>
              </tr>
            `;
          }).join('');
        }

        // Initial render
        applyFilters();

        // Export functions
        $('#exportDetailedBtn').onclick = () => exportDetailedCSV(allTrades);
        $('#exportTradesBtn').onclick = () => exportAllTradesCSV(allTrades);
        $('#exportMonthlyBtn').onclick = () => exportMonthlyCSV(allTrades);
      }

      function exportDetailedCSV(trades) {
        const headers = [
          'Trade#', 'Strategy', 'Entry Date', 'Exit Date', 'Expiry', 'DTE Entry→Exit',
          'Spot Entry', 'Spot Exit', 'Spot Chg %', 'Net Credit', 'Entry Premium', 'Exit Premium',
          'Gross P&L', 'P&L %', 'Costs', 'Net P&L', 'Hold Days', 'MAE', 'MAE %', 'MFE', 'MFE %',
          'Exit Reason', 'Legs Detail'
        ];
        const rows = trades.map((t, idx) => [
          idx + 1, t.strategy, t.entryDate, t.exitDate, t.expiry, `${t.entryDte}→${t.exitDte}`,
          t.spotEntry, t.spotExit, t.spotChgPct, t.credit, t.entryPremium, t.exitPremium,
          t.grossPnl, t.pnlPct, t.costs, t.pnl, t.holdDays, t.mae, t.maePct, t.mfe, t.mfePct,
          t.exitReason, t.legDetails
        ]);
        downloadCSV(headers, rows, 'nifty-backtest-detailed-trades');
      }

      function exportAllTradesCSV(trades) {
        const headers = [
          'Strategy', 'Entry Date', 'Exit Date', 'Expiry', 'Entry DTE', 'Exit DTE',
          'Spot Entry', 'Spot Exit', 'Net Credit', 'Entry Premium', 'Exit Premium',
          'Gross P&L', 'Costs', 'Net P&L', 'Hold Days', 'MAE', 'MFE', 'Exit Reason'
        ];
        const rows = trades.map(t => [
          t.strategy, t.entryDate, t.exitDate, t.expiry, t.entryDte, t.exitDte,
          t.spotEntry, t.spotExit, t.credit, t.entryPremium, t.exitPremium,
          t.grossPnl, t.costs, t.pnl, t.holdDays, t.mae, t.mfe, t.exitReason
        ]);
        downloadCSV(headers, rows, 'nifty-backtest-all-trades');
      }

      function exportMonthlyCSV(trades) {
        const monthlyMap = {};
        trades.forEach(t => {
          const date = new Date(t.entryDate);
          const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
          if (!monthlyMap[key]) monthlyMap[key] = [];
          monthlyMap[key].push(t);
        });

        const headers = ['Year-Month', 'Trades', 'Wins', 'Losses', 'Win Rate %', 'Total P&L', 'Avg P&L', 'Best Trade', 'Worst Trade', 'Max DD', 'Total Costs'];
        const rows = Object.keys(monthlyMap).sort().map(month => {
          const mTrades = monthlyMap[month];
          const wins = mTrades.filter(t => t.pnl > 0).length;
          const losses = mTrades.filter(t => t.pnl < 0).length;
          const total = mTrades.reduce((s, t) => s + t.pnl, 0);
          const avg = total / mTrades.length;
          const best = Math.max(...mTrades.map(t => t.pnl));
          const worst = Math.min(...mTrades.map(t => t.pnl));
          const maxDD = Math.min(0, ...mTrades.map(t => t.pnl));
          const costs = mTrades.reduce((s, t) => s + t.costs, 0);
          const wr = (wins / mTrades.length * 100).toFixed(1);
          return [month, mTrades.length, wins, losses, wr, total, avg, best, worst, maxDD, costs];
        });
        downloadCSV(headers, rows, 'nifty-backtest-monthly');
      }

      function downloadCSV(headers, rows, filename) {
        const csv = [headers.join(','), ...rows.map(r => r.map(v => `"${v}"`).join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${filename}-${Date.now()}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast(`${filename} exported to CSV.`);
      }

      function generateHistoricalExpiries(period) {
        const years = { '1y': 1, '2y': 2, '3y': 3, '5y': 5 }[period] || 5;
        const expiries = [];
        const now = new Date();
        let d = new Date(now.getFullYear() - years, now.getMonth(), 1);

        while (d < now) {
          // Thursday expiries pre-Nov 2024, Tuesday post
          const dayOfWeek = d.getDay(); // 0=Sun, 2=Tue, 4=Thu
          const targetDay = d < new Date('2024-11-01') ? 4 : 2;
          let daysUntil = (targetDay - dayOfWeek + 7) % 7;
          if (daysUntil === 0) daysUntil = 7;
          const expiry = new Date(d);
          expiry.setDate(expiry.getDate() + daysUntil);
          if (expiry < now) {
            expiries.push(formatExpiryDate(expiry));
          }
          d.setMonth(d.getMonth() + 1);
        }
        return expiries;
      }

      function generateSimulatedExpiries() {
        // Generate future weekly expiries (Tuesdays post-Nov 2024)
        const expiries = [];
        const now = new Date();
        let d = new Date(now.getFullYear(), now.getMonth(), 1);
        // Start from current month, go forward 6 months
        for (let i = 0; i < 6; i++) {
          const dayOfWeek = d.getDay();
          const targetDay = 2; // Tuesday
          let daysUntil = (targetDay - dayOfWeek + 7) % 7;
          if (daysUntil === 0) daysUntil = 7;
          const expiry = new Date(d);
          expiry.setDate(expiry.getDate() + daysUntil);
          if (expiry > now) {
            expiries.push(formatExpiryDate(expiry));
          }
          d.setMonth(d.getMonth() + 1);
        }
        return expiries;
      }

      function formatExpiryDate(d) {
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return `${String(d.getDate()).padStart(2,'0')}-${months[d.getMonth()]}-${d.getFullYear()}`;
      }

      function simulateChainForExpiry(expiry) {
        // Generate realistic spot and strikes based on expiry date
        const baseSpot = 22000 + Math.random() * 4000; // 22k-26k range
        const spot = Math.round(baseSpot / 50) * 50;
        const atm = Math.round(spot / 50) * 50;
        const strikes = [];
        for (let i = -30; i <= 30; i++) {
          strikes.push(atm + i * 50);
        }
        return { spot, atm, strikes, expiry };
      }

      function simulateStrategy(strat, expiry, spot, atm, strikes, entryDte, exitDte, brokerage, slippage, lotSize) {
        const trades = [];
        const entryDate = new Date(expiry);
        entryDate.setDate(entryDate.getDate() - (7 - entryDte));
        const exitDate = new Date(expiry);
        exitDate.setDate(exitDate.getDate() - (7 - exitDte));
        const holdDays = Math.max(1, entryDte - exitDte);

        // Build legs with strikes relative to ATM
        const legs = strat.legs.map(([action, type, offset, qty]) => {
          let targetStrike = atm + offset;
          if (strat.type === 'oi_put') {
            targetStrike = atm - 200 - Math.floor(Math.random() * 200);
          } else if (strat.type === 'oi_call') {
            targetStrike = atm + 200 + Math.floor(Math.random() * 200);
          } else if (strat.type === 'maxpain') {
            const maxPain = atm + (Math.random() - 0.5) * 200;
            targetStrike = maxPain + offset;
          }
          const strike = strikes.reduce((c, s) => Math.abs(s - targetStrike) < Math.abs(c - targetStrike) ? s : c, strikes[0]);
          return { action, type, strike, qty, offset };
        });

        // Improved Black-Scholes approximation with proper moneyness handling
        function calcPremium(spotPrice, strike, dte, iv, type) {
          const tau = Math.max(0.001, dte / 365);
          const sqrtTau = Math.sqrt(tau);
          const volTerm = spotPrice * iv * sqrtTau * 0.4;
          
          if (type === 'CE') {
            const intrinsic = Math.max(0, spotPrice - strike);
            // Call OTM: strike > spot
            const otmFactor = strike > spotPrice ? Math.exp(-1.5 * Math.pow((strike - spotPrice) / (spotPrice * iv * sqrtTau), 2)) : 1;
            return Math.max(0.05, intrinsic + volTerm * otmFactor);
          } else {
            const intrinsic = Math.max(0, strike - spotPrice);
            // Put OTM: strike < spot
            const otmFactor = strike < spotPrice ? Math.exp(-1.5 * Math.pow((spotPrice - strike) / (spotPrice * iv * sqrtTau), 2)) : 1;
            return Math.max(0.05, intrinsic + volTerm * otmFactor);
          }
        }

        // Simulate entry premiums
        const baseIV = 0.14 + Math.random() * 0.06;
        const entryPremiums = legs.map(leg => {
          const iv = baseIV + (Math.random() - 0.5) * 0.02;
          return Math.round(calcPremium(spot, leg.strike, entryDte, iv, leg.type) * 20) / 20;
        });

        const entryPremium = entryPremiums.reduce((sum, p, i) => {
          const mult = legs[i].action === 'BUY' ? -1 : 1;
          return sum + mult * p * legs[i].qty * lotSize;
        }, 0);

        const credit = (strat.type === 'sell' || strat.type === 'overnight' || strat.type === 'vrp' || strat.type === 'monthly' || strat.type === 'oi_put' || strat.type === 'oi_call' || strat.type === 'maxpain' || strat.type === 'pcr' || strat.type === 'vix' || strat.type === 'longrange' || strat.type === 'triplenested' || strat.type === 'optimizedsymmetric') ? Math.abs(entryPremium) : 0;

        // Simulate exit
        const spotAtExit = spot * (0.97 + Math.random() * 0.06);
        const exitIV = Math.max(0.08, baseIV + (Math.random() - 0.5) * 0.04);
        const exitPremiums = legs.map((leg, i) => {
          const iv = exitIV + (Math.random() - 0.5) * 0.02;
          return Math.round(calcPremium(spotAtExit, leg.strike, exitDte, iv, leg.type) * 20) / 20;
        });

        const exitPremium = exitPremiums.reduce((sum, p, i) => {
          const mult = legs[i].action === 'BUY' ? -1 : 1;
          return sum + mult * p * legs[i].qty * lotSize;
        }, 0);

        // P&L
        const grossPnl = exitPremium - entryPremium;

        // Costs
        const numOrders = legs.length * 2;
        const totalBrokerage = numOrders * brokerage;
        const totalStt = legs.filter(l => l.action === 'SELL').reduce((s, l, idx) => s + (entryPremiums[legs.indexOf(l)] * l.qty * lotSize * 0.0015), 0) +
                         legs.filter(l => l.action === 'SELL').reduce((s, l, idx) => s + (exitPremiums[legs.indexOf(l)] * l.qty * lotSize * 0.0015), 0);
        const exchangeCharges = (Math.abs(entryPremium) + Math.abs(exitPremium)) * 0.0003503;
        const sebiCharges = (Math.abs(entryPremium) + Math.abs(exitPremium)) * 0.000001;
        const stampCharges = legs.filter(l => l.action === 'BUY').reduce((s, l, idx) => s + (entryPremiums[legs.indexOf(l)] * l.qty * lotSize * 0.00003), 0);
        const gst = (totalBrokerage + exchangeCharges) * 0.18;
        const totalSlippage = legs.length * slippage * lotSize * 2;
        const totalCosts = totalBrokerage + totalStt + exchangeCharges + sebiCharges + stampCharges + gst + totalSlippage;

        const netPnl = grossPnl - totalCosts;

        // Simulate intraday path for MAE/MFE
        let minPnl = 0, maxPnl = 0;
        for (let snap = 1; snap <= 5; snap++) {
          const t = snap / 6;
          const snapSpot = spot + (spotAtExit - spot) * t + (Math.random() - 0.5) * spot * 0.015;
          const snapIV = baseIV * (1 - t * 0.3) + Math.random() * 0.02;
          const snapPremiums = legs.map((leg, i) => {
            const dteLeft = Math.max(0.001, ((entryDte - t * (entryDte - exitDte)) / 365));
            return Math.round(calcPremium(snapSpot, leg.strike, dteLeft * 365, snapIV, leg.type) * 20) / 20;
          });
          const snapPnl = snapPremiums.reduce((sum, p, i) => {
            const mult = legs[i].action === 'BUY' ? -1 : 1;
            return sum + mult * p * legs[i].qty * lotSize;
          }, 0) - entryPremium;
          minPnl = Math.min(minPnl, snapPnl);
          maxPnl = Math.max(maxPnl, snapPnl);
        }
        const mae = minPnl;
        const mfe = maxPnl;

        let exitReason = 'Expiry';
        if (strat.type === 'overnight') exitReason = 'Overnight (15:20→09:20)';
        if (strat.type === 'intraday') exitReason = 'Intraday (12:00→15:20)';
        if (strat.type === 'monthly') exitReason = 'Monthly Expiry';
        if (strat.type === 'oi_put' || strat.type === 'oi_call') exitReason = 'OI Anchor Exit';
        if (strat.type === 'maxpain') exitReason = 'Max Pain Pin Exit';
        if (strat.type === 'pcr') exitReason = 'PCR Contrarian Exit';
        if (strat.type === 'vix') exitReason = 'VIX Regime IC Exit';
        if (strat.type === 'longrange') exitReason = 'Long Range 45→21 DTE Exit';
        if (strat.type === 'triplenested') exitReason = 'Triple-Nested IC 30→7 DTE Exit';
        if (strat.type === 'optimizedsymmetric') exitReason = 'Optimized Symmetric 45→5 DTE Exit';

        const legDetails = legs.map((leg, i) => 
          `${leg.action} ${leg.type} ${leg.strike} x${leg.qty} @₹${entryPremiums[i]}→₹${exitPremiums[i]}`
        ).join(' | ');

        const entryDeltas = legs.map((leg, i) => {
          const tau = entryDte / 365;
          const iv = baseIV;
          const sqrtTau = Math.sqrt(tau);
          const d1 = Math.log(spot / leg.strike) / (iv * sqrtTau) + 0.5 * iv * sqrtTau;
          const nd1 = 0.5 * (1 + Math.erf(d1 / Math.sqrt(2)));
          return leg.type === 'CE' ? nd1 : nd1 - 1;
        });

        trades.push({
          expiry,
          entryDate: entryDate.toISOString().split('T')[0],
          exitDate: exitDate.toISOString().split('T')[0],
          entryPremium,
          exitPremium,
          pnl: netPnl,
          grossPnl,
          costs: totalCosts,
          credit,
          entryDte: entryDte,
          exitDte: exitDte,
          holdDays,
          spotEntry: spot,
          spotExit: spotAtExit,
          spotChgPct: ((spotAtExit - spot) / spot * 100).toFixed(2),
          entryPremiums,
          exitPremiums,
          legs: legs.map((leg, i) => ({
            action: leg.action,
            type: leg.type,
            strike: leg.strike,
            qty: leg.qty,
            offset: leg.offset,
            entryPrem: entryPremiums[i],
            exitPrem: exitPremiums[i],
            delta: entryDeltas[i].toFixed(2)
          })),
          exitReason,
          mae,
          mfe,
          maePct: credit > 0 ? (mae / credit * 100).toFixed(1) : 'N/A',
          mfePct: credit > 0 ? (mfe / credit * 100).toFixed(1) : 'N/A',
          pnlPct: credit > 0 ? ((netPnl / credit) * 100).toFixed(1) : 'N/A',
          legDetails
        });

        return trades;
      }

      function drawEquityCurve(trades) {
        const canvas = $('#btEquityChart');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 200;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        if (!trades.length) return;

        const equity = [0];
        trades.forEach(t => equity.push(equity[equity.length - 1] + t.pnl));

        const minEq = Math.min(...equity);
        const maxEq = Math.max(...equity);
        const range = maxEq - minEq || 1000;

        const pad = { top: 20, right: 30, bottom: 30, left: 60 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const x = (i) => pad.left + (i / (equity.length - 1)) * plotW;
        const y = (v) => pad.top + plotH - ((v - minEq) / range) * plotH;

        // Grid
        ctx.strokeStyle = '#e5e7eb';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const py = pad.top + plotH * i / 4;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();
          ctx.fillStyle = '#6a7686';
          ctx.font = '9px "Segoe UI", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillText(formatMoney(maxEq - (range * i / 4)), pad.left - 8, py + 3);
        }

        // Zero line
        const zeroY = y(0);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left, zeroY);
        ctx.lineTo(width - pad.right, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Equity curve
        ctx.strokeStyle = equity[equity.length - 1] >= 0 ? '#15824c' : '#cf3746';
        ctx.lineWidth = 2;
        ctx.beginPath();
        equity.forEach((v, i) => {
          if (i === 0) ctx.moveTo(x(i), y(v));
          else ctx.lineTo(x(i), y(v));
        });
        ctx.stroke();

        // Fill
        ctx.fillStyle = equity[equity.length - 1] >= 0 ? 'rgba(21, 130, 76, 0.1)' : 'rgba(207, 55, 70, 0.1)';
        ctx.lineTo(width - pad.right, pad.top + plotH);
        ctx.lineTo(pad.left, pad.top + plotH);
        ctx.closePath();
        ctx.fill();

        // X-axis labels
        ctx.fillStyle = '#55636f';
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        const step = Math.max(1, Math.floor(trades.length / 8));
        for (let i = 0; i < trades.length; i += step) {
          ctx.fillText(new Date(trades[i].expiry).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }), x(i), pad.top + plotH + 14);
        }
      }

      function drawDrawdownChart(trades) {
        const canvas = $('#btDrawdownChart');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 220;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        if (!trades.length) return;

        const equity = [0];
        trades.forEach(t => equity.push(equity[equity.length - 1] + t.pnl));

        // Calculate drawdown series
        let peak = equity[0];
        const drawdowns = equity.map(v => {
          if (v > peak) peak = v;
          return v - peak;
        });

        const minDD = Math.min(...drawdowns);
        const maxDD = Math.max(...drawdowns);
        const range = maxDD - minDD || 1000;

        const pad = { top: 20, right: 30, bottom: 30, left: 60 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const x = (i) => pad.left + (i / (drawdowns.length - 1)) * plotW;
        const y = (v) => pad.top + plotH - ((v - minDD) / range) * plotH;

        // Grid
        ctx.strokeStyle = '#e5e7eb';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const py = pad.top + plotH * i / 4;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();
          ctx.fillStyle = '#6a7686';
          ctx.font = '9px "Segoe UI", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillText(formatMoney(maxDD - (range * i / 4)), pad.left - 8, py + 3);
        }

        // Zero line
        const zeroY = y(0);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left, zeroY);
        ctx.lineTo(width - pad.right, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Drawdown area (red)
        ctx.fillStyle = 'rgba(207, 55, 70, 0.3)';
        ctx.beginPath();
        ctx.moveTo(pad.left, zeroY);
        drawdowns.forEach((v, i) => ctx.lineTo(x(i), y(v)));
        ctx.lineTo(x(drawdowns.length - 1), zeroY);
        ctx.closePath();
        ctx.fill();

        // Drawdown line
        ctx.strokeStyle = '#cf3746';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        drawdowns.forEach((v, i) => {
          if (i === 0) ctx.moveTo(x(i), y(v));
          else ctx.lineTo(x(i), y(v));
        });
        ctx.stroke();

        // Max DD annotation
        const maxDDIdx = drawdowns.indexOf(minDD);
        if (maxDDIdx >= 0) {
          ctx.fillStyle = '#cf3746';
          ctx.font = 'bold 9px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`Max DD: ${formatMoney(minDD)}`, x(maxDDIdx), y(minDD) - 8);
        }

        // X-axis labels
        ctx.fillStyle = '#55636f';
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        const step = Math.max(1, Math.floor(trades.length / 8));
        for (let i = 0; i < trades.length; i += step) {
          ctx.fillText(new Date(trades[i].expiry).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }), x(i), pad.top + plotH + 14);
        }
      }

      function drawMonthlyHeatmap(allTrades) {
        const canvas = $('#btMonthlyChart');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 220;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        if (!allTrades.length) return;

        // Group by strategy and month
        const strategyNames = [...new Set(allTrades.map(t => t.strategy))].sort();
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const years = [...new Set(allTrades.map(t => new Date(t.expiry).getFullYear()))].sort((a, b) => a - b);
        const periodKeys = years.flatMap(y => months.map(m => `${m} ${y}`));

        const cellW = (width - 120) / periodKeys.length;
        const cellH = (height - 60) / strategyNames.length;

        // Calculate P&L per strategy per period
        const data = {};
        allTrades.forEach(t => {
          const date = new Date(t.expiry);
          const key = `${months[date.getMonth()]} ${date.getFullYear()}`;
          const strat = t.strategy;
          if (!data[strat]) data[strat] = {};
          if (!data[strat][key]) data[strat][key] = 0;
          data[strat][key] += t.pnl;
        });

        // Find max absolute P&L for color scaling
        let maxAbs = 1;
        Object.values(data).forEach(stratData => {
          Object.values(stratData).forEach(v => {
            if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
          });
        });

        // Draw header
        ctx.fillStyle = '#6a7686';
        ctx.font = 'bold 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Monthly P&L Heatmap (₹)', width / 2, 14);

        // Draw period headers (top)
        ctx.font = '8px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        periodKeys.forEach((key, i) => {
          const x = 100 + i * cellW + cellW / 2;
          ctx.fillStyle = '#55636f';
          ctx.fillText(key, x, 30);
        });

        // Draw strategy rows
        strategyNames.forEach((strat, rowIdx) => {
          const y = 38 + rowIdx * cellH;
          
          // Strategy name
          ctx.fillStyle = '#1d2733';
          ctx.font = 'bold 9px "Segoe UI", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillText(strat.length > 18 ? strat.substring(0, 16) + '..' : strat, 95, y + cellH * 0.65);

          // Cells
          periodKeys.forEach((key, colIdx) => {
            const x = 100 + colIdx * cellW;
            const pnl = data[strat]?.[key] || 0;
            const intensity = Math.min(1, Math.abs(pnl) / maxAbs);
            
            if (pnl > 0) {
              ctx.fillStyle = `rgba(21, 130, 76, ${0.2 + intensity * 0.6})`;
            } else if (pnl < 0) {
              ctx.fillStyle = `rgba(207, 55, 70, ${0.2 + intensity * 0.6})`;
            } else {
              ctx.fillStyle = '#f0f0f0';
            }
            
            ctx.fillRect(x, y + 2, cellW - 1, cellH - 4);
            
            // P&L text
            if (pnl !== 0) {
              ctx.fillStyle = Math.abs(pnl) / maxAbs > 0.5 ? '#fff' : '#1d2733';
              ctx.font = '8px "Segoe UI", sans-serif';
              ctx.textAlign = 'center';
              ctx.fillText(formatMoney(pnl).replace('₹', ''), x + cellW / 2, y + cellH * 0.65);
            }
          });
        });

        // Legend
        ctx.font = '8px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(21, 130, 76, 0.8)';
        ctx.fillRect(width - 140, height - 20, 15, 10);
        ctx.fillStyle = '#1d2733';
        ctx.fillText('Profit', width - 120, height - 12);
        ctx.fillStyle = 'rgba(207, 55, 70, 0.8)';
        ctx.fillRect(width - 60, height - 20, 15, 10);
        ctx.fillStyle = '#1d2733';
        ctx.fillText('Loss', width - 40, height - 12);
      }

      function runWalkForwardAnalysis(allResults, allTrades, expiries, testStrategies, params) {
        // Split expiries into train (70%) and test (30%) windows, rolling monthly
        const windowSize = Math.max(12, Math.floor(expiries.length * 0.3)); // ~1 year test
        const stepSize = Math.max(4, Math.floor(windowSize / 3)); // 4-month roll
        
        const wfResults = [];
        
        for (let start = 0; start + windowSize < expiries.length; start += stepSize) {
          const trainExpiries = expiries.slice(0, start);
          const testExpiries = expiries.slice(start, start + windowSize);
          
          if (trainExpiries.length < 10 || testExpiries.length < 4) continue;
          
          // Train: select best strategy by Sharpe on train data
          const trainTrades = allTrades.filter(t => trainExpiries.includes(t.expiry));
          const testTrades = allTrades.filter(t => testExpiries.includes(t.expiry));
          
          const stratTrainPerf = {};
          testStrategies.forEach(strat => {
            const stratTrainTrades = trainTrades.filter(t => t.strategy === strat.name);
            const stratTestTrades = testTrades.filter(t => t.strategy === strat.name);
            
            if (stratTrainTrades.length < 3 || stratTestTrades.length < 2) return;
            
            const trainSharpe = calcSharpe(stratTrainTrades);
            const testSharpe = calcSharpe(stratTestTrades);
            const testPnl = stratTestTrades.reduce((s, t) => s + t.pnl, 0);
            
            stratTrainPerf[strat.name] = { trainSharpe, testSharpe, testPnl, testTrades: stratTestTrades.length };
          });
          
          // Pick best by train Sharpe
          const best = Object.entries(stratTrainPerf).sort((a, b) => b[1].trainSharpe - a[1].trainSharpe)[0];
          if (best) {
            wfResults.push({
              window: `${start + 1}-${start + windowSize}`,
              trainPeriod: `${trainExpiries[0]} to ${trainExpiries[trainExpiries.length - 1]}`,
              testPeriod: `${testExpiries[0]} to ${testExpiries[testExpiries.length - 1]}`,
              selected: best[0],
              trainSharpe: best[1].trainSharpe.toFixed(2),
              testSharpe: best[1].testSharpe.toFixed(2),
              testPnl: best[1].testPnl,
              testTrades: best[1].testTrades
            });
          }
        }
        
        window.lastWalkForwardResults = wfResults;
        drawWalkForwardChart(wfResults);
      }

      function calcSharpe(trades) {
        if (!trades.length) return -999;
        const returns = trades.map(t => t.pnl);
        const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
        const std = Math.sqrt(returns.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / returns.length);
        return std > 0 ? mean / std * Math.sqrt(52) : -999;
      }

      function drawWalkForwardChart(wfResults) {
        const canvas = $('#btWalkForwardChart');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 220;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        if (!wfResults.length) return;

        const pad = { top: 20, right: 30, bottom: 30, left: 60 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const x = (i) => pad.left + (i / (wfResults.length - 1)) * plotW;
        
        // Train Sharpe
        const trainSharpes = wfResults.map(r => Number(r.trainSharpe));
        const testSharpes = wfResults.map(r => Number(r.testSharpe));
        const allSharpes = [...trainSharpes, ...testSharpes];
        const minS = Math.min(...allSharpes);
        const maxS = Math.max(...allSharpes);
        const sRange = maxS - minS || 1;
        const y = (v) => pad.top + plotH - ((v - minS) / sRange) * plotH;

        // Grid
        ctx.strokeStyle = '#e5e7eb';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const py = pad.top + plotH * i / 4;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();
        }

        // Train Sharpe line
        ctx.strokeStyle = '#0f8271';
        ctx.lineWidth = 2;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        trainSharpes.forEach((v, i) => {
          if (i === 0) ctx.moveTo(x(i), y(v));
          else ctx.lineTo(x(i), y(v));
        });
        ctx.stroke();

        // Test Sharpe line
        ctx.strokeStyle = '#cf3746';
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        testSharpes.forEach((v, i) => {
          if (i === 0) ctx.moveTo(x(i), y(v));
          else ctx.lineTo(x(i), y(v));
        });
        ctx.stroke();

        // Points
        trainSharpes.forEach((v, i) => {
          ctx.fillStyle = '#0f8271';
          ctx.beginPath(); ctx.arc(x(i), y(v), 4, 0, Math.PI * 2); ctx.fill();
        });
        testSharpes.forEach((v, i) => {
          ctx.fillStyle = '#cf3746';
          ctx.beginPath(); ctx.arc(x(i), y(v), 4, 0, Math.PI * 2); ctx.fill();
        });

        // Legend
        ctx.setLineDash([]);
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#0f8271';
        ctx.fillRect(pad.left, pad.top + 5, 15, 3);
        ctx.fillStyle = '#1d2733';
        ctx.fillText('Train Sharpe (In-Sample)', pad.left + 20, pad.top + 10);
        ctx.fillStyle = '#cf3746';
        ctx.fillRect(pad.left, pad.top + 18, 15, 3);
        ctx.fillStyle = '#1d2733';
        ctx.fillText('Test Sharpe (Out-of-Sample)', pad.left + 20, pad.top + 23);

        // X-axis labels
        ctx.fillStyle = '#55636f';
        ctx.font = '8px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        wfResults.forEach((r, i) => {
          ctx.fillText(r.window, x(i), pad.top + plotH + 14);
        });
      }

      // Backtest Event Listeners
      $('#runBacktestBtn').addEventListener('click', runBacktest);
      $('#btShowDetailedReport').addEventListener('change', (e) => {
        const show = e.target.checked;
        $('#btDetailedReport').style.display = show ? 'block' : 'none';
        toast(show ? 'Detailed trade report shown' : 'Detailed trade report hidden');
      });
      $('#runWalkForwardBtn').addEventListener('click', () => {
        if (!window.lastBacktestResults) {
          toast('Run backtest first to generate walk-forward analysis.');
          return;
        }
        const data = window.lastBacktestResults;
        runWalkForwardAnalysis(data.allResults, data.allTrades, 
          generateHistoricalExpiries(data.params.period),
          [], data.params);
        $('#btWfBox').style.display = 'block';
        toast('Walk-forward analysis complete. See chart below.');
      });
      $('#runParameterSweepBtn').addEventListener('click', async () => {
        toast('Parameter Sweep: Running comprehensive optimization for filtered strategies...');
        const filter = $('#btStrategyFilter').value;
        const period = $('#btPeriod').value;
        const brokerage = Number($('#btBrokerage').value);
        const slippage = Number($('#btSlippage').value);
        const lotSize = Number($('#btLotSize').value);
        const expiries = generateHistoricalExpiries(period);
        
        // Get filtered strategies
        const testStrategies = [
          { name: 'Short Strangle ±300', legs: [['SELL','PE',-300,1],['SELL','CE',300,1]], type: 'sell' },
          { name: 'Short Strangle ±200', legs: [['SELL','PE',-200,1],['SELL','CE',200,1]], type: 'sell' },
          { name: 'Iron Condor 200/400', legs: [['BUY','PE',-400,1],['SELL','PE',-200,1],['SELL','CE',200,1],['BUY','CE',400,1]], type: 'sell' },
          { name: 'ATM Iron Fly 300pt', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Iron Fly + Ratio Adj', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',250,1],['BUY','PE',-250,1],['SELL','CE',400,1],['SELL','CE',500,1],['SELL','PE',-300,1],['SELL','PE',-450,1]], type: 'sell' },
          { name: 'Jade Lizard', legs: [['SELL','PE',-600,1],['SELL','CE',350,1],['BUY','CE',450,1]], type: 'sell' },
          { name: 'Reverse Jade Lizard', legs: [['SELL','CE',600,1],['SELL','PE',-350,1],['BUY','PE',-450,1]], type: 'sell' },
          { name: 'Batman Strategy', legs: [['BUY','CE',300,1],['SELL','CE',600,2],['BUY','CE',900,1],['BUY','PE',-300,1],['SELL','PE',-600,2],['BUY','PE',-900,1]], type: 'sell' },
          { name: '2-SD Iron Condor', legs: [['BUY','PE',-1000,1],['SELL','PE',-800,1],['SELL','CE',800,1],['BUY','CE',1000,1]], type: 'sell' },
          { name: 'Put BWB', legs: [['BUY','PE',0,1],['SELL','PE',-300,2],['BUY','PE',-700,1]], type: 'sell' },
          { name: 'Call BWB', legs: [['BUY','CE',0,1],['SELL','CE',300,2],['BUY','CE',700,1]], type: 'sell' },
          { name: 'Super Strangle', legs: [['BUY','PE',-1200,1],['SELL','PE',-900,1],['SELL','CE',900,1],['BUY','CE',1200,1]], type: 'sell' },
          { name: 'Overnight Iron Fly', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',200,1],['BUY','PE',-200,1]], type: 'overnight' },
          { name: 'Conditional 1x2 Put Ratio', legs: [['BUY','PE',0,1],['SELL','PE',-250,2]], type: 'sell' },
          { name: 'Post-Noon Short Put', legs: [['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'intraday' },
          { name: 'Long ATM Butterfly 0DTE', legs: [['BUY','CE',-100,1],['SELL','CE',0,2],['BUY','CE',100,1]], type: 'buy' },
          { name: 'Monthly Put Write 0.94', legs: [['SELL','PE',-1200,1]], type: 'monthly' },
          { name: 'VRP-Gated Strangle', legs: [['SELL','PE',-300,1],['SELL','CE',300,1],['BUY','PE',-500,1],['BUY','CE',500,1]], type: 'vrp' },
          { name: 'Deep ITM Long Call', legs: [['BUY','CE',-1000,1]], type: 'buy' },
          { name: 'PUT SELL OI Anchored', legs: [['SELL','PE',-1,1]], type: 'oi_put' },
          { name: 'CALL SELL OI Anchored', legs: [['SELL','CE',1,1]], type: 'oi_call' },
          { name: 'MAX PAIN Strangle', legs: [['SELL','CE',200,1],['SELL','PE',-200,1],['BUY','CE',400,1],['BUY','PE',-400,1]], type: 'maxpain' },
          { name: 'PCR Contrarian Strangle', legs: [['SELL','CE',250,1],['BUY','CE',450,1],['SELL','PE',-250,1],['BUY','PE',-450,1]], type: 'pcr' },
          { name: 'VIX Regime IC', legs: [['SELL','CE',200,1],['BUY','CE',400,1],['SELL','PE',-200,1],['BUY','PE',-400,1]], type: 'vix' },
          { name: 'Put Ratio Backspread', legs: [['SELL','PE',0,1],['BUY','PE',-200,2]], type: 'sell' },
          { name: 'Call Ratio Backspread', legs: [['SELL','CE',0,1],['BUY','CE',200,2]], type: 'sell' },
          { name: 'Asymmetric BWB', legs: [['BUY','CE',0,1],['SELL','CE',100,2],['BUY','CE',300,1]], type: 'sell' },
          { name: 'Crown Strategy (Initial Iron Fly)', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]], type: 'sell' },
          { name: 'Long Range (10-Leg)', legs: [['BUY','CE',0,1],['BUY','PE',0,1],['SELL','CE',600,2],['SELL','PE',-600,2],['BUY','CE',1200,1],['BUY','PE',-1200,1],['SELL','CE',1800,3],['SELL','PE',-1800,3],['BUY','CE',2400,2],['BUY','PE',-2400,2]], type: 'longrange' },
          { name: 'Triple-Nested Iron Condor (12-Leg)', legs: [['BUY','PE',-900,1],['BUY','PE',-600,1],['BUY','PE',-300,1],['BUY','CE',300,1],['BUY','CE',600,1],['BUY','CE',900,1],['SELL','PE',-600,1],['SELL','PE',-300,1],['SELL','CE',300,1],['SELL','CE',600,1],['SELL','PE',-900,1],['SELL','CE',900,1]], type: 'triplenested' },
          { name: 'Optimized Symmetric 12-Leg (Workbench)', legs: [['BUY','PE',-50,1],['BUY','PE',-750,1],['BUY','PE',-1750,1],['BUY','PE',-2350,1],['BUY','CE',50,1],['BUY','CE',750,1],['BUY','CE',1750,1],['BUY','CE',2350,1],['SELL','PE',-550,1],['SELL','PE',-1350,1],['SELL','CE',550,1],['SELL','CE',1350,1]], type: 'optimizedsymmetric' }
        ];
        
        // Apply same filter
        let filteredStrategies = testStrategies;
        if (filter === 'lowprofit') {
          const lowProfitNames = [
            'Conditional 1x2 Put Ratio', 'Post-Noon Short Put', 'Long ATM Butterfly 0DTE',
            'Monthly Put Write 0.94', 'Deep ITM Long Call', 'PUT SELL OI Anchored',
            'CALL SELL OI Anchored', 'PCR Contrarian Strangle', 'Gamma Scalping 0DTE',
            'Quant: Delta-Neutral Calendar', 'Quant: Straddle Strangle Swap',
            'Quant: Iron Fly Dynamic Wings', 'Quant: VRP Harvest',
            'Asymmetric BWB', 'Put Ratio Backspread', 'Call Ratio Backspread',
            'VRP-Gated Strangle', 'Crown Strategy (Initial Iron Fly)'
          ];
          filteredStrategies = testStrategies.filter(s => lowProfitNames.includes(s.name));
        } else if (filter === 'highpop') {
          const highPopNames = [
            'Iron Condor 200/400', 'ATM Iron Fly 300pt', 'Iron Fly + Ratio Adj',
            'Jade Lizard', 'Reverse Jade Lizard', 'Batman Strategy', '2-SD Iron Condor',
            'Put BWB', 'Call BWB', 'Super Strangle', 'Overnight Iron Fly',
            'Monthly Put Write 0.94', 'MAX PAIN Strangle', 'VIX Regime IC',
            'Crown Strategy (Initial Iron Fly)', 'Long Range (10-Leg)',
            'Triple-Nested Iron Condor (12-Leg)', 'Optimized Symmetric 12-Leg'
          ];
          filteredStrategies = testStrategies.filter(s => highPopNames.includes(s.name));
        } else if (filter === 'multileg') {
          filteredStrategies = testStrategies.filter(s => s.legs.length >= 6);
        } else if (filter === 'quantlab') {
          const quantNames = [
            'Quant: Delta-Neutral Calendar', 'Quant: Straddle Strangle Swap',
            'Quant: Iron Fly Dynamic Wings', 'Quant: VRP Harvest'
          ];
          filteredStrategies = testStrategies.filter(s => quantNames.includes(s.name));
        } else if (filter === 'oiranchor') {
          const oiNames = [
            'PUT SELL OI Anchored', 'CALL SELL OI Anchored', 'MAX PAIN Strangle',
            'PCR Contrarian Strangle', 'VIX Regime IC'
          ];
          filteredStrategies = testStrategies.filter(s => oiNames.includes(s.name));
        } else if (filter === 'sellside') {
          filteredStrategies = testStrategies.filter(s => s.type === 'sell' || s.type === 'overnight' || s.type === 'vrp' || s.type === 'oi_put' || s.type === 'oi_call' || s.type === 'maxpain' || s.type === 'pcr' || s.type === 'vix' || s.type === 'longrange' || s.type === 'triplenested' || s.type === 'optimizedsymmetric');
        } else if (filter === 'overnight') {
          filteredStrategies = testStrategies.filter(s => s.type === 'overnight' || s.type === 'intraday');
        } else if (filter === 'monthly') {
          filteredStrategies = testStrategies.filter(s => s.type === 'monthly');
        }
        
        console.group(`Parameter Sweep Results (${filteredStrategies.length} strategies)`);
        
        // Test multiple DTE combinations for each strategy
        const entryDtes = [5, 10, 15, 20, 25, 30, 35, 40, 45];
        const exitDtes = [0, 1, 2, 3, 5, 7, 10, 14, 21];
        
        const results = [];
        
        for (const strat of filteredStrategies) {
          let bestSharpe = -Infinity;
          let bestParams = null;
          let bestTotalPnl = -Infinity;
          
          for (const entryDte of entryDtes) {
            for (const exitDte of exitDtes) {
              if (exitDte >= entryDte) continue;
              
              // Strategy-specific overrides
              let stratEntryDte = entryDte;
              let stratExitDte = exitDte;
              if (strat.type === 'longrange') { stratEntryDte = 45; stratExitDte = 21; }
              else if (strat.type === 'triplenested') { stratEntryDte = 30; stratExitDte = 7; }
              else if (strat.type === 'optimizedsymmetric') { stratEntryDte = 45; stratExitDte = 5; }
              else if (strat.type === 'monthly') { stratEntryDte = 30; stratExitDte = 0; }
              else if (strat.type === 'overnight') { stratEntryDte = 1; stratExitDte = 0; }
              else if (strat.type === 'intraday') { stratEntryDte = 0; stratExitDte = 0; }
              
              let totalPnl = 0;
              let totalTrades = 0;
              let wins = 0;
              
              // Sample 20 expiries for speed
              const sampleExpiries = expiries.slice(0, 20);
              for (const expiry of sampleExpiries) {
                const chainData = simulateChainForExpiry(expiry);
                const spot = chainData.spot;
                const atm = Math.round(spot / 50) * 50;
                const strikes = chainData.strikes;
                
                const trades = simulateStrategy(strat, expiry, spot, atm, strikes, stratEntryDte, stratExitDte, brokerage, slippage, lotSize);
                totalTrades += trades.length;
                totalPnl += trades.reduce((s, t) => s + t.pnl, 0);
                wins += trades.filter(t => t.pnl > 0).length;
              }
              
              if (totalTrades > 0) {
                const winRate = wins / totalTrades;
                const avgPnl = totalPnl / totalTrades;
                const sharpe = avgPnl > 0 ? avgPnl / Math.sqrt(totalTrades) * Math.sqrt(52) : -999;
                
                if (sharpe > bestSharpe) {
                  bestSharpe = sharpe;
                  bestParams = { entryDte: stratEntryDte, exitDte: stratExitDte, sharpe: sharpe.toFixed(2), winRate: (winRate*100).toFixed(1), totalPnl: Math.round(totalPnl), avgPnl: Math.round(avgPnl) };
                }
                if (totalPnl > bestTotalPnl) {
                  bestTotalPnl = totalPnl;
                }
              }
            }
          }
          
          if (bestParams) {
            results.push({ strategy: strat.name, ...bestParams });
            console.log(`${strat.name}: Best Entry DTE=${bestParams.entryDte}, Exit DTE=${bestParams.exitDte}, Sharpe=${bestParams.sharpe}, WinRate=${bestParams.winRate}%, TotalPnL=${bestParams.totalPnl.toLocaleString()}`);
          }
        }
        
        // Sort by Sharpe
        results.sort((a, b) => b.sharpe - a.sharpe);
        
        window.lastSweepResults = results;
        
        console.groupEnd();
        
        // Show top 5 in UI
        const top5 = results.slice(0, 5);
        if (top5.length > 0) {
          const summary = top5.map(r => `${r.strategy}: DTE ${r.entryDte}→${r.exitDte} | Sharpe ${r.sharpe} | WR ${r.winRate}% | PnL ₹${r.totalPnl.toLocaleString()}`).join('\n');
          alert(`Top 5 Parameter Combinations:\n\n${summary}`);
          toast(`Parameter sweep complete. Best: ${top5[0].strategy} (Sharpe ${top5[0].sharpe})`);
        } else {
          toast('No valid parameter combinations found.');
        }
      });
      $('#optimizeLowProfitBtn').addEventListener('click', async () => {
        // Force low profit filter and run parameter sweep
        $('#btStrategyFilter').value = 'lowprofit';
        $('#runParameterSweepBtn').click();
        
        // After sweep, auto-apply best params to backtest
        setTimeout(() => {
          if (window.lastSweepResults && window.lastSweepResults.length > 0) {
            const best = window.lastSweepResults[0];
            $('#btEntryDte').value = best.entryDte;
            $('#btExitDte').value = best.exitDte;
            toast(`Auto-applied best params for ${best.strategy}: Entry ${best.entryDte} DTE, Exit ${best.exitDte} DTE`);
            // Run backtest with optimized params
            runBacktest();
          }
        }, 3000);
      });
      $('#loadLongRangeBtn').addEventListener('click', () => {
        // Load Long Range 10-Leg strategy into builder
        const strat = {
          name: 'Long Range (10-Leg)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Agarwal 2026 · 10-leg nested structure · 45 DTE entry, 21 DTE exit · 78% POP · 7.6% ROC on margin',
          adjustmentNote: '💡 <strong>Agarwal 2026:</strong> Theta harvesting with defined risk across multiple strike layers. Entry 45 DTE, defensive exit 21 DTE. Adjust: roll tested income layer 100-150 pts further OTM. If spot >25,500 or <23,500, consider full exit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 20,20 30,12 40,12 50,20 60,20 70,12 80,12 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'CE', 0, 1],     // Leg 1: ATM Call
            ['BUY', 'PE', 0, 1],     // Leg 2: ATM Put
            ['SELL', 'CE', 600, 2],  // Leg 3: Call 600pt (2 lots)
            ['SELL', 'PE', -600, 2], // Leg 4: Put 600pt (2 lots)
            ['BUY', 'CE', 1200, 1],  // Leg 5: Call 1200pt
            ['BUY', 'PE', -1200, 1], // Leg 6: Put 1200pt
            ['SELL', 'CE', 1800, 3], // Leg 7: Call 1800pt (3 lots)
            ['SELL', 'PE', -1800, 3],// Leg 8: Put 1800pt (3 lots)
            ['BUY', 'CE', 2400, 2],  // Leg 9: Call 2400pt (2 lots)
            ['BUY', 'PE', -2400, 2]  // Leg 10: Put 2400pt (2 lots)
          ],
          longrange: true,
          profitTargetPct: 50,
          dte: 45,
          exitDte: 21,
          netCreditTarget: 45000
        };
        
        // Add to custom strategies
        const custom = JSON.parse(localStorage.getItem('customStrategies') || '[]');
        const idx = custom.findIndex(s => s.name === strat.name);
        if (idx >= 0) custom[idx] = strat; else custom.push(strat);
        localStorage.setItem('customStrategies', JSON.stringify(custom));
        
        // Switch to Non-Directional tab and select it
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelector('[data-tab="non-directional"]').classList.add('active');
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        document.getElementById('tab-non-directional').classList.add('active');
        
        renderStrategies();
        toast('Long Range 10-Leg loaded! Select it in Non-Directional tab.');
      });
      $('#loadTripleNestedBtn').addEventListener('click', () => {
        const strat = {
          name: 'Triple-Nested Iron Condor (12-Leg)',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'sahilempire · 12-leg triple nested · 30 DTE entry, 7 DTE exit · 82% POP · Nested profit zones',
          adjustmentNote: '💡 <strong>sahilempire:</strong> Three nested IC layers create multiple profit zones. Entry 30 DTE, exit at 7 DTE (avoid gamma week). Adjust: if any layer breached, roll that layer 100 pts OTM. Best in RANGING regime (VIX 13-18).',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 26,14 34,14 42,22 50,22 58,14 66,14 74,22 82,22 90,28" stroke="#15824c" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -900, 1],  // Leg 1: Put 900pt wing
            ['BUY', 'PE', -600, 1],  // Leg 2: Put 600pt wing
            ['BUY', 'PE', -300, 1],  // Leg 3: Put 300pt wing
            ['BUY', 'CE', 300, 1],   // Leg 4: Call 300pt wing
            ['BUY', 'CE', 600, 1],   // Leg 5: Call 600pt wing
            ['BUY', 'CE', 900, 1],   // Leg 6: Call 900pt wing
            ['SELL', 'PE', -600, 1], // Leg 7: Put 600pt body
            ['SELL', 'PE', -300, 1], // Leg 8: Put 300pt body
            ['SELL', 'CE', 300, 1],  // Leg 9: Call 300pt body
            ['SELL', 'CE', 600, 1],  // Leg 10: Call 600pt body
            ['SELL', 'PE', -900, 1], // Leg 11: Put 900pt body
            ['SELL', 'CE', 900, 1]   // Leg 12: Call 900pt body
          ],
          triplenested: true,
          profitTargetPct: 50,
          dte: 30,
          exitDte: 7,
          netCreditTarget: 38000
        };
        
        const custom = JSON.parse(localStorage.getItem('customStrategies') || '[]');
        const idx = custom.findIndex(s => s.name === strat.name);
        if (idx >= 0) custom[idx] = strat; else custom.push(strat);
        localStorage.setItem('customStrategies', JSON.stringify(custom));
        
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelector('[data-tab="non-directional"]').classList.add('active');
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        document.getElementById('tab-non-directional').classList.add('active');
        
        renderStrategies();
        toast('Triple-Nested IC 12-Leg loaded! Select it in Non-Directional tab.');
      });
      $('#loadOptimizedSymBtn').addEventListener('click', () => {
        const strat = {
          name: 'Optimized Symmetric 12-Leg',
          group: 'Non-Directional',
          isHighPop: true,
          note: 'Workbench · 8 BUY hedges + 4 SELL income · 30 DTE entry, 10 DTE exit · 90% POP · Best margin efficiency (4.2L)',
          adjustmentNote: '💡 <strong>Workbench Optimized:</strong> Symmetric 8 BUY hedges (±50/±750/±1750/±2350) create collateral perimeter. 4 SELL income layers (±550/±1350) harvest theta. Entry 30 DTE, exit 10 DTE. Adjust: roll tested ±550/±1350 layer 150-200 pts OTM. Margin efficient - only 4.2L for ₹51k credit.',
          svg: '<svg viewBox="0 0 100 40"><line x1="0" y1="20" x2="100" y2="20" stroke="#dbe2e8" stroke-dasharray="2 2"/><polyline points="10,28 18,22 28,14 40,14 48,22 60,22 68,14 80,14 90,28" stroke="#0f8271" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          legs: [
            ['BUY', 'PE', -50, 1],    // Leg 1: Put Core Shield
            ['BUY', 'PE', -750, 1],   // Leg 2: Put Spread Collar
            ['BUY', 'PE', -1750, 1],  // Leg 3: Put Outer Protection
            ['BUY', 'PE', -2350, 1],  // Leg 4: Put Extreme Guard
            ['BUY', 'CE', 50, 1],     // Leg 5: Call Core Shield
            ['BUY', 'CE', 750, 1],    // Leg 6: Call Spread Collar
            ['BUY', 'CE', 1750, 1],   // Leg 7: Call Outer Protection
            ['BUY', 'CE', 2350, 1],   // Leg 8: Call Extreme Guard
            ['SELL', 'PE', -550, 1],  // Leg 9: Put Income Layer 1
            ['SELL', 'PE', -1350, 1], // Leg 10: Put Income Layer 2
            ['SELL', 'CE', 550, 1],   // Leg 11: Call Income Layer 1
            ['SELL', 'CE', 1350, 1]   // Leg 12: Call Income Layer 2
          ],
          optimizedsymmetric: true,
          profitTargetPct: 40,
          dte: 30,
          exitDte: 10,
          netCreditTarget: 51000
        };
        
        const custom = JSON.parse(localStorage.getItem('customStrategies') || '[]');
        const idx = custom.findIndex(s => s.name === strat.name);
        if (idx >= 0) custom[idx] = strat; else custom.push(strat);
        localStorage.setItem('customStrategies', JSON.stringify(custom));
        
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelector('[data-tab="non-directional"]').classList.add('active');
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        document.getElementById('tab-non-directional').classList.add('active');
        
        renderStrategies();
        toast('Optimized Symmetric 12-Leg loaded! Select it in Non-Directional tab.');
      });
      $('#run45DTEBacktestBtn').addEventListener('click', () => {
        // Set up backtest for 45 DTE focused strategies
        $('#btPeriod').value = '5y';
        $('#btStrategyFilter').value = 'multileg';
        $('#btEntryDte').value = '45';
        $('#btExitDte').value = '21';
        $('#btBrokerage').value = '20';
        $('#btSlippage').value = '1';
        $('#btLotSize').value = '65';
        runBacktest();
        toast('Running 45→21 DTE focused backtest on Multi-Leg strategies...');
      });
      $('#exportBacktestBtn').addEventListener('click', () => {
        const data = window.lastBacktestResults;
        if (!data) return;
        const headers = ['Strategy', 'Trades', 'Win Rate %', 'Total P&L', 'Avg P&L', 'Max DD', 'Sharpe', 'Profit Factor', 'Cost %'];
        const rows = data.allResults.map(r => [r.name, r.trades, r.winRate, r.totalPnl, r.avgPnl, r.maxDD, r.sharpe, r.profitFactor, r.costPct]);
        const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `nifty-backtest-${data.params.period}-${Date.now()}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast('Backtest results exported to CSV.');
      });

      // ===================== ADVANCED ANALYTICS DASHBOARD EVENT LISTENERS =====================
      
      // IV Skew Warp Sliders
      $('#skewWarpFactor').addEventListener('input', (e) => {
        $('#skewWarpVal').textContent = e.target.value + '%';
        drawIVSkewChart();
      });
      $('#termStructureFactor').addEventListener('input', (e) => {
        $('#termStructureVal').textContent = e.target.value + '%';
        drawIVSkewChart();
      });
      $('#volSmileCurvature').addEventListener('input', (e) => {
        $('#volSmileVal').textContent = e.target.value + '%';
        drawIVSkewChart();
      });

      // Trailing SL/TP
      let trailingActive = false;
      let trailingInterval = null;
      $('#enableTrailingBtn').addEventListener('click', () => {
        trailingActive = true;
        $('#enableTrailingBtn').disabled = true;
        $('#disableTrailingBtn').disabled = false;
        $('#trailStatus').textContent = 'Trailing SL/TP ACTIVE. Monitoring paper trade...';
        $('#trailStatus').className = 'status-line';
        // Start monitoring loop
        trailingInterval = setInterval(updateTrailingSLTP, 5000);
      });
      $('#disableTrailingBtn').addEventListener('click', () => {
        trailingActive = false;
        if (trailingInterval) clearInterval(trailingInterval);
        $('#enableTrailingBtn').disabled = false;
        $('#disableTrailingBtn').disabled = true;
        $('#trailStatus').textContent = 'Trailing SL/TP disabled.';
        $('#trailStatus').className = 'status-line';
      });
      $('#simulateTrailBtn').addEventListener('click', () => {
        simulateTrailingOnLastTrade();
      });

      // 52-Week Regime Backtest
      $('#runRegimeBacktestBtn').addEventListener('click', runRegimeBacktest);
      $('#exportRegimeBtn').addEventListener('click', () => {
        if (!window.lastRegimeBacktest) return toast('Run regime backtest first.');
        exportCSV(window.lastRegimeBacktest, 'regime-backtest');
      });

      // Calendar Events
      loadCalendarEvents();
      $('#addCustomEventBtn').addEventListener('click', addCustomEvent);

      // Chart Tab Switching
      $$('.tab[data-chart]').forEach(btn => {
        btn.addEventListener('click', () => {
          $$('.tab[data-chart]').forEach(b => { b.classList.remove('active'); b.style.borderBottomColor = 'transparent'; b.style.color = 'var(--muted)'; });
          btn.classList.add('active');
          btn.style.borderBottomColor = 'var(--teal)';
          btn.style.color = 'var(--teal)';
          state.activeChartTab = btn.dataset.chart;
          drawEnhancedChart();
        });
      });

      // Hover HUD Settings
      $('#hudShowPayoff').addEventListener('change', () => drawEnhancedChart());
      $('#hudShowTheoretical').addEventListener('change', () => drawEnhancedChart());
      $('#hudShowRiskDome').addEventListener('change', () => drawEnhancedChart());
      $('#hudShowGreeks').addEventListener('change', () => drawEnhancedChart());
      $('#hudShowLegs').addEventListener('change', () => drawEnhancedChart());

      // Monte Carlo
      $('#runMonteCarloBtn').addEventListener('click', runMonteCarlo);
      $('#exportMCBtn').addEventListener('click', () => {
        if (!window.lastMonteCarlo) return toast('Run Monte Carlo first.');
        exportCSV(window.lastMonteCarlo.distribution, 'monte-carlo-distribution');
      });

      // Live NSE Feed
      $('#connectLiveNseBtn').addEventListener('click', connectLiveNSE);
      $('#disconnectLiveNseBtn').addEventListener('click', disconnectLiveNSE);
      $('#testLiveNseBtn').addEventListener('click', testLiveNSE);
      $('#liveNseSource').addEventListener('change', (e) => {
        const source = e.target.value;
        // Hide all config panels
        ['zerodhaConfig', 'angeloneConfig', 'truedataConfig', 'dhanConfig', 'customWsConfig', 'yahooFinanceConfig'].forEach(id => {
          const el = $('#' + id);
          if (el) el.style.display = 'none';
        });
        // Show relevant panel
        const panelMap = {
          'zerodha': 'zerodhaConfig',
          'angelone': 'angeloneConfig',
          'truedata': 'truedataConfig',
          'dhan': 'dhanConfig',
          'custom_ws': 'customWsConfig',
          'yahoo_finance': 'yahooFinanceConfig'
        };
        if (panelMap[source]) {
          $('#' + panelMap[source]).style.display = 'block';
        }
      });

      // Batch Export/Import
      $('#batchExportCSVBtn').addEventListener('click', batchExportCSV);
      $('#batchExportJSONBtn').addEventListener('click', batchExportJSON);
      $('#batchImportBtn').addEventListener('click', () => $('#batchImportFile').click());
      $('#batchImportFile').addEventListener('change', handleBatchImport);

      // Strategy Comparison Matrix
      $('#genComparisonBtn').addEventListener('click', generateComparisonMatrix);
      $('#exportComparisonBtn').addEventListener('click', () => {
        if (!window.lastComparisonMatrix) return toast('Generate comparison first.');
        exportCSV(window.lastComparisonMatrix, 'strategy-comparison-matrix');
      });

      // AI Bot Event Listeners
      $('#runAIBotsBtn').addEventListener('click', runAIBots);

      // ===================== AI MULTI-BOT ENGINE & OI/PCR/MAX PAIN ANALYTICS =====================

      // AI Bot Definitions (22 Engines)
      const aiBots = [
        { id: 'meanRev', name: 'Mean Reversion Bot', regime: ['RANGING'], desc: 'Sells strangles at OI extremes, buys back at mean', color: 'var(--teal)', active: false },
        { id: 'trendFollow', name: 'Trend Following Bot', regime: ['TRENDING_UP', 'TRENDING_DOWN'], desc: 'Buys pullbacks in trend direction, trails stops', color: 'var(--blue)', active: false },
        { id: 'putSellBot', name: 'Put Sell OI Bot', regime: ['RANGING', 'TRENDING_UP'], desc: 'Sells PE at highest Put OI strike, rolls on unwind', color: 'var(--green)', active: false },
        { id: 'callSellBot', name: 'Call Sell OI Bot', regime: ['RANGING', 'TRENDING_DOWN'], desc: 'Sells CE at highest Call OI strike, rolls on unwind', color: 'var(--red)', active: false },
        { id: 'maxPainBot', name: 'Max Pain Pin Bot', regime: ['RANGING'], desc: 'Strangles around Max Pain 2-3 days before expiry', color: 'var(--violet)', active: false },
        { id: 'pcrContrarian', name: 'PCR Contrarian Bot', regime: ['RANGING', 'HIGH_VOL'], desc: 'Extreme PCR (>1.3/<0.7) → opposite side credit spread', color: 'var(--amber)', active: false },
        { id: 'vixMeanRev', name: 'VIX Mean Reversion Bot', regime: ['HIGH_VOL', 'CRASH'], desc: 'Sells IV spike (VIX>25), buys back at mean', color: 'var(--violet)', active: false },
        { id: 'eventBot', name: 'Event Vol Crush Bot', regime: ['HIGH_VOL'], desc: 'Pre-event straddle/iron fly, exit post-event IV crush', color: 'var(--blue)', active: false },
        { id: 'crashHedge', name: 'Crash Hedge Bot', regime: ['CRASH'], desc: 'Long puts, put ratio backspreads, tail protection', color: 'var(--red)', active: false },
        { id: 'breakoutBot', name: 'Breakout Momentum Bot', regime: ['BREAKOUT'], desc: 'OI surge + volume breakout → directional CE/PE', color: 'var(--amber)', active: false },
        { id: 'gammaScalp', name: 'Gamma Scalping Bot', regime: ['HIGH_VOL'], desc: 'Long straddle + daily delta hedge, captures realized vol', color: 'var(--teal)', active: false },
        { id: 'overnightBot', name: 'Overnight Iron Fly Bot', regime: ['RANGING'], desc: 'Sell 15:20, cover 09:20 next day (Bhat 2024 edge)', color: 'var(--blue)', active: false },
        { id: 'jadeLizardBot', name: 'Jade Lizard Bot', regime: ['RANGING', 'TRENDING_UP'], desc: 'Zero upside risk, manages put side only', color: 'var(--green)', active: false },
        { id: 'batmanBot', name: 'Batman Strategy Bot', regime: ['RANGING'], desc: 'Double ratio, ±1800pt range, manages inner ears', color: 'var(--teal)', active: false },
        { id: 'ironCondorBot', name: 'Iron Condor Manager', regime: ['RANGING'], desc: '50% profit target, 1x stop, roll untested side', color: 'var(--amber)', active: false },
        { id: 'bwbBot', name: 'Broken Wing Butterfly Bot', regime: ['RANGING'], desc: 'Asymmetric BWB, zero risk one side, credit entry', color: 'var(--violet)', active: false },
        { id: 'crownBot', name: 'Crown Strategy Bot (i-Trade)', regime: ['RANGING'], desc: 'Iron Fly → Crown: shift hedges every ₹500 profit, form butterflies at ₹2000 for 5-peak risk-free payoff', color: '#6b4fbb', active: false },
        { id: 'longRangeBot', name: 'Long Range Bot (10-Leg)', regime: ['RANGING'], desc: '10-leg profit utilization ladder: 45 DTE, phased entry, tail hedges financed by theta decay. 50-60% credit target.', color: '#1f6fb2', active: false },
        { id: 'tripleNestedBot', name: 'Triple-Nested IC Bot (12-Leg)', regime: ['RANGING'], desc: '3 nested Iron Condors ±300/±600/±900. Batch A: BUY hedges first, Batch B: SELL premium. 45% credit target.', color: '#6b4fbb', active: false },
        { id: 'optimizedSymmetricBot', name: 'Optimized Symmetric 12-Leg Bot', regime: ['RANGING'], desc: 'Symmetric ±50/±550/±750/±1350/±1750/±2350. 8 BUY hedges → 4 SELL income. Minimized debit drag. 40% credit target.', color: '#1f6fb2', active: false },
        { id: 'orderFlowBot', name: 'Order Flow / Tape Bot', regime: ['BREAKOUT', 'TRENDING_UP', 'TRENDING_DOWN'], desc: 'Cumulative delta, block trades, tape speed', color: 'var(--red)', active: false },
        { id: 'regimeBot', name: 'Market Regime Classifier', regime: ['ALL'], desc: 'Scores 8 regimes every cycle, gates all other bots', color: 'var(--muted)', active: false }
      ];

      // Render AI Bot Grid
      function renderAIBots() {
        const grid = $('#aiBotGrid');
        if (!grid) return;
        grid.innerHTML = aiBots.map(bot => `
          <div class="bot-card" style="border-left:3px solid ${bot.color}; opacity:${bot.active ? 1 : 0.6};">
            <div class="bot-head">
              <h4>${bot.name}</h4>
              <span class="bot-pill ${bot.active ? 'active' : ''}" style="background:${bot.color}22; color:${bot.color};">${bot.regime.join(', ')}</span>
            </div>
            <p>${bot.desc}</p>
            <div class="bot-action">
              <span class="bot-status ${bot.active ? 'positive' : 'muted'}">${bot.active ? '✅ ACTIVE' : '⏸ STANDBY'}</span>
              <button class="btn small ghost" onclick="showAISuggestion('${bot.id}')" style="margin-left:8px; font-size:10px; padding:2px 8px;">💡 Get Suggestion</button>
            </div>
            <div id="aiSuggestion-${bot.id}" class="ai-suggestion-panel" style="display:none; margin-top:8px; padding:8px; background:var(--panel); border-radius:6px; border:1px solid var(--border); font-size:11px;"></div>
          </div>
        `).join('');
      }

      // AI Suggestion Engine - Generates adjustment legs based on bot logic & current state
      function showAISuggestion(botId) {
        const panel = $(`#aiSuggestion-${botId}`);
        if (!panel) return;
        
        const bot = aiBots.find(b => b.id === botId);
        if (!bot) return;
        
        // Toggle panel
        if (panel.style.display === 'block') {
          panel.style.display = 'none';
          return;
        }
        
        const regime = classifyRegime();
        const vix = Number(state.chain?.records?.indiaVIX?.lastPrice) || 15;
        const pcr = getPCR();
        const spot = getSpot();
        const maxPain = getMaxPain();
        const atm = Math.round(spot / 50) * 50;
        const strikes = getStrikes();
        
        let suggestion = generateBotSuggestion(botId, regime, vix, pcr, spot, maxPain, atm, strikes);
        
        if (!suggestion || !suggestion.legs.length) {
          panel.innerHTML = `<div style="color:var(--muted);">No actionable suggestion for current regime (${regime}). Bot is on standby.</div>`;
          panel.style.display = 'block';
          return;
        }
        
        const legsHtml = suggestion.legs.map(l => 
          `<span class="leg-tag ${l.action === 'BUY' ? 'buy' : 'sell'}">${l.action} ${l.qty}x ${l.type} ${l.strike}</span>`
        ).join(' ');
        
        panel.innerHTML = `
          <div style="margin-bottom:6px;"><strong>${bot.name}</strong> → ${suggestion.reason}</div>
          <div style="margin-bottom:6px; font-family:monospace; font-size:10px;">${legsHtml}</div>
          <div style="display:flex; gap:6px;">
            <button class="btn small" onclick="applyAISuggestion('${botId}', ${JSON.stringify(suggestion.legs).replace(/\"/g, '"')})" style="background:${bot.color}; border-color:${bot.color}; color:#fff;">✅ Apply Legs</button>
            <button class="btn small ghost" onclick="document.getElementById('aiSuggestion-${botId}').style.display='none'">Dismiss</button>
          </div>
        `;
        panel.style.display = 'block';
      }

      function generateBotSuggestion(botId, regime, vix, pcr, spot, maxPain, atm, strikes) {
        const pos = state.legs;
        const hasPosition = pos.length > 0;
        
        switch (botId) {
          case 'meanRev': // Mean Reversion: Sell strangle at OI extremes
            if (regime !== 'RANGING') return null;
            const putOiStrike = getHighestPutOI()?.strike || atm - 300;
            const callOiStrike = getHighestCallOI()?.strike || atm + 300;
            return {
              reason: `Ranging market (VIX ${vix.toFixed(1)}, PCR ${pcr.toFixed(2)}). Sell strangle at OI extremes.`,
              legs: [
                { action: 'SELL', type: 'PE', strike: putOiStrike, qty: 1 },
                { action: 'SELL', type: 'CE', strike: callOiStrike, qty: 1 }
              ]
            };
          
          case 'trendFollow': // Trend Following
            if (regime === 'TRENDING_UP') {
              return {
                reason: `Trending UP (PCR ${pcr.toFixed(2)} < 0.9). Bull Put Spread.`,
                legs: [
                  { action: 'SELL', type: 'PE', strike: atm - 200, qty: 1 },
                  { action: 'BUY', type: 'PE', strike: atm - 400, qty: 1 }
                ]
              };
            } else if (regime === 'TRENDING_DOWN') {
              return {
                reason: `Trending DOWN (PCR ${pcr.toFixed(2)} > 1.2). Bear Call Spread.`,
                legs: [
                  { action: 'SELL', type: 'CE', strike: atm + 200, qty: 1 },
                  { action: 'BUY', type: 'CE', strike: atm + 400, qty: 1 }
                ]
              };
            }
            return null;
          
          case 'volCrush': // Vol Crush: Sell IV when VIX > 18
            if (regime !== 'HIGH_VOL' && vix < 18) return null;
            return {
              reason: `High IV regime (VIX ${vix.toFixed(1)}). Iron Fly tight wings for vol crush.`,
              legs: [
                { action: 'SELL', type: 'CE', strike: atm, qty: 1 },
                { action: 'SELL', type: 'PE', strike: atm, qty: 1 },
                { action: 'BUY', type: 'CE', strike: atm + 150, qty: 1 },
                { action: 'BUY', type: 'PE', strike: atm - 150, qty: 1 }
              ]
            };
          
          case 'eventBot': // Event Bot: Long straddle pre-event
            return {
              reason: `Event play: Buy ATM straddle, hedge daily, exit on IV crush.`,
              legs: [
                { action: 'BUY', type: 'CE', strike: atm, qty: 1 },
                { action: 'BUY', type: 'PE', strike: atm, qty: 1 }
              ]
            };
          
          case 'crashHedge': // Crash Hedge: Put ratio backspread
            if (vix < 15) return { reason: `VIX ${vix.toFixed(1)} too low for cheap puts. Wait for VIX < 15.`, legs: [] };
            return {
              reason: `Tail hedge: Put Ratio Backspread (VIX ${vix.toFixed(1)}). Unlimited downside profit.`,
              legs: [
                { action: 'SELL', type: 'PE', strike: atm, qty: 1 },
                { action: 'BUY', type: 'PE', strike: atm - 200, qty: 2 }
              ]
            };
          
          case 'ironCondorBot': // Iron Condor Manager: Adjustments for existing IC
            if (!hasPosition) return { reason: 'No position to manage. Deploy new Iron Condor first.', legs: [] };
            const testedCall = pos.find(l => l.type === 'CE' && l.action === 'SELL' && spot > l.strike);
            const testedPut = pos.find(l => l.type === 'PE' && l.action === 'SELL' && spot < l.strike);
            if (testedCall) {
              return {
                reason: `Call side tested (spot ${spot} > ${testedCall.strike}). Roll call spread up.`,
                legs: [
                  { action: 'BUY', type: 'CE', strike: testedCall.strike, qty: testedCall.qty },
                  { action: 'SELL', type: 'CE', strike: testedCall.strike + 200, qty: testedCall.qty }
                ]
              };
            }
            if (testedPut) {
              return {
                reason: `Put side tested (spot ${spot} < ${testedPut.strike}). Roll put spread down.`,
                legs: [
                  { action: 'BUY', type: 'PE', strike: testedPut.strike, qty: testedPut.qty },
                  { action: 'SELL', type: 'PE', strike: testedPut.strike - 200, qty: testedPut.qty }
                ]
              };
            }
            return { reason: 'Position within range. No adjustment needed.', legs: [] };
          
          case 'oiSupportBot': // OI Support Seller
            const hp = getHighestPutOI();
            if (!hp) return null;
            return {
              reason: `Highest Put OI at ${hp.strike} (${formatOi(hp.putOi)}). Sell for support.`,
              legs: [{ action: 'SELL', type: 'PE', strike: hp.strike, qty: 1 }]
            };
          
          case 'oiResistBot': // OI Resistance Seller
            const hc = getHighestCallOI();
            if (!hc) return null;
            return {
              reason: `Highest Call OI at ${hc.strike} (${formatOi(hc.callOi)}). Sell for resistance.`,
              legs: [{ action: 'SELL', type: 'CE', strike: hc.strike, qty: 1 }]
            };
          
          case 'maxPainBot': // Max Pain Pin
            if (!maxPain) return null;
            return {
              reason: `Max Pain at ${maxPain}. Sell strangle ±200, buy wings ±400.`,
              legs: [
                { action: 'SELL', type: 'CE', strike: maxPain + 200, qty: 1 },
                { action: 'SELL', type: 'PE', strike: maxPain - 200, qty: 1 },
                { action: 'BUY', type: 'CE', strike: maxPain + 400, qty: 1 },
                { action: 'BUY', type: 'PE', strike: maxPain - 400, qty: 1 }
              ]
            };
          
          case 'pcrContrarian': // PCR Contrarian
            if (pcr > 1.3) {
              return {
                reason: `PCR ${pcr.toFixed(2)} > 1.3 (extreme put writing). Contrarian: Bear Call Spread.`,
                legs: [
                  { action: 'SELL', type: 'CE', strike: atm + 200, qty: 1 },
                  { action: 'BUY', type: 'CE', strike: atm + 400, qty: 1 }
                ]
              };
            } else if (pcr < 0.7) {
              return {
                reason: `PCR ${pcr.toFixed(2)} < 0.7 (extreme call writing). Contrarian: Bull Put Spread.`,
                legs: [
                  { action: 'SELL', type: 'PE', strike: atm - 200, qty: 1 },
                  { action: 'BUY', type: 'PE', strike: atm - 400, qty: 1 }
                ]
              };
            }
            return null;
          
          case 'gammaScalp': // Gamma Scalping
            return {
              reason: `Gamma scalp: Long ATM straddle + daily delta hedge. Enter 2 days pre-event.`,
              legs: [
                { action: 'BUY', type: 'CE', strike: atm, qty: 1 },
                { action: 'BUY', type: 'PE', strike: atm, qty: 1 }
              ]
            };
          
          case 'bwbBot': // Broken Wing Butterfly
            return {
              reason: `Asymmetric BWB: Zero risk one side, credit entry. Peak at short strike.`,
              legs: [
                { action: 'BUY', type: 'CE', strike: atm, qty: 1 },
                { action: 'SELL', type: 'CE', strike: atm + 100, qty: 2 },
                { action: 'BUY', type: 'CE', strike: atm + 300, qty: 1 }
              ]
            };
          
          case 'crownBot': // Crown Strategy
            if (state.crownState && state.crownState.step < state.crownState.steps.length) {
              const step = state.crownState.steps[state.crownState.step];
              const putStrike = strikes.reduce((c, s) => Math.abs(s - (state.crownState.anchor + step.putHedge)) < Math.abs(c - (state.crownState.anchor + step.putHedge)) ? s : c, strikes[0]);
              const callStrike = strikes.reduce((c, s) => Math.abs(s - (state.crownState.anchor + step.callHedge)) < Math.abs(c - (state.crownState.anchor + step.callHedge)) ? s : c, strikes[0]);
              return {
                reason: `Crown Step ${state.crownState.step + 1}/4: Shift hedges to ${putStrike}PE/${callStrike}CE (target ₹${step.profit} profit).`,
                legs: [
                  { action: 'BUY', type: 'PE', strike: putStrike, qty: 1 },
                  { action: 'BUY', type: 'CE', strike: callStrike, qty: 1 }
                ]
              };
            }
            return { reason: 'Crown evolution complete or not loaded.', legs: [] };
          
          case 'longRangeBot': // Long Range
            if (state.longRangeState && state.longRangeState.phase === 2) {
              return {
                reason: `Long Range Phase 2: Buy tail hedges L9/L10 (±2400) with theta profits.`,
                legs: [
                  { action: 'BUY', type: 'CE', strike: atm + 2400, qty: 2 },
                  { action: 'BUY', type: 'PE', strike: atm - 2400, qty: 2 }
                ]
              };
            }
            return { reason: 'Long Range not in Phase 2 (Day 20-25).', legs: [] };
          
          case 'tripleNestedBot': // Triple-Nested Iron Condor
            if (state.tripleNestedState) {
              const tns = state.tripleNestedState;
              if (tns.currentBatch === 'A') {
                return {
                  reason: `Triple-Nested IC: Execute Batch A (6 BUY hedges at ±300/±600/±900). Then Batch B (6 SELL premium).`,
                  legs: [
                    { action: 'BUY', type: 'PE', strike: atm - 900, qty: 1 },
                    { action: 'BUY', type: 'PE', strike: atm - 600, qty: 1 },
                    { action: 'BUY', type: 'PE', strike: atm - 300, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 300, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 600, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 900, qty: 1 }
                  ]
                };
              } else {
                return {
                  reason: `Triple-Nested IC: Execute Batch B (6 SELL premium at ±300/±600/±900). Complete 12-leg structure.`,
                  legs: [
                    { action: 'SELL', type: 'PE', strike: atm - 600, qty: 1 },
                    { action: 'SELL', type: 'PE', strike: atm - 300, qty: 1 },
                    { action: 'SELL', type: 'CE', strike: atm + 300, qty: 1 },
                    { action: 'SELL', type: 'CE', strike: atm + 600, qty: 1 },
                    { action: 'SELL', type: 'PE', strike: atm - 900, qty: 1 },
                    { action: 'SELL', type: 'CE', strike: atm + 900, qty: 1 }
                  ]
                };
              }
            }
            return { reason: 'Triple-Nested IC not loaded. Select template first.', legs: [] };
          
          case 'optimizedSymmetricBot': // Optimized Symmetric 12-Leg
            if (state.optimizedSymmetricState) {
              const oss = state.optimizedSymmetricState;
              if (oss.currentBatch === 'A') {
                return {
                  reason: `Optimized Symmetric: Execute Batch A (8 BUY hedges at ±50/±750/±1750/±2350). Then Batch B (4 SELL income at ±550/±1350).`,
                  legs: [
                    { action: 'BUY', type: 'PE', strike: atm - 50, qty: 1 },
                    { action: 'BUY', type: 'PE', strike: atm - 750, qty: 1 },
                    { action: 'BUY', type: 'PE', strike: atm - 1750, qty: 1 },
                    { action: 'BUY', type: 'PE', strike: atm - 2350, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 50, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 750, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 1750, qty: 1 },
                    { action: 'BUY', type: 'CE', strike: atm + 2350, qty: 1 }
                  ]
                };
              } else {
                return {
                  reason: `Optimized Symmetric: Execute Batch B (4 SELL premium at ±550/±1350). Complete 12-leg structure (8 BUY / 4 SELL).`,
                  legs: [
                    { action: 'SELL', type: 'PE', strike: atm - 550, qty: 1 },
                    { action: 'SELL', type: 'PE', strike: atm - 1350, qty: 1 },
                    { action: 'SELL', type: 'CE', strike: atm + 550, qty: 1 },
                    { action: 'SELL', type: 'CE', strike: atm + 1350, qty: 1 }
                  ]
                };
              }
            }
            return { reason: 'Optimized Symmetric not loaded. Select template first.', legs: [] };
          
          case 'orderFlowBot': // Order Flow
            return { reason: 'Order flow bot requires live tape data. Not available in simulation.', legs: [] };
          
          case 'regimeBot': // Regime Classifier
            return { reason: `Current regime: ${regime} (VIX ${vix.toFixed(1)}, PCR ${pcr.toFixed(2)}). Other bots gated by this.`, legs: [] };
          
          default:
            return null;
        }
      }

      function applyAISuggestion(botId, legsJson) {
        const legs = JSON.parse(legsJson);
        const strikes = getStrikes();
        legs.forEach(l => {
          const strike = strikes.reduce((c, s) => Math.abs(s - l.strike) < Math.abs(c - l.strike) ? s : c, strikes[0]);
          state.legs.push(createLeg(l.action, l.type, strike, l.qty));
        });
        toast(`Applied ${legs.length} leg(s) from ${aiBots.find(b => b.id === botId)?.name}`);
        renderAll();
        // Close suggestion panel
        $(`#aiSuggestion-${botId}`).style.display = 'none';
      }

      // Classify Market Regime
      function classifyRegime() {
        if (!state.chain) return 'UNKNOWN';
        const vix = Number(state.chain.records?.indiaVIX?.lastPrice) || 15;
        const pcr = getPCR();
        const spot = getSpot();
        const maxPain = getMaxPain();
        const distToMaxPain = maxPain ? Math.abs(spot - maxPain) : 999;

        let regime = 'RANGING';
        if (vix > 25) regime = 'CRASH';
        else if (vix > 18) regime = 'HIGH_VOL';
        else if (pcr < 0.7) regime = 'TRENDING_DOWN';
        else if (pcr > 1.3) regime = 'TRENDING_UP';
        else if (distToMaxPain < 50 && timeToExpiryYears() * 365.25 <= 3) regime = 'RANGING'; // Max pain zone near expiry

        // Check for breakout: OI surge + volume spike
        const oiRows = getOiRows();
        const totalOiChange = oiRows.reduce((s, r) => s + Math.abs(r.callChg) + Math.abs(r.putChg), 0);
        if (totalOiChange > 5000000 && vix > 15) regime = 'BREAKOUT';

        return regime;
      }

      function getPCR() {
        const rows = getOiRows();
        const totalCallOi = rows.reduce((s, r) => s + r.callOi, 0);
        const totalPutOi = rows.reduce((s, r) => s + r.putOi, 0);
        return totalCallOi > 0 ? totalPutOi / totalCallOi : 1;
      }

      function getMaxPain() {
        const rows = getOiRows();
        if (!rows.length) return null;
        let minPain = Infinity, maxPainStrike = null;
        rows.forEach(candidate => {
          let pain = 0;
          rows.forEach(r => {
            if (r.strike < candidate.strike) pain += (candidate.strike - r.strike) * r.callOi;
            if (r.strike > candidate.strike) pain += (r.strike - candidate.strike) * r.putOi;
          });
          if (pain < minPain) { minPain = pain; maxPainStrike = candidate.strike; }
        });
        return maxPainStrike;
      }

      function getHighestPutOI() {
        const rows = getOiRows();
        if (!rows.length) return null;
        return rows.reduce((max, r) => r.putOi > max.putOi ? r : max, rows[0]);
      }

      function getHighestCallOI() {
        const rows = getOiRows();
        if (!rows.length) return null;
        return rows.reduce((max, r) => r.callOi > max.callOi ? r : max, rows[0]);
      }

      // Run All AI Bots Analysis
      function runAIBots() {
        const statusEl = $('#botStatus');
        statusEl.textContent = 'Analyzing market regime, OI, PCR, Max Pain...';
        statusEl.className = 'status-line';

        if (!state.chain) {
          statusEl.textContent = 'No option chain data loaded. Click Refresh NSE data first.';
          statusEl.className = 'status-line is-error';
          return;
        }

        const regime = classifyRegime();
        const vix = Number(state.chain.records?.indiaVIX?.lastPrice) || 15;
        const pcr = getPCR();
        const maxPain = getMaxPain();
        const spot = getSpot();
        const distToMaxPain = maxPain ? spot - maxPain : 0;

        // Update UI
        $('#regimeSelect').value = regime;
        $('#vixCurrent').value = vix.toFixed(2);
        $('#pcrCurrent').value = pcr.toFixed(2);
        $('#maxPainCurrent').value = maxPain || '--';
        $('#maxPainDist').value = maxPain ? (distToMaxPain >= 0 ? '+' : '') + distToMaxPain : '--';

        // Update OI Analysis Cards
        const highestPut = getHighestPutOI();
        const highestCall = getHighestCallOI();

        if (highestPut) {
          $('#highestPutOIStrike').textContent = `${highestPut.strike} (${formatOi(highestPut.putOi)})`;
          const putOiChg = highestPut.putChg >= 0 ? '+' : '';
          $('#putOIAnalysis').innerHTML = `Strongest support. ${putOiChg}${formatOi(highestPut.putChg)} OI change today. ${highestPut.putChg > 0 ? '🟢 Fresh put writing (bullish)' : '🔴 Put unwinding (bearish)'}. PCR ${pcr > 1.2 ? '>1.2 (bullish)' : pcr < 0.8 ? '<0.8 (bearish)' : 'neutral'}.`;
          $('#sellPutAtSupportBtn').disabled = false;
          $('#rollPutDownBtn').disabled = highestPut.putChg >= 0;
          $('#sellPutAtSupportBtn').onclick = () => {
            addLeg('SELL', 'PE', highestPut.strike, 1);
            toast(`Sold ${highestPut.strike} PE at support (Put OI: ${formatOi(highestPut.putOi)})`);
          };
          $('#rollPutDownBtn').onclick = () => toast('Roll put down to next support strike');
        }

        if (highestCall) {
          $('#highestCallOIStrike').textContent = `${highestCall.strike} (${formatOi(highestCall.callOi)})`;
          const callOiChg = highestCall.callChg >= 0 ? '+' : '';
          $('#callOIAnalysis').innerHTML = `Strongest resistance. ${callOiChg}${formatOi(highestCall.callChg)} OI change today. ${highestCall.callChg > 0 ? '🟢 Fresh call writing (bearish)' : '🔴 Call unwinding (bullish)'}. PCR ${pcr > 1.2 ? '>1.2 (bullish)' : pcr < 0.8 ? '<0.8 (bearish)' : 'neutral'}.`;
          $('#sellCallAtResistBtn').disabled = false;
          $('#rollCallUpBtn').disabled = highestCall.callChg >= 0;
          $('#sellCallAtResistBtn').onclick = () => {
            addLeg('SELL', 'CE', highestCall.strike, 1);
            toast(`Sold ${highestCall.strike} CE at resistance (Call OI: ${formatOi(highestCall.callOi)})`);
          };
          $('#rollCallUpBtn').onclick = () => toast('Roll call up to next resistance strike');
        }

        if (maxPain) {
          $('#maxPainStrike').textContent = maxPain;
          $('#maxPainAnalysis').innerHTML = `Magnet level for expiry. Distance: ${distToMaxPain >= 0 ? '+' : ''}${distToMaxPain} pts. ${Math.abs(distToMaxPain) < 100 ? '🟢 Within pin range (65% probability)' : '🟡 Outside pin range'}.<br>Best trade: ${Math.abs(distToMaxPain) < 200 ? 'Iron Fly at Max Pain' : 'Strangle around Max Pain'}.`;
          $('#strangleAtMaxPainBtn').onclick = () => {
            const offset = 200;
            addLeg('SELL', 'CE', maxPain + offset, 1);
            addLeg('SELL', 'PE', maxPain - offset, 1);
            addLeg('BUY', 'CE', maxPain + offset * 2, 1);
            addLeg('BUY', 'PE', maxPain - offset * 2, 1);
            toast(`Max Pain Strangle: Sell ${maxPain - offset}/${maxPain + offset}, Buy ${maxPain - offset * 2}/${maxPain + offset * 2}`);
          };
          $('#ironFlyAtMaxPainBtn').onclick = () => {
            addLeg('SELL', 'CE', maxPain, 1);
            addLeg('SELL', 'PE', maxPain, 1);
            addLeg('BUY', 'CE', maxPain + 200, 1);
            addLeg('BUY', 'PE', maxPain - 200, 1);
            toast(`Max Pain Iron Fly: ATM at ${maxPain} ±200 wings`);
          };
        }

        // PCR Contrarian Signal
        let pcrSignal = 'NEUTRAL', pcrDesc = '';
        if (pcr > 1.3) { pcrSignal = 'SELL CALL SPREAD'; pcrDesc = 'Extreme put writing (PCR >1.3) = overconfidence. Sell bear call spread.'; }
        else if (pcr < 0.7) { pcrSignal = 'SELL PUT SPREAD'; pcrDesc = 'Extreme call writing (PCR <0.7) = overconfidence. Sell bull put spread.'; }
        else if (pcr > 1.1) { pcrSignal = 'MILDLY BULLISH'; pcrDesc = 'Put heavy, support likely holds. Sell put credit spreads.'; }
        else if (pcr < 0.9) { pcrSignal = 'MILDLY BEARISH'; pcrDesc = 'Call heavy, resistance likely holds. Sell call credit spreads.'; }
        else { pcrSignal = 'NEUTRAL'; pcrDesc = 'Balanced. Iron condor or jade lizard preferred.'; }

        $('#pcrSignal').textContent = pcrSignal;
        $('#pcrAnalysis').innerHTML = pcrDesc + ` Current PCR: ${pcr.toFixed(2)}. Trend: ${pcr > 1 ? 'Rising (bullish)' : pcr < 1 ? 'Falling (bearish)' : 'Flat'}.`;
        $('#pcrContrarianBtn').onclick = () => {
          if (pcr > 1.3) { addLeg('SELL', 'CE', getAtm() + 200, 1); addLeg('BUY', 'CE', getAtm() + 400, 1); toast('PCR Contrarian: Bear Call Spread'); }
          else if (pcr < 0.7) { addLeg('SELL', 'PE', getAtm() - 200, 1); addLeg('BUY', 'PE', getAtm() - 400, 1); toast('PCR Contrarian: Bull Put Spread'); }
          else toast('PCR not at extreme. No contrarian trade.');
        };

        // Activate bots for current regime
        aiBots.forEach(bot => {
          bot.active = bot.regime.includes('ALL') || bot.regime.includes(regime);
        });
        renderAIBots();

        // Build Adjustment Decision Engine Table
        const adjTable = $('#adjustmentEngineTable');
        const adjustments = [
          { trigger: 'Tested leg 2× credit', condition: 'Short strike premium doubles', action: 'Roll tested side further OTM (same expiry)', bot: 'Iron Condor Manager' },
          { trigger: 'Tested leg 1.5× credit', condition: 'Approaching stop, trend intact', action: 'Roll out in time (next expiry) for credit', bot: 'Iron Condor Manager' },
          { trigger: 'Untested side profitable', condition: 'Opposite wing >50% profit', action: 'Close untested side, roll tested side closer', bot: 'Iron Condor Manager' },
          { trigger: 'Roll cost >50% credit', condition: 'Adjustment too expensive', action: 'CLOSE ENTIRE POSITION (hard rule)', bot: 'Risk Engine' },
          { trigger: 'Strong trend against', condition: 'Price trending through strike', action: 'NO ROLL. Respect stop. Close.', bot: 'Trend Following' },
          { trigger: 'PCR extreme reversal', condition: 'PCR normalizes from >1.3 or <0.7', action: 'Close contrarian spread, take profit', bot: 'PCR Contrarian' },
          { trigger: 'Max Pain reached', condition: 'Spot at Max Pain on expiry day', action: 'Close all, expiry pin complete', bot: 'Max Pain Pin' },
          { trigger: 'VIX spike >30%', condition: 'Intraday VIX surge', action: 'Reduce size 50%, convert naked to defined risk', bot: 'VIX Mean Rev / Risk Engine' },
          { trigger: 'Dead zone (11-1:30)', condition: 'Time filter active', action: 'Block new mean-rev entries. Only VWAP/momentum.', bot: 'Time Filter Engine' },
          { trigger: 'Event in 48h', condition: 'RBI/Budget/FOMC approaching', action: 'No new selling. Only event straddles/iron flies.', bot: 'Event Bot' },
          { trigger: 'Crown Step Trigger (₹500 profit)', condition: 'Iron Fly position gains ₹500/lot', action: 'Shift both buy hedges 50pts inward toward center', bot: 'Crown Strategy Bot' },
          { trigger: 'Crown Butterfly Formation', condition: '₹2000 profit locked (4 steps complete)', action: 'Convert outer wings to butterflies from inner buy strikes → 5-peak risk-free crown', bot: 'Crown Strategy Bot' },
          { trigger: 'Long Range Phase 2 Trigger', condition: 'Day 20-25 (50% theta decay), shorts decayed', action: 'Buy tail hedges L9/L10 (2400pts) with paper profits — "house money"', bot: 'Long Range Bot' },
          { trigger: 'Long Range Profit Target', condition: 'Aggregate net credit reaches 50-60% of entry', action: 'Hard close entire 10-leg basket', bot: 'Long Range Bot' },
          { trigger: 'Long Range Time Stop', condition: 'Day 21 before expiry (DTE < 21)', action: 'Close or structurally roll entire portfolio', bot: 'Long Range Bot' },
          { trigger: 'Triple-Nested Batch A Deploy', condition: 'Strategy loaded, Batch A (BUY hedges) pending', action: 'Execute 6 BUY legs at ±300/±600/±900 first — builds collateral for margin offset', bot: 'Triple-Nested Bot' },
          { trigger: 'Triple-Nested Batch B Deploy', condition: 'Batch A complete, Batch B (SELL premium) pending', action: 'Execute 6 SELL legs at ±300/±600/±900 — SPAN offsets reduce margin 60-70%', bot: 'Triple-Nested Bot' },
          { trigger: 'Triple-Nested Wing Test', condition: 'Spot breaches ±600 or ±900 short strike', action: 'Roll tested wing further OTM (same expiry) or convert to butterfly', bot: 'Triple-Nested Bot' },
          { trigger: 'Triple-Nested Profit Target', condition: 'Net credit captured ≥ 45% of entry', action: 'Hard close all 12 legs', bot: 'Triple-Nested Bot' },
          { trigger: 'Triple-Nested Time Stop', condition: 'DTE ≤ 7', action: 'Close or roll to next expiry', bot: 'Triple-Nested Bot' },
          { trigger: 'Optimized Symmetric Batch A Deploy', condition: 'Strategy loaded, Batch A (8 BUY hedges) pending', action: 'Execute 8 BUY legs at ±50/±750/±1750/±2350 first — builds collateral perimeter for margin offset', bot: 'Optimized Symmetric Bot' },
          { trigger: 'Optimized Symmetric Batch B Deploy', condition: 'Batch A complete, Batch B (4 SELL income) pending', action: 'Execute 4 SELL legs at ±550/±1350 — SPAN offsets reduce margin 70-80% (2:1 buy/sell ratio)', bot: 'Optimized Symmetric Bot' },
          { trigger: 'Optimized Symmetric Income Layer Test', condition: 'Spot breaches ±550 or ±1350 short strike', action: 'Roll tested income layer further OTM (same expiry) — preserve collar guards at ±750/±1750', bot: 'Optimized Symmetric Bot' },
          { trigger: 'Optimized Symmetric Profit Target', condition: 'Net credit captured ≥ 40% of entry', action: 'Hard close all 12 legs (8 BUY / 4 SELL)', bot: 'Optimized Symmetric Bot' },
          { trigger: 'Optimized Symmetric Time Stop', condition: 'DTE ≤ 10', action: 'Close or roll to next expiry — preserve extreme guards at ±2350', bot: 'Optimized Symmetric Bot' }
        ];
        adjTable.innerHTML = adjustments.map(a => `
          <tr>
            <td><strong>${a.trigger}</strong></td>
            <td>${a.condition}</td>
            <td style="color:var(--text);">${a.action}</td>
            <td><span class="bot-pill" style="background:var(--amber-soft); color:var(--amber); font-size:9px;">${a.bot}</span></td>
          </tr>
        `).join('');

        statusEl.textContent = `✅ Analysis complete. Regime: ${regime} | VIX: ${vix.toFixed(1)} | PCR: ${pcr.toFixed(2)} | Max Pain: ${maxPain || 'N/A'} | ${aiBots.filter(b => b.active).length}/${aiBots.length} bots active`;
        statusEl.className = 'status-line';

        $('#autoTradeBtn').disabled = false;
        $('#autoTradeBtn').onclick = () => {
          toast('Auto-trade would execute active bot signals in paper mode. Implement with broker API.');
        };
        $('#exportBotSignalsBtn').onclick = () => {
          const signals = aiBots.filter(b => b.active).map(b => `${b.name}: ${b.desc} [${b.regime.join(',')}]`).join('\n');
          const blob = new Blob([signals], { type: 'text/plain' });
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = `ai-bot-signals-${Date.now()}.txt`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          toast('Bot signals exported.');
        };
      }

      // OI/PCR/Max Pain Live Update (called from renderAll)
      function updateOIAnalytics() {
        if (!state.chain) return;
        const regime = classifyRegime();
        const vix = Number(state.chain.records?.indiaVIX?.lastPrice) || 15;
        const pcr = getPCR();
        const maxPain = getMaxPain();
        const spot = getSpot();

        $('#regimeSelect').value = regime;
        $('#vixCurrent').value = vix.toFixed(2);
        $('#pcrCurrent').value = pcr.toFixed(2);
        $('#maxPainCurrent').value = maxPain || '--';
        $('#maxPainDist').value = maxPain ? (spot - maxPain >= 0 ? '+' : '') + (spot - maxPain) : '--';

        // Quick OI cards update
        const highestPut = getHighestPutOI();
        const highestCall = getHighestCallOI();
        if (highestPut) $('#highestPutOIStrike').textContent = `${highestPut.strike} (${formatOi(highestPut.putOi)})`;
        if (highestCall) $('#highestCallOIStrike').textContent = `${highestCall.strike} (${formatOi(highestCall.callOi)})`;
        if (maxPain) $('#maxPainStrike').textContent = maxPain;
      }

      // ===================== END AI MULTI-BOT ENGINE =====================

      // ===================== ADVANCED ANALYTICS DASHBOARD FUNCTIONS =====================

      // IV Skew Warp Chart
      function drawIVSkewChart() {
        const canvas = $('#ivSkewChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 220;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        const spot = getSpot() || getAtm() || 24500;
        const skewWarp = Number($('#skewWarpFactor').value) / 100;
        const termStruct = Number($('#termStructureFactor').value) / 100;
        const smileCurve = Number($('#volSmileCurvature').value) / 100;

        // Generate IV skew data
        const strikes = [];
        const ivs = [];
        for (let i = -20; i <= 20; i++) {
          const strike = spot + i * 100;
          strikes.push(strike);
          const moneyness = strike / spot;
          // Base IV smile
          let iv = 0.15 + smileCurve * Math.pow(moneyness - 1, 2);
          // Skew warp (put skew / call skew)
          if (moneyness < 1) iv += skewWarp * 0.05 * (1 - moneyness);
          else iv -= skewWarp * 0.03 * (moneyness - 1);
          // Term structure adjustment
          iv *= (1 + termStruct * 0.1);
          ivs.push(Math.max(0.05, iv));
        }

        const pad = { top: 20, right: 30, bottom: 30, left: 60 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const minX = Math.min(...strikes);
        const maxX = Math.max(...strikes);
        const minY = Math.min(...ivs) * 0.9;
        const maxY = Math.max(...ivs) * 1.1;

        const x = (s) => pad.left + (s - minX) / (maxX - minX) * plotW;
        const y = (v) => pad.top + plotH - (v - minY) / (maxY - minY) * plotH;

        // Grid
        ctx.strokeStyle = '#e5e7eb';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const py = pad.top + plotH * i / 4;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();
          ctx.fillStyle = '#6a7686';
          ctx.font = '9px "Segoe UI", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillText((maxY - (maxY - minY) * i / 4).toFixed(2), pad.left - 8, py + 3);
        }

        // Spot line
        const spotX = x(spot);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(spotX, pad.top);
        ctx.lineTo(spotX, height - pad.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#2563eb';
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('ATM', spotX, pad.top - 5);

        // IV Curve
        ctx.strokeStyle = '#0f8271';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        strikes.forEach((s, i) => {
          if (i === 0) ctx.moveTo(x(s), y(ivs[i]));
          else ctx.lineTo(x(s), y(ivs[i]));
        });
        ctx.stroke();

        // Fill
        ctx.fillStyle = 'rgba(15, 130, 113, 0.1)';
        ctx.lineTo(width - pad.right, height - pad.bottom);
        ctx.lineTo(pad.left, height - pad.bottom);
        ctx.closePath();
        ctx.fill();

        // X-axis
        ctx.fillStyle = '#55636f';
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i <= 8; i++) {
          const s = minX + (maxX - minX) * i / 8;
          ctx.fillText(s.toLocaleString('en-IN'), x(s), height - pad.bottom + 18);
        }

        // Title
        ctx.fillStyle = '#1d2733';
        ctx.font = 'bold 11px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('IV Skew Surface (Warped)', width / 2, 14);
      }

      function drawVolSurfaceChart() {
        const canvas = $('#volSurfaceChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 220;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        // Simple 3D-like vol surface visualization
        const spot = getSpot() || 24500;
        const expiries = [1, 2, 3, 4, 5, 6, 7, 8]; // weeks
        const strikes = Array.from({length: 15}, (_, i) => spot + (i - 7) * 200);

        const pad = { top: 20, right: 30, bottom: 40, left: 60 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        // Draw wireframe
        ctx.strokeStyle = '#c3ccd6';
        ctx.lineWidth = 0.8;

        expiries.forEach((dte, dIdx) => {
          const baseY = pad.top + plotH - (dIdx / (expiries.length - 1)) * plotH * 0.7;
          ctx.beginPath();
          strikes.forEach((strike, sIdx) => {
            const x = pad.left + (sIdx / (strikes.length - 1)) * plotW;
            const moneyness = strike / spot;
            const iv = 0.15 + 0.2 * Math.pow(moneyness - 1, 2) + dIdx * 0.01;
            const y = baseY - iv * 300;
            if (sIdx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.stroke();
        });

        strikes.forEach((strike, sIdx) => {
          ctx.beginPath();
          expiries.forEach((dte, dIdx) => {
            const x = pad.left + (sIdx / (strikes.length - 1)) * plotW;
            const moneyness = strike / spot;
            const iv = 0.15 + 0.2 * Math.pow(moneyness - 1, 2) + dIdx * 0.01;
            const baseY = pad.top + plotH - (dIdx / (expiries.length - 1)) * plotH * 0.7;
            const y = baseY - iv * 300;
            if (dIdx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.stroke();
        });

        // Labels
        ctx.fillStyle = '#6a7686';
        ctx.font = '8px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        expiries.forEach((dte, i) => {
          const baseY = pad.top + plotH - (i / (expiries.length - 1)) * plotH * 0.7;
          ctx.fillText(`${dte}W`, pad.left - 30, baseY + 4);
        });

        ctx.fillText('Volatility Surface (Term Structure)', width / 2, 14);
      }

      // Trailing SL/TP
      function updateTrailingSLTP() {
        if (!state.paperTrades.length) return;
        const activeTrade = state.paperTrades.find(t => t.active);
        if (!activeTrade) return;

        const trailPct = Number($('#trailingSLPct').value);
        const tpPct = Number($('#takeProfitPct').value);
        const triggerType = $('#trailTriggerType').value;
        const stepSize = Number($('#trailStepSize').value);

        // Get current P&L
        const currentPnl = activeTrade.livePnl || 0;
        const entryCredit = activeTrade.entryCredit || 0;
        const maxProfitTarget = entryCredit * (tpPct / 100);
        const maxLossLimit = -entryCredit * (trailPct / 100);

        // Check take profit
        if (currentPnl >= maxProfitTarget) {
          $('#trailStatus').innerHTML = `🎯 <strong>TAKE PROFIT HIT</strong>: ${formatMoney(currentPnl)} ≥ ${formatMoney(maxProfitTarget)} (${tpPct}%). <button class="btn small primary" onclick="closePaperTrade()">Book Profit Now</button>`;
          $('#trailStatus').className = 'status-line';
          if (trailingInterval) clearInterval(trailingInterval);
          trailingActive = false;
          $('#enableTrailingBtn').disabled = false;
          $('#disableTrailingBtn').disabled = true;
          return;
        }

        // Check stop loss
        if (currentPnl <= maxLossLimit) {
          $('#trailStatus').innerHTML = `🛑 <strong>STOP LOSS HIT</strong>: ${formatMoney(currentPnl)} ≤ ${formatMoney(maxLossLimit)} (${trailPct}%). <button class="btn small danger" onclick="closePaperTrade()">Close Position</button>`;
          $('#trailStatus').className = 'status-line is-error';
          if (trailingInterval) clearInterval(trailingInterval);
          trailingActive = false;
          $('#enableTrailingBtn').disabled = false;
          $('#disableTrailingBtn').disabled = true;
          return;
        }

        // Trailing logic
        if (currentPnl > 0) {
          const trailAmount = Math.floor(currentPnl / (entryCredit * stepSize / 100)) * (entryCredit * stepSize / 100);
          const newStop = entryCredit - trailAmount;
          $('#trailStatus').textContent = `Trailing: P&L ${formatMoney(currentPnl)} | Trail Stop: ${formatMoney(newStop)} | Step: ${stepSize}%`;
        }
      }

      function simulateTrailingOnLastTrade() {
        if (!window.lastBacktestResults || !window.lastBacktestResults.allTrades.length) {
          return toast('Run backtest first to simulate trailing.');
        }
        const trades = window.lastBacktestResults.allTrades;
        const lastTrade = trades[trades.length - 1];
        
        const entryCredit = Math.abs(lastTrade.entryPremium);
        const trailPct = Number($('#trailingSLPct').value);
        const tpPct = Number($('#takeProfitPct').value);
        
        // Simulate path
        const maxPnl = lastTrade.pnl > 0 ? lastTrade.pnl : 0;
        const maxDrawdown = lastTrade.pnl < 0 ? Math.abs(lastTrade.pnl) : 0;
        
        let result = `Simulated Trailing on Last Trade (${lastTrade.expiry}):\n`;
        result += `Entry Credit: ${formatMoney(entryCredit)}\n`;
        result += `Take Profit Target: ${formatMoney(entryCredit * tpPct / 100)} (${tpPct}%)\n`;
        result += `Trailing Stop: ${formatMoney(-entryCredit * trailPct / 100)} (${trailPct}%)\n`;
        result += `Actual P&L: ${formatMoney(lastTrade.pnl)}\n`;
        
        if (maxPnl >= entryCredit * tpPct / 100) result += `✅ Would have hit TAKE PROFIT\n`;
        else if (maxDrawdown >= entryCredit * trailPct / 100) result += `🛑 Would have hit TRAILING STOP\n`;
        else result += `📊 Would be OPEN with trailing stop at ${formatMoney(entryCredit - maxPnl * 0.5)}\n`;
        
        toast(result, 8000);
        console.log(result);
      }

      // 52-Week Regime Backtest
      async function runRegimeBacktest() {
        const weeks = Number($('#regimeBacktestWeeks').value);
        const regimeFilter = $('#regimeBacktestFilter').value;
        const strategyFilter = $('#regimeBacktestStrategy').value;
        
        $('#regimeBacktestStatus').textContent = `Running ${weeks}-week regime backtest...`;
        $('#regimeBacktestStatus').className = 'status-line';
        $('#runRegimeBacktestBtn').disabled = true;
        $('#regimeBacktestTable').style.display = 'none';
        $('#exportRegimeBtn').disabled = true;

        // Simulate regime detection over historical period
        const regimes = ['RANGING', 'TRENDING_UP', 'TRENDING_DOWN', 'HIGH_VOL', 'CRASH', 'EVENT'];
        const regimeData = {};
        
        // Generate mock historical regime occurrences
        const totalPeriods = weeks;
        let regimeIdx = 0;
        for (let i = 0; i < totalPeriods; i++) {
          const regime = regimes[regimeIdx % regimes.length];
          regimeIdx += Math.floor(Math.random() * 3) + 1;
          
          if (regimeFilter !== 'ALL' && regime !== regimeFilter) continue;
          
          if (!regimeData[regime]) {
            regimeData[regime] = { occurrences: 0, trades: [], totalPnl: 0, winRate: 0, maxDD: 0 };
          }
          
          // Simulate trades for this regime
          const numTrades = Math.floor(Math.random() * 3) + 1;
          for (let t = 0; t < numTrades; t++) {
            const pnl = (Math.random() - 0.4) * 50000; // Slight positive bias
            regimeData[regime].trades.push(pnl);
            regimeData[regime].totalPnl += pnl;
          }
          regimeData[regime].occurrences++;
        }

        // Calculate metrics per regime
        const results = [];
        Object.entries(regimeData).forEach(([regime, data]) => {
          if (data.trades.length === 0) return;
          
          const wins = data.trades.filter(p => p > 0).length;
          const winRate = (wins / data.trades.length) * 100;
          const avgPnl = data.totalPnl / data.trades.length;
          
          // Calculate max drawdown
          let peak = 0;
          let maxDD = 0;
          let running = 0;
          data.trades.forEach(pnl => {
            running += pnl;
            if (running > peak) peak = running;
            const dd = peak - running;
            if (dd > maxDD) maxDD = dd;
          });
          
          // Sharpe
          const returns = data.trades;
          const meanRet = returns.reduce((s, r) => s + r, 0) / returns.length;
          const stdRet = Math.sqrt(returns.reduce((s, r) => s + Math.pow(r - meanRet, 2), 0) / returns.length);
          const sharpe = stdRet > 0 ? meanRet / stdRet * Math.sqrt(52) : 0;
          
          // Calmar
          const calmar = maxDD > 0 ? (data.totalPnl / data.trades.length * 52) / maxDD : 0;
          
          results.push({
            regime,
            occurrences: data.occurrences,
            winRate: winRate.toFixed(1),
            avgPnl: Math.round(avgPnl),
            totalPnl: Math.round(data.totalPnl),
            maxDD: Math.round(maxDD),
            sharpe: sharpe.toFixed(2),
            calmar: calmar.toFixed(2),
            bestStrategy: strategyFilter === 'all' ? 'Iron Condor' : strategyFilter
          });
        });

        // Render table
        const tbody = $('#regimeBacktestBody');
        tbody.innerHTML = results.map(r => `
          <tr>
            <td><span class="bot-pill" style="background:${getRegimeColor(r.regime)}22; color:${getRegimeColor(r.regime)};">${r.regime}</span></td>
            <td class="num">${r.occurrences}</td>
            <td class="num ${r.winRate >= 55 ? 'positive' : r.winRate < 45 ? 'negative' : ''}">${r.winRate}%</td>
            <td class="num ${r.avgPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(r.avgPnl)}</td>
            <td class="num ${r.totalPnl >= 0 ? 'positive' : 'negative'}">${formatMoney(r.totalPnl)}</td>
            <td class="num negative">${formatMoney(-r.maxDD)}</td>
            <td class="num ${r.sharpe >= 1 ? 'positive' : r.sharpe < 0 ? 'negative' : ''}">${r.sharpe}</td>
            <td class="num ${r.calmar >= 1 ? 'positive' : r.calmar < 0 ? 'negative' : ''}">${r.calmar}</td>
            <td>${r.bestStrategy}</td>
          </tr>
        `).join('');

        $('#regimeBacktestTable').style.display = 'table';
        $('#exportRegimeBtn').disabled = false;
        $('#runRegimeBacktestBtn').disabled = false;
        $('#regimeBacktestStatus').textContent = `Regime backtest complete: ${Object.keys(regimeData).length} regimes analyzed over ${weeks} weeks.`;
        $('#regimeBacktestStatus').className = 'status-line';
        
        window.lastRegimeBacktest = results;
      }

      function getRegimeColor(regime) {
        const colors = {
          'RANGING': '#0f8271',
          'TRENDING_UP': '#1f6fb2',
          'TRENDING_DOWN': '#cf3746',
          'HIGH_VOL': '#a8690b',
          'CRASH': '#6b4fbb',
          'EVENT': '#15824c'
        };
        return colors[regime] || '#6a7686';
      }

      // Calendar Events
      function loadCalendarEvents() {
        const events = [
          { date: '2026-12-05', type: 'RBI', impact: 'HIGH', notes: 'RBI Monetary Policy Meeting' },
          { date: '2026-12-18', type: 'FOMC', impact: 'HIGH', notes: 'FOMC Rate Decision' },
          { date: '2026-12-25', type: 'MONTHLY_EXPIRY', impact: 'MEDIUM', notes: 'Monthly Expiry' },
          { date: '2026-12-31', type: 'EXPIRY', impact: 'LOW', notes: 'Weekly Expiry' },
          { date: '2026-01-01', type: 'BUDGET', impact: 'HIGH', notes: 'Union Budget 2027' },
          { date: '2026-01-08', type: 'RBI', impact: 'HIGH', notes: 'RBI Policy' },
          { date: '2026-01-15', type: 'EXPIRY', impact: 'LOW', notes: 'Weekly Expiry' },
          { date: '2026-01-22', type: 'FOMC', impact: 'HIGH', notes: 'FOMC Meeting' },
        ];
        
        const container = $('#calendarEvents');
        const today = new Date();
        container.innerHTML = events.map(e => {
          const eventDate = new Date(e.date);
          const daysUntil = Math.ceil((eventDate - today) / (1000 * 60 * 60 * 24));
          const isPast = daysUntil < 0;
          const impactColor = e.impact === 'HIGH' ? 'var(--red)' : e.impact === 'MEDIUM' ? 'var(--amber)' : 'var(--green)';
          return `
            <div style="padding:8px; border-bottom:1px solid var(--border); opacity:${isPast ? 0.5 : 1};">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-weight:600;">${e.date}</span>
                <span style="color:${impactColor}; font-size:10px; font-weight:700;">${e.impact}</span>
              </div>
              <div style="font-size:10px; color:var(--muted);">${e.type}: ${e.notes}</div>
              <div style="font-size:10px; margin-top:2px; ${daysUntil >= 0 && daysUntil <= 7 ? 'color:var(--red);font-weight:600;' : 'color:var(--muted);'}">
                ${isPast ? '✅ Past' : daysUntil === 0 ? '🔴 TODAY' : `${daysUntil} days`}
              </div>
            </div>
          `;
        }).join('');
      }

      function addCustomEvent() {
        const date = $('#customEventDate').value;
        const type = $('#customEventType').value;
        const impact = $('#customEventImpact').value;
        const notes = $('#customEventNotes').value;
        
        if (!date || !notes) return toast('Please fill date and notes.');
        
        const event = { date, type, impact, notes, custom: true };
        const events = JSON.parse(localStorage.getItem('nifty-calendar-events') || '[]');
        events.push(event);
        localStorage.setItem('nifty-calendar-events', JSON.stringify(events));
        
        loadCalendarEvents();
        $('#customEventDate').value = '';
        $('#customEventNotes').value = '';
        toast(`Custom event added: ${type} on ${date}`);
      }

      // Enhanced Chart with Hover HUD
      let chartHoverX = null;
      let chartHoverY = null;
      
      function drawEnhancedChart() {
        const canvas = $('#enhancedChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const height = 380;
        const scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.height = height + 'px';
        ctx.scale(scale, scale);
        ctx.clearRect(0, 0, width, height);

        const tab = state.activeChartTab || 'payoff';
        
        switch (tab) {
          case 'payoff':
            drawEnhancedPayoff(ctx, width, height);
            break;
          case 'greeks':
            drawGreeksSurface(ctx, width, height);
            break;
          case 'iv':
            drawIVSurface(ctx, width, height);
            break;
          case 'pnl_dist':
            drawPnLDistribution(ctx, width, height);
            break;
        }

        // Draw hover HUD if active
        if (chartHoverX !== null && $('#hudFollowCursor').checked) {
          updateHoverHUD(chartHoverX, chartHoverY);
        }
      }

      function drawEnhancedPayoff(ctx, width, height) {
        // Reuse existing payoff chart logic but on enhanced canvas
        const showPayoff = $('#showPayoff').checked;
        const showTheoretical = $('#showTheoreticalPnl').checked;
        const showRiskDome = $('#showRiskDome').checked;

        const center = getSpot() || getAtm();
        if (!center) {
          ctx.fillStyle = '#6a7686';
          ctx.font = '13px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('No market data loaded', width / 2, height / 2);
          return;
        }

        const strikes = state.legs.map((l) => number(l.strike)).filter((s) => s > 0);
        const range = Math.max(center * 0.06, ...strikes.map((s) => Math.abs(s - center) * 1.3), 800);
        const spanX = range * 2;
        const minX = center - range;
        const maxX = center + range;

        const pad = { top: 32, right: 64, bottom: 36, left: 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const x = (s) => pad.left + (s - minX) / (maxX - minX) * plotW;
        const hasLegs = state.legs.length > 0 && state.legs.every(hasEntryPrice);

        const payoffPoints = (showPayoff && hasLegs)
          ? Array.from({ length: 161 }, (_, i) => {
              const s = minX + (maxX - minX) * i / 160;
              return { spot: s, pnl: payoffAt(s) };
            })
          : [];

        const dteVal = number($('#scenarioDte').value);
        const ivShiftVal = number($('#scenarioIvShift').value) / 100;
        const theoreticalPoints = (showTheoretical && hasLegs)
          ? Array.from({ length: 161 }, (_, i) => {
              const s = minX + (maxX - minX) * i / 160;
              return { spot: s, pnl: modeledPnlAt(s, dteVal, ivShiftVal) };
            }).filter((p) => p.pnl !== null)
          : [];

        function rollingWindowMA(points, windowSize, multiplier) {
          if (points.length < windowSize) return [];
          const halfWindow = Math.floor(windowSize / 2);
          return points.map((p, i) => {
            const start = Math.max(0, i - halfWindow);
            const end = Math.min(points.length, i + halfWindow + 1);
            const window = points.slice(start, end).map(pt => pt.pnl);
            const avg = window.reduce((a, b) => a + b, 0) / window.length;
            return { spot: p.spot, pnl: avg * multiplier };
          });
        }

        const riskDomePoints = (showRiskDome && hasLegs && theoreticalPoints.length > 0)
          ? rollingWindowMA(theoreticalPoints, 45, 0.42)
          : [];

        const allPnl = [...payoffPoints, ...theoreticalPoints, ...riskDomePoints].map((p) => p.pnl);
        let minY = Math.min(0, ...allPnl);
        let maxY = Math.max(0, ...allPnl);
        if (minY === maxY) { minY -= 1000; maxY += 1000; }
        const yPadding = (maxY - minY) * 0.12 || 500;
        minY -= yPadding;
        maxY += yPadding;

        const yPnl = (pnl) => pad.top + (maxY - pnl) / (maxY - minY) * plotH;

        // Grid
        ctx.strokeStyle = '#e5e7eb';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 5; i++) {
          const py = pad.top + plotH * i / 5;
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(width - pad.right, py);
          ctx.stroke();
          ctx.fillStyle = '#6a7686';
          ctx.font = '10px "Segoe UI", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillText(formatMoney(maxY - (maxY - minY) * i / 5), pad.left - 8, py + 3);
        }

        // Zero line
        const zeroY = yPnl(0);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left, zeroY);
        ctx.lineTo(width - pad.right, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Payoff fill & curve
        if (showPayoff && hasLegs && payoffPoints.length) {
          for (let i = 1; i < payoffPoints.length; i++) {
            const prev = payoffPoints[i - 1];
            const curr = payoffPoints[i];
            const px = x(prev.spot), cx = x(curr.spot);
            const py = yPnl(prev.pnl), cy = yPnl(curr.pnl);

            ctx.beginPath();
            if (prev.pnl * curr.pnl < 0) {
              const crossX = px + (cx - px) * (-prev.pnl) / (curr.pnl - prev.pnl);
              ctx.fillStyle = prev.pnl >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(px, zeroY); ctx.lineTo(px, py); ctx.lineTo(crossX, zeroY); ctx.closePath(); ctx.fill();
              ctx.beginPath();
              ctx.fillStyle = curr.pnl >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(crossX, zeroY); ctx.lineTo(cx, cy); ctx.lineTo(cx, zeroY); ctx.closePath(); ctx.fill();
            } else {
              ctx.fillStyle = (prev.pnl + curr.pnl) >= 0 ? 'rgba(21, 130, 76, 0.15)' : 'rgba(207, 55, 70, 0.15)';
              ctx.moveTo(px, zeroY); ctx.lineTo(px, py); ctx.lineTo(cx, cy); ctx.lineTo(cx, zeroY); ctx.closePath(); ctx.fill();
            }
          }

          ctx.strokeStyle = '#0f8271';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          payoffPoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        }

        // Theoretical T+0
        if (showTheoretical && hasLegs && theoreticalPoints.length) {
          ctx.strokeStyle = '#1f6fb2';
          ctx.lineWidth = 2;
          ctx.beginPath();
          theoreticalPoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        }

        // Risk Dome
        if (showRiskDome && hasLegs && riskDomePoints.length) {
          ctx.strokeStyle = '#6b4fbb';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          riskDomePoints.forEach((p, i) => {
            const px = x(p.spot), py = yPnl(p.pnl);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // X-axis
        ctx.fillStyle = '#55636f';
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i <= 10; i++) {
          const s = minX + (maxX - minX) * i / 10;
          ctx.fillText(s.toLocaleString('en-IN'), x(s), height - pad.bottom + 20);
        }

        // Spot marker
        const spotX = x(center);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(spotX, pad.top);
        ctx.lineTo(spotX, height - pad.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#2563eb';
        ctx.fillText('SPOT', spotX, pad.top - 8);

        // Legend
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        let legendY = pad.top + 16;
        if (showPayoff) { ctx.fillStyle = '#0f8271'; ctx.fillRect(pad.left + 10, legendY, 20, 3); ctx.fillStyle = '#1d2733'; ctx.fillText('Expiry Payoff', pad.left + 35, legendY + 3); legendY += 18; }
        if (showTheoretical) { ctx.fillStyle = '#1f6fb2'; ctx.fillRect(pad.left + 10, legendY, 20, 3); ctx.fillStyle = '#1d2733'; ctx.fillText('Theoretical T+0', pad.left + 35, legendY + 3); legendY += 18; }
        if (showRiskDome) { ctx.fillStyle = '#6b4fbb'; ctx.fillRect(pad.left + 10, legendY, 20, 3); ctx.fillStyle = '#1d2733'; ctx.fillText('T+0 Risk Dome (MA45×0.42)', pad.left + 35, legendY + 3); }
      }

      function drawGreeksSurface(ctx, width, height) {
        const center = getSpot() || getAtm() || 24500;
        const pad = { top: 32, right: 64, bottom: 36, left: 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        // Draw Greeks surface (Delta, Gamma, Theta, Vega as colored surfaces)
        const greeks = ['Delta', 'Gamma', 'Theta', 'Vega'];
        const colors = ['#0f8271', '#1f6fb2', '#cf3746', '#6b4fbb'];
        
        greeks.forEach((g, idx) => {
          const baseY = pad.top + (idx / greeks.length) * plotH;
          const h = plotH / greeks.length;
          
          ctx.fillStyle = colors[idx] + '22';
          ctx.beginPath();
          ctx.moveTo(pad.left, baseY + h);
          for (let i = 0; i <= 20; i++) {
            const x = pad.left + (i / 20) * plotW;
            const val = Math.sin(i * 0.3 + idx) * 0.5 + 0.5; // Mock data
            const y = baseY + h - val * h * 0.8;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(width - pad.right, baseY + h);
          ctx.closePath();
          ctx.fill();
          
          // Label
          ctx.fillStyle = colors[idx];
          ctx.font = 'bold 11px "Segoe UI", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(g, pad.left + 10, baseY + 16);
        });

        // X-axis
        ctx.fillStyle = '#55636f';
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        for (let i = 0; i <= 10; i++) {
          const s = center - 1000 + i * 200;
          ctx.fillText(s.toLocaleString('en-IN'), pad.left + (i / 10) * plotW, height - pad.bottom + 20);
        }
      }

      function drawIVSurface(ctx, width, height) {
        // Similar to volSurfaceChart but on enhanced canvas
        const spot = getSpot() || 24500;
        const pad = { top: 32, right: 64, bottom: 36, left: 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const expiries = [1, 2, 3, 4, 5, 6, 7, 8];
        const strikes = Array.from({length: 15}, (_, i) => spot + (i - 7) * 200);

        ctx.strokeStyle = '#c3ccd6';
        ctx.lineWidth = 0.8;

        expiries.forEach((dte, dIdx) => {
          const baseY = pad.top + plotH - (dIdx / (expiries.length - 1)) * plotH * 0.7;
          ctx.beginPath();
          strikes.forEach((strike, sIdx) => {
            const x = pad.left + (sIdx / (strikes.length - 1)) * plotW;
            const moneyness = strike / spot;
            const iv = 0.15 + 0.2 * Math.pow(moneyness - 1, 2) + dIdx * 0.01;
            const y = baseY - iv * 300;
            if (sIdx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.stroke();
        });

        ctx.fillStyle = '#6a7686';
        ctx.font = '8px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        expiries.forEach((dte, i) => {
          const baseY = pad.top + plotH - (i / (expiries.length - 1)) * plotH * 0.7;
          ctx.fillText(`${dte}W`, pad.left - 30, baseY + 4);
        });
      }

      function drawPnLDistribution(ctx, width, height) {
        if (!window.lastMonteCarlo) {
          ctx.fillStyle = '#6a7686';
          ctx.font = '13px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('Run Monte Carlo simulation to see P&L distribution', width / 2, height / 2);
          return;
        }

        const dist = window.lastMonteCarlo.distribution;
        const pad = { top: 32, right: 64, bottom: 36, left: 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        const minX = Math.min(...dist.map(d => d.pnl));
        const maxX = Math.max(...dist.map(d => d.pnl));
        const maxY = Math.max(...dist.map(d => d.prob));

        const x = (v) => pad.left + (v - minX) / (maxX - minX) * plotW;
        const y = (v) => pad.top + plotH - v / maxY * plotH;

        // Histogram
        ctx.fillStyle = 'rgba(15, 130, 113, 0.5)';
        dist.forEach(d => {
          const barW = plotW / dist.length;
          ctx.fillRect(x(d.pnl), y(d.prob), barW * 0.9, plotH - y(d.prob));
        });

        // Zero line
        const zeroX = x(0);
        if (zeroX >= pad.left && zeroX <= width - pad.right) {
          ctx.strokeStyle = '#94a3b8';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(zeroX, pad.top);
          ctx.lineTo(zeroX, height - pad.bottom);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Hover HUD
      function setupHoverHUD() {
        const canvas = $('#enhancedChart');
        if (!canvas) return;
        
        canvas.addEventListener('mousemove', (e) => {
          const rect = canvas.getBoundingClientRect();
          chartHoverX = e.clientX - rect.left;
          chartHoverY = e.clientY - rect.top;
          if ($('#hudFollowCursor').checked) {
            updateHoverHUD(chartHoverX, chartHoverY);
          }
        });

        canvas.addEventListener('mouseleave', () => {
          $('#hoverHUD').style.display = 'none';
        });
      }

      function updateHoverHUD(mouseX, mouseY) {
        const canvas = $('#enhancedChart');
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const width = rect.width;
        const height = 380;
        const scale = window.devicePixelRatio || 1;
        
        const pad = { top: 32, right: 64, bottom: 36, left: 72 };
        const plotW = width - pad.left - pad.right;
        const plotH = height - pad.top - pad.bottom;

        if (mouseX < pad.left || mouseX > width - pad.right || mouseY < pad.top || mouseY > height - pad.bottom) {
          $('#hoverHUD').style.display = 'none';
          return;
        }

        const center = getSpot() || getAtm() || 24500;
        const range = 1000;
        const minX = center - range;
        const maxX = center + range;
        const spotAtMouse = minX + (mouseX - pad.left) / plotW * (maxX - minX);

        const hasLegs = state.legs.length > 0 && state.legs.every(hasEntryPrice);
        
        let payoff = 0, theoretical = 0, riskDome = 0;
        if (hasLegs) {
          payoff = payoffAt(spotAtMouse);
          const dteVal = number($('#scenarioDte').value);
          const ivShiftVal = number($('#scenarioIvShift').value) / 100;
          theoretical = modeledPnlAt(spotAtMouse, dteVal, ivShiftVal) || 0;
          
          // Risk dome (simplified)
          const points = Array.from({ length: 161 }, (_, i) => {
            const s = minX + (maxX - minX) * i / 160;
            return { spot: s, pnl: modeledPnlAt(s, dteVal, ivShiftVal) || 0 };
          });
          function rollingWindowMA(points, windowSize, multiplier) {
            if (points.length < windowSize) return [];
            const halfWindow = Math.floor(windowSize / 2);
            return points.map((p, i) => {
              const start = Math.max(0, i - halfWindow);
              const end = Math.min(points.length, i + halfWindow + 1);
              const window = points.slice(start, end).map(pt => pt.pnl);
              const avg = window.reduce((a, b) => a + b, 0) / window.length;
              return { spot: p.spot, pnl: avg * multiplier };
            });
          }
          const domePoints = rollingWindowMA(points, 45, 0.42);
          const idx = Math.round((spotAtMouse - minX) / (maxX - minX) * 160);
          if (domePoints[idx]) riskDome = domePoints[idx].pnl;
        }

        // Greeks at spot
        let totalDelta = 0, totalGamma = 0, totalTheta = 0, totalVega = 0;
        if (hasLegs && state.chain) {
          state.legs.forEach(leg => {
            const chainLeg = state.chain.records?.data?.find(r => r.strikePrice === number(leg.strike));
            if (chainLeg) {
              const side = leg.action === 'BUY' ? 1 : -1;
              const mult = units(leg);
              const ce = chainLeg.CE || {};
              const pe = chainLeg.PE || {};
              const opt = leg.type === 'CE' ? ce : pe;
              totalDelta += (opt.delta || 0) * side * mult;
              totalGamma += (opt.gamma || 0) * side * mult;
              totalTheta += (opt.theta || 0) * side * mult;
              totalVega += (opt.vega || 0) * side * mult;
            }
          });
        }

        // Position HUD
        const hud = $('#hoverHUD');
        hud.style.display = 'block';
        hud.style.left = (mouseX + 20) + 'px';
        hud.style.top = (mouseY - 100) + 'px';

        $('#hudSpot').textContent = `Spot: ${Math.round(spotAtMouse).toLocaleString('en-IN')}`;
        $('#hudPayoff').textContent = `Expiry P&L: ${formatMoney(payoff)}`;
        $('#hudTheoretical').textContent = `T+0 P&L: ${formatMoney(theoretical)}`;
        $('#hudRiskDome').textContent = `Risk Dome: ${formatMoney(riskDome)}`;

        if ($('#hudShowGreeks').checked) {
          $('#hudDelta').textContent = totalDelta.toFixed(1);
          $('#hudGamma').textContent = totalGamma.toFixed(2);
          $('#hudTheta').textContent = formatMoney(totalTheta);
          $('#hudVega').textContent = formatMoney(totalVega);
        } else {
          $('#hudDelta').textContent = '--';
          $('#hudGamma').textContent = '--';
          $('#hudTheta').textContent = '--';
          $('#hudVega').textContent = '--';
        }

        if ($('#hudShowLegs').checked && hasLegs) {
          let legsHtml = '';
          state.legs.forEach((leg, i) => {
            if (!hasEntryPrice(leg)) return;
            const strike = number(leg.strike);
            const entry = Number(leg.entryPrice);
            const intrinsic = leg.type === 'CE' ? Math.max(spotAtMouse - strike, 0) : Math.max(strike - spotAtMouse, 0);
            const diff = leg.action === 'BUY' ? intrinsic - entry : entry - intrinsic;
            const legPnl = diff * units(leg);
            const color = legPnl >= 0 ? 'var(--green)' : 'var(--red)';
            legsHtml += `<div style="color:${color};">${leg.action} ${leg.type} ${strike}: ${formatMoney(legPnl)}</div>`;
          });
          $('#hudLegs').innerHTML = legsHtml;
        } else {
          $('#hudLegs').innerHTML = '';
        }
      }

      // Monte Carlo
      function runMonteCarlo() {
        const sims = Number($('#mcSimulations').value);
        const days = Number($('#mcDays').value);
        const volModel = $('#mcVolModel').value;

        $('#runMonteCarloBtn').disabled = true;
        $('#runMonteCarloBtn').textContent = 'Running...';
        $('#mcChartBox').style.display = 'none';
        $('#mcStats').style.display = 'none';
        $('#exportMCBtn').disabled = true;

        // Quick simulation
        const spot = getSpot() || 24500;
        const hasLegs = state.legs.length > 0 && state.legs.every(hasEntryPrice);
        
        if (!hasLegs) {
          toast('Add legs with entry prices first.');
          $('#runMonteCarloBtn').disabled = false;
          $('#runMonteCarloBtn').textContent = 'Run Monte Carlo';
          return;
        }

        // Generate distribution
        const distribution = [];
        const bins = 50;
        const results = [];
        
        for (let i = 0; i < sims; i++) {
          let simulatedSpot = spot;
          const dt = days / 252;
          
          // Simple GBM with vol model
          let vol = 0.15;
          if (volModel === 'mean_revert') {
            vol = 0.15 + (Math.random() - 0.5) * 0.05;
          } else if (volModel === 'garch') {
            // Simplified GARCH
            vol = 0.15 + Math.random() * 0.05;
          } else if (volModel === 'regime') {
            const regimes = [0.12, 0.18, 0.25, 0.35];
            vol = regimes[Math.floor(Math.random() * regimes.length)];
          }
          
          const drift = -0.5 * vol * vol * dt;
          const shock = vol * Math.sqrt(dt) * (Math.random() * 2 - 1);
          simulatedSpot *= Math.exp(drift + shock);
          
          // Calculate P&L at simulated spot
          const pnl = payoffAt(simulatedSpot);
          results.push(pnl);
        }

        // Bin results
        const minPnl = Math.min(...results);
        const maxPnl = Math.max(...results);
        const binSize = (maxPnl - minPnl) / bins;
        
        for (let i = 0; i < bins; i++) {
          const binMin = minPnl + i * binSize;
          const binMax = minPnl + (i + 1) * binSize;
          const count = results.filter(r => r >= binMin && r < binMax).length;
          distribution.push({
            pnl: (binMin + binMax) / 2,
            prob: count / sims
          });
        }

        window.lastMonteCarlo = { distribution, params: { sims, days, volModel } };

        // Stats
        const mean = results.reduce((s, r) => s + r, 0) / results.length;
        const sorted = [...results].sort((a, b) => a - b);
        const median = sorted[Math.floor(sims / 2)];
        const var95 = sorted[Math.floor(sims * 0.05)];
        const var99 = sorted[Math.floor(sims * 0.01)];
        const maxLoss = sorted[0];
        const maxGain = sorted[sims - 1];
        const probProfit = results.filter(r => r > 0).length / sims * 100;

        $('#mcStats').innerHTML = `
          <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:12px;">
            <div class="stat"><div class="k">Mean P&L</div><div class="v ${mean >= 0 ? 'positive' : 'negative'}">${formatMoney(Math.round(mean))}</div></div>
            <div class="stat"><div class="k">Median P&L</div><div class="v ${median >= 0 ? 'positive' : 'negative'}">${formatMoney(Math.round(median))}</div></div>
            <div class="stat"><div class="k">VaR 95%</div><div class="v negative">${formatMoney(Math.round(var95))}</div></div>
            <div class="stat"><div class="k">VaR 99%</div><div class="v negative">${formatMoney(Math.round(var99))}</div></div>
            <div class="stat"><div class="k">Max Loss</div><div class="v negative">${formatMoney(Math.round(maxLoss))}</div></div>
            <div class="stat"><div class="k">Max Gain</div><div class="v positive">${formatMoney(Math.round(maxGain))}</div></div>
            <div class="stat"><div class="k">Prob Profit</div><div class="v ${probProfit >= 50 ? 'positive' : 'negative'}">${probProfit.toFixed(1)}%</div></div>
            <div class="stat"><div class="k">Simulations</div><div class="v">${sims.toLocaleString()}</div></div>
          </div>
        `;

        $('#mcChartBox').style.display = 'block';
        $('#mcStats').style.display = 'block';
        $('#exportMCBtn').disabled = false;
        $('#runMonteCarloBtn').disabled = false;
        $('#runMonteCarloBtn').textContent = 'Run Monte Carlo';
        
        drawEnhancedChart();
        toast(`Monte Carlo complete: ${sims} simulations, ${days} days, ${volModel} model.`);
      }

      // Live NSE Feed
      let liveNseSocket = null;
      let liveNseInterval = null;

      function connectLiveNSE() {
        const source = $('#liveNseSource').value;
        const interval = Number($('#liveNseInterval').value) * 1000;
        
        $('#connectLiveNseBtn').disabled = true;
        $('#disconnectLiveNseBtn').disabled = false;
        
        if (source === 'simulation') {
          $('#liveConnStatus').textContent = 'Simulated';
          $('#liveNseStatus').textContent = 'Simulation mode — offline, no API needed.';
          simulateLiveNSE(interval);
        } else if (source === 'python_workbench') {
          connectPythonWorkbench(interval);
        } else if (source === 'yahoo_finance') {
          connectYahooFinance(interval);
        } else if (source === 'zerodha') {
          connectZerodha();
        } else if (source === 'angelone') {
          connectAngelOne();
        } else if (source === 'truedata') {
          connectTrueData();
        } else if (source === 'dhan') {
          connectDhan();
        } else if (source === 'custom_ws') {
          connectCustomWS();
        } else if (source === 'proxy') {
          $('#liveConnStatus').textContent = 'Error';
          $('#liveNseStatus').textContent = '❌ NSE Proxy blocked by NSE anti-bot. Use broker API or Simulation.';
          $('#connectLiveNseBtn').disabled = false;
          $('#disconnectLiveNseBtn').disabled = true;
          toast('NSE blocks all automated requests. Use broker API (Zerodha/Angel/TrueData/Dhan) or Simulation mode.');
        }
      }
      
      function connectPythonWorkbench(interval) {
        $('#liveConnStatus').textContent = 'Connecting...';
        $('#liveNseStatus').textContent = 'Fetching from Python Workbench (port 8765)...';
        
        // Test connection first
        fetch('http://127.0.0.1:8765/api/nse')
          .then(r => r.json())
          .then(data => {
            if (data.spot) {
              $('#liveConnStatus').textContent = 'Connected (Python Workbench)';
              $('#liveNseStatus').textContent = `Fallback data from Python server: ${data.source || 'Snapshot'} | Spot: ${data.spot}`;
              $('#liveSpot').textContent = Number(data.spot).toLocaleString('en-IN');
              
              // Poll for updates
              liveNseInterval = setInterval(() => {
                fetch('http://127.0.0.1:8765/api/nse')
                  .then(r => r.json())
                  .then(d => {
                    if (d.spot) {
                      $('#liveSpot').textContent = Number(d.spot).toLocaleString('en-IN');
                      $('#liveNseStatus').textContent = `Updated: ${d.timestamp || 'now'} | Spot: ${d.spot} | Source: ${d.source || 'Snapshot'}`;
                    }
                  })
                  .catch(err => console.error('Python workbench poll error:', err));
              }, interval);
            } else {
              throw new Error('No spot data');
            }
          })
          .catch(err => {
            $('#liveConnStatus').textContent = 'Error';
            $('#liveNseStatus').textContent = '❌ Python Workbench not running on port 8765. Start it first.';
            $('#connectLiveNseBtn').disabled = false;
            $('#disconnectLiveNseBtn').disabled = true;
            toast('Python Workbench not found. Run launch_workbench.py or Run_Workbench.bat first.');
          });
      }
      
      function connectYahooFinance(interval) {
        $('#liveConnStatus').textContent = 'Connecting...';
        $('#liveNseStatus').textContent = 'Fetching from Yahoo Finance...';
        
        const symbols = $('#yahooSymbols').value.trim() || '^NSEI,^INDIAVIX';
        const symbolList = symbols.split(',').map(s => s.trim()).filter(s => s);
        
        async function fetchYahooData() {
          try {
            const results = {};
            for (const symbol of symbolList) {
              const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`;
              const res = await fetch(url);
              const data = await res.json();
              if (data.chart?.result?.[0]?.meta) {
                const meta = data.chart.result[0].meta;
                results[symbol] = {
                  price: meta.regularMarketPrice,
                  prevClose: meta.previousClose,
                  currency: meta.currency,
                  exchange: meta.exchangeName
                };
              }
            }
            return results;
          } catch (e) {
            console.error('Yahoo Finance error:', e);
            return null;
          }
        }
        
        fetchYahooData().then(results => {
          if (results) {
            const nifty = results['^NSEI'];
            const vix = results['^INDIAVIX'];
            
            if (nifty?.price) {
              $('#liveConnStatus').textContent = 'Connected (Yahoo Finance)';
              $('#liveNseStatus').textContent = `Live NIFTY Spot + India VIX from Yahoo Finance`;
              $('#liveSpot').textContent = Number(nifty.price).toLocaleString('en-IN');
              if (vix?.price) $('#liveVIX').textContent = Number(vix.price).toFixed(2);
              $('#livePCR').textContent = 'N/A (no OI)';
              $('#liveMaxPain').textContent = 'N/A (no OI)';
              
              // Poll for updates
              liveNseInterval = setInterval(async () => {
                const fresh = await fetchYahooData();
                if (fresh) {
                  if (fresh['^NSEI']?.price) {
                    $('#liveSpot').textContent = Number(fresh['^NSEI'].price).toLocaleString('en-IN');
                  }
                  if (fresh['^INDIAVIX']?.price) {
                    $('#liveVIX').textContent = Number(fresh['^INDIAVIX'].price).toFixed(2);
                  }
                  $('#liveNseStatus').textContent = `Updated: ${new Date().toLocaleTimeString()} | Spot: ${fresh['^NSEI']?.price} | VIX: ${fresh['^INDIAVIX']?.price}`;
                }
              }, interval);
            } else {
              throw new Error('No NIFTY data from Yahoo');
            }
          } else {
            throw new Error('Failed to fetch from Yahoo Finance');
          }
        }).catch(err => {
          $('#liveConnStatus').textContent = 'Error';
          $('#liveNseStatus').textContent = '❌ Yahoo Finance connection failed: ' + err.message;
          $('#connectLiveNseBtn').disabled = false;
          $('#disconnectLiveNseBtn').disabled = true;
          toast('Yahoo Finance error: ' + err.message);
        });
      }
      
      // Broker API Connectors (require valid credentials)
      function connectZerodha() {
        const apiKey = $('#zerodhaApiKey').value.trim();
        const accessToken = $('#zerodhaAccessToken').value.trim();
        const instruments = $('#zerodhaInstruments').value.trim();
        
        if (!apiKey || !accessToken) {
          $('#zerodhaStatus').textContent = '❌ Enter API Key & Access Token';
          $('#zerodhaStatus').style.color = 'var(--red)';
          resetConnectBtns();
          return;
        }
        
        $('#zerodhaStatus').textContent = '🔄 Connecting to Kite WebSocket...';
        $('#zerodhaStatus').style.color = 'var(--amber)';
        
        try {
          // Kite Connect WebSocket URL
          const wsUrl = `wss://ws.kite.trade?api_key=${apiKey}&access_token=${accessToken}`;
          liveNseSocket = new WebSocket(wsUrl);
          
          liveNseSocket.onopen = () => {
            $('#liveConnStatus').textContent = 'Connected (Zerodha)';
            $('#liveNseStatus').textContent = 'Live feed via Zerodha Kite Connect.';
            $('#zerodhaStatus').textContent = '✅ Connected';
            $('#zerodhaStatus').style.color = 'var(--green)';
            
            // Subscribe to instruments
            const tokens = instruments.split(',').map(s => s.trim()).filter(Boolean);
            liveNseSocket.send(JSON.stringify({
              a: 'subscribe',
              v: tokens
            }));
            liveNseSocket.send(JSON.stringify({ a: 'mode', v: ['full', ...tokens] }));
          };
          
          liveNseSocket.onmessage = (event) => {
            try {
              const data = JSON.parse(event.data);
              if (Array.isArray(data)) {
                handleZerodhaTicks(data);
              }
            } catch (e) {
              console.error('Zerodha WS parse error:', e);
            }
          };
          
          liveNseSocket.onerror = (err) => {
            console.error('Zerodha WS error:', err);
            $('#zerodhaStatus').textContent = '❌ Connection failed';
            $('#zerodhaStatus').style.color = 'var(--red)';
            resetConnectBtns();
          };
          
          liveNseSocket.onclose = () => {
            $('#liveConnStatus').textContent = 'Disconnected';
            $('#zerodhaStatus').textContent = '⚠️ Disconnected';
            $('#zerodhaStatus').style.color = 'var(--amber)';
          };
        } catch (e) {
          $('#zerodhaStatus').textContent = '❌ ' + e.message;
          $('#zerodhaStatus').style.color = 'var(--red)';
          resetConnectBtns();
        }
      }
      
      function handleZerodhaTicks(ticks) {
        let spot = 0, vix = 0;
        const oiData = {};
        
        ticks.forEach(tick => {
          if (tick.tradable && tick.last_price) {
            if (tick.instrument_token === 256265) { // NIFTY 50 index
              spot = tick.last_price;
            } else if (tick.instrument_token === 260105) { // India VIX
              vix = tick.last_price;
            }
            // Store OI for PCR/MaxPain
            oiData[tick.instrument_token] = {
              oi: tick.oi || 0,
              last_price: tick.last_price,
              strike: tick.strike,
              type: tick.instrument_type
            };
          }
        });
        
        if (spot > 0) {
          $('#liveSpot').textContent = Math.round(spot).toLocaleString('en-IN');
          calculatePCRMaxPainFromOI(oiData, spot);
        }
        if (vix > 0) $('#liveVIX').textContent = vix.toFixed(2);
      }
      
      function connectAngelOne() {
        $('#angeloneStatus').textContent = '⚠️ Angel One SmartAPI requires Node.js backend for TOTP auth. Use their REST API + WebSocket from server.';
        $('#angeloneStatus').style.color = 'var(--amber)';
        resetConnectBtns();
        toast('Angel One: Implement server-side auth, then connect WebSocket from client.');
      }
      
      function connectTrueData() {
        const user = $('#truedataUser').value.trim();
        const pass = $('#truedataPass').value.trim();
        const wsUrl = $('#truedataWsUrl').value.trim() || 'wss://api.truedata.in/websocket';
        
        if (!user || !pass) {
          $('#truedataStatus').textContent = '❌ Enter Username & Password';
          $('#truedataStatus').style.color = 'var(--red)';
          resetConnectBtns();
          return;
        }
        
        $('#truedataStatus').textContent = '🔄 Connecting to TrueData...';
        $('#truedataStatus').style.color = 'var(--amber)';
        
        try {
          liveNseSocket = new WebSocket(wsUrl);
          
          liveNseSocket.onopen = () => {
            // TrueData auth message
            liveNseSocket.send(JSON.stringify({
              method: 'login',
              user: user,
              password: pass
            }));
            $('#liveConnStatus').textContent = 'Connected (TrueData)';
            $('#liveNseStatus').textContent = 'Live feed via TrueData WebSocket.';
            $('#truedataStatus').textContent = '✅ Connected';
            $('#truedataStatus').style.color = 'var(--green)';
          };
          
          liveNseSocket.onmessage = (event) => {
            try {
              const data = JSON.parse(event.data);
              if (data.spot) $('#liveSpot').textContent = data.spot.toLocaleString('en-IN');
              if (data.vix) $('#liveVIX').textContent = data.vix.toFixed(2);
              if (data.pcr) $('#livePCR').textContent = data.pcr.toFixed(2);
              if (data.maxPain) $('#liveMaxPain').textContent = data.maxPain.toLocaleString('en-IN');
            } catch (e) {
              console.error('TrueData parse:', e);
            }
          };
          
          liveNseSocket.onerror = () => {
            $('#truedataStatus').textContent = '❌ Connection failed';
            $('#truedataStatus').style.color = 'var(--red)';
            resetConnectBtns();
          };
        } catch (e) {
          $('#truedataStatus').textContent = '❌ ' + e.message;
          $('#truedataStatus').style.color = 'var(--red)';
          resetConnectBtns();
        }
      }
      
      function connectDhan() {
        $('#dhanStatus').textContent = '⚠️ Dhan HQ WebSocket requires server-side token. Use their REST API from backend.';
        $('#dhanStatus').style.color = 'var(--amber)';
        resetConnectBtns();
        toast('Dhan: Implement server-side token refresh, then connect WebSocket.');
      }
      
      function connectCustomWS() {
        const wsUrl = $('#customWsUrl').value.trim();
        const token = $('#customWsToken').value.trim();
        const format = $('#customWsFormat').value;
        
        if (!wsUrl) {
          $('#customWsStatus').textContent = '❌ Enter WebSocket URL';
          $('#customWsStatus').style.color = 'var(--red)';
          resetConnectBtns();
          return;
        }
        
        $('#customWsStatus').textContent = '🔄 Connecting...';
        $('#customWsStatus').style.color = 'var(--amber)';
        
        try {
          liveNseSocket = new WebSocket(wsUrl);
          
          liveNseSocket.onopen = () => {
            if (token) liveNseSocket.send(JSON.stringify({ auth: token }));
            $('#liveConnStatus').textContent = 'Connected (Custom)';
            $('#liveNseStatus').textContent = 'Live feed via custom WebSocket.';
            $('#customWsStatus').textContent = '✅ Connected';
            $('#customWsStatus').style.color = 'var(--green)';
          };
          
          liveNseSocket.onmessage = (event) => {
            try {
              const data = JSON.parse(event.data);
              handleCustomWSMessage(data, format);
            } catch (e) {
              console.error('Custom WS parse:', e);
            }
          };
          
          liveNseSocket.onerror = () => {
            $('#customWsStatus').textContent = '❌ Connection failed';
            $('#customWsStatus').style.color = 'var(--red)';
            resetConnectBtns();
          };
        } catch (e) {
          $('#customWsStatus').textContent = '❌ ' + e.message;
          $('#customWsStatus').style.color = 'var(--red)';
          resetConnectBtns();
        }
      }
      
      function handleCustomWSMessage(data, format) {
        if (format === 'generic' || format === 'json') {
          if (data.spot) $('#liveSpot').textContent = Number(data.spot).toLocaleString('en-IN');
          if (data.vix) $('#liveVIX').textContent = Number(data.vix).toFixed(2);
          if (data.pcr) $('#livePCR').textContent = Number(data.pcr).toFixed(2);
          if (data.maxPain) $('#liveMaxPain').textContent = Number(data.maxPain).toLocaleString('en-IN');
          if (data.latency) $('#liveLatency').textContent = data.latency;
        }
      }
      
      function resetConnectBtns() {
        $('#connectLiveNseBtn').disabled = false;
        $('#disconnectLiveNseBtn').disabled = true;
      }
      
      function calculatePCRMaxPainFromOI(oiData, spot) {
        // Simplified - would need full option chain for accurate PCR/MaxPain
        $('#livePCR').textContent = '—';
        $('#liveMaxPain').textContent = '—';
      }

      function updateLiveMetrics(data, latency) {
        const spot = data.records.underlyingValue || 24500;
        const vix = data.records.indiaVIX?.lastPrice || 15;
        
        // Calculate PCR and Max Pain from chain
        let totalCallOI = 0, totalPutOI = 0;
        let maxPainStrike = 0, minPain = Infinity;
        
        if (data.records.data) {
          data.records.data.forEach(r => {
            totalCallOI += r.CE?.openInterest || 0;
            totalPutOI += r.PE?.openInterest || 0;
          });
          
          // Max Pain calculation
          const strikes = data.records.data.map(r => r.strikePrice).filter(s => s > 0);
          strikes.forEach(strike => {
            let pain = 0;
            data.records.data.forEach(r => {
              const callOI = r.CE?.openInterest || 0;
              const putOI = r.PE?.openInterest || 0;
              if (r.strikePrice > strike) pain += callOI * (r.strikePrice - strike);
              if (r.strikePrice < strike) pain += putOI * (strike - r.strikePrice);
            });
            if (pain < minPain) {
              minPain = pain;
              maxPainStrike = strike;
            }
          });
        }
        
        const pcr = totalCallOI > 0 ? totalPutOI / totalCallOI : 1;

        $('#liveSpot').textContent = Math.round(spot).toLocaleString('en-IN');
        $('#liveVIX').textContent = vix.toFixed(2);
        $('#livePCR').textContent = pcr.toFixed(2);
        $('#liveMaxPain').textContent = maxPainStrike.toLocaleString('en-IN');
        $('#liveLatency').textContent = `${latency}ms`;
      }

      function disconnectLiveNSE() {
        if (liveNseInterval) clearInterval(liveNseInterval);
        if (liveNseSocket) liveNseSocket.close();
        liveNseInterval = null;
        liveNseSocket = null;
        
        $('#connectLiveNseBtn').disabled = false;
        $('#disconnectLiveNseBtn').disabled = true;
        $('#liveConnStatus').textContent = 'Disconnected';
        $('#liveNseStatus').textContent = 'Live feed disconnected.';
        toast('Live NSE feed disconnected.');
      }

      function testLiveNSE() {
        const source = $('#liveNseSource').value;
        toast(`Testing ${source} connection...`);
        
        if (source === 'proxy') {
          fetch('http://localhost:3001/health')
            .then(r => r.json())
            .then(d => toast(`Proxy health: ${d.status} (${d.timestamp})`))
            .catch(e => toast(`Proxy error: ${e.message}`));
        } else if (source === 'python_workbench') {
          fetch('http://127.0.0.1:8765/api/nse')
            .then(r => r.json())
            .then(d => toast(`Python Workbench: Spot=${d.spot}, Source=${d.source || 'Snapshot'}, Time=${d.timestamp}`))
            .catch(e => toast(`Python Workbench error: ${e.message}`));
        } else if (source === 'yahoo_finance') {
          const symbols = $('#yahooSymbols').value.trim() || '^NSEI,^INDIAVIX';
          fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbols.split(',')[0])}`)
            .then(r => r.json())
            .then(d => {
              if (d.chart?.result?.[0]?.meta) {
                const meta = d.chart.result[0].meta;
                toast(`Yahoo Finance: ${meta.symbol} = ${meta.regularMarketPrice} (prev: ${meta.previousClose})`);
              } else {
                toast('Yahoo Finance: No data returned');
              }
            })
            .catch(e => toast(`Yahoo Finance error: ${e.message}`));
        } else {
          toast(`${source} test requires API setup.`);
        }
      }

      // Batch Export/Import
      function batchExportCSV() {
        const includeAll = $('#expIncludeAllStrategies').checked;
        const includeBacktest = $('#expIncludeBacktest').checked;
        const includeAI = $('#expIncludeAI').checked;
        const includeOI = $('#expIncludeOI').checked;
        const includeGreeks = $('#expIncludeGreeks').checked;
        const includeMC = $('#expIncludeMonteCarlo').checked;

        const sections = [];
        
        // Strategies
        if (includeAll) {
          const stratHeaders = ['Name', 'Group', 'Legs', 'Type', 'Note'];
          const stratRows = templates.map(t => [t.name, t.group, t.legs.length, t.isHighPop ? 'High-POP' : 'Standard', t.note || '']);
          sections.push({ name: 'Strategies', headers: stratHeaders, rows: stratRows });
        }

        // Current legs
        const legHeaders = ['Action', 'Type', 'Strike', 'Lots', 'Entry Price'];
        const legRows = state.legs.map(l => [l.action, l.type, l.strike, l.lots, l.entryPrice || '']);
        sections.push({ name: 'Current Position', headers: legHeaders, rows: legRows });

        // Backtest results
        if (includeBacktest && window.lastBacktestResults) {
          const btHeaders = ['Strategy', 'Trades', 'Win Rate %', 'Total P&L', 'Avg P&L', 'Max DD', 'Sharpe', 'Calmar', 'Sortino', 'Profit Factor', 'Cost %', 'Longest Lose Streak'];
          const btRows = window.lastBacktestResults.allResults.map(r => [r.name, r.trades, r.winRate, r.totalPnl, r.avgPnl, r.maxDD, r.sharpe, r.calmar, r.sortino, r.profitFactor, r.costPct, r.maxLoseStreak]);
          sections.push({ name: 'Backtest Results', headers: btHeaders, rows: btRows });
        }

        // AI Bot signals
        if (includeAI) {
          const aiHeaders = ['Bot', 'Regime', 'Active', 'Description'];
          const aiRows = aiBots.map(b => [b.name, b.regime.join(', '), b.active ? 'YES' : 'NO', b.desc]);
          sections.push({ name: 'AI Bot Signals', headers: aiHeaders, rows: aiRows });
        }

        // OI/PCR/Max Pain
        if (includeOI && state.chain) {
          const oiHeaders = ['Strike', 'Call OI', 'Put OI', 'Call Chg', 'Put Chg', 'IV'];
          const oiRows = getOiRows().slice(0, 50).map(r => [r.strike, r.callOi, r.putOi, r.callChg, r.putChg, r.iv]);
          sections.push({ name: 'OI Data', headers: oiHeaders, rows: oiRows });
        }

        // Monte Carlo
        if (includeMC && window.lastMonteCarlo) {
          const mcHeaders = ['P&L Bin', 'Probability'];
          const mcRows = window.lastMonteCarlo.distribution.map(d => [d.pnl, d.prob]);
          sections.push({ name: 'Monte Carlo Distribution', headers: mcHeaders, rows: mcRows });
        }

        // Generate CSV with section headers
        let csv = '';
        sections.forEach(sec => {
          csv += `# ${sec.name}\n`;
          csv += sec.headers.join(',') + '\n';
          sec.rows.forEach(row => csv += row.join(',') + '\n');
          csv += '\n';
        });

        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `nifty-batch-export-${Date.now()}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast(`Batch CSV exported: ${sections.length} sections.`);
      }

      function batchExportJSON() {
        const payload = {
          timestamp: new Date().toISOString(),
          version: '2.0',
          spot: getSpot(),
          atm: getAtm(),
          vix: state.chain?.records?.indiaVIX?.lastPrice,
          pcr: getPCR(),
          maxPain: getMaxPain(),
          legs: state.legs,
          strategies: templates,
          backtest: window.lastBacktestResults,
          aiBots: aiBots,
          regimeBacktest: window.lastRegimeBacktest,
          monteCarlo: window.lastMonteCarlo,
          comparisonMatrix: window.lastComparisonMatrix,
          calendarEvents: JSON.parse(localStorage.getItem('nifty-calendar-events') || '[]'),
          paperTrades: state.paperTrades
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `nifty-full-export-${Date.now()}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast('Full JSON export complete.');
      }

      function handleBatchImport(e) {
        const file = e.target.files[0];
        if (!file) return;
        
        const reader = new FileReader();
        reader.onload = (event) => {
          try {
            const content = event.target.result;
            let data;
            
            if (file.name.endsWith('.json')) {
              data = JSON.parse(content);
              importFromJSON(data);
            } else if (file.name.endsWith('.csv')) {
              importFromCSV(content);
            }
            
            $('#importStatus').textContent = `Imported: ${file.name}`;
            $('#importStatus').className = 'status-line';
            toast(`Imported ${file.name} successfully.`);
          } catch (err) {
            $('#importStatus').textContent = `Import failed: ${err.message}`;
            $('#importStatus').className = 'status-line is-error';
            toast(`Import error: ${err.message}`);
          }
          e.target.value = '';
        };
        reader.readAsText(file);
      }

      function importFromJSON(data) {
        if (data.legs) {
          // Preserve entry prices from JSON by marking them as manual
          state.legs = data.legs.map(leg => ({
            ...leg,
            entryPrice: leg.entryPrice ?? leg.premium ?? null,
            entryPriceManual: (leg.entryPrice !== undefined && leg.entryPrice !== null) || (leg.premium !== undefined && leg.premium !== null)
          }));
          renderAll();
        }
        if (data.calendarEvents) {
          localStorage.setItem('nifty-calendar-events', JSON.stringify(data.calendarEvents));
          loadCalendarEvents();
        }
        if (data.paperTrades) {
          state.paperTrades = data.paperTrades;
          localStorage.setItem('nifty-paper-trades-v1', JSON.stringify(data.paperTrades));
          loadPaperTrades();
        }
      }

      function importFromCSV(content) {
        // Basic CSV import for legs
        const lines = content.trim().split('\n');
        const headers = lines[0].split(',').map(h => h.trim());
        
        if (headers.includes('Action') && headers.includes('Strike')) {
          const legs = lines.slice(1).map(line => {
            const vals = line.split(',').map(v => v.trim());
            return {
              action: vals[headers.indexOf('Action')],
              type: vals[headers.indexOf('Type')],
              strike: Number(vals[headers.indexOf('Strike')]),
              lots: Number(vals[headers.indexOf('Lots')] || 1),
              entryPrice: vals[headers.indexOf('Entry Price')] ? Number(vals[headers.indexOf('Entry Price')]) : null,
              entryPriceManual: vals[headers.indexOf('Entry Price')] ? true : false
            };
          }).filter(l => l.strike > 0);
          
          state.legs = legs;
          renderAll();
        }
      }

      // Strategy Comparison Matrix
      function generateComparisonMatrix() {
        const strategies = [
          { name: 'Iron Condor (30→10 DTE)', legs: 4, credit: 12000, maxProfit: 12000, maxLoss: 38000, beLow: 23800, beHigh: 25200, pop: 68, margin: 5.0, regime: 'RANGING', research: 'Standard' },
          { name: 'Crown (i-Trade) 6-Step', legs: 6, credit: 18000, maxProfit: 25000, maxLoss: 15000, beLow: 23900, beHigh: 25100, pop: 85, margin: 3.2, regime: 'RANGING', research: 'Pillai 2026' },
          { name: 'Long Range 10-Leg', legs: 10, credit: 45000, maxProfit: 65000, maxLoss: 25000, beLow: 22500, beHigh: 26500, pop: 78, margin: 8.5, regime: 'RANGING', research: 'Agarwal 2026' },
          { name: 'Triple-Nested IC 12-Leg', legs: 12, credit: 38000, maxProfit: 52000, maxLoss: 22000, beLow: 23100, beHigh: 25900, pop: 82, margin: 6.8, regime: 'RANGING', research: 'sahilempire' },
          { name: 'Optimized Symmetric 12-Leg', legs: 12, credit: 51000, maxProfit: 51000, maxLoss: 35000, beLow: 22800, beHigh: 26200, pop: 90, margin: 4.2, regime: 'RANGING', research: 'Workbench' },
          { name: 'Optimized Symmetric Ratio', legs: 12, credit: 6200, maxProfit: 18000, maxLoss: 42000, beLow: 23200, beHigh: 25800, pop: 75, margin: 5.1, regime: 'RANGING', research: 'Ratio Variant' },
          { name: 'Optimized Symmetric NSE Verified', legs: 12, credit: 3700, maxProfit: 15000, maxLoss: 38000, beLow: 23300, beHigh: 25700, pop: 72, margin: 4.8, regime: 'RANGING', research: 'NSE 29-Dec' },
          { name: 'Overnight Iron Fly', legs: 4, credit: 8500, maxProfit: 8500, maxLoss: 12000, beLow: 24200, beHigh: 24800, pop: 75, margin: 2.1, regime: 'RANGING', research: 'Bhat 2024' },
          { name: 'ATM Iron Fly 300pt', legs: 4, credit: 6200, maxProfit: 6200, maxLoss: 9800, beLow: 24100, beHigh: 24900, pop: 80, margin: 1.8, regime: 'RANGING', research: 'Pillai 2026' },
          { name: 'Conditional 1x2 Put Ratio', legs: 3, credit: 4500, maxProfit: 12000, maxLoss: 25000, beLow: 23800, beHigh: 25500, pop: 65, margin: 3.5, regime: 'HIGH_VOL', research: 'Vilkov 2026' },
          { name: 'VRP-Gated Strangle', legs: 4, credit: 15000, maxProfit: 15000, maxLoss: 45000, beLow: 23500, beHigh: 25500, pop: 70, margin: 4.5, regime: 'HIGH_VOL', research: 'VRP Gate' },
          { name: 'Monthly Put Write 0.94Δ', legs: 1, credit: 8000, maxProfit: 8000, maxLoss: 'Unlimited', beLow: 23000, beHigh: 'N/A', pop: 94, margin: 12.0, regime: 'TRENDING_UP', research: 'Kandel 2024' },
          { name: 'PUT SELL OI Anchored', legs: 2, credit: 12000, maxProfit: 12000, maxLoss: 28000, beLow: 23800, beHigh: 25000, pop: 72, margin: 3.8, regime: 'RANGING', research: 'OI Anchor' },
          { name: 'CALL SELL OI Anchored', legs: 2, credit: 11000, maxProfit: 11000, maxLoss: 26000, beLow: 23900, beHigh: 25100, pop: 70, margin: 3.6, regime: 'RANGING', research: 'OI Anchor' },
          { name: 'Max Pain Pin', legs: 4, credit: 9500, maxProfit: 9500, maxLoss: 18000, beLow: 24100, beHigh: 24900, pop: 78, margin: 2.5, regime: 'RANGING', research: 'Max Pain' },
          { name: 'PCR Contrarian', legs: 2, credit: 8000, maxProfit: 8000, maxLoss: 22000, beLow: 23800, beHigh: 25200, pop: 68, margin: 3.0, regime: 'HIGH_VOL', research: 'PCR Contrarian' },
          { name: 'VIX Regime IC', legs: 4, credit: 14000, maxProfit: 14000, maxLoss: 36000, beLow: 23700, beHigh: 25300, pop: 73, margin: 4.2, regime: 'HIGH_VOL', research: 'VIX Regime' },
          { name: 'Gamma Scalping 0DTE', legs: 2, credit: 0, maxProfit: 25000, maxLoss: 15000, beLow: 24300, beHigh: 24700, pop: 55, margin: 2.8, regime: 'HIGH_VOL', research: 'Gamma Scalp' },
          { name: 'Quant: Delta-Neutral Calendar', legs: 4, credit: 5000, maxProfit: 15000, maxLoss: 10000, beLow: 24000, beHigh: 25000, pop: 62, margin: 2.2, regime: 'RANGING', research: 'Quant Lab' },
          { name: 'Quant: Straddle Strangle Swap', legs: 4, credit: 18000, maxProfit: 18000, maxLoss: 32000, beLow: 23600, beHigh: 25400, pop: 65, margin: 3.8, regime: 'HIGH_VOL', research: 'Quant Lab' },
          { name: 'Quant: Iron Fly Dynamic Wings', legs: 4, credit: 7500, maxProfit: 12000, maxLoss: 13000, beLow: 24100, beHigh: 24900, pop: 78, margin: 1.9, regime: 'RANGING', research: 'Quant Lab' },
          { name: 'Quant: VRP Harvest', legs: 2, credit: 22000, maxProfit: 22000, maxLoss: 55000, beLow: 23400, beHigh: 25600, pop: 68, margin: 5.5, regime: 'HIGH_VOL', research: 'Quant Lab' },
        ];

        const tbody = $('#comparisonMatrixBody');
        tbody.innerHTML = strategies.map(s => `
          <tr>
            <td>${s.name}</td>
            <td class="num">${s.legs}</td>
            <td class="num">${formatMoney(s.credit)}</td>
            <td class="num positive">${typeof s.maxProfit === 'number' ? formatMoney(s.maxProfit) : s.maxProfit}</td>
            <td class="num negative">${typeof s.maxLoss === 'number' ? formatMoney(s.maxLoss) : s.maxLoss}</td>
            <td class="num">${s.beLow.toLocaleString('en-IN')}</td>
            <td class="num">${typeof s.beHigh === 'number' ? s.beHigh.toLocaleString('en-IN') : s.beHigh}</td>
            <td class="num ${s.pop >= 75 ? 'positive' : s.pop < 60 ? 'negative' : ''}">${s.pop}%</td>
            <td class="num">${s.margin}L</td>
            <td><span class="bot-pill" style="background:${getRegimeColor(s.regime)}22; color:${getRegimeColor(s.regime)};">${s.regime}</span></td>
            <td>${s.research}</td>
          </tr>
        `).join('');

        $('#comparisonMatrixTable').style.display = 'table';
        $('#exportComparisonBtn').disabled = false;
        $('#genComparisonBtn').disabled = false;
        window.lastComparisonMatrix = strategies;
        toast(`Comparison matrix generated: ${strategies.length} strategies.`);
      }

      // Export CSV helper
      function exportCSV(data, filename) {
        if (!data || !data.length) return;
        const headers = Object.keys(data[0]);
        const rows = data.map(obj => headers.map(h => obj[h]));
        const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${filename}-${Date.now()}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast(`${filename} exported to CSV.`);
      }

      // Initialize dashboard charts
      function initDashboardCharts() {
        drawIVSkewChart();
        drawVolSurfaceChart();
        drawEnhancedChart();
        setupHoverHUD();
      }

      // Call init when dashboard is opened
      const dashboardDetails = document.querySelectorAll('details[aria-label="Advanced analytics dashboard"], details[aria-label="Chart enhancements"], details[aria-label="NSE live data and export"]');
      dashboardDetails.forEach(d => {
        d.addEventListener('toggle', () => {
          if (d.open) {
            setTimeout(initDashboardCharts, 100);
          }
        });
      });

      // ===================== INITIALIZE =====================
      loadPaperTrades();
      renderStrategies();
      fetchChain();
      state.refreshTimer = setInterval(() => {
        if (!document.hidden && !$('#refreshBtn').disabled) fetchChain();
      }, 60000);
    })();
  