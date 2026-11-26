const fs = require('fs');

const server = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8');
const idx = server.indexOf('PUBLIC_ASSETS');
console.log(server.substring(idx, idx + 400));
