'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { reviewScreenshots } = require('../../gemini-layout-review');

const screenshots = [
  { label: 'Strategy Builder', mimeType: 'image/png', data: 'AQID' },
  { label: 'Portfolio', mimeType: 'image/jpeg', data: 'BAUG' },
  { label: 'Options Simulator', mimeType: 'image/webp', data: 'BwgJ' }
];

test('sends three labeled images to Gemini and returns its review text', async () => {
  let requestUrl;
  let requestOptions;
  const result = await reviewScreenshots('test-api-key', screenshots, {
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Use clearer page headings.' })
      };
    }
  });

  assert.equal(result, 'Use clearer page headings.');
  assert.equal(requestUrl, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(requestOptions.headers['x-goog-api-key'], 'test-api-key');
  assert.equal(requestOptions.headers['Api-Revision'], '2026-05-20');
  assert.doesNotMatch(requestUrl, /test-api-key/);
  const body = JSON.parse(requestOptions.body);
  assert.equal(body.model, 'gemini-4-hydrogen');
  assert.equal(body.input.length, 4);
  assert.equal(body.input[1].mime_type, 'image/png');
  assert.equal(body.input[2].mime_type, 'image/jpeg');
  assert.equal(body.input[3].mime_type, 'image/webp');
});

test('requires one valid screenshot for each app page', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots.slice(0, 2), { fetchImpl: async () => { throw new Error('should not fetch'); } }),
    /one screenshot for each/
  );
  await assert.rejects(
    reviewScreenshots('test-api-key', [
      screenshots[0],
      screenshots[1],
      { ...screenshots[2], label: 'Portfolio' }
    ], { fetchImpl: async () => { throw new Error('should not fetch'); } }),
    /exactly one screenshot/
  );
});

test('rejects invalid image data and oversized screenshots before sending', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', [
      screenshots[0],
      screenshots[1],
      { ...screenshots[2], data: 'not-base64' }
    ], { fetchImpl: async () => { throw new Error('should not fetch'); } }),
    /invalid image data/
  );
  await assert.rejects(
    reviewScreenshots('test-api-key', [
      { ...screenshots[0], data: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64') },
      screenshots[1],
      screenshots[2]
    ], { fetchImpl: async () => { throw new Error('should not fetch'); } }),
    /4 MB or smaller/
  );
});

test('surfaces Gemini API errors and unexpected response shapes', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: { message: 'API key is invalid.' } })
      })
    }),
    /HTTP 403\): API key is invalid/
  );
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ output: [] }) })
    }),
    /no review text/
  );
});

test('preserves request cancellation so the page can report a timeout', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => { throw new DOMException('Aborted', 'AbortError'); }
    }),
    (error) => error.name === 'AbortError'
  );
});
