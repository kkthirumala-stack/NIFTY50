'use strict'

const path = require('node:path')
const P = require(path.join(__dirname, '..', 'payoff-math.js'))
const T = require(process.argv[2] || path.join(__dirname, 'templates-snapshot.json'))

const LOT = Number(process.env.NIFTY_AUDIT_LOT_SIZE || P.CONFIG.LOT_SIZE)
const SPOT = Number(process.env.NIFTY_AUDIT_SPOT || P.CONFIG.FALLBACK_SPOT)
const DAYS = Number(process.env.NIFTY_AUDIT_DAYS || 30)
const VOL = Number(process.env.NIFTY_AUDIT_IV || P.CONFIG.DEFAULT_IV)

if (!Array.isArray(T)) throw new TypeError('Template input must be a JSON array.')
for (const [name, value] of Object.entries({ LOT, SPOT, DAYS, VOL })) {
  if (!Number.isFinite(value) || value <= 0)
    throw new RangeError(`${name} must be a finite positive number.`)
}

function independentTailCheck(legs, lotSize = LOT) {
  const pnl = (spot) =>
    legs.reduce((sum, leg) => {
      const intrinsic =
        leg.type === 'CE' ? Math.max(0, spot - leg.strike) : Math.max(0, leg.strike - spot)
      const signed = leg.action === 'BUY' ? 1 : -1
      return sum + signed * leg.qty * lotSize * (intrinsic - leg.entryPrice)
    }, 0)
  const highTail = pnl(1_000_000) - pnl(999_000)
  const epsilon = 1e-3
  // Option spot cannot fall below zero. A short put therefore has a large
  // but finite maximum loss at S=0; only the high-price call tail can be
  // mathematically unbounded for vanilla CE/PE legs.
  return {
    unlimitedProfit: highTail > epsilon,
    unlimitedLoss: highTail < -epsilon,
  }
}

const rows = []
const failures = []
let riskReviews = 0
let dynamicReviews = 0

for (const [index, template] of T.entries()) {
  const name = String((template && template.name) || `Template #${index + 1}`)
  const rawLegs = template && template.legs
  if (!Array.isArray(rawLegs) || rawLegs.length === 0) {
    if (template && template.dynamicKind) {
      dynamicReviews++
      rows.push({
        strategy: name,
        legs: 0,
        declaredRisk: template.risk || 'UNSPECIFIED',
        status: 'DYNAMIC REVIEW',
        issues: template.dynamicKind,
      })
    } else {
      failures.push({ strategy: name, issue: 'NO STATIC LEGS OR DYNAMIC BUILDER DECLARATION' })
      rows.push({ strategy: name, legs: 0, status: 'NO LEGS' })
    }
    continue
  }

  const strategySpot =
    Number.isFinite(Number(template.spot)) && Number(template.spot) > 0
      ? Number(template.spot)
      : SPOT
  const strategyDays =
    Number.isFinite(Number(template.days)) && Number(template.days) > 0
      ? Number(template.days)
      : DAYS
  const strategyVol =
    Number.isFinite(Number(template.iv)) && Number(template.iv) > 0 ? Number(template.iv) : VOL
  const strategyLot =
    Number.isFinite(Number(template.lotSize)) && Number(template.lotSize) > 0
      ? Number(template.lotSize)
      : LOT
  const strategyAtm = Math.round(strategySpot / P.CONFIG.STRIKE_STEP) * P.CONFIG.STRIKE_STEP

  const malformed = []
  const legs = rawLegs.map((tuple, legIndex) => {
    if (!Array.isArray(tuple) || tuple.length < 4) {
      malformed.push(`leg ${legIndex + 1}: expected [action,type,offset,qty]`)
      return null
    }
    const [action, type, offset, qty] = tuple
    if (!['BUY', 'SELL'].includes(action)) malformed.push(`leg ${legIndex + 1}: invalid action`)
    if (!['CE', 'PE'].includes(type)) malformed.push(`leg ${legIndex + 1}: invalid option type`)
    if (!Number.isFinite(Number(offset)))
      malformed.push(`leg ${legIndex + 1}: invalid strike offset`)
    if (!Number.isFinite(Number(qty)) || Number(qty) <= 0)
      malformed.push(`leg ${legIndex + 1}: quantity must be positive`)
    if (
      !['BUY', 'SELL'].includes(action) ||
      !['CE', 'PE'].includes(type) ||
      !Number.isFinite(Number(offset)) ||
      !Number.isFinite(Number(qty)) ||
      Number(qty) <= 0
    )
      return null
    const strike = strategyAtm + Number(offset)
    const entryPrice = P.optionModelPrice(
      type,
      strategySpot,
      strike,
      strategyDays / 365,
      strategyVol,
      P.CONFIG.RISK_FREE_RATE
    )
    if (!Number.isFinite(entryPrice) || entryPrice < 0)
      malformed.push(`leg ${legIndex + 1}: model entry price unavailable`)
    return { action, type, strike, qty: Number(qty), entryPrice }
  })

  if (malformed.length || legs.some((leg) => !leg)) {
    failures.push({ strategy: name, issue: malformed.join('; ') || 'MALFORMED LEG' })
    rows.push({
      strategy: name,
      legs: rawLegs.length,
      status: 'INVALID INPUT',
      issues: malformed.join('; '),
    })
    continue
  }

  const validation = P.validateStrategy(legs, strategySpot, strategyLot)
  const stats = P.computePayoffStats({
    legs,
    lotSize: strategyLot,
    spot: strategySpot,
    years: strategyDays / 365,
    vol: strategyVol,
  })
  const tail = independentTailCheck(legs, strategyLot)
  const netPremium = legs.reduce(
    (sum, leg) => sum + (leg.action === 'SELL' ? 1 : -1) * leg.qty * leg.entryPrice * strategyLot,
    0
  )
  const tailAgrees =
    (stats.maxProfit === null) === tail.unlimitedProfit &&
    (stats.maxLoss === null) === tail.unlimitedLoss
  const declaredUnlimited = String(template.risk || '').toLowerCase() === 'unlimited'
  const nakedCallErrors = validation.errors.filter((issue) => /naked call sell/i.test(issue))
  const issues = validation.errors.filter((issue) => !/naked call sell/i.test(issue))

  if (tail.unlimitedLoss && !declaredUnlimited) {
    issues.push('unlimited max loss is not disclosed by template risk metadata')
  }
  const riskNotes = []
  if (declaredUnlimited && !tail.unlimitedLoss) {
    // A conservative risk label can include path-dependent or operational
    // exposure (for example, a weekly hedge that must be rolled). Do not
    // downgrade that disclosure based on a static same-expiry payoff alone.
    riskNotes.push(
      'unlimited-risk label is conservative or path-dependent; static payoff tail is bounded'
    )
  }
  if (nakedCallErrors.length && !declaredUnlimited) {
    issues.push(...nakedCallErrors)
  }
  if (stats.incomplete) issues.push('payoff statistics incomplete')
  if (!tailAgrees) issues.push('independent tail check mismatch')

  const riskAcknowledged = declaredUnlimited && (tail.unlimitedLoss || riskNotes.length > 0)
  if (riskAcknowledged) riskReviews++
  if (issues.length) failures.push({ strategy: name, issue: issues.join('; ') })

  rows.push({
    strategy: name,
    group: template.group || '-',
    spot: strategySpot,
    days: strategyDays,
    iv: strategyVol,
    lotSize: strategyLot,
    legs: legs.length,
    netPremium: Math.round(netPremium),
    maxProfit: stats.maxProfit === null ? 'UNLIMITED' : Math.round(stats.maxProfit),
    maxLoss: stats.maxLoss === null ? 'UNLIMITED' : Math.round(stats.maxLoss),
    breakevens: stats.breakevens.map((value) => Math.round(value)).join('/') || '-',
    declaredRisk: template.risk || 'UNSPECIFIED',
    riskScore: validation.riskScore,
    warnings: validation.warnings.length,
    tailCheck: tailAgrees ? 'PASS' : 'FAIL',
    status: issues.length ? 'FAIL' : riskAcknowledged ? 'RISK REVIEW' : 'PASS',
    issues: issues.join('; '),
    riskNotes: riskNotes.join('; '),
  })
}

console.log(
  `Strategy audit | sourceCount=${T.length} | spot=${SPOT} | lot=${LOT} | days=${DAYS} | IV=${VOL}`
)
console.table(rows)
console.log(
  `Audited: ${rows.length} | Risk reviews: ${riskReviews} | Dynamic reviews: ${dynamicReviews} | Failed: ${failures.length}`
)
if (riskReviews) {
  console.warn(
    'Risk review required: unlimited-risk labels and/or payoff tails require explicit review; these strategies are not classified as defined-risk.'
  )
}
if (dynamicReviews) {
  console.warn(
    'Dynamic strategies are identified but require runtime-generated-leg tests for complete payoff verification.'
  )
}
if (failures.length) {
  console.error('Strategy audit failures:', failures)
  process.exitCode = 1
}
