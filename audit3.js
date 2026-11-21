const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// Find the JS tab switching logic
// Look for where tabs.forEach or document.querySelectorAll('.tab') is used to add click listeners
const jsStart = html.indexOf('<script>');
const jsEnd = html.lastIndexOf('</script>');
const jsCode = html.substring(jsStart, jsEnd);

// Find tab click handler
const patterns = [
  "querySelectorAll('.tab')",
  '.tab[data-tab]',
  "data-tab",
  'addEventListener.*click.*tab',
  "viewPayoff.*hidden",
  "viewChain.*hidden",
  "aria-selected.*false",
];

// Search for the tab switching function
const idx1 = jsCode.indexOf("viewPayoff");
const idx2 = jsCode.indexOf("viewChain");
const idx3 = jsCode.indexOf("viewGreeks");

console.log('JS viewPayoff occurrences:');
let pos = 0;
while (true) {
  const i = jsCode.indexOf('viewPayoff', pos);
  if (i === -1) break;
  console.log('  at', i, ':', JSON.stringify(jsCode.substring(i, i+80)));
  pos = i+1;
}

console.log('\nJS viewGreeks occurrences:');
pos = 0;
while (true) {
  const i = jsCode.indexOf('viewGreeks', pos);
  if (i === -1) break;
  console.log('  at', i, ':', JSON.stringify(jsCode.substring(i, i+80)));
  pos = i+1;
}

// Find the actual click handler registration
console.log('\nTab click event registration:');
pos = 0;
let found = 0;
while (found < 5) {
  const i = jsCode.indexOf("'click'", pos);
  if (i === -1) break;
  const chunk = jsCode.substring(Math.max(0,i-100), i+200);
  if (chunk.includes('tab') || chunk.includes('Tab')) {
    console.log('  at', i, ':', JSON.stringify(chunk.substring(0, 200)));
  }
  pos = i+1;
  found++;
}
