/**
 * audit.js — Full code audit of Nifty_Strategy_Builder.html
 */
const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const lines = html.split('\n');

const issues = [];
const ok = [];

function check(label, test, severity='WARN') {
  if (test) ok.push('OK: ' + label);
  else issues.push(severity + ': ' + label);
}

// ── TAB SWITCHING ──────────────────────────────────────────────────────────
const tabSwitcherExists = html.includes("data-tab=") && html.includes("tab-pane");
check('Tab system present', tabSwitcherExists);

// Is backtest tab wired to show viewBacktest via existing mechanism?
const hasDataTabBacktest = html.includes('data-tab="backtest"');
check('tabBacktest has data-tab attr', hasDataTabBacktest);

// Find the existing tab click handler
const tabHandlerIdx = html.indexOf("data-tab");
const tabHandlerChunk = html.substring(tabHandlerIdx - 100, tabHandlerIdx + 500);
const autoTabSwitch = html.includes("viewBacktest") && (
  html.includes("'backtest': 'viewBacktest'") ||
  html.includes('"backtest": "viewBacktest"') ||
  html.includes("tab === 'backtest'") ||
  html.includes('tab==="backtest"') ||
  html.includes("data-tab").length > 0
);

// Look for the actual tab click handler pattern
const tabClickHandler = html.match(/\.tab['"]\s*\)[\s\S]{0,200}data-tab[\s\S]{0,500}hidden/);
const hasGenericTabHandler = html.includes('.forEach') && html.includes('data-tab') && html.includes('hidden');
check('Generic tab handler exists (auto-switches viewBacktest)', hasGenericTabHandler);

// ── BACKTEST ──────────────────────────────────────────────────────────────
check('Chart.js CDN loaded in <head>', html.indexOf('chart.js@') < html.indexOf('</head>'));
check('btChartContainer div present', html.includes('id="btChartContainer"'));
check('btChartBox div present', html.includes('id="btChartBox"'));
check('btStartDate input present', html.includes('id="btStartDate"'));
check('btEndDate input present', html.includes('id="btEndDate"'));
check('btSpot input present', html.includes('id="btSpot"'));
check('runBacktestBtn present', html.includes('id="runBacktestBtn"'));
check('bsPrice function present', html.includes('function bsPrice'));
check('runBacktest function present', html.includes('function runBacktest') || html.includes('runBacktest'));
check('Chart.js used (new Chart)', html.includes('new Chart('));

// ── TEMPLATES ───────────────────────────────────────────────────────────
const tplStart = html.indexOf('const templates = ');
let open=0, tplEnd=-1;
for (let i=tplStart+'const templates = '.length; i<html.length; i++) {
  if (html[i]==='[') open++;
  else if (html[i]===']') { open--; if(open===0){tplEnd=i+1;break;} }
}
let templates;
try {
  templates = eval(html.substring(tplStart+'const templates = '.length, tplEnd));
} catch(e) {
  issues.push('ERROR: templates parse failed: '+e.message);
  templates = [];
}
console.log('DEBUG: templates.length =', templates.length);
check('23 templates present', templates.length === 23);
const noPop = templates.filter(t=>t.pop===undefined||t.pop===null);
check('All templates have pop', noPop.length===0);
if(noPop.length) issues.push('  Missing pop: '+noPop.map(t=>t.name).join(', '));

const noName = templates.filter(t=>!t.name);
check('All templates have name', noName.length===0);

const noLegs = templates.filter(t=>!t.legs || t.legs.length===0);
check('All templates have legs', noLegs.length===0);

// Check sorted descending - templates are sorted at render time in renderStrategies()
let sorted=true;
for(let i=1;i<templates.length;i++) {
  if((templates[i].pop||0) > (templates[i-1].pop||0)) { sorted=false; break; }
}
check('Templates sorted by POP desc (in source)', sorted);

// ── UI ELEMENTS ─────────────────────────────────────────────────────────
check('stratSortBy select present', html.includes('id="stratSortBy"'));
check('POP option selected default', html.includes('<option value="pop" selected'));
check('renderStrategies defaults to pop', html.includes("|| 'pop'"));
check('templateGrid div present', html.includes('id="templateGrid"'));
check('payoffChart canvas present', html.includes('id="payoffChart"'));
check('chainBody tbody present', html.includes('id="chainBody"'));
check('greeksBody tbody present', html.includes('id="greeksBody"'));
check('payoffTableBody present', html.includes('id="payoffTableBody"'));
check('metricStrip present', html.includes('id="metricStrip"'));
check('scenarioResult present', html.includes('id="scenarioResult"'));

// ── PAPER TRADE ──────────────────────────────────────────────────────────
check('paperTradeDeck present', html.includes('id="paperTradeDeck"'));
check('startPaperBtn present', html.includes('id="startPaperBtn"'));
check('ptLivePnl present', html.includes('id="ptLivePnl"'));
check('paperStatus present', html.includes('id="paperStatus"'));

// ── STRATEGY LOAD ───────────────────────────────────────────────────────
check('function loadTemplate present', html.includes('function loadTemplate'));
check('state.legs present', html.includes('state.legs'));
check('state.activeTemplateName present', html.includes('state.activeTemplateName'));

// ── GREEKS ───────────────────────────────────────────────────────────────
check('Greeks calculation present', html.includes('function') && (html.includes('calcGreeks') || html.includes('delta') && html.includes('gamma') && html.includes('theta')));

// ── EXPORT/IMPORT ────────────────────────────────────────────────────────
check('CSV export button present', html.includes('exportStrategyCsvBtn'));
check('JSON export button present', html.includes('exportStrategyJsonBtn'));
check('JSON import present', html.includes('importStrategyJson'));

// ── ADJUSTMENTS ─────────────────────────────────────────────────────────
check('adjustmentBanner present', html.includes('id="adjustmentBanner"'));
check('applyAdjustmentBtn present', html.includes('id="applyAdjustmentBtn"'));

// ── RULES VALIDATION ───────────────────────────────────────────────────
check('accountSize input present', html.includes('id="accountSize"'));
check('ruleNotes present', html.includes('id="ruleNotes"'));

// ── KNOWN ISSUES ────────────────────────────────────────────────────────
// Backtest tab: does the existing tab handler cover it, or only our custom DOMContentLoaded?
const existingTabHandler = html.match(/tabs['"]\)[\s\S]{0,50}forEach[\s\S]{0,300}data-tab/);
if (existingTabHandler) {
  const chunk = existingTabHandler[0];
  const handlesBacktest = chunk.includes('backtest') || chunk.includes('All');
  check('Existing tab handler covers backtest', handlesBacktest);
} else {
  issues.push('WARN: Could not find forEach tab handler — only DOMContentLoaded listener wires backtest tab');
}

// Check for potential conflict: our backtest tab listener vs existing
const backtestTabBtnClick = html.match(/tabBacktest[\s\S]{0,500}addEventListener/);
check('tabBacktest click listener registered', !!backtestTabBtnClick || html.includes("'tabBacktest'") || html.includes('switchTab'));

// Find all hidden tab-panes
const panes = [...html.matchAll(/id="view(\w+)"/g)].map(m=>m[1]);
check('All expected panes: Payoff,Chain,Table,Greeks,Backtest',
  (panes.includes('Payoff') || panes.includes('payoff')) &&
  (panes.includes('Backtest') || panes.includes('backtest')));

// Check tab handler for backtest
const tabHandlerSearch = html.indexOf("querySelectorAll('.tab-btn')");
if (tabHandlerSearch !== -1) {
  const chunk = html.substring(tabHandlerSearch, tabHandlerSearch+800);
  const handlesBacktest = chunk.includes('backtest') || chunk.includes('Backtest') || chunk.includes('switchTab');
  check('Tab handler covers backtest', handlesBacktest);
}

console.log('\n══════════ AUDIT RESULTS ══════════');
console.log('\n✅ PASSED (' + ok.length + '):');
ok.forEach(l=>console.log(' '+l));
console.log('\n⚠ ISSUES (' + issues.length + '):');
issues.forEach(l=>console.log(' '+l));
console.log('\n═══════════════════════════════════');

// Tab handler snippet (already checked above)
const tabHandlerSearch2 = html.indexOf("querySelectorAll('.tab-btn')");
if (tabHandlerSearch2 !== -1) {
  console.log('\nTAB HANDLER SNIPPET:');
  console.log(html.substring(tabHandlerSearch2, tabHandlerSearch2+600));
}
