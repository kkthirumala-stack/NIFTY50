const fs = require('fs');

let server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8');

server = server.replace(
  "PUBLIC_ASSETS = new Set(['payoff-math.js', 'backtest-core.js']);",
  "PUBLIC_ASSETS = new Set(['payoff-math.js', 'backtest-core.js', 'chain-data.csv']);"
);

fs.writeFileSync('Nifty_Option_Chain_Server.js', server, 'utf8');
console.log('✓ Added chain-data.csv to PUBLIC_ASSETS in Nifty_Option_Chain_Server.js');
