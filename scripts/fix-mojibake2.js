const fs = require('fs')

// Build cp1252 reverse map: unicode char -> byte
const cp1252 = new Map()
for (let b = 0; b < 0x80; b++) cp1252.set(String.fromCharCode(b), b)
// C1 control range (U+0080-U+009F) -> bytes 0x80-0x9F (undefined in cp1252 but present in mojibake)
for (let b = 0x80; b <= 0x9f; b++) cp1252.set(String.fromCharCode(b), b)
for (let b = 0xa0; b <= 0xff; b++) cp1252.set(String.fromCharCode(b), b)
const special = {
  '0x20ac': 0x80,
  '0x201a': 0x82,
  '0x0192': 0x83,
  '0x201e': 0x84,
  '0x2026': 0x85,
  '0x2020': 0x86,
  '0x2021': 0x87,
  '0x02c6': 0x88,
  '0x2030': 0x89,
  '0x0160': 0x8a,
  '0x2039': 0x8b,
  '0x0152': 0x8c,
  '0x017d': 0x8e,
  '0x2018': 0x91,
  '0x2019': 0x92,
  '0x201c': 0x93,
  '0x201d': 0x94,
  '0x2022': 0x95,
  '0x2013': 0x96,
  '0x2014': 0x97,
  '0x02dc': 0x98,
  '0x2122': 0x99,
  '0x0161': 0x9a,
  '0x203a': 0x9b,
  '0x0153': 0x9c,
  '0x017e': 0x9e,
  '0x0178': 0x9f,
}
for (const [u, b] of Object.entries(special)) {
  cp1252.set(String.fromCharCode(parseInt(u, 16)), b)
}

function isContinuation(ch) {
  const b = cp1252.get(ch)
  return b !== undefined && b >= 0x80 && b <= 0xbf
}
function isLead(ch) {
  const cp = ch.codePointAt(0)
  return cp >= 0xc2 && cp <= 0xf4
}

let content = fs.readFileSync('backtest_simulator.html', 'utf8')

let out = ''
let i = 0
let fixed = 0
const chars = [...content]
while (i < chars.length) {
  const ch = chars[i]
  if (isLead(ch)) {
    let run = ch
    let j = i + 1
    while (j < chars.length && isContinuation(chars[j]) && run.length < 6) {
      run += chars[j]
      j++
    }
    const bytes = []
    let ok = true
    for (const c of run) {
      const b = cp1252.get(c)
      if (b === undefined) {
        ok = false
        break
      }
      bytes.push(b)
    }
    if (ok) {
      const decoded = Buffer.from(bytes).toString('utf8')
      if (!decoded.includes('\uFFFD')) {
        out += decoded
        fixed++
        i = j
        continue
      }
    }
    // not a valid mojibake run, keep as-is
    out += run
    i = j
  } else {
    out += ch
    i++
  }
}

fs.writeFileSync('backtest_simulator.html', out, 'utf8')
console.log('Mojibake runs fixed:', fixed)

// Comprehensive verification: any non-ASCII char that isn't a known-good glyph
const after = fs.readFileSync('backtest_simulator.html', 'utf8')
const goodGlyphs = new Set([
  '—',
  '–',
  '‘',
  '’',
  '“',
  '”',
  '…',
  '†',
  '‡',
  '•',
  '‰',
  '›',
  '‹',
  '€',
  '™',
  '©',
  '®',
  'Æ',
  'æ',
  'Þ',
  'þ',
  'ð',
  'Œ',
  'œ',
  'Š',
  'š',
  'Ÿ',
  'Ž',
  'ž',
  'Ÿ',
  'ı',
  'Ł',
  'ł',
  '¢',
  '£',
  '¥',
  '§',
  '¶',
  '±',
  '°',
  '²',
  '³',
  'µ',
  '×',
  '÷',
  '¼',
  '½',
  '¾',
  '¿',
  '¡',
  '«',
  '»',
  '·',
  'À',
  'Á',
  'Â',
  'Ã',
  'Ä',
  'Å',
  'Æ',
  'Ç',
  'È',
  'É',
  'Ê',
  'Ë',
  'Ì',
  'Í',
  'Î',
  'Ï',
  'Ñ',
  'Ò',
  'Ó',
  'Ô',
  'Õ',
  'Ö',
  'Ø',
  'Ù',
  'Ú',
  'Û',
  'Ü',
  'Ý',
  'ß',
  'à',
  'á',
  'â',
  'ã',
  'ä',
  'å',
  'æ',
  'ç',
  'è',
  'é',
  'ê',
  'ë',
  'ì',
  'í',
  'î',
  'ï',
  'ð',
  'ñ',
  'ò',
  'ó',
  'ô',
  'õ',
  'ö',
  'ø',
  'ù',
  'ú',
  'û',
  'ü',
  'ý',
  'ÿ',
  '₹',
  '⏱',
  '⏪',
  '⏩',
  '⏸',
  '⏹',
  '⏺',
  '🗑',
  '📊',
  '📈',
  '🎯',
  '✅',
  '❌',
  '⚠️',
  '⭐',
  '🔍',
  '💹',
  '📉',
  '📋',
  '🔄',
  '♻️',
  '✏️',
  '💾',
  '⏰',
  '📅',
  '📆',
  '▶',
  '◀',
  '▶▶',
  '◀◀',
  '⏭',
  '⏮',
  '🏷',
  '🔒',
  '🔓',
  '🚀',
  '🎲',
  '🎰',
  '🔢',
  '📱',
  '💻',
  '🖥',
  '📍',
  '📌',
  '📎',
  '📌',
  '⚙️',
  '🛠',
  '📦',
  '📥',
  '📤',
  '✔',
  '✖',
  '➕',
  '➖',
  '✖️',
  '➗',
  '♾️',
  '📈',
  '📉',
  '💰',
  '💸',
  '💵',
  '💴',
  '💶',
  '💷',
  '🪙',
  '💳',
  '💱',
  '📊',
  '📋',
  '📌',
  '📍',
  '🎯',
  '🎖',
  '🏆',
  '🥇',
  '🥈',
  '🥉',
  '🎗',
  '🎫',
  '🎟',
  '🎁',
  '🎈',
  '🎉',
  '🎊',
  '✨',
  '🌟',
  '💫',
  '🔥',
  '💥',
  '💣',
  '💊',
  '💉',
  '🩹',
  '🧬',
  '🔬',
  '🔭',
  '📡',
  '📶',
  '📳',
  '📴',
  '📵',
  '🔇',
  '🔈',
  '🔉',
  '🔊',
  '📢',
  '📣',
  '📯',
  '🔔',
  '🔕',
  '🎵',
  '🎶',
  '🎹',
  '🎸',
  '🎻',
  '🎺',
  '🎷',
  '🎤',
  '🎧',
  '📻',
  '🎷',
  '🎸',
  '🎹',
  '🎺',
  '🎻',
  '🥁',
  '🎼',
  '🎵',
  '🎶',
  '🎹',
  '🥁',
  '🎺',
  '🎻',
  '🎷',
  '🎸',
  '🎤',
  '🎧',
  '📻',
  '🎺',
  '🎷',
  '🎸',
  '🎹',
  '🎻',
  '🥁',
  '🎼',
])
let bad = 0
let badSamples = []
for (const ch of new Set([...after])) {
  const cp = ch.codePointAt(0)
  if (cp > 0x7f && !goodGlyphs.has(ch)) {
    bad++
    if (badSamples.length < 10) badSamples.push(ch + ' (U+' + cp.toString(16).toUpperCase() + ')')
  }
}
console.log('Non-glyph non-ASCII chars remaining:', bad)
if (badSamples.length) console.log('Samples:', badSamples.join(', '))
console.log('em-dash count:', after.split('\u2014').length - 1)
console.log('rupee count:', after.split('\u20B9').length - 1)

// Check for specific mojibake lead bytes
const mojLead = ['\u00E2', '\u00C2', '\u00F0', '\u00CE', '\u00CF']
for (const m of mojLead) {
  const n = after.split(m).length - 1
  if (n > 0) console.log('STILL HAS LEAD ' + JSON.stringify(m) + ':', n)
}
