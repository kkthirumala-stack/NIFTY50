const fs = require('fs');

// 1. Update Nifty_Strategy_Builder.html
let html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

const oldScConfigHtml = `  function scenarioConfig() {
    return {
      legs: scenarioLegs, start: ui('scenarioStartDate').value, end: ui('scenarioEndDate').value,
      startSpot: ui('btSpot').valueAsNumber, vol: ui('btVol').valueAsNumber / 100,
      lotSize: window.getBuilderScenario().lotSize, slippage: ui('scenarioSlippage').valueAsNumber, sample: randGaussian
    };
  }`;

const newScConfigHtml = `  function scenarioConfig() {
    const startStr = ui('scenarioStartDate').value;
    const endStr = ui('scenarioEndDate').value;
    const observations = window.historicalCsv?.observations;
    let spot = ui('btSpot').valueAsNumber;
    let vol = ui('btVol').valueAsNumber / 100;

    // Pull real historical spot and IV from history data if available
    if (observations && observations.length) {
      const obs = BacktestCore.spotOnOrBefore(observations, startStr);
      if (obs) {
        spot = obs.spot;
        if (obs.hasIv && obs.iv > 0) vol = obs.iv;
        ui('btSpot').value = Math.round(spot * 10) / 10;
        ui('btVol').value = (vol * 100).toFixed(1);
      }
    }

    return {
      legs: scenarioLegs, start: startStr, end: endStr,
      startSpot: spot, vol: vol,
      series: observations,
      repriceEntry: true,
      lotSize: window.getBuilderScenario().lotSize, slippage: ui('scenarioSlippage').valueAsNumber, sample: randGaussian
    };
  }`;

if (html.includes(oldScConfigHtml)) {
  html = html.replace(oldScConfigHtml, newScConfigHtml);
  console.log('✓ Replaced scenarioConfig in Nifty_Strategy_Builder.html');
} else {
  const scIdx = html.indexOf('function scenarioConfig() {');
  const scEnd = html.indexOf('function fillScenarioDates()', scIdx);
  html = html.substring(0, scIdx) + newScConfigHtml.trim() + '\n\n  ' + html.substring(scEnd);
  console.log('✓ Replaced scenarioConfig using index slicing in Nifty_Strategy_Builder.html');
}

// Add auto-fetch of chain-data.csv on page load if historicalCsv is null
const autoFetchSnippet = `
  // Auto-load historical series if available from server
  (async function loadDefaultHistoryData() {
    try {
      if (!window.historicalCsv) {
        const resp = await fetch('chain-data.csv');
        if (resp.ok) {
          const text = await resp.text();
          window.historicalCsv = BacktestCore.parseCsv(text);
          console.log('✓ Historical spot/IV series auto-loaded:', window.historicalCsv.observations.length, 'observations');
          const hStatus = document.getElementById('btHistoricalStatus');
          if (hStatus) hStatus.textContent = \`Historical dataset active: \${window.historicalCsv.observations.length} observations (\${window.historicalCsv.observations[0].iso} to \${window.historicalCsv.observations.at(-1).iso})\`;
        }
      }
    } catch (e) {
      console.log('Default historical CSV load skipped:', e.message);
    }
  })();
`;

if (!html.includes('loadDefaultHistoryData')) {
  const insertIdx = html.indexOf('window.initBtDates = function initDates()');
  html = html.substring(0, insertIdx) + autoFetchSnippet + '\n  ' + html.substring(insertIdx);
  console.log('✓ Added auto-load historical CSV in Nifty_Strategy_Builder.html');
}

fs.writeFileSync('Nifty_Strategy_Builder.html', html, 'utf8');

// 2. Update backtest_simulator.html
let bhtml = fs.readFileSync('backtest_simulator.html', 'utf8');

const oldScConfigBhtml = `  function scenarioConfig() {
    const defaults = BacktestCore.defaultRange();
    if (!ui('btStartDate').value) ui('btStartDate').value = defaults.start;
    if (!ui('btEndDate').value) ui('btEndDate').value = defaults.end;
    return { legs: state.legs, start: ui('btStartDate').value, end: ui('btEndDate').value,
      startSpot: ui('btSpot').valueAsNumber, vol: ui('btVol').valueAsNumber / 100,
      lotSize: ui('btLotSize').valueAsNumber, slippage: ui('btSlippage').valueAsNumber, sample: randGaussian };
  }`;

const newScConfigBhtml = `  function scenarioConfig() {
    const defaults = BacktestCore.defaultRange();
    if (!ui('btStartDate').value) ui('btStartDate').value = defaults.start;
    if (!ui('btEndDate').value) ui('btEndDate').value = defaults.end;
    const startStr = ui('btStartDate').value;
    const endStr = ui('btEndDate').value;
    const observations = window.historicalCsv?.observations;
    let spot = ui('btSpot').valueAsNumber;
    let vol = ui('btVol').valueAsNumber / 100;

    // Pull real historical spot and IV from history data if available
    if (observations && observations.length) {
      const obs = BacktestCore.spotOnOrBefore(observations, startStr);
      if (obs) {
        spot = obs.spot;
        if (obs.hasIv && obs.iv > 0) vol = obs.iv;
        ui('btSpot').value = Math.round(spot * 10) / 10;
        ui('btVol').value = (vol * 100).toFixed(1);
      }
    }

    return {
      legs: state.legs, start: startStr, end: endStr,
      startSpot: spot, vol: vol,
      series: observations,
      repriceEntry: true,
      lotSize: ui('btLotSize').valueAsNumber, slippage: ui('btSlippage').valueAsNumber, sample: randGaussian
    };
  }`;

if (bhtml.includes(oldScConfigBhtml)) {
  bhtml = bhtml.replace(oldScConfigBhtml, newScConfigBhtml);
  console.log('✓ Replaced scenarioConfig in backtest_simulator.html');
} else {
  const scIdx = bhtml.indexOf('function scenarioConfig() {');
  const scEnd = bhtml.indexOf('window.runDayWiseMonteCarlo', scIdx);
  bhtml = bhtml.substring(0, scIdx) + newScConfigBhtml.trim() + '\n\n  ' + bhtml.substring(scEnd);
  console.log('✓ Replaced scenarioConfig using index slicing in backtest_simulator.html');
}

if (!bhtml.includes('loadDefaultHistoryData')) {
  const insertIdx = bhtml.indexOf('// Initialize from localStorage or defaults');
  bhtml = bhtml.substring(0, insertIdx) + autoFetchSnippet + '\n  ' + bhtml.substring(insertIdx);
  console.log('✓ Added auto-load historical CSV in backtest_simulator.html');
}

fs.writeFileSync('backtest_simulator.html', bhtml, 'utf8');
console.log('Finished updating html and simulator files.');
