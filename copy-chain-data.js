const fs = require('fs');

if (fs.existsSync('2025-2026/chain-data.csv')) {
  fs.copyFileSync('2025-2026/chain-data.csv', 'chain-data.csv');
  console.log('✓ Copied 2025-2026/chain-data.csv to chain-data.csv');
} else {
  console.log('2025-2026/chain-data.csv not found');
}
