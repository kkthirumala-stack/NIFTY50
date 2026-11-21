const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (scriptMatch) {
  fs.writeFileSync('temp_script.js', scriptMatch[1]);
  console.log('Script extracted to temp_script.js');
} else {
  console.log('No script tag found');
}