const fs = require('fs');

let core = fs.readFileSync('backtest-core.js', 'utf8');

// Ensure spotAtDate is defined in backtest-core.js
const spotAtDateFn = `  function spotAtDate(series, target) {
    if (!series || !series.length) return null;
    let low = 0, high = series.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (series[mid].iso <= target) low = mid + 1;
      else high = mid;
    }
    const prev = series[low - 1];
    const next = series[low];
    if (!prev) return next;
    if (!next || prev.iso === target) return prev;
    const tPrev = Date.parse(prev.iso);
    const tNext = Date.parse(next.iso);
    const tTarget = Date.parse(target);
    if (tNext === tPrev) return prev;
    const alpha = Math.max(0, Math.min(1, (tTarget - tPrev) / (tNext - tPrev)));
    const spot = prev.spot + (next.spot - prev.spot) * alpha;
    const iv = prev.iv + ((next.iv || prev.iv) - prev.iv) * alpha;
    return { iso: target, spot: Math.round(spot * 100) / 100, iv: Math.round(iv * 10000) / 10000, hasIv: true };
  }
`;

if (!core.includes('function spotAtDate(')) {
  const insertIdx = core.indexOf('function historicalTrade(');
  core = core.substring(0, insertIdx) + spotAtDateFn + '\n  ' + core.substring(insertIdx);
  console.log('✓ Added spotAtDate to backtest-core.js');
}

// Ensure scenario uses spotAtDate and safe sample
const oldScenarioLoop = `      if (series && Array.isArray(series) && series.length) {
        const histObs = spotOnOrBefore(series, iso);
        if (histObs) {
          spot = histObs.spot;
          if (histObs.hasIv && histObs.iv > 0) dayVol = histObs.iv;
          isHistorical = true;
        } else if (i) {
          const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
          spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * sample());
        }
      }`;

const newScenarioLoop = `      const randSample = typeof sample === 'function' ? sample : () => 0;
      if (series && Array.isArray(series) && series.length) {
        const histObs = spotAtDate(series, iso) || spotOnOrBefore(series, iso);
        if (histObs) {
          spot = histObs.spot;
          if (histObs.hasIv && histObs.iv > 0) dayVol = histObs.iv;
          isHistorical = true;
        } else if (i) {
          const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
          spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * randSample());
        }
      } else if (i) {
        const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
        spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * randSample());
      }`;

if (core.includes(oldScenarioLoop)) {
  core = core.replace(oldScenarioLoop, newScenarioLoop);
  console.log('✓ Updated scenario loop with spotAtDate and safe sample');
} else {
  console.log('Replacing scenario loop via index slicing...');
  const sIdx = core.indexOf('if (series && Array.isArray(series) && series.length) {');
  const endIdx = core.indexOf('const dte = (Date.parse(end)', sIdx);
  core = core.substring(0, sIdx) + newScenarioLoop + '\n      ' + core.substring(endIdx);
  console.log('✓ Replaced scenario loop using index slicing');
}

// Export spotAtDate in module.exports / return object
if (!core.includes('spotAtDate,')) {
  core = core.replace(
    'return { isoDay, parseCsv, historicalTrade, spotOnOrBefore, scenario, monteCarlo, monteCarloSummary, price, defaultRange };',
    'return { isoDay, parseCsv, historicalTrade, spotOnOrBefore, spotAtDate, scenario, monteCarlo, monteCarloSummary, price, defaultRange };'
  );
  console.log('✓ Exported spotAtDate in backtest-core.js');
}

fs.writeFileSync('backtest-core.js', core, 'utf8');
console.log('Finished updating backtest-core.js');
