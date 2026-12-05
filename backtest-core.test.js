'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaultRange, isoDay, parseCsv, historicalTrade, historicalTrades, rollingTrades, spotOnOrBefore, scenario, monteCarlo, quotesFromSnapshots } = require('./backtest-core.js');

const within = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

// How many weekly expiries in the loaded CSV can actually be traded: an
// expiry counts when a settlement observation exists on or before the
// expiry date (up to 4 days back — a holiday expiry settles at the
// previous close, NSE's rule) and an entry observation exists on or
// before entry day (7 days earlier, also up to 4 days back). The base
// grows as the CSV extends (92 through the 24-Nov-2026 expiry, 93 once
// the 1-Dec-2026 expiry settled, plus the holiday expiries the old
// exact-match rule skipped), so tests must derive it from the data
// instead of hard-coding a count that breaks on the next commit.
function tradeableExpiryCount(hist) {
  const { observations, expiries } = hist;
  return expiries.filter(exp => {
    const entryIso = new Date(new Date(exp + 'T00:00:00Z').getTime() - 7 * 86400000).toISOString().slice(0, 10);
    return Boolean(spotOnOrBefore(observations, exp, 4)) && Boolean(spotOnOrBefore(observations, entryIso, 4));
  }).length;
}

test('parses observation dates independently of expiry and ignores ambiguous option LTP', () => {
  const csv = '\uFEFFExpiry Date,Date,Underlying Value,CE IV,Note\r\n25-Jan-2027,05/01/2027,"24,100",16,"strikes, averaged"\r\n25-Jan-2027,20/01/2027,24500,,x\r\n25-Jan-2027,31/02/2027,24000,12,x';
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.expiries, ['2027-01-25']);
  const P = require('./payoff-math.js');
  // observations now carry ceIv, peIv and source alongside the backward-compatible iv field
  assert.equal(parsed.observations.length, 2);
  assert.equal(parsed.observations[0].iso, '2027-01-05');
  assert.ok(Math.abs(parsed.observations[0].iv - 0.16) < 1e-9);
  assert.ok(parsed.observations[0].hasIv);
  assert.equal(parsed.observations[0].source, 'interpolated'); // date != expiry 2027-01-25
  assert.equal(parsed.observations[1].iso, '2027-01-20');
  assert.ok(Math.abs(parsed.observations[1].iv - P.CONFIG.DEFAULT_IV) < 1e-9);
  assert.ok(!parsed.observations[1].hasIv);
  assert.throws(() => parseCsv('Expiry,LTP\n2027-01-25,10'), /observation Date and a NIFTY Spot/);
  assert.throws(() => parseCsv('Date,Spot\n2027-01-05,"24100'), /unclosed quotation/);
  assert.equal(isoDay('29-Feb-2026'), '');
});

test('imports option-close quotes when a historical CSV identifies date, expiry, strike, and type', () => {
  const parsed = parseCsv([
    'Date,Expiry,Spot,Strike,Option Type,Close',
    '2027-01-08,2027-01-11,110,100,CE,7.25',
    '2027-01-08,2027-01-11,110,120,PE,5'
  ].join('\n'));
  assert.equal(parsed.optionQuotes['2027-01-08|2027-01-11|CE|100'], 7.25);
  assert.equal(parsed.optionQuotes['2027-01-08|2027-01-11|PE|120'], 5);
});

test('historical lookups reject future, stale, same-snapshot, and missing expiry data', () => {
  const series = parseCsv('Date,Spot\n2027-01-05,24100\n2027-01-20,24500\n2027-01-25,24550').observations;
  assert.equal(spotOnOrBefore(series, '2027-01-04'), null);
  assert.equal(spotOnOrBefore(series, '2027-01-11'), null);
  assert.equal(spotOnOrBefore(series, '2027-01-07').iso, '2027-01-05');
  assert.equal(historicalTrade(series, '25-Jan-2027', 24, 0), null);
  assert.equal(historicalTrade(series, '24-Jan-2027', 4, 0), null);
  assert.equal(historicalTrade(series, '25-Jan-2027', 4, 3), null);
  assert.equal(historicalTrade(series, '25-Jan-2027', 0, 0), null);
  assert.deepEqual(historicalTrade(series, '25-Jan-2027', 20, 0), { entry: series[0], exit: series[2] });
});

const config = {
  legs: [
    { action: 'BUY', type: 'CE', strike: 100, qty: 2, entryPrice: 4 },
    { action: 'SELL', type: 'PE', strike: 120, qty: 1, entryPrice: 3 }
  ],
  start: '2027-01-08', end: '2027-01-11', startSpot: 110, vol: 0.2,
  lotSize: 65, slippage: 0, brokerage: 20, sample: () => 0, drift: 0.02
};

test('calendar DTE and expiry settlement reconcile long/short legs, quantities, premium, and costs', () => {
  const { rows, entryCost } = scenario(config);
  assert.deepEqual(rows.map(r => [r.iso, r.dte]), [['2027-01-08', 3], ['2027-01-11', 0]]);
  const expiry = rows.at(-1);
  assert.equal(entryCost, 40);
  within(expiry.legsData[0].currentPrice, 10);
  within(expiry.legsData[1].currentPrice, 10);
  within(expiry.cumGrossPnl, ((10 - 4) * 2 + (3 - 10)) * 65);
  within(expiry.cumNetPnl, 285);
  within(rows.reduce((a, r) => a + r.dailyNetPnl, 0), expiry.cumNetPnl);
  within(scenario({ ...config, slippage: 1 }).rows.at(-1).cumNetPnl, 90);
});

test('missing premiums are priced without mutating the original legs; a zero premium is preserved', () => {
  const legs = [{ ...config.legs[0], entryPrice: null }, { ...config.legs[1], entryPrice: 0 }];
  const { rows } = scenario({ ...config, legs });
  assert.ok(rows[0].legsData[0].entryPrice > 0);
  assert.equal(rows[0].legsData[1].entryPrice, 0);
  assert.deepEqual(legs.map(l => l.entryPrice), [null, 0]);
});

test('rejects invalid dates and values, and defaults to the last weekday', () => {
  assert.throws(() => scenario({ ...config, end: config.start }), /after the start/);
  assert.throws(() => scenario({ ...config, end: '2027-01-10' }), /weekday expiry/);
  assert.throws(() => scenario({ ...config, start: '11/01/2027', end: '08/01/2027' }), /after the start/);
  assert.throws(() => scenario({ ...config, end: '2029-01-11' }), /366 calendar/);
  assert.throws(() => scenario({ ...config, lotSize: 1.5 }), /whole lot size/);
  assert.throws(() => scenario({ ...config, stopLossPct: -1 }), /nonnegative stop-loss/);
  assert.deepEqual(defaultRange(new Date('2027-01-10T20:00:00Z')), { start: '2026-12-09', end: '2027-01-08' });
});

test('Monte Carlo aggregates the results of all requested paths', () => {
  const result = monteCarlo(config);
  assert.deepEqual(result, { count: 20, wins: 20, mean: 285, worst: 285, best: 285 });
  assert.throws(() => monteCarlo(config, 0), /positive whole number/);
  assert.throws(() => monteCarlo(config, 1.5), /positive whole number/);
});

test('scenario normalizes supported date formats before calculating dates', () => {
  const result = scenario({ ...config, start: '08/01/2027', end: '11/01/2027' });
  assert.deepEqual(result.rows.map(row => row.iso), ['2027-01-08', '2027-01-11']);
});

test('repriceEntry calculates entryPrice at startSpot so Day 0 gross P&L is exactly zero', () => {
  const result = scenario({
    ...config,
    legs: [{ action: 'BUY', type: 'CE', strike: 100, qty: 1, entryPrice: 999 }], // outdated live price
    startSpot: 100,
    repriceEntry: true
  });
  const day0 = result.rows[0];
  within(day0.cumGrossPnl, 0);
  assert.equal(day0.legsData[0].currentPrice, day0.legsData[0].entryPrice);
});

test('early close truncates rows when stop loss or profit target is breached', () => {
  const series = (spot) => [
    { iso: '2027-01-08', spot: 110, iv: 0.2, hasIv: true },
    { iso: '2027-01-11', spot, iv: 0.2, hasIv: true }
  ];
  const slResult = scenario({ ...config, stopLossPct: 10, profitTargetPct: 0, series: series(80) });
  const slLast = slResult.rows.at(-1);
  assert.ok(slLast.closedEarly);
  assert.equal(slLast.closeReason, 'SL');
  assert.ok(slResult.dates.every((d) => typeof d === 'string'));

  const ptResult = scenario({ ...config, stopLossPct: 0, profitTargetPct: 30, series: series(140) });
  const ptLast = ptResult.rows.at(-1);
  assert.ok(ptLast.closedEarly);
  assert.equal(ptLast.closeReason, 'PT');
});

test('scenario pulls daily spots and IV from historical series when provided', () => {
  const series = [
    { iso: '2027-01-08', spot: 105, iv: 0.18, hasIv: true },
    { iso: '2027-01-11', spot: 115, iv: 0.22, hasIv: true }
  ];
  const result = scenario({
    ...config,
    start: '2027-01-08',
    end: '2027-01-11',
    series
  });
  assert.equal(result.rows[0].spot, 105);
  assert.equal(result.rows[0].vol, 0.18);
  assert.equal(result.rows[0].isHistorical, true);
  assert.equal(result.rows[1].spot, 115);
  assert.equal(result.rows[1].vol, 0.22);
  assert.equal(result.rows[1].isHistorical, true);
  within(result.rows[0].cumGrossPnl, 0); // entry repriced at historical spot
});

test('scenario uses exact historical option closes when supplied and labels their source', () => {
  const quotes = {
    '2027-01-08|2027-01-11|CE|100': 7,
    '2027-01-08|2027-01-11|PE|120': 5,
    '2027-01-11|2027-01-11|CE|100': 10,
    '2027-01-11|2027-01-11|PE|120': 10
  };
  const result = scenario({ ...config, repriceEntry: true, quotes });
  const [entry, expiry] = result.rows;
  assert.deepEqual(entry.legsData.map(leg => leg.currentPrice), [7, 5]);
  assert.deepEqual(expiry.legsData.map(leg => leg.currentPrice), [10, 10]);
  assert.ok(expiry.legsData.every(leg => leg.priceSource === 'historical'));
  assert.equal(result.historicalMarks, 4);
  within(expiry.cumNetPnl, 25);
});

test('quotesFromSnapshots builds the optionQuoteAt key map from chain snapshots', () => {
  const snap = {
    date: '2026-11-27', expiry: '2026-12-01',
    strikes: [
      { strike: 25600, ceLtp: 143.75, ceIv: 12.24, peLtp: 158.25, peIv: 15.95 },
      { strike: 25500, ceLtp: 95.5, ceIv: 12.1, peLtp: 210.0, peIv: 16.2 },
      { strike: 25700, ceLtp: null, ceIv: 12.3, peLtp: 120.25, peIv: 15.8 }
    ]
  };
  const q = quotesFromSnapshots(snap);
  assert.equal(q['2026-11-27|2026-12-01|CE|25600'], 143.75);
  assert.equal(q['2026-11-27|2026-12-01|PE|25600'], 158.25);
  assert.equal(q['2026-11-27|2026-12-01|CE|25500'], 95.5);
  assert.equal(q['2026-11-27|2026-12-01|PE|25700'], 120.25);
  // A null LTP is skipped, not stored as 0 — the leg then model-prices.
  assert.equal(q['2026-11-27|2026-12-01|CE|25700'], undefined);
  assert.equal(Object.keys(q).length, 5);
  // Array form and empty input behave the same way.
  assert.equal(Object.keys(quotesFromSnapshots([snap])).length, 5);
  assert.deepEqual(quotesFromSnapshots(null), {});
  assert.deepEqual(quotesFromSnapshots([]), {});
});

test('scenario tags each row quoteSource real/model/mixed from snapshot coverage', () => {
  const full = {
    '2027-01-08|2027-01-11|CE|100': 7,
    '2027-01-08|2027-01-11|PE|120': 5,
    '2027-01-11|2027-01-11|CE|100': 10,
    '2027-01-11|2027-01-11|PE|120': 10
  };
  // Fully covered: both rows price off real LTPs.
  const covered = scenario({ ...config, repriceEntry: true, quotes: full });
  assert.deepEqual(covered.rows.map(r => r.quoteSource), ['real', 'real']);
  assert.deepEqual(covered.rows[0].legsData.map(l => l.currentPrice), [7, 5]);

  // Only the entry date covered: the expiry row falls back to model prices.
  const entryOnly = {
    '2027-01-08|2027-01-11|CE|100': 7,
    '2027-01-08|2027-01-11|PE|120': 5
  };
  const partial = scenario({ ...config, repriceEntry: true, quotes: entryOnly });
  assert.deepEqual(partial.rows.map(r => r.quoteSource), ['real', 'model']);
  assert.ok(partial.rows[1].legsData.every(l => l.priceSource === 'model'));

  // Only one leg of the entry date covered: that row is mixed.
  const oneLeg = { '2027-01-08|2027-01-11|CE|100': 7 };
  const mixed = scenario({ ...config, repriceEntry: true, quotes: oneLeg });
  assert.equal(mixed.rows[0].quoteSource, 'mixed');
  assert.deepEqual(mixed.rows[0].legsData.map(l => l.priceSource), ['historical', 'model']);

  // No quotes at all: default behaviour is unchanged — every row is model-priced.
  const plain = scenario(config);
  assert.deepEqual(plain.rows.map(r => r.quoteSource), ['model', 'model']);
  assert.ok(plain.rows.every(r => r.legsData.every(l => l.priceSource === 'model')));
});

test('historicalTrades prices options with the shared Black-Scholes price, not the old erf() helper', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const straddle = historicalTrades(hist, { strategy: 'short_straddle' });
  const condor = historicalTrades(hist, { strategy: 'iron_condor' });
  // After the fix these must match rollingTrades exactly (same legs, same price).
  const rollStraddle = rollingTrades(hist, [['SELL', 'CE', 0, 1], ['SELL', 'PE', 0, 1]]);
  const rollCondor = rollingTrades(hist, [['BUY', 'PE', -800, 1], ['SELL', 'PE', -400, 1], ['SELL', 'CE', 400, 1], ['BUY', 'CE', 800, 1]]);
  assert.equal(straddle.length, tradeableExpiryCount(hist)); // weekly base, derived from the CSV (grows as it extends)
  assert.ok(Math.abs(straddle.reduce((a, r) => a + r.netPnl, 0) - rollStraddle.totalNet) < 1);
  assert.ok(Math.abs(condor.reduce((a, r) => a + r.netPnl, 0) - rollCondor.totalNet) < 1);
  // The old buggy price overstated the straddle by ~12x; the corrected total is under 200k.
  assert.ok(Math.abs(straddle.reduce((a, r) => a + r.netPnl, 0)) < 200000);
});

test('historicalTrades bull call spread can win (debit sign fixed)', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const bull = historicalTrades(hist, { strategy: 'bull_call_spread' });
  assert.equal(bull.length, tradeableExpiryCount(hist)); // same weekly base as above
  assert.ok(bull.filter(r => r.netPnl > 0).length > 0, 'a debit spread must win on up weeks');
  assert.ok(bull.reduce((a, r) => a + r.netPnl, 0) > -200000, 'total must not be the old -1.1m artefact');
});

test('rollingTrades backtests any template over all weekly expiries', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const workbench = [['SELL', 'PE', -500, 1], ['BUY', 'PE', -1100, 1], ['SELL', 'PE', -1500, 1], ['BUY', 'PE', -2200, 1], ['BUY', 'PE', -2700, 1], ['SELL', 'PE', -3300, 1], ['SELL', 'CE', 500, 1], ['BUY', 'CE', 1100, 1], ['SELL', 'CE', 1500, 1], ['BUY', 'CE', 2200, 1], ['BUY', 'CE', 2700, 1], ['SELL', 'CE', 3300, 1]];
  const result = rollingTrades(hist, workbench);
  const expectedTrades = tradeableExpiryCount(hist);
  assert.equal(result.trades.length, expectedTrades); // rolling base, same growth as above
  assert.ok(result.wins > 0 && result.wins < expectedTrades);
  assert.ok(Number.isFinite(result.totalNet) && Number.isFinite(result.maxDrawdown));
  assert.deepEqual(rollingTrades(hist, []), { trades: [], wins: 0, winRate: 0, totalNet: 0, avgNet: 0, best: 0, worst: 0, maxDrawdown: 0 });
});

test('scenario labels backfilled and carried-forward marks honestly', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const legs = [{ action: 'SELL', type: 'CE', strike: 23600, qty: 1 }, { action: 'SELL', type: 'PE', strike: 23600, qty: 1 }];
  // Start before the series: every mark is backfilled from the first observation.
  // (Series starts 2025-01-01 now, so the window must start in Dec 2024.)
  const early = scenario({ legs, start: '2024-12-23', end: '2024-12-31', startSpot: 24000, vol: 0.15, lotSize: 65, slippage: 0.5, series: hist.observations });
  assert.ok(early.rows.length > 0);
  assert.ok(early.rows.every((row) => row.spotSource === 'backfilled'), `sources: ${[...new Set(early.rows.map((r) => r.spotSource))].join(',')}`);
  // Start after the series: marks carry the last observation forward.
  // The window is derived from the CSV's last date (it used to be a
  // hardcoded Dec 2026 window, which broke when the series grew past it).
  const lastIso = hist.observations[hist.observations.length - 1].iso;
  const lateStart = new Date(Date.parse(lastIso + 'T00:00:00Z') + 3 * 86400000).toISOString().slice(0, 10);
  const lateEnd = new Date(Date.parse(lastIso + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  const late = scenario({ legs, start: lateStart, end: lateEnd, startSpot: 25400, vol: 0.15, lotSize: 65, slippage: 0.5, series: hist.observations });
  assert.ok(late.rows.length > 0);
  assert.ok(late.rows.every((row) => row.spotSource === 'carried-forward'), `sources: ${[...new Set(late.rows.map((r) => r.spotSource))].join(',')}`);
  // Inside the series, the label follows the CSV row's own source. The CSV
  // is dense real NSE closes now (scripts/rebuild-daily-history.js), so
  // every trading day is observed. 2026-10-20 has no bhavcopy (market
  // closed) — no row, so it carries the previous close forward.
  const mid = scenario({ legs, start: '2026-10-19', end: '2026-10-20', startSpot: 22665, vol: 0.135, lotSize: 65, slippage: 0.5, series: hist.observations });
  assert.deepEqual(mid.rows.map((r) => r.spotSource), ['observed', 'carried-forward'], `sources: ${[...new Set(mid.rows.map((r) => r.spotSource))].join(',')}`);
  // Same check at the end of the file: 2026-11-16 and 2026-11-17 both observed.
  const tail = scenario({ legs, start: '2026-11-16', end: '2026-11-17', startSpot: 25400, vol: 0.15, lotSize: 65, slippage: 0.5, series: hist.observations });
  assert.deepEqual(tail.rows.map((r) => r.spotSource), ['observed', 'observed']);
});

const { reanchorLegs, generateWeeklyExpiries, resolveTradeLegExpiry, nextUniqueName } = require('./backtest-core.js');

test('reanchorLegs keeps each leg offset from the old anchor on the 50-pt grid', () => {
  const workbench = [
    { action: 'SELL', type: 'PE', strike: 25100, qty: 1, entryPrice: 16 },
    { action: 'BUY', type: 'PE', strike: 24500, qty: 1, entryPrice: 1.95 },
    { action: 'SELL', type: 'CE', strike: 26100, qty: 1, entryPrice: 25.7 },
    { action: 'BUY', type: 'CE', strike: 26700, qty: 1, entryPrice: 4.8 }
  ];
  const moved = reanchorLegs(workbench, 25600, 23599.2);
  // ATM of 23599.2 rounds to 23600; offsets -500/-1100/+500/+1100 preserved.
  assert.deepEqual(moved.map((l) => l.strike), [23100, 22500, 24100, 24700]);
  assert.ok(moved.every((l) => l.entryPrice === null), 'entry prices cleared for re-pricing');
  assert.deepEqual(workbench.map((l) => l.strike), [25100, 24500, 26100, 26700], 'input legs not mutated');
  assert.deepEqual(reanchorLegs(workbench, 25600, 25607.2).map((l) => l.strike), [25100, 24500, 26100, 26700], 'same-spot re-anchor is a no-op');
});

// Fix round 5 Dec 2026: a saved paper trade's leg must be priced at the
// trade's own expiry, never at the builder's current main expiry (which
// resets to nearest on reload — a 25-Jan-2027 condor was re-priced at the
// 08-Dec chain and showed a phantom ₹11,752 profit).
test('resolveTradeLegExpiry prefers the leg, then the trade, then the main expiry', () => {
  assert.equal(resolveTradeLegExpiry(null, '25-Jan-2027', '08-Dec-2026'), '25-Jan-2027', 'trade expiry beats main expiry');
  assert.equal(resolveTradeLegExpiry('08-Dec-2026', '25-Jan-2027', '08-Dec-2026'), '08-Dec-2026', 'an explicit per-leg expiry (calendar) still wins');
  assert.equal(resolveTradeLegExpiry(null, null, '08-Dec-2026'), '08-Dec-2026', 'no trade expiry falls back to main');
  assert.equal(resolveTradeLegExpiry(null, null, null), '', 'nothing set resolves to empty');
  assert.equal(resolveTradeLegExpiry(undefined, '25-Jan-2027', '08-Dec-2026'), '25-Jan-2027', 'undefined leg expiry is the same as null');
});

// Fix round 5 Dec 2026: Sync from Builder must carry the builder's current
// legs re-based to the replay start-date spot (reanchorLegs), so the
// Wide Iron Condor built at ATM 25,700 replays at the 1 Sep 2026 ATM
// (24,055.80) with its ±1000/±1500 offsets intact, not as far-away strikes.
test('sync payload re-anchors the condor offsets to the replay start spot', () => {
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24700, qty: 1 },
    { action: 'BUY', type: 'PE', strike: 24200, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 1 }
  ];
  const anchored = reanchorLegs(condor, 25700, 24055.80);
  assert.deepEqual(anchored.map((l) => l.strike), [23050, 22550, 25050, 25550], 'offsets -1000/-1500/+1000/+1500 kept around the 24,050 ATM');
  assert.ok(anchored.every((l) => l.entryPrice === null), 'entry prices cleared for re-pricing at the start date');
});

// Fix round 5 Dec 2026: Save Strategy no longer asks for a name with a
// blocking prompt() (a dismissed prompt silently aborted the save); it
// saves under the template name, de-duplicated here.
test('nextUniqueName de-duplicates saved strategy names', () => {
  assert.equal(nextUniqueName([], 'Long Range Wide Iron Condor ±1000/±1500'), 'Long Range Wide Iron Condor ±1000/±1500');
  assert.equal(nextUniqueName(['Long Range Wide Iron Condor ±1000/±1500'], 'Long Range Wide Iron Condor ±1000/±1500'), 'Long Range Wide Iron Condor ±1000/±1500 (2)');
  assert.equal(nextUniqueName(['X', 'X (2)'], 'X'), 'X (3)');
  assert.equal(nextUniqueName(null, ''), 'Custom Paper Strategy');
});

test('generateWeeklyExpiries returns every weekly Tuesday, including 1st-of-month expiries', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const list = generateWeeklyExpiries('2025-01-08', '2026-11-17');
  assert.ok(list.length > 90, `expected ~97 weekly expiries, got ${list.length}`);
  assert.ok(list.every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 2), 'all Tuesdays');
  assert.ok(list.includes('2025-04-01'), 'Apr 1 2025 (Tuesday 1st) must not be skipped');
  assert.ok(list.includes('2025-07-01'), 'Jul 1 2025 (Tuesday 1st) must not be skipped');
  // The CSV is a living file now (daily cron appends observed closes), so it may
  // hold expiries past this function's end date — compare only inside the range.
  assert.deepEqual(list, hist.expiries.filter((e) => e >= '2025-01-08' && e <= '2026-11-17'), 'matches the CSV weekly expiries');
  assert.deepEqual(generateWeeklyExpiries('2025-03-03', '2025-03-03'), []);
  assert.deepEqual(generateWeeklyExpiries('not-a-date', '2025-03-03'), []);
});

test('re-anchored 2025 scenario prices the strategy at the past date ATM, not today strikes', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const workbenchAbs = [
    { action: 'SELL', type: 'PE', strike: 25100, qty: 1 }, { action: 'BUY', type: 'PE', strike: 24500, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26100, qty: 1 }, { action: 'BUY', type: 'CE', strike: 26700, qty: 1 }
  ];
  const startObs = spotOnOrBefore(hist.observations, '2025-02-03');
  const anchored = reanchorLegs(workbenchAbs, 25600, startObs.spot);
  const base = { start: '2025-02-03', end: '2025-03-03', startSpot: startObs.spot, vol: 0.15, lotSize: 65, slippage: 0.5, series: hist.observations, repriceEntry: true };
  const absRes = scenario({ ...base, legs: workbenchAbs });
  const anchRes = scenario({ ...base, legs: anchored });
  // Absolute strikes at a 23.6k spot: the short 25100 PE is deep ITM (~₹1,400).
  assert.ok(absRes.rows[0].legsData[0].entryPrice > 1000, `absolute short PE entry ${absRes.rows[0].legsData[0].entryPrice}`);
  // Re-anchored: the same leg sits 500 pts below the 23.6k ATM (~₹190).
  assert.ok(anchRes.rows[0].legsData[0].entryPrice < 300, `anchored short PE entry ${anchRes.rows[0].legsData[0].entryPrice}`);
  for (const res of [absRes, anchRes]) {
    assert.ok(res.rows.length > 0);
    assert.ok(res.rows.every((r) => Number.isFinite(r.cumNetPnl) && r.legsData.every((l) => Number.isFinite(l.currentPrice))));
    assert.ok(Number.isFinite(res.rows.at(-1).cumNetPnl));
  }
  assert.notEqual(Math.round(absRes.rows.at(-1).cumNetPnl), Math.round(anchRes.rows.at(-1).cumNetPnl), 'anchoring changes the backtest');
});

test('scenario runs clean in 2025 and 2026 windows, including the year boundary', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const legs = [{ action: 'SELL', type: 'CE', strike: 23600, qty: 1 }, { action: 'SELL', type: 'PE', strike: 23600, qty: 1 }];
  const windows = [
    ['2025-02-03', '2025-03-03'], ['2025-06-25', '2025-08-06'], ['2025-11-03', '2025-12-01'],
    ['2026-01-05', '2026-02-02'], ['2026-03-31', '2026-04-07'], ['2026-10-16', '2026-11-17'],
    ['2025-12-29', '2026-01-06']
  ];
  for (const [start, end] of windows) {
    const res = scenario({ legs, start, end, startSpot: 25000, vol: 0.15, lotSize: 65, slippage: 0.5, series: hist.observations, repriceEntry: true });
    assert.ok(res.rows.length >= 2, `${start} rows`);
    // Labels follow the CSV source column: every trading day is observed
    // (dense real NSE closes); a weekday with no row is a market holiday
    // and carries the previous close forward. Never interpolated inside
    // the series.
    assert.ok(res.rows.every((r) => r.spotSource === 'observed' || r.spotSource === 'carried-forward'), `${start} sources: ${[...new Set(res.rows.map((r) => r.spotSource))].join(',')}`);
    assert.ok(res.rows.every((r) => Number.isFinite(r.cumNetPnl) && Number.isFinite(r.spot)), `${start} finite`);
    assert.ok(Number.isFinite(res.rows.at(-1).cumNetPnl), `${start} final finite`);
  }
});

test('historicalTrades and rollingTrades agree to the rupee on identical legs', () => {
  const fs = require('node:fs');
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'));
  const cases = [
    ['short_straddle', [['SELL', 'CE', 0, 1], ['SELL', 'PE', 0, 1]]],
    ['bull_call_spread', [['BUY', 'CE', 0, 1], ['SELL', 'CE', 200, 1]]],
    ['iron_condor', [['SELL', 'CE', 400, 1], ['BUY', 'CE', 800, 1], ['SELL', 'PE', -400, 1], ['BUY', 'PE', -800, 1]]],
    ['short_put', [['SELL', 'PE', 0, 1]]]
  ];
  for (const [strategy, legs] of cases) {
    const a = historicalTrades(hist, { strategy });
    const b = rollingTrades(hist, legs);
    assert.equal(a.length, b.trades.length, `${strategy} trade count`);
    a.forEach((trade, i) => {
      assert.ok(Math.abs(trade.netPnl - b.trades[i].netPnl) < 0.01, `${strategy} trade ${i}: ${trade.netPnl} vs ${b.trades[i].netPnl}`);
    });
    assert.ok(Math.abs(a.reduce((t, x) => t + x.netPnl, 0) - b.totalNet) < 0.01, `${strategy} total`);
  }
});

// ── Round 4 regression tests ──

test('M2: a holiday expiry settles at the previous close instead of being skipped', () => {
  // No observation on the expiry day itself (Friday 2027-01-15 is a
  // holiday); the previous close (Thu 2027-01-14) is the settlement.
  const series = parseCsv('Date,Spot\n2027-01-11,24500\n2027-01-12,24600\n2027-01-13,24700\n2027-01-14,24800').observations;
  const trade = historicalTrade(series, '2027-01-15', 4, 0);
  assert.ok(trade, 'holiday expiry still trades');
  assert.equal(trade.exit.iso, '2027-01-14', 'exit settles at the previous close');
  assert.equal(trade.exit.spot, 24800);
  assert.equal(trade.entry.iso, '2027-01-11');
  // And the trade-count functions include the holiday expiry too.
  const hist = parseCsv([
    'Expiry Date,Date,Underlying Value,CE IV',
    '15-Jan-2027,04/01/2027,"24,000",12',
    '15-Jan-2027,05/01/2027,"24,100",12',
    '15-Jan-2027,06/01/2027,"24,200",12',
    '15-Jan-2027,07/01/2027,"24,300",12',
    '15-Jan-2027,08/01/2027,"24,400",12',
    '15-Jan-2027,11/01/2027,"24,500",12',
    '15-Jan-2027,12/01/2027,"24,600",12',
    '15-Jan-2027,13/01/2027,"24,700",12',
    '15-Jan-2027,14/01/2027,"24,800",12',
  ].join('\n'));
  assert.deepEqual(hist.expiries, ['2027-01-15']);
  const trades = historicalTrades(hist, { strategy: 'short_straddle' });
  assert.equal(trades.length, 1, 'holiday expiry is included, not skipped');
  assert.equal(trades[0].expiry, '2027-01-15');
  const rolled = rollingTrades(hist, [['SELL', 'CE', 0, 1], ['SELL', 'PE', 0, 1]]);
  assert.equal(rolled.trades.length, 1, 'rollingTrades includes it too');
});

test('M6: quotesFromSnapshots skips a stale 0 LTP where the leg has intrinsic value', () => {
  const snap = {
    date: '2026-12-04', expiry: '2026-12-08', spot: 25699,
    strikes: [
      { strike: 22050, ceLtp: 0, peLtp: 5 },       // deep-ITM CE: 0 is stale, skipped; OTM PE 5 kept
      { strike: 26000, ceLtp: 0, peLtp: 0 },       // OTM CE 0 kept (worthless); ITM PE (₹301 intrinsic) 0 is stale, skipped
      { strike: 25000, ceLtp: 123.45, peLtp: 0 },  // ITM CE nonzero kept; OTM PE 0 kept (worthless)
      { strike: 24000, ceLtp: 5, peLtp: 0 },       // ITM CE 5 kept; OTM PE 0 kept (worthless)
    ],
  };
  const q = quotesFromSnapshots(snap);
  assert.equal(q['2026-12-04|2026-12-08|CE|22050'], undefined, 'stale 0 on an ITM call is not stored');
  assert.equal(q['2026-12-04|2026-12-08|PE|22050'], 5);
  assert.equal(q['2026-12-04|2026-12-08|CE|26000'], 0, '0 kept for a worthless call');
  assert.equal(q['2026-12-04|2026-12-08|PE|26000'], undefined, 'stale 0 on an ITM put is not stored');
  assert.equal(q['2026-12-04|2026-12-08|CE|25000'], 123.45);
  assert.equal(q['2026-12-04|2026-12-08|PE|25000'], 0);
  assert.equal(q['2026-12-04|2026-12-08|CE|24000'], 5);
  assert.equal(q['2026-12-04|2026-12-08|PE|24000'], 0);
});

test('L1: a CSV row labelled carried flows to scenario spotSource carried', () => {
  const hist = parseCsv([
    'Date,Spot,Source',
    '2027-01-04,24000,observed',
    '2027-01-05,24100,carried',
  ].join('\n'));
  assert.equal(hist.observations[1].source, 'carried');
  const res = scenario({ legs: config.legs, start: '2027-01-04', end: '2027-01-05', startSpot: 24000, vol: 0.15, lotSize: 65, slippage: 0, series: hist.observations });
  assert.deepEqual(res.rows.map((r) => r.spotSource), ['observed', 'carried']);
});
