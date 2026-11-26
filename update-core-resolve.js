const fs = require('fs');

let core = fs.readFileSync('backtest-core.js', 'utf8');

const rIdx = core.indexOf('function resolveTerms(');
const endIdx = core.indexOf('const price =', rIdx);

const newResolve = `function resolveTerms(legs, startSpot, years, vol, rate, repriceEntry = false) {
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
  }

  `;

core = core.substring(0, rIdx) + newResolve + core.substring(endIdx);
fs.writeFileSync('backtest-core.js', core, 'utf8');
console.log('✓ Replaced resolveTerms in backtest-core.js');
