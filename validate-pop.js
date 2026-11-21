const fs = require('fs');
const html = fs.readFileSync('Nifty_Strategy_Builder.html', 'utf8');

// 1. Count templates
const startIdx = html.indexOf('const templates = ');
let open = 0, endIdx = -1;
for (let i = startIdx + 'const templates = '.length; i < html.length; i++) {
  if (html[i] === '[') open++;
  else if (html[i] === ']') { open--; if (open === 0) { endIdx = i + 1; break; } }
}
const arr = eval(html.substring(startIdx + 'const templates = '.length, endIdx));
console.log('Template count:', arr.length);

// 2. Check all have pop
const noPop = arr.filter(t => t.pop === undefined);
console.log('Templates without pop:', noPop.length, noPop.map(t => t.name));

// 3. Check sorted descending
let sorted = true;
for (let i = 1; i < arr.length; i++) {
  if ((arr[i].pop || 0) > (arr[i-1].pop || 0)) {
    sorted = false;
    console.log('Not sorted at index', i, arr[i].name);
  }
}
console.log('Sorted descending:', sorted);

// 4. Check default sort select
const popSelected = html.includes('<option value="pop" selected');
console.log('POP option selected:', popSelected);

// 5. Check renderStrategies default
const hasDefaultPop = html.includes("|| 'pop'");
console.log('renderStrategies defaults to pop:', hasDefaultPop);

// 6. Print top 10 and bottom 5
console.log('\nTop 10 by POP:');
arr.slice(0, 10).forEach((t, i) => console.log(`  ${i+1}. ${t.pop}% -> ${t.name}`));
console.log('\nBottom 5 by POP:');
arr.slice(-5).forEach((t, i) => console.log(`  ${arr.length - 4 + i}. ${t.pop}% -> ${t.name}`));

console.log('\n✅ Validation complete');
