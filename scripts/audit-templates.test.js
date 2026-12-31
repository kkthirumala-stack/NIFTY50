'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const auditScript = path.join(__dirname, 'audit-templates.js')

function runAudit(templates) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-template-audit-'))
  const file = path.join(dir, 'templates.json')
  fs.writeFileSync(file, JSON.stringify(templates))
  try {
    return spawnSync(process.execPath, [auditScript, file], {
      encoding: 'utf8',
      env: { ...process.env, NIFTY_AUDIT_SPOT: '24000', NIFTY_AUDIT_LOT_SIZE: '65' },
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('template audit passes a defined-risk bull call spread', () => {
  const result = runAudit([
    {
      name: 'Bull call spread',
      legs: [
        ['BUY', 'CE', 0, 1],
        ['SELL', 'CE', 200, 1],
      ],
    },
  ])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /Failed: 0/)
})

test('template audit rejects a naked short call without an explicit risk disclosure', () => {
  const result = runAudit([
    {
      name: 'Naked short call',
      legs: [['SELL', 'CE', 200, 1]],
    },
  ])
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout + result.stderr, /Naked Call sell/)
})

test('template audit reports an explicitly disclosed naked short call as risk review', () => {
  const result = runAudit([
    {
      name: 'Disclosed naked short call',
      risk: 'Unlimited',
      legs: [['SELL', 'CE', 200, 1]],
    },
  ])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /RISK REVIEW/)
  assert.match(result.stderr, /unlimited-risk labels/)
})

test('template audit treats a naked short put as bounded downside risk', () => {
  const result = runAudit([
    {
      name: 'Naked short put',
      risk: 'Defined',
      legs: [['SELL', 'PE', -200, 1]],
    },
  ])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /PASS/)
  assert.doesNotMatch(result.stdout, /maxLoss.*UNLIMITED/)
})

test('template audit retains conservative unlimited-risk labels for bounded static payoffs', () => {
  const result = runAudit([
    {
      name: 'Weekly hedge with operational roll risk',
      risk: 'Unlimited',
      legs: [
        ['BUY', 'CE', 0, 1],
        ['SELL', 'CE', 200, 1],
      ],
    },
  ])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /RISK REVIEW/)
  assert.match(result.stdout, /static payoff tail is bounded/)
})

test('template audit identifies dynamic builders without inventing static legs', () => {
  const result = runAudit([
    {
      name: 'Call OI anchored builder',
      dynamicKind: 'call-oi',
      legs: null,
    },
  ])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /DYNAMIC REVIEW/)
  assert.match(result.stderr, /Dynamic strategies/)
})

test('template audit fails malformed and empty strategies', () => {
  const result = runAudit([
    { name: 'Empty', legs: [] },
    { name: 'Bad quantity', legs: [['BUY', 'PE', -100, 0]] },
  ])
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, /NO LEGS/)
  assert.match(result.stdout + result.stderr, /quantity must be positive/)
})
