'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const P = require('./payoff-math.js')

const NOW = new Date('2026-12-31T17:16:00Z') // 22:46 IST
const snap = (over) => ({
  date: '2026-12-31',
  spot: 25309.9,
  expiry: '2027-01-05',
  strikes: [
    { strike: 25300, ceLtp: 111.8, ceIv: 7.89, peLtp: 143, peIv: 13.54 },
    { strike: 23350, ceLtp: 0, ceIv: 0, peLtp: 0.9, peIv: 26.21 },
    { strike: 99999, ceLtp: 0, ceIv: 0, peLtp: 0, peIv: 0 },
  ],
  ...over,
})

test('chainFromSnapshot keeps real quotes and leaves missing data absent', () => {
  const { records } = P.chainFromSnapshot(snap(), NOW)
  assert.equal(records.underlyingValue, 25309.9)
  assert.equal(records.timestamp, '31-Dec-2026')
  assert.equal(records.expiryDates.length, 10)
  assert.deepEqual(records.expiryDates.slice(0, 3), ['05-Jan-2027', '12-Jan-2027', '19-Jan-2027'])
  assert.ok(
    records.data.every((r) => r.expiryDate === '05-Jan-2027'),
    'quotes: one expiry only'
  )
  assert.equal(records.data.length, 2, 'a strike with no traded price is dropped')
  assert.deepEqual(records.data[0].CE, { lastPrice: 111.8, impliedVolatility: 7.89 })
  assert.equal(records.data[1].CE, undefined, 'an untraded side is not a zero price')
  assert.ok(!('openInterest' in records.data[0].CE))
})

test('a holiday-shifted Monday expiry is not followed by its own Tuesday', () => {
  const { records } = P.chainFromSnapshot(snap({ expiry: '2027-01-25' }), NOW)
  assert.deepEqual(records.expiryDates.slice(0, 2), ['25-Jan-2027', '02-Feb-2027'])
})

test('a snapshot can never be labelled live, even during market hours that day', () => {
  for (const iso of ['2026-12-31T03:46:00Z', '2026-12-31T06:00:00Z', '2026-12-31T09:59:00Z']) {
    const chain = P.chainFromSnapshot(snap(), new Date(iso))
    assert.equal(P.chainFreshness105(chain, new Date(iso)).stale, true, iso)
  }
})

test('chainFromSnapshot rejects expired, future and malformed snapshots', () => {
  assert.equal(P.chainFromSnapshot(snap(), new Date('2027-01-06T06:00:00Z')), null)
  assert.equal(P.chainFromSnapshot(snap({ date: '2027-01-02' }), NOW), null)
  assert.equal(P.chainFromSnapshot(snap({ spot: 0 }), NOW), null)
  assert.equal(P.chainFromSnapshot(snap({ strikes: null }), NOW), null)
  assert.equal(P.chainFromSnapshot(snap({ expiry: '05-Jan-2027' }), NOW), null)
  assert.equal(P.chainFromSnapshot(null, NOW), null)
})
