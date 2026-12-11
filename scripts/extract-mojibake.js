const fs = require('fs');
const html = fs.readFileSync('backtest_simulator.html', 'utf8');
// Find all maximal runs of "suspicious" chars (mojibake candidates)
// A mojibake run starts with â, Ã, Â, ð, Î, ï and continues with cp1252 continuation chars
const suspicious = new Set();
const runs = [];
let i = 0;
const chars = [...html];
while (i < chars.length) {
  const ch = chars[i];
  // detect lead chars
  if (ch === 'â' || ch === 'Ã' || ch === 'Â' || ch === 'ð' || ch === 'Î' || ch === 'ï') {
    // collect following mojibake chars
    let run = ch;
    let j = i + 1;
    while (j < chars.length && /[€"„‚¹¦¸®¶µ˜•†'|“”…–—]/.test(chars[j])) {
      run += chars[j];
      j++;
    }
    // also include other continuation chars
    const extra = [...run];
    // trim to a "word" - collect until a space or quote
    const word = run;
    if (!suspicious.has(word)) {
      suspicious.add(word);
      runs.push(word);
    }
    i = j;
  } else {
    i++;
  }
}
console.log('Unique mojibake tokens:');
for (const w of runs) {
  console.log('  ' + JSON.stringify(w) + '  (len ' + w.length + ')');
}