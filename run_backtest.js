const PayoffMath = require('./payoff-math.js');

const templates = [
  { name: 'Short Strangle ±300', legs: [['SELL','PE',-300,1],['SELL','CE',300,1]] },
  { name: 'Iron Condor 200/400', legs: [['BUY','PE',-400,1],['SELL','PE',-200,1],['SELL','CE',200,1],['BUY','CE',400,1]] },
  { name: 'ATM Iron Fly 300pt', legs: [['SELL','CE',0,1],['SELL','PE',0,1],['BUY','CE',300,1],['BUY','PE',-300,1]] },
  { name: 'Jade Lizard', legs: [['SELL','PE',-600,1],['SELL','CE',350,1],['BUY','CE',450,1]] },
  { name: 'Batman Strategy', legs: [['BUY','CE',300,1],['SELL','CE',600,2],['BUY','CE',900,1],['BUY','PE',-300,1],['SELL','PE',-600,2],['BUY','PE',-900,1]] },
  { name: 'Broken Wing Butterfly', legs: [['BUY','CE',0,1],['SELL','CE',100,2],['BUY','CE',300,1]] },
  { name: 'Mega Range All-In-One 24-Leg', legs: [['SELL','PE',-400,1],['BUY','PE',-1100,1],['SELL','PE',-800,2],['BUY','PE',-1600,2],['SELL','PE',-1200,2],['BUY','PE',-2200,2],['SELL','PE',-2000,4],['BUY','PE',-3200,4],['SELL','PE',-2800,2],['BUY','PE',-3800,2],['SELL','PE',-3500,1],['BUY','PE',-4500,1],['SELL','CE',400,1],['BUY','CE',1100,1],['SELL','CE',800,2],['BUY','CE',1600,2],['SELL','CE',1200,2],['BUY','CE',2200,2],['SELL','CE',2000,4],['BUY','CE',3200,4],['SELL','CE',2800,2],['BUY','CE',3800,2],['SELL','CE',3500,1],['BUY','CE',4500,1]] }
];

const spot = 25800;
const dte = 30;
const vol = 0.15;
const lotSize = 65;
const rate = 0.065;

console.log('Strategy Performance Analysis (Spot: ' + spot + ', DTE: ' + dte + ')');
console.log('----------------------------------------------------');

templates.forEach(t => {
  const mathLegs = t.legs.map(l => ({ action: l[0], type: l[1], strike: spot + l[2], qty: l[3] }));
  
  // Calculate entry cost
  const entryCost = mathLegs.reduce((sum, l) => {
    const price = PayoffMath.optionModelPrice(l.type, spot, l.strike, dte/365, vol, rate);
    return sum + (l.action === 'BUY' ? price : -price) * l.qty * lotSize;
  }, 0);

  // Calculate payoff at spot (expiry)
  const payoff = mathLegs.reduce((sum, l) => {
    const intrinsic = l.type === 'CE' ? Math.max(0, spot - l.strike) : Math.max(0, l.strike - spot);
    return sum + (l.action === 'BUY' ? intrinsic : -intrinsic) * l.qty * lotSize;
  }, 0);

  const profit = payoff - entryCost;
  console.log(`${t.name.padEnd(30)} | Net: ₹${profit.toFixed(0)}`);
});
