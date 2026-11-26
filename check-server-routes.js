const fs = require('fs');

const server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8');
console.log(server.substring(0, 1500));
