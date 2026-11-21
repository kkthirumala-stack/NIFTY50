const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
const scriptContent = scriptMatch[1];

const startIdx = scriptContent.indexOf('const templates = [');
console.log('Templates starts at index:', startIdx);

const templatesPart = scriptContent.substring(startIdx);
const lines = templatesPart.split('\n');
let curlyCount = 0;
let squareCount = 0;
let inString = false;
let stringChar = '';
let lineNum = 0;

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  lineNum++;
  for (let j = 0; j < line.length; j++) {
    const ch = line[j];
    const prevCh = line[j-1] || '';
    
    if ((ch === '"' || ch === "'") && !inString) {
      inString = true;
      stringChar = ch;
    } else if (ch === stringChar && inString && prevCh !== '\\') {
      inString = false;
      stringChar = '';
    } else if (!inString) {
      if (ch === '{') curlyCount++;
      if (ch === '}') curlyCount--;
      if (ch === '[') squareCount++;
      if (ch === ']') squareCount--;
    }
  }
  
  // Track when we return to initial state (curly=0, square=1 means we're still in the outer array)
  if (curlyCount === 0 && squareCount === 1) {
    console.log(`Line ${lineNum}: RETURNED TO OUTER ARRAY LEVEL`);
    console.log('  Line:', line.substring(0, 100));
  }
  
  // Track when squareCount goes to 0 (array closed)
  if (squareCount === 0) {
    console.log(`Line ${lineNum}: ARRAY CLOSED (square=0)`);
    console.log('  Line:', line.substring(0, 100));
    break;
  }
}