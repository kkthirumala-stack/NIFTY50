const fs = require('fs');

const server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8');
const idx = server.indexOf('http.createServer');
console.log(server.substring(idx, idx + 2500));
