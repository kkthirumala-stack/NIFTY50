const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
const scriptContent = scriptMatch[1];
fs.writeFileSync('temp_test.js', scriptContent);

// Find the templates array
const startIdx = scriptContent.indexOf('const templates = [');
console.log('Templates starts at index:', startIdx);

// Extract just the templates array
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
    const prevCh = line[j-1];
    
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
  if (lineNum <= 5 || lineNum > 1100) {
    console.log(lineNum + ': curly=' + curlyCount + ' square=' + squareCount + ' | ' + line.substring(0, 80));
  }
  // Stop when both are back to 0 after starting
  if (lineNum > 1 && curlyCount === 0 && squareCount === 0) {
    console.log('\n--- Templates array ends at line', lineNum, '---');
    break;
  }
}