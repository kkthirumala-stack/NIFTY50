'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { freeRecommend, recommend, validOpenAIBase } = require('./ai');

test('free AI recommendations align strikes to the supplied spot', () => {
  const result = freeRecommend({
    view: 'bullish',
    capital: 50000,
    risk: 'medium',
    iv: 14,
    spot: 24737,
    lotSize: 75,
    dte: 7,
  });

  const strikes = result.legs.map((leg) => leg.strike);
  assert.ok(strikes.includes(24750));
  assert.ok(strikes.every((strike) => Number.isInteger(strike) && strike % 50 === 0));
});

test('neutral recommendation uses spot-aligned 50-point strikes', () => {
  const result = freeRecommend({
    view: 'neutral',
    capital: 50000,
    risk: 'low',
    iv: 22,
    spot: 25321,
    lotSize: 75,
    dte: 7,
  });

  assert.ok(result.legs.every((leg) => leg.strike % 50 === 0));
  assert.ok(result.legs.every((leg) => leg.strike > 0));
});

test('all rule-based directional templates use finite risk values', () => {
  for (const iv of [10, 14, 22]) {
    for (const view of ['bullish', 'bearish', 'neutral', 'volatile']) {
      const result = freeRecommend({
        view,
        capital: 50000,
        risk: 'medium',
        iv,
        spot: 25321,
        lotSize: 75,
        dte: 7,
      });
      assert.ok(Number.isFinite(result.maxRisk));
      assert.ok(result.legs.every((leg) => Number.isFinite(leg.strike)));
    }
  }
});

test('validOpenAIBase validates OpenAI-compatible base URLs safely', () => {
  assert.equal(validOpenAIBase('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(validOpenAIBase('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1');
  assert.equal(validOpenAIBase('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  assert.equal(validOpenAIBase('ftp:' + '//localhost:1234/v1'), null);
  assert.equal(validOpenAIBase('https:' + '//u:p@localhost:1234/v1'), null);
  assert.equal(validOpenAIBase('not-a-url'), null);
});

test('recommend falls back to free engine when OPENAI_BASE_URL is invalid', async () => {
  const result = await recommend(
    { view: 'bullish', capital: 50000, risk: 'medium', iv: 14, spot: 25000, lotSize: 75, dte: 7 },
    { apiKey: 'test-key', baseUrl: 'https:' + '//u:p@localhost:1234/v1' }
  );
  assert.equal(result.mode, 'free-rule-based');
  assert.ok(Array.isArray(result.legs) && result.legs.length > 0);
});
