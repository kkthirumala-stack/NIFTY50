const fs = require('fs');
const PayoffMath = require('./payoff-math.js');

// Read templates from Nifty_Strategy_Builder.html
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const htmlStart = html.indexOf('const templates = [');
let open = 0, endIdx = -1;
for (let i = htmlStart + 'const templates = '.length; i < html.length; i++) {
  if (html[i] === '[') open++;
  else if (html[i] === ']') {
    open--;
    if (open === 0) { endIdx = i + 1; break; }
  }
}
const templates = eval(html.substring(htmlStart + 'const templates = '.length, endIdx));

console.log(`Loaded ${templates.length} strategy templates from Nifty_Strategy_Builder.html`);

const spot = 24000;
const lotSize = 75;
const T = 7 / 365;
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

const report = {
  total: templates.length,
  nakedShorts: [],
  offGridStrikes: [],
  zeroLegs: [],
  popDiscrepancies: [],
  maxLossIssues: [],
  missingOrInvalidFields: [],
  details: []
};

templates.forEach((t, i) => {
  const name = t.name || `Template ${i}`;
  const legs = t.legs || [];

  if (!legs || legs.length === 0) {
    report.zeroLegs.push(name);
    return;
  }

  // Convert legs to standard object format
  const pricedLegs = legs.map((l, idx) => {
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

    // Check off-grid strike
    if (offset % 50 !== 0) {
      report.offGridStrikes.push({ name, legIndex: idx, offset, strike });
    }

    const estPrice = (price !== undefined && price !== null && Number.isFinite(price) && price > 0)
      ? price
      : bsPrice(spot, strike, T, r, sigma, type);

    return { action, type, strike, offset, qty, entryPrice: estPrice };
  });

  // PayoffMath validation
  const valResult = PayoffMath.validateStrategy ? PayoffMath.validateStrategy(pricedLegs) : { isDefinedRisk: true, nakedLegs: [] };
  if (valResult.nakedLegs && valResult.nakedLegs.length > 0) {
    report.nakedShorts.push({ name, nakedLegs: valResult.nakedLegs, isDefinedRisk: valResult.isDefinedRisk });
  }

  // Payoff stats
  const stats = PayoffMath.computePayoffStats({ legs: pricedLegs, spot, lotSize, years: T, vol: sigma, rate: r });

  // POP comparison
  if (t.pop !== undefined && stats.pop !== null) {
    const diff = Math.abs(t.pop - stats.pop);
    if (diff > 15) { // Significant POP discrepancy between hardcoded static POP and dynamic Black-Scholes POP
      report.popDiscrepancies.push({
        name,
        templatePop: t.pop,
        calculatedPop: Number(stats.pop.toFixed(1)),
        diff: Number(diff.toFixed(1))
      });
    }
  }

  // Max Loss checks
  if (valResult.isDefinedRisk && (stats.maxLoss === -Infinity || stats.maxLoss === null || isNaN(stats.maxLoss))) {
    report.maxLossIssues.push({ name, reason: 'Defined risk flagged but maxLoss is -Infinity or NaN', statsMaxLoss: stats.maxLoss });
  }

  report.details.push({
    name,
    category: t.category,
    legsCount: pricedLegs.length,
    templatePop: t.pop,
    calcPop: stats.pop !== null ? Number(stats.pop.toFixed(1)) : null,
    isDefinedRisk: valResult.isDefinedRisk,
    maxProfit: stats.maxProfit === Infinity ? 'Unlimited' : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss === -Infinity ? 'Unlimited' : Math.round(stats.maxLoss),
    breakevens: stats.breakevens.map(b => Math.round(b))
  });
});

console.log('\n================ AUDIT SUMMARY ================');
console.log(`Total Templates Audited: ${report.total}`);
console.log(`Off-Grid Strike Offsets (not multiple of 50): ${report.offGridStrikes.length}`);
if (report.offGridStrikes.length > 0) {
  console.log('Off-grid details:', JSON.stringify(report.offGridStrikes, null, 2));
}

console.log(`Naked Short Risk Strategies: ${report.nakedShorts.length}`);
if (report.nakedShorts.length > 0) {
  console.log('Naked short details:', JSON.stringify(report.nakedShorts, null, 2));
}

console.log(`Max Loss Issues: ${report.maxLossIssues.length}`);
if (report.maxLossIssues.length > 0) {
  console.log('Max loss issues:', JSON.stringify(report.maxLossIssues, null, 2));
}

console.log(`Large POP Discrepancies (>15% diff between static template POP and Black-Scholes POP): ${report.popDiscrepancies.length}`);
if (report.popDiscrepancies.length > 0) {
  console.log('POP Discrepancies (Top 10):', JSON.stringify(report.popDiscrepancies.slice(0, 10), null, 2));
}

fs.writeFileSync('strategy_audit_report.json', JSON.stringify(report, null, 2));
console.log('Full report saved to strategy_audit_report.json');
