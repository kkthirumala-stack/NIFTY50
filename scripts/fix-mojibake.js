const fs = require('fs');

const file = 'backtest_simulator.html';
let content = fs.readFileSync(file, 'utf8');

// Map mojibake (UTF-8 bytes misread as Windows-1252) back to correct characters
// e.g. "â€"" (E2 80 94) is the UTF-8 of em dash U+2014
const replacements = [
  ['\u00E2\u20AC\u201C', '\u2014'], // â€" -> em dash —
  ['\u00E2\u20AC\u0153', '\u201C'], // â€œ -> left double quote "
  ['\u00E2\u20AC\u009D', '\u201D'], // â€ -> right double quote "
  ['\u00E2\u20AC\u00A6', '\u2026'], // â€¦ -> ellipsis …
  ['\u00E2\u20AC\u201C', '\u2014'],
  ['\u00E2\u20AC\u2013', '\u2013'], // â€“ -> en dash –
  ['\u00C2\u00B1', '\u00B1'],       // Â± -> plus-minus ±
  ['\u00C2\u00B7', '\u00B7'],       // Â· -> middle dot ·
  ['\u00C2\u00A0', '\u00A0'],       // Â -> non-breaking space
  ['\u00F0\u009F\u0093\u201E', '\uD83D\uDCC4'], // ðŸ" -> page emoji 📄
];

let total = 0;
for (const [from, to] of replacements) {
  const count = content.split(from).length - 1;
  if (count > 0) {
    content = content.split(from).join(to);
    console.log(`Replaced "${from}" -> "${to}": ${count}`);
    total += count;
  }
}

// Also handle any remaining "â€" as em dash
const rem = content.split('\u00E2\u20AC').length - 1;
if (rem > 0) {
  content = content.split('\u00E2\u20AC').join('\u2014');
  console.log(`Replaced remaining "â€" -> "—": ${rem}`);
  total += rem;
}

fs.writeFileSync(file, content, 'utf8');
console.log(`Total fixes: ${total}`);

// Verify
const after = fs.readFileSync(file, 'utf8');
const remaining = ['\u00E2\u20AC', '\u00C2\u00B1', '\u00C2\u00B7', '\u00F0\u009F\u0093'].reduce(
  (sum, seq) => sum + (after.split(seq).length - 1),
  0
);
console.log(`Remaining mojibake after fix: ${remaining}`);