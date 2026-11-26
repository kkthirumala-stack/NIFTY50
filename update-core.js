const fs = require('fs');

let core = fs.readFileSync('backtest-core.js', 'utf8');

const oldResolve = `  function resolveTerms(legs, startSpot, years, vol, rate) {
    return legs.map(leg => {
      const { action, type } = leg;
      const strike = Number(leg.strike), qty = Number(leg.qty);
      if (!['BUY', 'SELL'].includes(action) || !['CE', 'PE'].includes(type) ||
        !(Number.isFinite(strike) && strike > 0) || !(Number.isInteger(qty) && qty > 0)) {
        throw new Error('Every leg needs a valid side, option type, positive strike and whole-number quantity.');
      }
      const premium = Number(leg.entryPrice);
      const observed = leg.entryPrice != null && leg.entryPrice !== '' && Number.isFinite(premium) && premium >= 0;
      return { action, type, strike, qty, entryPrice: observed ? premium : price(type, startSpot, strike, years, vol, rate) };
    });
  }`;

const newResolve = `  function resolveTerms(legs, startSpot, years, vol, rate, repriceEntry = false) {
    return legs.map(leg => {
      const { action, type } = leg;
      const strike = Number(leg.strike), qty = Number(leg.qty);
      if (!['BUY', 'SELL'].includes(action) || !['CE', 'PE'].includes(type) ||
        !(Number.isFinite(strike) && strike > 0) || !(Number.isInteger(qty) && qty > 0)) {
        throw new Error('Every leg needs a valid side, option type, positive strike and whole-number quantity.');
      }
      const premium = Number(leg.entryPrice);
      const observed = !repriceEntry && leg.entryPrice != null && leg.entryPrice !== '' && Number.isFinite(premium) && premium >= 0;
      return { action, type, strike, qty, entryPrice: observed ? premium : price(type, startSpot, strike, years, vol, rate) };
    });
  }`;

if (core.includes(oldResolve)) {
  core = core.replace(oldResolve, newResolve);
  console.log('✓ Replaced resolveTerms in backtest-core.js');
} else {
  console.log('resolveTerms not matched');
}

const oldScenarioStart = `  function scenario({ legs, start, end, startSpot, vol, lotSize, slippage, brokerage = 20, rate = 0.065, drift = 0, sample }) {
    if (!isoDay(start) || !isoDay(end) || start >= end) throw new Error('Choose an end date after the start date.');
    const days = (Date.parse(end) - Date.parse(start)) / DAY;
    if (days > 366) throw new Error('Choose a scenario of no more than 366 calendar days.');
    if (![startSpot, vol, lotSize].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isInteger(lotSize) || ![slippage, brokerage].every(n => Number.isFinite(n) && n >= 0)) {
      throw new Error('Enter a positive spot, IV and whole lot size, and nonnegative trading costs.');
    }
    if (!legs.length) throw new Error('Load a strategy with at least one option leg.');
    const dates = [];
    for (let i = 0; i <= days; i++) {
      const iso = shiftDay(start, i);
      const weekday = new Date(iso).getUTCDay();
      if (weekday > 0 && weekday < 6) dates.push(iso);
    }
    if (dates.length < 2 || dates.at(-1) !== end) throw new Error('Choose at least two weekdays and a weekday expiry date.');
    const terms = resolveTerms(legs, startSpot, (Date.parse(end) - Date.parse(dates[0])) / DAY / 365, vol, rate);
    const entryCost = terms.reduce((n, leg) => n + brokerage + slippage * lotSize * leg.qty, 0);
    let spot = startSpot, prevSpot = startSpot, prevNet = 0, prevGross = 0, peak = 0, maxDrawdown = 0;
    const rows = dates.map((iso, i) => {
      if (i) {
        const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
        spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * sample());
      }
      const dte = (Date.parse(end) - Date.parse(iso)) / DAY;
      const years = dte / 365;
      const legsData = terms.map(leg => {
        const currentPrice = price(leg.type, spot, leg.strike, years, vol, rate);
        const g = math.optionGreeks(leg.type, spot, leg.strike, years, vol, rate);
        const sign = leg.action === 'BUY' ? 1 : -1;
        const units = sign * leg.qty * lotSize;
        return { ...leg, currentPrice, pnl: (currentPrice - leg.entryPrice) * units,
          delta: g.delta * sign * leg.qty, gamma: g.gamma * units, theta: g.theta * units, vega: g.vega * units };
      });
      const cumGrossPnl = legsData.reduce((n, leg) => n + leg.pnl, 0);
      const cumNetPnl = cumGrossPnl - entryCost;
      const row = { day: i + 1, iso, date: iso, spot, startSpot, dayChg: spot - prevSpot, dte, years, vol, rate, lotSize,
        legsData, portVal: legsData.reduce((n, leg) => n + leg.currentPrice * leg.qty * lotSize * (leg.action === 'BUY' ? 1 : -1), 0),
        dayFriction: i ? 0 : entryCost, cumGrossPnl, cumNetPnl,
        dailyGrossPnl: cumGrossPnl - prevGross, dailyNetPnl: cumNetPnl - prevNet,
        netDelta: legsData.reduce((n, leg) => n + leg.delta * lotSize, 0),
        netGamma: legsData.reduce((n, leg) => n + leg.gamma, 0),
        netTheta: legsData.reduce((n, leg) => n + leg.theta, 0),
        netVega: legsData.reduce((n, leg) => n + leg.vega, 0)
      };
      peak = Math.max(peak, cumNetPnl);
      maxDrawdown = Math.max(maxDrawdown, peak - cumNetPnl);
      prevNet = cumNetPnl;
      prevGross = cumGrossPnl;
      prevSpot = spot;
      return row;
    });
    return { rows, entryCost, maxDrawdown, dates, terms };
  }`;

const newScenarioStart = `  function scenario({ legs, start, end, startSpot, vol, lotSize, slippage, brokerage = 20, rate = 0.065, drift = 0, sample, series, repriceEntry = false }) {
    if (!isoDay(start) || !isoDay(end) || start >= end) throw new Error('Choose an end date after the start date.');
    const days = (Date.parse(end) - Date.parse(start)) / DAY;
    if (days > 366) throw new Error('Choose a scenario of no more than 366 calendar days.');

    // If historical series is provided, automatically pull startSpot and vol from series on start date
    if (series && Array.isArray(series) && series.length) {
      const entryObs = spotOnOrBefore(series, start);
      if (entryObs) {
        startSpot = entryObs.spot;
        if (entryObs.hasIv && entryObs.iv > 0) vol = entryObs.iv;
        repriceEntry = true;
      }
    }

    if (![startSpot, vol, lotSize].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isInteger(lotSize) || ![slippage, brokerage].every(n => Number.isFinite(n) && n >= 0)) {
      throw new Error('Enter a positive spot, IV and whole lot size, and nonnegative trading costs.');
    }
    if (!legs.length) throw new Error('Load a strategy with at least one option leg.');
    const dates = [];
    for (let i = 0; i <= days; i++) {
      const iso = shiftDay(start, i);
      const weekday = new Date(iso).getUTCDay();
      if (weekday > 0 && weekday < 6) dates.push(iso);
    }
    if (dates.length < 2 || dates.at(-1) !== end) throw new Error('Choose at least two weekdays and a weekday expiry date.');
    const terms = resolveTerms(legs, startSpot, (Date.parse(end) - Date.parse(dates[0])) / DAY / 365, vol, rate, repriceEntry);
    const entryCost = terms.reduce((n, leg) => n + brokerage + slippage * lotSize * leg.qty, 0);
    let spot = startSpot, prevSpot = startSpot, prevNet = 0, prevGross = 0, peak = 0, maxDrawdown = 0;
    const rows = dates.map((iso, i) => {
      let dayVol = vol;
      let isHistorical = false;
      if (series && Array.isArray(series) && series.length) {
        const histObs = spotOnOrBefore(series, iso);
        if (histObs) {
          spot = histObs.spot;
          if (histObs.hasIv && histObs.iv > 0) dayVol = histObs.iv;
          isHistorical = true;
        } else if (i) {
          const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
          spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * sample());
        }
      } else if (i) {
        const dt = (Date.parse(iso) - Date.parse(dates[i - 1])) / DAY / 365;
        spot *= Math.exp((drift - vol ** 2 / 2) * dt + vol * Math.sqrt(dt) * sample());
      }
      const dte = (Date.parse(end) - Date.parse(iso)) / DAY;
      const years = dte / 365;
      const legsData = terms.map(leg => {
        const currentPrice = price(leg.type, spot, leg.strike, years, dayVol, rate);
        const g = math.optionGreeks(leg.type, spot, leg.strike, years, dayVol, rate);
        const sign = leg.action === 'BUY' ? 1 : -1;
        const units = sign * leg.qty * lotSize;
        return { ...leg, currentPrice, pnl: (currentPrice - leg.entryPrice) * units,
          delta: g.delta * sign * leg.qty, gamma: g.gamma * units, theta: g.theta * units, vega: g.vega * units };
      });
      const cumGrossPnl = legsData.reduce((n, leg) => n + leg.pnl, 0);
      const cumNetPnl = cumGrossPnl - entryCost;
      const row = { day: i + 1, iso, date: iso, spot, startSpot, dayChg: spot - prevSpot, dte, years, vol: dayVol, rate, lotSize,
        isHistorical,
        legsData, portVal: legsData.reduce((n, leg) => n + leg.currentPrice * leg.qty * lotSize * (leg.action === 'BUY' ? 1 : -1), 0),
        dayFriction: i ? 0 : entryCost, cumGrossPnl, cumNetPnl,
        dailyGrossPnl: cumGrossPnl - prevGross, dailyNetPnl: cumNetPnl - prevNet,
        netDelta: legsData.reduce((n, leg) => n + leg.delta * lotSize, 0),
        netGamma: legsData.reduce((n, leg) => n + leg.gamma, 0),
        netTheta: legsData.reduce((n, leg) => n + leg.theta, 0),
        netVega: legsData.reduce((n, leg) => n + leg.vega, 0)
      };
      peak = Math.max(peak, cumNetPnl);
      maxDrawdown = Math.max(maxDrawdown, peak - cumNetPnl);
      prevNet = cumNetPnl;
      prevGross = cumGrossPnl;
      prevSpot = spot;
      return row;
    });
    return { rows, entryCost, maxDrawdown, dates, terms };
  }`;

if (core.includes(oldScenarioStart)) {
  core = core.replace(oldScenarioStart, newScenarioStart);
  console.log('✓ Replaced scenario in backtest-core.js');
} else {
  console.log('scenario not matched directly, using index');
  const sIdx = core.indexOf('function scenario(');
  const endIdx = core.indexOf('function monteCarlo(', sIdx);
  core = core.substring(0, sIdx) + newScenarioStart + '\n\n  ' + core.substring(endIdx);
  console.log('✓ Replaced scenario using index slicing in backtest-core.js');
}

fs.writeFileSync('backtest-core.js', core, 'utf8');
console.log('Finished writing backtest-core.js');
