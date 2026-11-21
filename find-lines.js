// Read chunks around key positions to understand structure
const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const lines = html.split('\n');

// Find line numbers for key positions
function lineOf(charPos) {
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    count += lines[i].length + 1;
    if (count >= charPos) return i + 1;
  }
  return -1;
}

console.log('loadTemplate at line:', lineOf(220600));
console.log('payoffChart at line:', lineOf(39745));
console.log('paperTradeDeck at line:', lineOf(46604));
console.log('renderStrategies at line:', lineOf(282649));
console.log('</body> at line:', lineOf(548495));
console.log('Total lines:', lines.length);
