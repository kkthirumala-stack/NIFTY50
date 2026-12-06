const fs = require('fs');

const files = ['backtest_simulator.html', 'Nifty_Portfolio.html', 'Nifty_Strategy_Builder.html'];
// Mojibake sequences: UTF-8 bytes interpreted as Windows-1252 then re-encoded
const mojiPatterns = [
  '\u00E2\u20AC\u201A', // â‚¬
  '\u00E2\u20AC\u02DC', // â€ž
  '\u00E2\u20AC\u02C6', // â€˜
  '\u00E2\u20AC\u02C6', // â€˜
  '\u00E2\u20AC\u02C6',
  '\u00E2\u20AC\u02C6',
  'Ã',
  'Â',
  '\uFFFD', // replacement char
];

for (const f of files) {
  if (!fs.existsSync(f)) continue;
  const content = fs.readFileSync(f, 'utf8');
  console.log(`\n=== ${f} ===`);
  // Check meta charset
  const meta = content.match(/<meta[^>]*charset[^>]*>/i);
  console.log('meta charset:', meta ? meta[0] : 'NONE');
  // Scan for known mojibake
  const seqs = ['\u00E2\u20AC', '\u00E2\u20AC\u201A', 'Ã', 'Â', '\uFFFD'];
  let total = 0;
  for (const seq of seqs) {
    const count = content.split(seq).length - 1;
    if (count > 0) {
      console.log(`  pattern "${seq}": ${count} occurrences`);
      total += count;
      // show context
      let idx = 0;
      for (let i = 0; i < Math.min(count, 3); i++) {
        idx = content.indexOf(seq, idx);
        if (idx < 0) break;
        const ctx = content.substring(Math.max(0, idx - 40), idx + 20).replace(/\n/g, ' ');
        console.log(`    ...${ctx}...`);
        idx += seq.length;
      }
    }
  }
  // Check for raw euro symbol bytes misinterpreted
  const euroByte = content.split('\u00E2\u0082\u00AC').length - 1;
  if (euroByte) console.log(`  euro-bytes mojibake \u00E2\u0082\u00AC: ${euroByte}`);
  console.log(`  TOTAL mojibake-ish: ${total}`);
}