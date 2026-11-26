const fs = require('fs');
const { parseCsv } = require('./backtest-core.js');

const csvText = fs.readFileSync('chain-data.csv', 'utf8');
const { observations } = parseCsv(csvText);

function spotAtDate(series, target) {
  if (!series || !series.length) return null;
  let low = 0, high = series.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (series[mid].iso <= target) low = mid + 1;
    else high = mid;
  }
  const prev = series[low - 1];
  const next = series[low];
  if (!prev) return next;
  if (!next || prev.iso === target) return prev;
  
  // Interpolate between prev and next
  const tPrev = Date.parse(prev.iso);
  const tNext = Date.parse(next.iso);
  const tTarget = Date.parse(target);
  if (tNext === tPrev) return prev;
  const alpha = Math.max(0, Math.min(1, (tTarget - tPrev) / (tNext - tPrev)));
  const spot = prev.spot + (next.spot - prev.spot) * alpha;
  const iv = prev.iv + ((next.iv || prev.iv) - prev.iv) * alpha;
  return { iso: target, spot: Math.round(spot * 100) / 100, iv: Math.round(iv * 10000) / 10000, hasIv: true };
}

console.log('2025-01-07 (exact):', spotAtDate(observations, '2025-01-07'));
console.log('2025-01-08 (interpolated):', spotAtDate(observations, '2025-01-08'));
console.log('2025-01-10 (interpolated):', spotAtDate(observations, '2025-01-10'));
console.log('2025-01-14 (exact):', spotAtDate(observations, '2025-01-14'));
