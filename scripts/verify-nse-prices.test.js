const test = require('node:test')
const assert = require('node:assert/strict')
const { compareDay, parseIndexClose, savedDays } = require('./verify-nse-prices')

test('compareDay finds changed, missing and extra closes', () => {
  const quote = (strike, close) => ({ expiry: '2027-01-28', strike, type: 'CE', close })
  const closes = new Map([
    ['2027-01-28|26000|CE', 10],
    ['2027-01-28|26100|CE', 8],
    ['2027-01-28|26200|CE', 6],
  ])
  const r = compareDay(
    { closes },
    { quotes: [quote(26000, 10), quote(26100, 8.05), quote(26300, 4)] }
  )
  assert.equal(r.same, 1)
  assert.deepEqual(r.wrong, ['2027-01-28|26100|CE saved 8 NSE 8.05'])
  assert.deepEqual(r.notInNse, ['2027-01-28|26200|CE'])
  assert.deepEqual(r.notSaved, ['2027-01-28|26300|CE'])
})

test('parseIndexClose reads NIFTY 50 only', () => {
  const csv =
    'Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value\n' +
    'Nifty Next 50,01-01-2027,1,1,1,65000\nNifty 50,01-01-2027,25300,25350,25200,25275.5\n'
  assert.equal(parseIndexClose(csv), 25275.5)
  assert.equal(parseIndexClose('Index Name,Closing Index Value\n'), null)
})

test('savedDays reads the saved history', () => {
  const day = savedDays().get('2026-12-31')
  assert.equal(day.spot, 25309.9)
  assert.ok(day.closes.size > 500)
})
