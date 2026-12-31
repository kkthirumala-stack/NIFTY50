const fs = require('fs')
const s = fs.readFileSync('Nifty_Option_Chain_Server.js', 'utf8')
const idx = s.indexOf('hit:')
if (idx >= 0) {
  console.log('found at', idx, JSON.stringify(s.slice(idx - 60, idx + 60)))
} else {
  console.log('no hit: found')
  const lines = s.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('hit:')) console.log(i, lines[i])
  }
}
