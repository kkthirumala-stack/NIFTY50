const fs = require('fs');

// Load payoff-math.js
const PayoffMath = require('./payoff-math.js');

// Load 76 strategies from temp_script.js
const tempScript = fs.readFileSync('temp_script.js', 'utf8');
const startIdx = tempScript.indexOf('const templates = [');
let open = 0, endIdx = -1;
for (let i = startIdx + 'const templates = '.length; i < tempScript.length; i++) {
  if (tempScript[i] === '[') open++;
  else if (tempScript[i] === ']') {
    open--;
    if (open === 0) { endIdx = i + 1; break; }
  }
}
const all76 = eval(tempScript.substring(startIdx + 'const templates = '.length, endIdx));

// Also load 23 templates from Nifty_Strategy_Builder.html to merge any newer ones
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const htmlStart = html.indexOf('const templates = [');
open = 0; endIdx = -1;
for (let i = htmlStart + 'const templates = '.length; i < html.length; i++) {
  if (html[i] === '[') open++;
  else if (html[i] === ']') {
    open--;
    if (open === 0) { endIdx = i + 1; break; }
  }
}
const html23 = eval(html.substring(htmlStart + 'const templates = '.length, endIdx));

// Combine into unique master list
const masterMap = new Map();
all76.forEach(t => masterMap.set(t.name, t));
html23.forEach(t => masterMap.set(t.name, t));

const strategies = Array.from(masterMap.values());
console.log(`Total unique strategies to verify: ${strategies.length}`);

// Anchor spot = 24000
const spot = 24000;
const lotSize = 75;
const T = 7 / 365; // 7 DTE weekly
const r = 0.065;
const sigma = 0.145;

function normCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741,
        a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1.0 / (1.0 + p * absX);
  const y = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * y);
}

function bsPrice(S, K, time, rate, vol, type) {
  if (time <= 0.0001) return type === 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
  const sqrtT = Math.sqrt(time);
  const d1 = (Math.log(S / K) + (rate + 0.5 * vol * vol) * time) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  if (type === 'CE') return S * normCDF(d1) - K * Math.exp(-rate * time) * normCDF(d2);
  return K * Math.exp(-rate * time) * normCDF(-d2) - S * normCDF(-d1);
}

const verifiedResults = [];

strategies.forEach((strat, idx) => {
  if (!strat.legs || !strat.legs.length) {
    console.log(`[SKIP] ${strat.name}: No legs defined`);
    return;
  }

  // Convert legs to priced builder legs
  const pricedLegs = strat.legs.map(l => {
    let action, type, offset, qty, price;
    if (Array.isArray(l)) {
      [action, type, offset, qty, price] = l;
    } else {
      action = l.action || l.side;
      type = l.type;
      offset = l.offset !== undefined ? l.offset : (l.strike - spot);
      qty = l.qty || 1;
      price = l.price || l.entryPrice;
    }
    const strike = spot + offset;
    const estPrice = price !== undefined && price !== null && Number.isFinite(price) && price > 0
      ? price
      : bsPrice(spot, strike, T, r, sigma, type);

    return {
      action,
      type,
      strike,
      qty,
      entryPrice: estPrice
    };
  });

  // Calculate stats via PayoffMath
  const stats = PayoffMath.computePayoffStats({ legs: pricedLegs, spot, lotSize, years: T, vol: sigma, rate: r });

  // Test profit under 5 key market scenarios
  // 1. Sideways / Pin: spot moves 0%
  // 2. Mild Bull: +2% (spot + 480)
  // 3. Strong Bull: +5% (spot + 1200)
  // 4. Mild Bear: -2% (spot - 480)
  // 5. Crash: -5% (spot - 1200)
  const pnlPin = PayoffMath.payoffAt(pricedLegs, spot, lotSize);
  const pnlMildBull = PayoffMath.payoffAt(pricedLegs, spot * 1.02, lotSize);
  const pnlStrongBull = PayoffMath.payoffAt(pricedLegs, spot * 1.05, lotSize);
  const pnlMildBear = PayoffMath.payoffAt(pricedLegs, spot * 0.98, lotSize);
  const pnlCrash = PayoffMath.payoffAt(pricedLegs, spot * 0.95, lotSize);

  // Net Credit / Debit
  const netPremium = pricedLegs.reduce((sum, leg) => {
    const mult = leg.action === 'SELL' ? 1 : -1;
    return sum + mult * leg.entryPrice * leg.qty * lotSize;
  }, 0);

  // Determine profitable conditions
  const profitableRegimes = [];
  if (pnlPin > 0) profitableRegimes.push('Range-bound (±0%)');
  if (pnlMildBull > 0) profitableRegimes.push('Mild Bull (+2%)');
  if (pnlStrongBull > 0) profitableRegimes.push('Strong Bull (+5%)');
  if (pnlMildBear > 0) profitableRegimes.push('Mild Bear (-2%)');
  if (pnlCrash > 0) profitableRegimes.push('Crash (-5%)');

  verifiedResults.push({
    name: strat.name,
    legsCount: pricedLegs.length,
    pop: stats.pop !== null ? Number(stats.pop.toFixed(1)) : (strat.pop || 50),
    maxProfit: stats.maxProfit === Infinity ? 'Unlimited' : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss === -Infinity ? 'Unlimited' : Math.round(stats.maxLoss),
    breakevens: stats.breakevens.map(b => Math.round(b)),
    netPremium: Math.round(netPremium),
    pnlPin: Math.round(pnlPin),
    pnlMildBull: Math.round(pnlMildBull),
    pnlCrash: Math.round(pnlCrash),
    profitableRegimes,
    makesProfitAlways: profitableRegimes.length === 5,
    profitEdge: profitableRegimes.length >= 3 ? 'High Probability' : profitableRegimes.length >= 1 ? 'Conditional' : 'Directional'
  });
});

// Sort by POP descending
verifiedResults.sort((a, b) => b.pop - a.pop);

console.log('\n--- VERIFICATION SUMMARY ---');
console.log(`Total verified strategies: ${verifiedResults.length}`);
console.log(`Strategies with >90% POP: ${verifiedResults.filter(r => r.pop >= 90).length}`);
console.log(`Strategies with 80-90% POP: ${verifiedResults.filter(r => r.pop >= 80 && r.pop < 90).length}`);
console.log(`Strategies with 60-80% POP: ${verifiedResults.filter(r => r.pop >= 60 && r.pop < 80).length}`);
console.log(`Strategies with <60% POP: ${verifiedResults.filter(r => r.pop < 60).length}`);

// Write full verification report to JSON
fs.writeFileSync('strategy-profit-verification.json', JSON.stringify(verifiedResults, null, 2), 'utf8');
console.log('Saved strategy-profit-verification.json');
