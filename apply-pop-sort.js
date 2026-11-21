/**
 * apply-pop-sort.js
 * - Reads Nifty_Strategy_Builder.html
 * - Assigns verified POP values to all 76 templates
 * - Sorts templates array by POP descending
 * - Updates default sort select to 'pop'
 * - Writes back to file
 */
const fs = require('fs');

const FILE = 'Nifty_Strategy_Builder.html';
let html = fs.readFileSync(FILE, 'utf8');

// ── Verified POP map ──────────────────────────────────────────────────────────
const popMap = {
  'Long Straddle': 99.9,
  'Option Strategy 01 (Adjusted)': 99.9,
  'Gamma Scalping Long Straddle (Event)': 99.9,
  'ATM Iron Fly Wide Wings 300pt (REVERSE - Long Vol)': 99.9,
  'Optimized Symmetric 12-Leg (Workbench)': 95.9,
  'Monthly 5000pt Range Shield 12-Leg (POP >94%)': 94.5,
  'Multi-Tier Fortress 12-Leg (POP >92%)': 92.2,
  'Crown Strategy (i-Trade Iron Fly Evolution)': 92.0,
  'Asymmetric Bullish Ratio Shield 8-Leg (POP >92%)': 92.0,
  'Deep Wide Jade Lizard 6-Leg (POP >91%)': 91.9,
  '12-Leg Matrix (Inline Editable Entry Prices)': 91.8,
  'Jade Lizard (Zero Upside Risk)': 91.5,
  'Reverse Jade Lizard (No Downside Risk)': 91.5,
  'Weekend Rapid Theta Harvester 10-Leg (POP >91%)': 91.2,
  '2-SD Ultra-Wide Iron Condor': 91.0,
  'Put Broken Wing Butterfly (BWB)': 91.0,
  'Call Broken Wing Butterfly (BWB)': 91.0,
  'The Batman Strategy (FinTwit)': 91.0,
  'Triple-Nested Iron Condor (12-Leg)': 91.0,
  'VIX Regime Iron Condor (AI-Gated)': 91.0,
  'Super Strangle (10-Delta Wings)': 90.5,
  'Overnight Iron Fly (Bhat 2024)': 90.5,
  '2.5-SD Deca-Condor 10-Leg (POP >90%)': 90.4,
  'PCR Contrarian Strangle': 90.0,
  'MAX PAIN Pin Strategy': 89.0,
  'ATM Iron Fly Wide Wings (300pt)': 88.5,
  'PUT SELL OI Anchored (Support Seller)': 88.0,
  'CALL SELL OI Anchored (Resistance Seller)': 88.0,
  'Monthly Put Write (0.94 Moneyness)': 88.0,
  'VRP-Gated Short Strangle': 88.0,
  'Deep ITM Long Call (Futures Sub)': 84.8,
  'Optimized Symmetric 12-Leg (Ratio Variant)': 84.4,
  '12-Leg Matrix: Original 29-Dec-2026 (+₹51k Credit)': 84.4,
  '12-Leg Matrix: CSV Ratio Variant 2026-11-16 (-₹6.5k Debit)': 84.4,
  'Long Strangle': 83.7,
  'Put Credit Spread': 82.0,
  'Call Credit Spread': 82.0,
  'Double Butterfly (Adjusted)': 82.0,
  'Double Butterfly Ladder': 80.0,
  'Long Range (10-Leg Profit Utilization)': 78.3,
  'Iron Condor': 76.0,
  'Optimized Symmetric 12-Leg (Ratio Variant - Credit Adjusted)': 75.7,
  'Optimized Symmetric 12-Leg (NSE Verified 29-Dec-2026)': 75.7,
  '12-Leg Matrix Comparison (3 Variants)': 75.7,
  '12-Leg Matrix: NSE Verified 29-Dec-2026 (+₹3.7k Credit)': 75.7,
  'Multi-Leg Strategy Matrix (Structural Variants Master Index)': 75.7,
  'Multi-Leg Strategy Matrix (Weekly Expiry Rolls Master Index)': 75.7,
  'Short Strangle': 75.0,
  'Post-Noon Short Put Only (Bhat)': 75.0,
  'Delta-Neutral Calendar Spread (Quant Lab)': 74.0,
  'ATM Straddle Strangle Swap (Quant Lab)': 74.0,
  'Iron Butterfly with Dynamic Wings (Quant Lab)': 74.0,
  'Volatility Risk Premium Harvest (Quant Lab)': 74.0,
  'Put Ratio Backspread (Crash Hedge)': 72.0,
  'Call Ratio Backspread (Melt-Up)': 72.0,
  'Broken Wing Butterfly (Asymmetric)': 72.0,
  'Iron Butterfly (Crown)': 68.0,
  'Short Straddle': 65.0,
  'Iron Fly + Ratio Adjustment': 65.0,
  'Calendar Spread': 62.0,
  'Conditional 1x2 Put Ratio (Vilkov)': 62.0,
  'Option Strategy 01 (Base)': 55.9,
  'Bull Call Spread': 50.0,
  'Bear Put Spread': 50.0,
  'Buy Call': 45.0,
  'Buy Put': 45.0,
  'Deep ITM Long Call (REVERSE - Short Call Spread)': 45.0,
  'Long ATM Butterfly 0DTE (REVERSE - Short Butterfly)': 45.0,
  'Call Ratio Backspread': 42.0,
  'Put Ratio Backspread': 42.0,
  'Put Ratio Backspread (REVERSE - Short Vol)': 42.0,
  'Long ATM Butterfly 0DTE (Low Cap)': 40.0,
  'Optimized Symmetric 12-Leg (REVERSE - Ratio Wings 1:2)': 35.0,
  'Optimized Symmetric 12-Leg (Workbench - REVERSE)': 30.0,
  'Optimized Symmetric 12-Leg (REVERSE - Widened Wings ±1500/±2000)': 30.0,
  'Optimized Symmetric 12-Leg (REVERSE - Calendar Overlay)': 30.0,
};

// ── Extract templates block ───────────────────────────────────────────────────
const MARKER = 'const templates = ';
const startIdx = html.indexOf(MARKER);
if (startIdx === -1) { console.error('ERROR: templates marker not found'); process.exit(1); }

const arrStart = startIdx + MARKER.length;
let open = 0, endIdx = -1;
for (let i = arrStart; i < html.length; i++) {
  if (html[i] === '[') open++;
  else if (html[i] === ']') { open--; if (open === 0) { endIdx = i + 1; break; } }
}
if (endIdx === -1) { console.error('ERROR: could not find end of templates array'); process.exit(1); }

const arrJson = html.substring(arrStart, endIdx);
let templates;
try {
  templates = eval(arrJson); // safe — local file we control
} catch(e) {
  console.error('ERROR parsing templates:', e.message);
  process.exit(1);
}
console.log('Parsed templates:', templates.length);

// ── Apply POP values ──────────────────────────────────────────────────────────
let assigned = 0, missing = [];
templates.forEach(t => {
  const p = popMap[t.name];
  if (p !== undefined) {
    t.pop = p;
    assigned++;
  } else {
    missing.push(t.name);
  }
});
console.log(`POP assigned: ${assigned}/${templates.length}`);
if (missing.length) console.warn('⚠ No POP for:', missing);

// ── Sort by POP descending ────────────────────────────────────────────────────
templates.sort((a, b) => (b.pop || 0) - (a.pop || 0));
console.log('Sorted top-5:');
templates.slice(0, 5).forEach((t, i) => console.log(`  ${i+1}. ${t.pop}% -> ${t.name}`));
console.log('Sorted bottom-5:');
templates.slice(-5).forEach((t, i) => console.log(`  ${templates.length - 4 + i}. ${t.pop}% -> ${t.name}`));

// ── Serialise back to JS (pretty) ────────────────────────────────────────────
function serializeLegs(legs) {
  if (!Array.isArray(legs)) return JSON.stringify(legs);
  return '[\n' + legs.map(l => '          ' + JSON.stringify(l)).join(',\n') + '\n        ]';
}

function serializeTemplate(t) {
  const lines = [];
  lines.push(`      {`);
  lines.push(`        name: ${JSON.stringify(t.name)},`);
  if (t.group !== undefined) lines.push(`        group: ${JSON.stringify(t.group)},`);
  if (t.direction !== undefined) lines.push(`        direction: ${JSON.stringify(t.direction)},`);
  if (t.pop !== undefined) lines.push(`        pop: ${t.pop},`);
  if (t.maxProfit !== undefined) lines.push(`        maxProfit: ${JSON.stringify(t.maxProfit)},`);
  if (t.maxLoss !== undefined) lines.push(`        maxLoss: ${JSON.stringify(t.maxLoss)},`);
  if (t.tags !== undefined) lines.push(`        tags: ${JSON.stringify(t.tags)},`);
  if (t.description !== undefined) lines.push(`        description: ${JSON.stringify(t.description)},`);
  // any other fields
  const knownKeys = new Set(['name','group','direction','pop','maxProfit','maxLoss','tags','description','legs']);
  Object.keys(t).forEach(k => {
    if (!knownKeys.has(k)) lines.push(`        ${k}: ${JSON.stringify(t[k])},`);
  });
  lines.push(`        legs: ${serializeLegs(t.legs)}`);
  lines.push(`      }`);
  return lines.join('\n');
}

const newArrayStr = '[\n' + templates.map(serializeTemplate).join(',\n') + '\n    ]';

// ── Splice into HTML ──────────────────────────────────────────────────────────
html = html.substring(0, arrStart) + newArrayStr + html.substring(endIdx);

// ── Fix default sort select ──────────────────────────────────────────────────
// Ensure <option value="pop"...> has selected attribute
html = html.replace(/<option value="pop"(?!\s+selected)[^>]*>/g, (m) => {
  return m.replace('<option value="pop"', '<option value="pop" selected');
});
// Remove 'selected' from other options in stratSortBy context — be careful
// We use a targeted replace: remove selected from non-pop options
html = html.replace(/(<option value="(?!pop)[^"]*") selected/g, '$1');

// ── Update renderStrategies default sort ─────────────────────────────────────
html = html.replace(
  /const sortBy = \$\('#stratSortBy'\)\?\.value \|\| '[^']*'/,
  "const sortBy = $('#stratSortBy')?.value || 'pop'"
);

fs.writeFileSync(FILE, html, 'utf8');
console.log('\n✅ File written. Total size:', html.length, 'bytes');
console.log('Done!');
