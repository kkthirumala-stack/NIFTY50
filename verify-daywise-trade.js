// Verify the day-wise replay of the screenshot trade against the backtest engine.
// Trade: Monthly 5000pt Range Shield 10-Leg, 2025-01-25 -> 2025-03-11,
// entry spot 23,181, exit spot 22,498, Expiry P&L 68,468, Realized P&L 63,853.
// Also verifies the engine's entry-premium replication and the expirySpot bug
// (trade.expirySpot is the ENTRY spot, so the payoff graph's Expiry P&L is
// evaluated at 23,181, not at the true expiry spot 22,498).
// Working-copy harness only; not committed.
const fs = require('fs');
const PM = require('./payoff-math.js');
const BC = require('./backtest-core.js');

const csv = fs.readFileSync('./chain-data-daily.csv', 'utf8');
const parsed = BC.parseCsv(csv);
const series = parsed.observations;
const LOT = 65, BROKERAGE = 20, SLIPPAGE = 1.0; // backtest defaults (#btBrokerage 20, #btSlippage 1)

// Engine's Black-Scholes (r = 0, no discounting) — copied from the builder.
function ncdf(x) { return PM.normalCdf(x); }
function bsPremium(S, K, dteDays, iv, type) {
  const T = Math.max(0, dteDays) / 365;
  const intrinsic = type === 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
  if (T <= 0 || !isFinite(iv) || iv <= 0) return Math.max(0, intrinsic);
  const sigma = Math.max(0.01, iv), sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * sigma * sigma * T) / (sigma * sq);
  const d2 = d1 - sigma * sq;
  const price = type === 'CE' ? S * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - S * ncdf(-d1);
  return Math.max(intrinsic, price, 0.05);
}
const round05 = (v) => Math.round(v * 20) / 20;

const entryObs = BC.spotOnOrBefore(series, '2025-01-25');
const exitObs = BC.spotOnOrBefore(series, '2025-03-11');
console.log('entry obs:', entryObs.iso, 'spot', entryObs.spot, 'iv', entryObs.iv, 'ceIv', entryObs.ceIv, 'peIv', entryObs.peIv, 'source', entryObs.source);
console.log('exit  obs:', exitObs.iso, 'spot', exitObs.spot, 'iv', exitObs.iv, 'source', exitObs.source);

const OFFSETS = [['SELL','PE',-800,2],['BUY','PE',-1200,2],['SELL','PE',-2000,6],['BUY','PE',-2600,4],['BUY','PE',-3200,1],
                 ['SELL','CE',800,2],['BUY','CE',1200,2],['SELL','CE',2000,6],['BUY','CE',2600,4],['BUY','CE',3200,1]];
const atm = Math.round(entryObs.spot / 50) * 50;
const legs = OFFSETS.map(([a, t, off, q]) => ({ action: a, type: t, strike: atm + off, qty: q }));
console.log('ATM', atm, 'strikes', legs.map(l => l.strike).join(','));

// --- Engine replication ---
const iv = entryObs.iv;
const entryPrems = legs.map(l => round05(bsPremium(entryObs.spot, l.strike, 45, iv, l.type)));
const entryPremium = entryPrems.reduce((s, p, i) => s + (legs[i].action === 'BUY' ? -1 : 1) * p * legs[i].qty * LOT, 0);
const payoffAt = (S) => legs.reduce((s, l, i) => {
  const intr = l.type === 'CE' ? Math.max(0, S - l.strike) : Math.max(0, l.strike - S);
  return s + (l.action === 'BUY' ? intr - entryPrems[i] : entryPrems[i] - intr) * l.qty * LOT;
}, 0);
const exitPrems = legs.map(l => l.type === 'CE' ? Math.max(0, exitObs.spot - l.strike) : Math.max(0, l.strike - exitObs.spot));
const exitPremium = exitPrems.reduce((s, p, i) => s + (legs[i].action === 'BUY' ? -1 : 1) * p * legs[i].qty * LOT, 0);
const gross = entryPremium - exitPremium;
// Engine costs (builder lines ~8840-8852)
const F = PM.FEES;
const numOrders = legs.length * 2;
const totalBrokerage = numOrders * BROKERAGE;
const totalStt = legs.filter(l => l.action === 'SELL').reduce((s, l) => s + entryPrems[legs.indexOf(l)] * l.qty * LOT * F.stt, 0)
  + legs.filter(l => l.action === 'SELL').reduce((s, l) => s + exitPrems[legs.indexOf(l)] * l.qty * LOT * F.stt, 0);
const exchange = (Math.abs(entryPremium) + Math.abs(exitPremium)) * F.exchange;
const sebi = (Math.abs(entryPremium) + Math.abs(exitPremium)) * (F.sebiPerCrore / 1e7);
const stamp = legs.filter(l => l.action === 'BUY').reduce((s, l) => s + entryPrems[legs.indexOf(l)] * l.qty * LOT * F.stampDuty, 0);
const gst = (totalBrokerage + exchange + sebi) * F.gst;
const totalSlippage = legs.reduce((s, l) => s + l.qty, 0) * SLIPPAGE * LOT * 2;
const totalCosts = totalBrokerage + totalStt + exchange + sebi + stamp + gst + totalSlippage;
console.log('engine entryPremium', entryPremium.toFixed(2), 'exitPremium', exitPremium.toFixed(2), 'gross', gross.toFixed(2));
console.log('engine costs: brokerage', totalBrokerage, 'stt', totalStt.toFixed(2), 'exchange', exchange.toFixed(2), 'sebi', sebi.toFixed(2), 'stamp', stamp.toFixed(2), 'gst', gst.toFixed(2), 'slippage', totalSlippage, 'TOTAL', totalCosts.toFixed(2));
console.log('engine net (gross - costs):', (gross - totalCosts).toFixed(2), 'vs screenshot Realized 63,853');
console.log('payoff at entry spot 23,181 (graph Expiry P&L):', payoffAt(23181).toFixed(2), 'vs screenshot 68,468');
console.log('payoff at exit spot 22,498:', payoffAt(22498).toFixed(2));

// --- scenario() day-wise replay (current code: series forces repriceEntry) ---
const res = BC.scenario({
  legs: legs.map(l => ({ action: l.action, type: l.type, strike: l.strike, qty: l.qty })),
  start: '2025-01-25', end: '2025-03-11',
  startSpot: entryObs.spot, vol: entryObs.iv, lotSize: LOT,
  slippage: SLIPPAGE, brokerage: BROKERAGE, series, fullCosts: true,
});
const rows = res.rows;
const last = rows[rows.length - 1];
console.log('scenario rows:', rows.length, 'first:', rows[0].iso, 'spot', rows[0].spot, 'cumNet', rows[0].cumNetPnl.toFixed(2),
  '| last:', last.iso, 'spot', last.spot, 'cumGross', last.cumGrossPnl.toFixed(2), 'cumNet', last.cumNetPnl.toFixed(2), 'exitCost', last.exitCost.toFixed(2));
console.log('scenario final cumNet vs realized 63,853: diff', (last.cumNetPnl - 63853).toFixed(2));
console.log('scenario maxDrawdown:', res.maxDrawdown.toFixed(2), 'peak row:', rows.reduce((m, r) => r.cumNetPnl > m.cumNetPnl ? r : m, rows[0]).iso);
console.log('spot sources:', [...new Set(rows.map(r => r.spotSource))].join(','), '| quote sources:', [...new Set(rows.map(r => r.quoteSource))].join(','));

// --- Day-wise replay, same math as renderBacktestPayoffDaywise (builder) ---
// Uses the trade's recorded entry/exit premiums + engine cost formula.
function replayCosts(entryPrems, curPrems, legs) {
  const F = PM.FEES;
  const eP = entryPrems.reduce((s, p, i) => s + (legs[i].action === 'BUY' ? -1 : 1) * p * legs[i].qty * LOT, 0);
  const cP = curPrems.reduce((s, p, i) => s + (legs[i].action === 'BUY' ? -1 : 1) * p * legs[i].qty * LOT, 0);
  const brk = legs.length * 2 * BROKERAGE;
  const stt = legs.filter(l => l.action === 'SELL').reduce((s, l) => s + entryPrems[legs.indexOf(l)] * l.qty * LOT * F.stt, 0)
    + legs.filter(l => l.action === 'SELL').reduce((s, l) => s + curPrems[legs.indexOf(l)] * l.qty * LOT * F.stt, 0);
  const exch = (Math.abs(eP) + Math.abs(cP)) * F.exchange;
  const sebi = (Math.abs(eP) + Math.abs(cP)) * (F.sebiPerCrore / 1e7);
  const stamp = legs.filter(l => l.action === 'BUY').reduce((s, l) => s + entryPrems[legs.indexOf(l)] * l.qty * LOT * F.stampDuty, 0);
  const gst = (brk + exch + sebi) * F.gst;
  const slip = legs.reduce((s, l) => s + l.qty, 0) * SLIPPAGE * LOT * 2;
  return brk + stt + exch + sebi + stamp + gst + slip;
}
const days = [];
for (let ms = Date.parse('2025-01-25'); ms <= Date.parse('2025-03-11'); ms += 86400000) {
  const iso = new Date(ms).toISOString().split('T')[0];
  const wd = new Date(ms).getUTCDay();
  if (wd > 0 && wd < 6) days.push(iso);
}
let peak = -Infinity, maxDD = 0, prevNet = null;
const rrows = days.map((iso, i) => {
  const obs = BC.spotAtDate(series, iso) || BC.spotOnOrBefore(series, iso);
  const isExit = iso === '2025-03-11' || i === days.length - 1;
  const years = Math.max(0, (Date.parse('2025-03-11') - Date.parse(iso)) / 86400000 / 365);
  const curPrems = legs.map((l, j) => isExit ? exitPrems[j] : PM.optionModelPrice(l.type, obs.spot, l.strike, years, obs.iv, 0));
  const curPremium = curPrems.reduce((s, p, j) => s + (legs[j].action === 'BUY' ? -1 : 1) * p * legs[j].qty * LOT, 0);
  const grossR = entryPremium - curPremium;
  const costsR = replayCosts(entryPrems, curPrems, legs);
  const net = grossR - costsR;
  peak = Math.max(peak, net); maxDD = Math.max(maxDD, peak - net);
  const row = { iso, spot: obs.spot, iv: obs.iv, dailyNet: prevNet === null ? net : net - prevNet, cumNet: net, src: obs.iso === iso ? (obs.source === 'interpolated' ? 'Interp.' : 'Observed') : 'Interp.' };
  prevNet = net;
  return row;
});
console.log('replay rows:', rrows.length, '(expect 32 weekdays)');
console.log('replay first:', rrows[0].iso, 'spot', rrows[0].spot, 'cumNet', rrows[0].cumNet.toFixed(2));
console.log('replay last:', rrows[rrows.length-1].iso, 'cumNet', rrows[rrows.length-1].cumNet.toFixed(2), 'vs engine net 64502.54, diff', (rrows[rrows.length-1].cumNet - 64502.54).toFixed(2));
console.log('replay peak:', peak.toFixed(2), 'maxDD:', maxDD.toFixed(2), 'observed days:', rrows.filter(r => r.src === 'Observed').length);
console.log('replay best day:', rrows.reduce((m,r)=>r.dailyNet>m.dailyNet?r:m,rrows[0]).iso, 'worst day:', rrows.reduce((m,r)=>r.dailyNet<m.dailyNet?r:m,rrows[0]).iso);
