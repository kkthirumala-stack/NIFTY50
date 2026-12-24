'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const auditScript = path.join(__dirname, 'audit-templates.js');

function runAudit(templates) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-template-audit-'));
  const file = path.join(dir, 'templates.json');
  fs.writeFileSync(file, JSON.stringify(templates));
  try {
    return spawnSync(process.execPath, [auditScript, file], {
      encoding: 'utf8',
      env: { ...process.env, NIFTY_AUDIT_SPOT: '24000', NIFTY_AUDIT_LOT_SIZE: '65' }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('template audit passes a defined-risk bull call spread', () => {
  const result = runAudit([{
    name: 'Bull call spread',
    legs: [['BUY', 'CE', 0, 1], ['SELL', 'CE', 200, 1]]
  }]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Passed: 1 \| Failed: 0/);
});

test('template audit fails a naked short call', () => {
  const result = runAudit([{
    name: 'Naked short call',
    legs: [['SELL', 'CE', 200, 1]]
  }]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout + result.stderr, /Naked Call sell/);
});

test('template audit fails malformed and empty strategies', () => {
  const result = runAudit([
    { name: 'Empty', legs: [] },
    { name: 'Bad quantity', legs: [['BUY', 'PE', -100, 0]] }
  ]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /NO LEGS/);
  assert.match(result.stdout + result.stderr, /quantity must be positive/);
});
