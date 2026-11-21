const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const lines = html.split('\n');

function lineOf(charPos) {
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    count += lines[i].length + 1;
    if (count >= charPos) return i + 1;
  }
  return -1;
}

// Tab handler at char ~184976 in full html (jsCode was substring from first <script>)
const jsStart = html.indexOf('<script>');
const absPos = jsStart + 184976;
console.log('Tab handler absolute char:', absPos, '-> line:', lineOf(absPos));
console.log(html.substring(absPos, absPos+600));
