'use strict';

const path = require('node:path');
const P = require(path.join(__dirname, '..', 'payoff-math.js'));
const T = require(process.argv[2] || path.join(__dirname, 'templates-snapshot.json'));

const LOT = Number(process.env.NIFTY_AUDIT_LOT_SIZE || P.CONFIG.LOT_SIZE);
const SPOT = Number(process.env.NIFTY_AUDIT_SPOT || P.CONFIG.FALLBACK_SPOT);
const DAYS = Number(process.env.NIFTY_AUDIT_DAYS || 30);
const VOL = Number(process.env.NIFTY_AUDIT_IV || P.CONFIG.DEFAULT_IV);
const ATM = Math.round(SPOT / P.CONFIG.STRIKE_STEP) * P.CONFIG.STRIKE_STEP;

if (!Array.isArray(T)) throw new TypeError('Template input must be a JSON array.');
for (const [name, value] of Object.entries({ LOT, SPOT, DAYS, VOL })) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a finite positive number.`);
}

function independentTailCheck(legs) {
  const pnl = (spot) => legs.reduce((sum, leg) => {
    const intrinsic = leg.type === 'CE'
      ? Math.max(0, spot - leg.strike)
      : Math.max(0, leg.strike - spot);
    const signed = leg.action === 'BUY' ? 1 : -1;
    return sum + signed * leg.qty * LOT * (intrinsic - leg.entryPrice);
  }, 0);
  const highTail = pnl(1_000_000) - pnl(999_000);
  const lowTail = pnl(0) - pnl(1_000);
  const epsilon = 1e-3;
  return {
    unlimitedProfit: highTail > epsilon || lowTail > epsilon,
    unlimitedLoss: highTail < -epsilon || lowTail < -epsilon
  };
}

const rows = [];
const failures = [];
for (const [index, template] of T.entries()) {
  const name = String(template && template.name || `Template #${index + 1}`);
  const rawLegs = template && template.legs;
  if (!Array.isArray(rawLegs) || rawLegs.length === 0) {
    failures.push({ strategy: name, issue: 'NO LEGS' });
    rows.push({ strategy: name, legs: 0, status: 'NO LEGS' });
    continue;
  }

  const malformed = [];
  const legs = rawLegs.map((tuple, legIndex) => {
    if (!Array.isArray(tuple) || tuple.length < 4) {
      malformed.push(`leg ${legIndex + 1}: expected [action,type,offset,qty]`);
      return null;
    }
    const [action, type, offset, qty] = tuple;
    if (!['BUY', 'SELL'].includes(action)) malformed.push(`leg ${legIndex + 1}: invalid action`);
    if (!['CE', 'PE'].includes(type)) malformed.push(`leg ${legIndex + 1}: invalid option type`);
    if (!Number.isFinite(Number(offset))) malformed.push(`leg ${legIndex + 1}: invalid strike offset`);
    if (!Number.isFinite(Number(qty)) || Number(qty) <= 0) malformed.push(`leg ${legIndex + 1}: quantity must be positive`);
    if (!['BUY', 'SELL'].includes(action) || !['CE', 'PE'].includes(type)
      || !Number.isFinite(Number(offset)) || !Number.isFinite(Number(qty)) || Number(qty) <= 0) return null;
    const strike = ATM + Number(offset);
    const entryPrice = P.optionModelPrice(type, SPOT, strike, DAYS / 365, VOL, P.CONFIG.RISK_FREE_RATE);
    if (!Number.isFinite(entryPrice) || entryPrice < 0) malformed.push(`leg ${legIndex + 1}: model entry price unavailable`);
    return { action, type, strike, qty: Number(qty), entryPrice };
  });

  if (malformed.length || legs.some((leg) => !leg)) {
    failures.push({ strategy: name, issue: malformed.join('; ') || 'MALFORMED LEG' });
    rows.push({ strategy: name, legs: rawLegs.length, status: 'INVALID INPUT', issues: malformed.join('; ') });
    continue;
  }

  const validation = P.validateStrategy(legs, SPOT, LOT);
  const stats = P.computePayoffStats({ legs, lotSize: LOT, spot: SPOT, years: DAYS / 365, vol: VOL });
  const tail = independentTailCheck(legs);
  const netPremium = legs.reduce((sum, leg) =>
    sum + (leg.action === 'SELL' ? 1 : -1) * leg.qty * leg.entryPrice * LOT, 0);
  const tailAgrees = (stats.maxProfit === null) === tail.unlimitedProfit
    && (stats.maxLoss === null) === tail.unlimitedLoss;
  const issues = [...validation.errors];
  if (stats.incomplete) issues.push('payoff statistics incomplete');
  if (!tailAgrees) issues.push('independent tail check mismatch');

  if (issues.length) failures.push({ strategy: name, issue: issues.join('; ') });
  rows.push({
    strategy: name,
    legs: legs.length,
    netPremium: Math.round(netPremium),
    maxProfit: stats.maxProfit === null ? 'UNLIMITED' : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss === null ? 'UNLIMITED' : Math.round(stats.maxLoss),
    breakevens: stats.breakevens.map((value) => Math.round(value)).join('/') || '-',
    riskScore: validation.riskScore,
    warnings: validation.warnings.length,
    tailCheck: tailAgrees ? 'PASS' : 'FAIL',
    status: issues.length ? 'FAIL' : 'PASS',
    issues: issues.join('; ')
  });
}

console.log(`Strategy template audit | spot=${SPOT} | lot=${LOT} | days=${DAYS} | IV=${VOL}`);
console.table(rows);
console.log(`Audited: ${rows.length} | Passed: ${rows.length - failures.length} | Failed: ${failures.length}`);
if (failures.length) {
  console.error('Strategy audit failures:', failures);
  process.exitCode = 1;
}
