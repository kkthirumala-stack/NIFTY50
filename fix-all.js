/**
 * fix-all.js — Comprehensive fix for all audit issues
 * Issues to fix:
 * 1. Remove duplicate/conflicting backtest tab click listener (our IIFE overrides the generic handler)
 * 2. Add 'backtest' case to the tab handler so initDates is called on tab switch
 * 3. Fix: $$('.tab').forEach runs before our button is added — need re-registration
 * 4. Improve backtest: add "Run Multiple Simulations" for Monte Carlo, avg line
 * 5. Improve POP badge coloring on template cards
 * 6. Improve backtest table: highlight rows with large moves
 * 7. Add "Re-run (New Path)" button convenience
 * 8. Fix: btSpot should auto-populate from current NIFTY spot when available
 * 9. Improve: backtest defaults to loaded strategy lot size
 * 10. Add missing botLog id check fix
 */

const fs = require('fs');
let html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
let changes = 0;

function replace(find, rep, label) {
  if (html.includes(find)) {
    html = html.replace(find, rep);
    changes++;
    console.log('FIX:', label);
  } else {
    console.log('SKIP (not found):', label);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FIX 1: The existing $$('.tab').forEach runs at DOMContentLoaded but our
//         tabBacktest button is added statically in HTML so it IS present.
//         The issue is our IIFE adds a SECOND listener that conflicts.
//         Remove the custom click handler from our IIFE, keep only initDates.
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `    var tabBtn = document.getElementById('tabBacktest');
    if (tabBtn) tabBtn.addEventListener('click', function() {
      initDates();
      // Show viewBacktest, hide others
      ['viewPayoff','viewChain','viewTable','viewGreeks','viewBacktest'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.hidden = (id !== 'viewBacktest');
      });
      // Update aria
      document.querySelectorAll('.tabs .tab').forEach(function(btn) {
        btn.setAttribute('aria-selected', btn.id === 'tabBacktest' ? 'true' : 'false');
      });
    });`,
  `    // tabBacktest is handled by the generic tab handler ($$('.tab').forEach)
    // We only need to call initDates on tab show — handled via state.activeTab watch below`,
  'Remove duplicate backtest tab click handler (conflict with generic handler)'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 2: Add backtest case to the existing tab handler (call initDates)
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `          if (target === 'greeks') renderGreeks();
        });
      });`,
  `          if (target === 'greeks') renderGreeks();
          if (target === 'backtest') {
            if (typeof initBtDates === 'function') initBtDates();
          }
        });
      });`,
  'Add backtest case to existing tab handler'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 3: Rename initDates to initBtDates (avoid name conflict with any other initDates)
//         and expose it on window scope so the tab handler can call it
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `  function initDates() {`,
  `  window.initBtDates = function initDates() {`,
  'Expose initBtDates on window'
);

replace(
  `    initDates();
    var runBtn = document.getElementById('runBacktestBtn');`,
  `    initBtDates();
    var runBtn = document.getElementById('runBacktestBtn');`,
  'Use initBtDates in DOMContentLoaded'
);

replace(
  `    var tabBtn = document.getElementById('tabBacktest');
    if (tabBtn) tabBtn.addEventListener('click', initDates);`,
  `    // tab handled by generic handler`,
  'Remove stale tabBacktest listener reference if any'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 4: btSpot should auto-populate from current state.spot when tab opens
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `  window.initBtDates = function initDates() {
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - 90);
    const fmt = function(d) { return d.toISOString().slice(0,10); };
    var s = document.getElementById('btStartDate');
    var e = document.getElementById('btEndDate');
    if (s && !s.value) s.value = fmt(start);
    if (e && !e.value) e.value = fmt(today);
  }`,
  `  window.initBtDates = function initDates() {
    var today = new Date();
    var start = new Date(today);
    start.setDate(start.getDate() - 90);
    var fmt = function(d) { return d.toISOString().slice(0,10); };
    var s = document.getElementById('btStartDate');
    var e = document.getElementById('btEndDate');
    if (s && !s.value) s.value = fmt(start);
    if (e && !e.value) e.value = fmt(today);
    // Auto-populate spot from live state
    var spotEl = document.getElementById('btSpot');
    if (spotEl && typeof state !== 'undefined' && state.spot && state.spot > 0) {
      spotEl.value = Math.round(state.spot / 50) * 50;
    }
    // Auto-populate lot size from #lotSize input
    var lotEl = document.getElementById('btLotSize');
    var uiLot = document.getElementById('lotSize');
    if (lotEl && uiLot && uiLot.value) lotEl.value = uiLot.value;
  }`,
  'Auto-populate spot & lot size on backtest tab open'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 5: Add "Re-run (New Path)" and "Run 10x Monte Carlo" buttons to backtest panel
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `                <button class="btn primary" id="runBacktestBtn" type="button">\u25B6 Run Backtest</button>
                <button class="btn ghost" id="clearBacktestBtn" type="button" style="display:none;">\uD83D\uDDD1 Clear</button>`,
  `                <button class="btn primary" id="runBacktestBtn" type="button">&#9654; Run Backtest</button>
                <button class="btn" id="runMcBtn" type="button" title="Run 20 simulations and show average + confidence band">&#128200; Monte Carlo (20x)</button>
                <button class="btn ghost" id="clearBacktestBtn" type="button" style="display:none;">&#128465; Clear</button>`,
  'Add Monte Carlo button'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 6: Improve POP badge coloring on template cards
//         Currently all badges use muted color — make them color-coded
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `              \${t.pop ? \`<span>📊 \${t.pop}% POP</span>\` : ''}`,
  `              \${t.pop ? \`<span style="color:\${t.pop>=90?'#15824c':t.pop>=75?'#0f8271':t.pop>=60?'#a8690b':'#cf3746'}; font-weight:600;">📊 \${t.pop}% POP</span>\` : ''}`,
  'Color-code POP badges on template cards'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 7: Add Monte Carlo engine and wire button
// ─────────────────────────────────────────────────────────────────────────────
const MC_JS = `
  /* ── Monte Carlo: run N simulations, show avg P&L + confidence band ── */
  function runMonteCarlo() {
    var N = 20;
    var startDate = document.getElementById('btStartDate').value;
    var endDate   = document.getElementById('btEndDate').value;
    var S0        = parseFloat(document.getElementById('btSpot').value) || 24000;
    var vol       = parseFloat(document.getElementById('btVol').value) / 100 || 0.16;
    var rate      = parseFloat(document.getElementById('btRate').value) / 100 || 0.065;
    var lotSize   = parseInt(document.getElementById('btLotSize').value) || 75;
    var legs = (typeof state !== 'undefined' && state.legs) ? state.legs : [];
    if (!legs.length) { alert('No strategy loaded!'); return; }
    var days = tradingDays(startDate, endDate);
    if (!days.length) { alert('No trading days in range.'); return; }
    var totalDays = days.length;
    var totalDte = totalDays + 15;
    var mu = rate, dt = 1/252;
    var allCumPnls = [];
    // Run N simulations
    for (var sim = 0; sim < N; sim++) {
      var S = S0;
      var entryPortVal = 0;
      legs.forEach(function(leg) {
        var K = Number(leg.strike||0), qty = Number(leg.qty||1);
        var bs = bsPrice(S, K, totalDte/365, rate, vol, leg.type==='CE'?'CE':'PE');
        entryPortVal += (leg.side==='SELL' ? bs : -bs) * qty;
      });
      var cumPnl = 0, prevPortVal = entryPortVal;
      var simCums = [];
      for (var d = 0; d < totalDays; d++) {
        S = gbmStep(S, mu, vol, dt);
        var dte = Math.max(totalDte - d - 1, 0);
        var portVal = 0;
        legs.forEach(function(leg) {
          var K = Number(leg.strike||0), qty = Number(leg.qty||1);
          var bs = bsPrice(S, K, dte/365, rate, vol, leg.type==='CE'?'CE':'PE');
          portVal += (leg.side==='SELL' ? bs : -bs) * qty;
        });
        cumPnl += (portVal - prevPortVal) * lotSize;
        prevPortVal = portVal;
        simCums.push(cumPnl);
      }
      allCumPnls.push(simCums);
    }
    // Compute avg, p10, p90 at each day
    var avgCums = [], p10Cums = [], p90Cums = [];
    for (var d = 0; d < totalDays; d++) {
      var vals = allCumPnls.map(function(s){ return s[d]; }).sort(function(a,b){return a-b;});
      var avg = vals.reduce(function(a,b){return a+b;},0) / vals.length;
      avgCums.push(Math.round(avg));
      p10Cums.push(Math.round(vals[Math.floor(vals.length*0.1)]));
      p90Cums.push(Math.round(vals[Math.floor(vals.length*0.9)]));
    }
    // Render MC chart
    var ctx = document.getElementById('btChart');
    if (!ctx) return;
    if (btChartInst) { btChartInst.destroy(); btChartInst = null; }
    var labels = days.map(function(d){ return d.toLocaleDateString('en-IN',{day:'2-digit',month:'short'}); });
    if (typeof Chart === 'undefined') { console.warn('Chart.js not loaded'); return; }
    btChartInst = new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [
          { label: 'P90 (Best 10%)', data: p90Cums, borderColor:'rgba(21,130,76,0.4)', backgroundColor:'rgba(21,130,76,0.08)', borderWidth:1, pointRadius:0, fill:'+1', borderDash:[4,4] },
          { label: 'Avg P&L', data: avgCums, borderColor:'#0f8271', backgroundColor:'rgba(15,130,113,0.1)', borderWidth:2.5, pointRadius:0, fill:false },
          { label: 'P10 (Worst 10%)', data: p10Cums, borderColor:'rgba(207,55,70,0.4)', backgroundColor:'rgba(207,55,70,0.05)', borderWidth:1, pointRadius:0, fill:false, borderDash:[4,4] },
        ]
      },
      options: {
        responsive:true, maintainAspectRatio:false,
        interaction:{ mode:'index', intersect:false },
        plugins:{
          legend:{ position:'top', labels:{ font:{size:11}, boxWidth:14 } },
          tooltip:{
            callbacks:{
              label:function(c){ return c.dataset.label+': \u20B9'+Math.round(c.parsed.y).toLocaleString('en-IN'); }
            }
          }
        },
        scales:{
          x:{ ticks:{ maxTicksLimit:20, font:{size:10} }, grid:{ display:false } },
          y:{ ticks:{ font:{size:10}, callback:function(v){ return '\u20B9'+v.toLocaleString('en-IN'); } } }
        }
      }
    });
    // Show summary
    var finalVals = allCumPnls.map(function(s){ return s[s.length-1]; }).sort(function(a,b){return a-b;});
    var avgFinal = finalVals.reduce(function(a,b){return a+b;},0)/N;
    var winSims = finalVals.filter(function(v){return v>0;}).length;
    document.getElementById('btStatGrid').innerHTML = [
      { label: 'Simulations', value: N+'x', color:'#0f8271', prefix:'' },
      { label: 'Avg Final P&L', value: '\u20B9'+Math.abs(Math.round(avgFinal)).toLocaleString('en-IN'), color: avgFinal>=0?'#15824c':'#cf3746', prefix: avgFinal>=0?'+':'-' },
      { label: 'Win Scenarios', value: winSims+'/'+N, color:'#0f8271', prefix:'' },
      { label: 'P90 Final', value: '\u20B9'+Math.round(finalVals[Math.floor(N*0.9)]).toLocaleString('en-IN'), color:'#15824c', prefix:'+' },
      { label: 'P50 (Median)', value: '\u20B9'+Math.round(finalVals[Math.floor(N*0.5)]).toLocaleString('en-IN'), color:'#a8690b', prefix:'' },
      { label: 'P10 Final', value: '\u20B9'+Math.abs(Math.round(finalVals[Math.floor(N*0.1)])).toLocaleString('en-IN'), color:'#cf3746', prefix:'-' },
    ].map(function(c){
      return '<div style="background:white;border-radius:7px;padding:10px 12px;border:1px solid #dbe2e8;text-align:center;">'+
        '<div style="font-size:10.5px;color:#6a7686;margin-bottom:3px;">'+c.label+'</div>'+
        '<div style="font-size:14px;font-weight:700;color:'+c.color+';">'+c.prefix+c.value+'</div>'+
        '</div>';
    }).join('');
    document.getElementById('btSummary').style.display = '';
    document.getElementById('btTableTitle').textContent = 'Monte Carlo: '+N+' paths | Showing Avg, P10, P90 confidence band | '+totalDays+' trading days';
    document.getElementById('clearBacktestBtn').style.display = '';
    document.getElementById('btSummary').scrollIntoView({ behavior:'smooth', block:'nearest' });
  }
`;

replace(
  `  /* ── Wire up ─────────────────────────────────────────── */
  document.addEventListener('DOMContentLoaded', function() {
    initBtDates();
    var runBtn = document.getElementById('runBacktestBtn');
    if (runBtn) runBtn.addEventListener('click', runBacktest);
    var clrBtn = document.getElementById('clearBacktestBtn');
    if (clrBtn) clrBtn.addEventListener('click', clearBacktest);
    // tab handled by generic handler
    // We only need to call initDates on tab show — handled via state.activeTab watch below
  });`,
  MC_JS + `
  /* ── Wire up ─────────────────────────────────────────── */
  document.addEventListener('DOMContentLoaded', function() {
    initBtDates();
    var runBtn = document.getElementById('runBacktestBtn');
    if (runBtn) runBtn.addEventListener('click', runBacktest);
    var mcBtn = document.getElementById('runMcBtn');
    if (mcBtn) mcBtn.addEventListener('click', runMonteCarlo);
    var clrBtn = document.getElementById('clearBacktestBtn');
    if (clrBtn) clrBtn.addEventListener('click', clearBacktest);
  });`,
  'Add Monte Carlo engine and wire button'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 8: Improve row highlighting in backtest table (large moves)
//         Add conditional background color based on daily P&L magnitude
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `        return '<tr>' +
          '<td>'+r.day+'</td>' +
          '<td>'+r.date+'</td>' +
          '<td class="num">'+R+spotFmt+'</td>' +
          '<td class="num" style="color:'+dc+';">'+chgFmt+'</td>' +
          '<td class="num" style="color:'+gc+';">'+dpFmt+'</td>' +
          '<td class="num" style="color:'+cc+'; font-weight:600;">'+cpFmt+'</td>' +
          '<td style="text-align:center;">'+status+'</td>' +
          '</tr>';`,
  `        var rowBg = '';
        if (r.dailyPnl > 5000) rowBg = 'background:#e8f8f0;';
        else if (r.dailyPnl < -5000) rowBg = 'background:#fdf0f2;';
        return '<tr style="'+rowBg+'">' +
          '<td>'+r.day+'</td>' +
          '<td>'+r.date+'</td>' +
          '<td class="num">'+R+spotFmt+'</td>' +
          '<td class="num" style="color:'+dc+';">'+chgFmt+'</td>' +
          '<td class="num" style="color:'+gc+'; font-weight:'+(Math.abs(r.dailyPnl)>5000?'700':'400')+';">'+dpFmt+'</td>' +
          '<td class="num" style="color:'+cc+'; font-weight:600;">'+cpFmt+'</td>' +
          '<td style="text-align:center;">'+status+'</td>' +
          '</tr>';`,
  'Add row highlighting for large daily P&L moves'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 9: Improve backtest panel info text with better description
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `\u26A1 Simulates day-by-day NIFTY spot movement using GBM. Strategy P&amp;L computed at each simulated spot via Black-Scholes. Each run is a new random path.`,
  `\u26A1 <strong>Single Run</strong>: Simulates one random NIFTY path (GBM) day-by-day, pricing each leg via Black-Scholes at current spot. | <strong>Monte Carlo 20x</strong>: Runs 20 paths showing Avg, P10 (worst 10%) and P90 (best 10%) confidence band. Each run = new random path.`,
  'Improve backtest description text'
);

// ─────────────────────────────────────────────────────────────────────────────
// FIX 10: Add legs count label to backtest table header when strategy loaded
// ─────────────────────────────────────────────────────────────────────────────
// (Already done via btTableTitle textContent — no change needed)

// ─────────────────────────────────────────────────────────────────────────────
// FIX 11: Improve POP badge on strategy cards with tier label
// ─────────────────────────────────────────────────────────────────────────────
replace(
  `              \${t.pop ? \`<span style="color:\${t.pop>=90?'#15824c':t.pop>=75?'#0f8271':t.pop>=60?'#a8690b':'#cf3746'}; font-weight:600;">📊 \${t.pop}% POP</span>\` : ''}`,
  `              \${t.pop ? \`<span style="color:\${t.pop>=90?'#15824c':t.pop>=75?'#0f8271':t.pop>=60?'#a8690b':'#cf3746'}; font-weight:600; background:\${t.pop>=90?'#e4f5ec':t.pop>=75?'#e6f4f1':t.pop>=60?'#fdf3e0':'#fdeaec'}; padding:1px 5px; border-radius:3px;">📊 \${t.pop}% POP\${t.pop>=90?' ⭐':''}</span>\` : ''}`,
  'Add background color and star to POP badge'
);

fs.writeFileSync('Nifty_Strategy_Builder.html', html, 'utf8');
console.log('\n✅ All fixes applied. Total changes:', changes, '| File size:', html.length, 'bytes');
