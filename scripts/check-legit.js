const fs = require('fs')
const html = fs.readFileSync('backtest_simulator.html', 'utf8')
const legit = [
  '\u20B9',
  '\u2014',
  '\u2026',
  '\u00B7',
  '\u00B1',
  '\uD83D\uDCC4',
  '\u201C',
  '\u201D',
  '\u2013',
  '\u2500',
  '\u2192',
  '\u2264',
  '\u2265',
]
for (const ch of legit) {
  const count = html.split(ch).length - 1
  if (count > 0) console.log(`legit "${ch}": ${count} occurrences`)
}
// Also list any non-ASCII chars in the file
const nonAscii = new Set()
for (const ch of html) {
  const cp = ch.codePointAt(0)
  if (cp > 127) nonAscii.add(ch)
}
console.log('distinct non-ASCII chars in file:')
for (const ch of nonAscii) {
  console.log(
    '  U+' +
      ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') +
      ' ' +
      JSON.stringify(ch)
  )
}
