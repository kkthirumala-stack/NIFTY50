const fs = require('fs');
const html = fs.readFileSync('backtest_simulator.html', 'utf8');
const oldDiv = '<div style="background:#ffffff; border:1px solid var(--border); border-radius:6px; padding:12px 14px;">';
const newDiv = oldDiv + '\n          <span style="font-size:11px; color:var(--muted); margin-bottom:8px; display:block; text-align:center;">Playback Controls</span>';
if (html.includes(oldDiv)) {
  const result = html.replace(oldDiv, newDiv);
  fs.writeFileSync('backtest_simulator.html', result, 'utf8');
  console.log('Playback Controls header added successfully');
} else {
  console.log('Old div not found');
}