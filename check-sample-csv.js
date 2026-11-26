const fs = require('fs');

const content = fs.readFileSync('2025-2026/chain-data.csv', 'utf8');
console.log('2025-2026/chain-data.csv length:', content.length);
console.log(content.substring(0, 1000));
