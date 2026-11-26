const fs = require('fs');

const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
console.log('chain-data.csv in HTML:', html.includes('chain-data.csv'));

const server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8');
console.log('chain-data.csv in Server:', server.includes('chain-data.csv'));
