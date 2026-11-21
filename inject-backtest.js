/**
 * inject-backtest.js (v2 — no raw HTML template literals inside template literal)
 */
const fs = require('fs');
let html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// ─────────────────────────────────────────────────────────────────────────────
// 1. Add Chart.js CDN to <head>
// ─────────────────────────────────────────────────────────────────────────────
if (!html.includes('chart.js@') && !html.includes('Chart.js')) {
  html = html.replace('</head>', '  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>\n</head>');
  console.log('OK: Chart.js CDN added');
} else {
  console.log('OK: Chart.js already present');
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Add Backtest tab button to nav (after Greeks tab)
// ─────────────────────────────────────────────────────────────────────────────
const GREEKS_BTN = '<button class="tab" id="tabGreeks" role="tab" aria-selected="false" data-tab="greeks">Greeks Exposure</button>';
const BACKTEST_BTN = '<button class="tab" id="tabBacktest" role="tab" aria-selected="false" data-tab="backtest">\uD83D\uDCC8 Backtest</button>';
if (!html.includes('tabBacktest')) {
  html = html.replace(GREEKS_BTN, GREEKS_BTN + '\n            ' + BACKTEST_BTN);
  console.log('OK: Backtest tab button added');
} else {
  console.log('OK: Backtest tab already present');
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Add Backtest panel HTML after Greeks tab-pane
// ─────────────────────────────────────────────────────────────────────────────
const FIND_CLOSE = '          </div>\r\n        </section>\r\n\r\n        <!-- Collapsible 1: Trading System Rules Validation -->';

const BACKTEST_PANEL = [
'          <!-- Tab 5: Backtest Simulator -->',
'          <div id="viewBacktest" class="tab-pane" hidden>',
'            <div style="padding:14px 16px; border-bottom:1px solid var(--border); background:var(--panel-alt);">',
'              <div style="display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end;">',
'                <label class="field tight"><span>Start Date</span>',
'                  <input type="date" id="btStartDate" style="padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <label class="field tight"><span>End Date</span>',
'                  <input type="date" id="btEndDate" style="padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <label class="field tight"><span>Start Spot \u20B9</span>',
'                  <input type="number" id="btSpot" value="24000" step="50" min="1000" style="width:110px; padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <label class="field tight"><span>Annual Vol %</span>',
'                  <input type="number" id="btVol" value="16" step="1" min="5" max="100" style="width:80px; padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <label class="field tight"><span>Risk-Free Rate %</span>',
'                  <input type="number" id="btRate" value="6.5" step="0.5" min="0" max="20" style="width:90px; padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <label class="field tight"><span>Lot Size</span>',
'                  <input type="number" id="btLotSize" value="75" step="1" min="1" style="width:70px; padding:5px 8px; border-radius:5px; border:1px solid var(--border);">',
'                </label>',
'                <button class="btn primary" id="runBacktestBtn" type="button">\u25B6 Run Backtest</button>',
'                <button class="btn ghost" id="clearBacktestBtn" type="button" style="display:none;">\uD83D\uDDD1 Clear</button>',
'              </div>',
'              <div style="margin-top:8px; font-size:11px; color:var(--muted);">',
'                \u26A1 Simulates day-by-day NIFTY spot movement using GBM. Strategy P&amp;L computed at each simulated spot via Black-Scholes. Each run is a new random path.',
'              </div>',
'            </div>',
'            <div id="btSummary" style="display:none; padding:12px 16px; border-bottom:1px solid var(--border); background:#f0faf8;">',
'              <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:10px;" id="btStatGrid"></div>',
'            </div>',
'            <div style="padding:14px 16px 0; position:relative; height:300px;">',
'              <canvas id="btChart"></canvas>',
'            </div>',
'            <div style="padding:12px 16px;">',
'              <div style="font-weight:600; font-size:12px; margin-bottom:8px; color:var(--muted);" id="btTableTitle"></div>',
'              <div class="table-wrap" style="max-height:340px; overflow-y:auto;">',
'                <table class="payoff-table" id="btDayTable">',
'                  <thead><tr>',
'                    <th>Day</th><th>Date</th><th class="num">NIFTY Spot \u20B9</th>',
'                    <th class="num">Day Change</th><th class="num">Daily P&amp;L \u20B9</th>',
'                    <th class="num">Cumulative P&amp;L \u20B9</th><th class="num">Status</th>',
'                  </tr></thead>',
'                  <tbody id="btDayBody"></tbody>',
'                </table>',
'              </div>',
'            </div>',
'          </div>',
].join('\n');

if (!html.includes('viewBacktest')) {
  if (html.includes(FIND_CLOSE)) {
    html = html.replace(FIND_CLOSE, BACKTEST_PANEL + '\n' + FIND_CLOSE);
    console.log('OK: Backtest panel injected');
  } else {
    console.error('ERROR: Could not find insertion point for panel');
    process.exit(1);
  }
} else {
  console.log('OK: Backtest panel already present');
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Add Backtest JavaScript engine
// ─────────────────────────────────────────────────────────────────────────────
if (!html.includes('BACKTEST ENGINE')) {
  const JS_CODE = buildBacktestJS();
  html = html.replace('</body>', JS_CODE + '\n</body>');
  console.log('OK: Backtest JS engine injected');
} else {
  console.log('OK: Backtest JS already present');
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Wire backtest tab into existing tab switcher
//    Look for the tab switch pattern and add backtest mapping
// ─────────────────────────────────────────────────────────────────────────────
// Find the existing tab view mapping e.g. tabMap or switch(tab) in the existing code
const TAB_VIEWS_PATTERN = "viewGreeks': 'tabGreeks'";
const TAB_VIEWS_PATTERN2 = "'greeks': 'viewGreeks'";
let tabWired = false;

if (html.includes("'greeks': 'viewGreeks'") && !html.includes("'backtest': 'viewBacktest'")) {
  html = html.replace("'greeks': 'viewGreeks'", "'greeks': 'viewGreeks', 'backtest': 'viewBacktest'");
  tabWired = true;
  console.log('OK: Tab map wired (map style)');
}

if (!tabWired && html.includes('"greeks": "viewGreeks"') && !html.includes('"backtest": "viewBacktest"')) {
  html = html.replace('"greeks": "viewGreeks"', '"greeks": "viewGreeks", "backtest": "viewBacktest"');
  tabWired = true;
  console.log('OK: Tab map wired (double-quote style)');
}

if (!tabWired) {
  // Try to find viewGreeks show/hide pattern
  const pattern = "document.getElementById('viewGreeks')";
  const idx = html.indexOf(pattern);
  if (idx !== -1) {
    const chunk = html.substring(Math.max(0,idx-200), idx+300);
    console.log('TAB SWITCH CHUNK:', chunk);
  } else {
    console.log('WARN: Could not auto-wire tab; will use DOMContentLoaded listener in JS');
  }
}

fs.writeFileSync('Nifty_Strategy_Builder.html', html, 'utf8');
console.log('\nDone. File size:', html.length, 'bytes');

// ─────────────────────────────────────────────────────────────────────────────
function buildBacktestJS() {
return `<script>
// ═══════════════════════════════════════════════════════
// BACKTEST ENGINE — Day-by-Day GBM Simulation
// ═══════════════════════════════════════════════════════
(function() {
  'use strict';

  /* ── Dates ─────────────────────────────────────────── */
  function initDates() {
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - 90);
    const fmt = function(d) { return d.toISOString().slice(0,10); };
    var s = document.getElementById('btStartDate');
    var e = document.getElementById('btEndDate');
    if (s && !s.value) s.value = fmt(start);
    if (e && !e.value) e.value = fmt(today);
  }

  /* ── Normal CDF ─────────────────────────────────────── */
  function normCDF(x) {
    var a1=0.254829592, a2=-0.284496736, a3=1.421413741,
        a4=-1.453152027, a5=1.061405429, p=0.3275911;
    var sign = x < 0 ? -1 : 1;
    x = Math.abs(x) / Math.sqrt(2);
    var t = 1 / (1 + p * x);
    var y = 1 - (((((a5*t+a4)*t+a3)*t+a2)*t+a1)*t) * Math.exp(-x*x);
    return 0.5 * (1 + sign * y);
  }

  /* ── Black-Scholes pricer ───────────────────────────── */
  function bsPrice(S, K, T, r, sigma, type) {
    if (T <= 0.0001) {
      return type === 'CE' ? Math.max(S-K,0) : Math.max(K-S,0);
    }
    var sqT = Math.sqrt(T);
    var d1 = (Math.log(S/K) + (r + 0.5*sigma*sigma)*T) / (sigma*sqT);
    var d2 = d1 - sigma*sqT;
    if (type === 'CE') return S*normCDF(d1) - K*Math.exp(-r*T)*normCDF(d2);
    return K*Math.exp(-r*T)*normCDF(-d2) - S*normCDF(-d1);
  }

  /* ── Trading day list ────────────────────────────────── */
  function tradingDays(startStr, endStr) {
    var days = [], cur = new Date(startStr), end = new Date(endStr);
    while (cur <= end) {
      var dow = cur.getDay();
      if (dow !== 0 && dow !== 6) days.push(new Date(cur));
      cur.setDate(cur.getDate() + 1);
    }
    return days;
  }

  /* ── Box-Muller normal random ────────────────────────── */
  function randn() {
    var u = 0, v = 0;
    while (!u) u = Math.random();
    while (!v) v = Math.random();
    return Math.sqrt(-2*Math.log(u)) * Math.cos(2*Math.PI*v);
  }

  /* ── GBM step ────────────────────────────────────────── */
  function gbmStep(S, mu, sigma, dt) {
    return S * Math.exp((mu - 0.5*sigma*sigma)*dt + sigma*Math.sqrt(dt)*randn());
  }

  /* ── Chart instance ──────────────────────────────────── */
  var btChartInst = null;

  function renderBtChart(labels, pnlArr, cumArr) {
    var ctx = document.getElementById('btChart');
    if (!ctx) return;
    if (btChartInst) { btChartInst.destroy(); btChartInst = null; }
    if (typeof Chart === 'undefined') { console.warn('Chart.js not loaded'); return; }
    btChartInst = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Daily P&L',
            data: pnlArr,
            backgroundColor: pnlArr.map(function(v){ return v>=0?'rgba(21,130,76,0.5)':'rgba(207,55,70,0.5)'; }),
            borderColor: pnlArr.map(function(v){ return v>=0?'#15824c':'#cf3746'; }),
            borderWidth: 1,
            yAxisID: 'yD',
            order: 2
          },
          {
            label: 'Cumulative P&L',
            data: cumArr,
            type: 'line',
            borderColor: '#0f8271',
            backgroundColor: 'rgba(15,130,113,0.07)',
            borderWidth: 2.5,
            pointRadius: pnlArr.length > 60 ? 0 : 3,
            fill: true,
            tension: 0.3,
            yAxisID: 'yC',
            order: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { font: { size: 11 }, boxWidth: 14 } },
          tooltip: {
            callbacks: {
              label: function(c) {
                return c.dataset.label + ': ' + String.fromCodePoint(0x20B9) +
                  Math.round(c.parsed.y).toLocaleString('en-IN');
              }
            }
          }
        },
        scales: {
          x: { ticks: { maxTicksLimit: 20, font: { size: 10 } }, grid: { display: false } },
          yD: {
            type: 'linear', position: 'right',
            title: { display: true, text: 'Daily P&L', font: { size: 10 } },
            ticks: { font: { size: 10 }, callback: function(v){ return String.fromCodePoint(0x20B9)+v.toLocaleString('en-IN'); } },
            grid: { drawOnChartArea: false }
          },
          yC: {
            type: 'linear', position: 'left',
            title: { display: true, text: 'Cumulative P&L', font: { size: 10 } },
            ticks: { font: { size: 10 }, callback: function(v){ return String.fromCodePoint(0x20B9)+v.toLocaleString('en-IN'); } }
          }
        }
      }
    });
  }

  /* ── Stats cards ─────────────────────────────────────── */
  function renderStats(s) {
    var grid = document.getElementById('btStatGrid');
    if (!grid) return;
    var R = String.fromCodePoint(0x20B9);
    var cards = [
      { label:'Total P&L',    value: R+Math.abs(s.totalPnl).toLocaleString('en-IN',{maximumFractionDigits:0}), color: s.totalPnl>=0?'#15824c':'#cf3746', prefix: s.totalPnl>=0?'+':'-' },
      { label:'Win Days',     value: s.winDays+' / '+s.totalDays, color:'#0f8271', prefix:'' },
      { label:'Win Rate',     value: (s.winRate*100).toFixed(1)+'%', color: s.winRate>=0.5?'#15824c':'#cf3746', prefix:'' },
      { label:'Max Drawdown', value: R+s.maxDD.toLocaleString('en-IN',{maximumFractionDigits:0}), color:'#cf3746', prefix:'-' },
      { label:'Best Day',     value: R+Math.round(s.bestDay).toLocaleString('en-IN'), color:'#15824c', prefix:'+' },
      { label:'Worst Day',    value: R+Math.abs(Math.round(s.worstDay)).toLocaleString('en-IN'), color:'#cf3746', prefix:'-' },
      { label:'Avg Daily P&L',value: R+Math.abs(Math.round(s.avgDaily)).toLocaleString('en-IN'), color: s.avgDaily>=0?'#15824c':'#cf3746', prefix: s.avgDaily>=0?'+':'-' },
      { label:'Sharpe (ann)', value: s.sharpe.toFixed(2), color: s.sharpe>=1?'#15824c':s.sharpe>=0?'#a8690b':'#cf3746', prefix:'' },
    ];
    grid.innerHTML = cards.map(function(c) {
      return '<div style="background:white;border-radius:7px;padding:10px 12px;border:1px solid #dbe2e8;text-align:center;">' +
        '<div style="font-size:10.5px;color:#6a7686;margin-bottom:3px;">' + c.label + '</div>' +
        '<div style="font-size:14px;font-weight:700;color:' + c.color + ';">' + c.prefix + c.value + '</div>' +
        '</div>';
    }).join('');
    document.getElementById('btSummary').style.display = '';
  }

  /* ── Main: run backtest ─────────────────────────────── */
  function runBacktest() {
    var startDate = document.getElementById('btStartDate').value;
    var endDate   = document.getElementById('btEndDate').value;
    var S0        = parseFloat(document.getElementById('btSpot').value) || 24000;
    var vol       = parseFloat(document.getElementById('btVol').value) / 100 || 0.16;
    var rate      = parseFloat(document.getElementById('btRate').value) / 100 || 0.065;
    var lotSize   = parseInt(document.getElementById('btLotSize').value) || 75;

    if (!startDate || !endDate) { alert('Please select start and end dates.'); return; }
    if (new Date(startDate) >= new Date(endDate)) { alert('Start date must be before end date.'); return; }

    var legs = (typeof state !== 'undefined' && state.legs) ? state.legs : [];
    if (!legs.length) { alert('No strategy loaded! Please load a strategy first, then open the Backtest tab.'); return; }

    var days = tradingDays(startDate, endDate);
    if (!days.length) { alert('No trading days in selected range.'); return; }

    var totalDays = days.length;
    var totalDte  = totalDays + 15;
    var mu = rate;
    var dt = 1/252;
    var S  = S0;

    // Entry portfolio value
    var entryPortVal = 0;
    legs.forEach(function(leg) {
      var K = Number(leg.strike||0), prc = Number(leg.price||0);
      var qty = Number(leg.qty||1);
      var T = totalDte/365;
      var bs = bsPrice(S, K, T, rate, vol, leg.type==='CE'?'CE':'PE');
      entryPortVal += (leg.side==='SELL' ? bs : -bs) * qty;
    });

    var rows = [];
    var cumPnl = 0, peakCum = 0, maxDD = 0;
    var prevPortVal = entryPortVal;
    var R = String.fromCodePoint(0x20B9);

    days.forEach(function(day, idx) {
      S = gbmStep(S, mu, vol, dt);
      var dte = Math.max(totalDte - idx - 1, 0);
      var T = dte / 365;

      var portVal = 0;
      legs.forEach(function(leg) {
        var K = Number(leg.strike||0);
        var qty = Number(leg.qty||1);
        var bs = bsPrice(S, K, T, rate, vol, leg.type==='CE'?'CE':'PE');
        portVal += (leg.side==='SELL' ? bs : -bs) * qty;
      });

      var dailyPnl = (portVal - prevPortVal) * lotSize;
      cumPnl += dailyPnl;
      prevPortVal = portVal;

      if (cumPnl > peakCum) peakCum = cumPnl;
      var dd = peakCum - cumPnl;
      if (dd > maxDD) maxDD = dd;

      var prevSpot = idx===0 ? S0 : rows[idx-1].spot;
      rows.push({
        day: idx+1,
        date: day.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'2-digit'}),
        spot: S,
        dayChg: S - prevSpot,
        dailyPnl: dailyPnl,
        cumPnl: cumPnl
      });
    });

    // Stats
    var dpArr = rows.map(function(r){ return r.dailyPnl; });
    var winDays = dpArr.filter(function(v){ return v>0; }).length;
    var winRate = winDays / totalDays;
    var avgDaily = dpArr.reduce(function(a,b){ return a+b; },0) / totalDays;
    var variance = dpArr.reduce(function(a,v){ return a + (v-avgDaily)*(v-avgDaily); },0) / (totalDays-1||1);
    var stdDaily = Math.sqrt(variance);
    var sharpe   = stdDaily>0 ? (avgDaily/stdDaily)*Math.sqrt(252) : 0;
    var bestDay  = Math.max.apply(null, dpArr);
    var worstDay = Math.min.apply(null, dpArr);

    renderBtChart(
      rows.map(function(r){ return r.date; }),
      rows.map(function(r){ return Math.round(r.dailyPnl); }),
      rows.map(function(r){ return Math.round(r.cumPnl); })
    );

    renderStats({
      totalPnl: Math.round(cumPnl), winDays: winDays, totalDays: totalDays,
      winRate: winRate, maxDD: Math.round(maxDD), bestDay: bestDay,
      worstDay: worstDay, avgDaily: avgDaily, sharpe: sharpe
    });

    // Table
    var tbody = document.getElementById('btDayBody');
    if (tbody) {
      tbody.innerHTML = rows.map(function(r) {
        var gc = r.dailyPnl>=0?'#15824c':'#cf3746';
        var cc = r.cumPnl>=0?'#15824c':'#cf3746';
        var dc = r.dayChg>=0?'#15824c':'#cf3746';
        var spotFmt = Math.round(r.spot).toLocaleString('en-IN');
        var chgFmt = (r.dayChg>=0?'+':'')+Math.round(r.dayChg).toLocaleString('en-IN');
        var dpFmt  = (r.dailyPnl>=0?'+':'')+R+Math.abs(Math.round(r.dailyPnl)).toLocaleString('en-IN');
        var cpFmt  = (r.cumPnl>=0?'+':'')+R+Math.abs(Math.round(r.cumPnl)).toLocaleString('en-IN');
        var status = r.dailyPnl>=0?'\u2705 Profit':'\u274C Loss';
        return '<tr>' +
          '<td>'+r.day+'</td>' +
          '<td>'+r.date+'</td>' +
          '<td class="num">'+R+spotFmt+'</td>' +
          '<td class="num" style="color:'+dc+';">'+chgFmt+'</td>' +
          '<td class="num" style="color:'+gc+';">'+dpFmt+'</td>' +
          '<td class="num" style="color:'+cc+'; font-weight:600;">'+cpFmt+'</td>' +
          '<td style="text-align:center;">'+status+'</td>' +
          '</tr>';
      }).join('');
    }

    var title = document.getElementById('btTableTitle');
    var stratName = (typeof state !== 'undefined' && state.activeTemplateName) ? state.activeTemplateName : (legs.length+' legs');
    if (title) title.textContent = 'Day-by-Day Simulation: '+totalDays+' trading days | Lot size: '+lotSize+' | Strategy: '+stratName;

    var clrBtn = document.getElementById('clearBacktestBtn');
    if (clrBtn) clrBtn.style.display = '';
    var sum = document.getElementById('btSummary');
    if (sum) sum.scrollIntoView({ behavior:'smooth', block:'nearest' });
  }

  /* ── Clear ───────────────────────────────────────────── */
  function clearBacktest() {
    if (btChartInst) { btChartInst.destroy(); btChartInst = null; }
    var tbody = document.getElementById('btDayBody');
    if (tbody) tbody.innerHTML = '';
    var sum = document.getElementById('btSummary');
    if (sum) sum.style.display = 'none';
    var clrBtn = document.getElementById('clearBacktestBtn');
    if (clrBtn) clrBtn.style.display = 'none';
    var title = document.getElementById('btTableTitle');
    if (title) title.textContent = '';
  }

  /* ── Wire up ─────────────────────────────────────────── */
  document.addEventListener('DOMContentLoaded', function() {
    initDates();
    var runBtn = document.getElementById('runBacktestBtn');
    if (runBtn) runBtn.addEventListener('click', runBacktest);
    var clrBtn = document.getElementById('clearBacktestBtn');
    if (clrBtn) clrBtn.addEventListener('click', clearBacktest);
    var tabBtn = document.getElementById('tabBacktest');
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
    });
  });

})();
</script>`;
}
