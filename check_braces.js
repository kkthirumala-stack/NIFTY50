const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
const scriptContent = scriptMatch[1];

// Find the templates array
const startIdx = scriptContent.indexOf('const templates = [');
console.log('Templates starts at index:', startIdx);

// Extract just the templates array
const templatesPart = scriptContent.substring(startIdx);
const lines = templatesPart.split('\n');
let braceCount = 0;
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
      if (ch === '{') braceCount++;
      if (ch === '}') braceCount--;
      if (ch === '[') braceCount++;
      if (ch === ']') braceCount--;
    }
  }
  if (lineNum <= 5 || lineNum > 1100) {
    console.log(lineNum + ':', line.substring(0, 80), '| braces:', braceCount);
  }
}