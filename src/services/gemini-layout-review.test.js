'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { reviewScreenshots } = require('../../gemini-layout-review')

const screenshots = [
  { label: 'Strategy Builder', mimeType: 'image/png', data: 'AQID' },
  { label: 'Portfolio', mimeType: 'image/jpeg', data: 'BAUG' },
  { label: 'Options Simulator', mimeType: 'image/webp', data: 'BwgJ' },
]

test('sends three labeled images to Gemini and returns its review text', async () => {
  let requestUrl
  let requestOptions
  const result = await reviewScreenshots('test-api-key', screenshots, {
    fetchImpl: async (url, options) => {
      requestUrl = url
      requestOptions = options
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Use clearer page headings.' }),
      }
    },
  })

  assert.equal(result, 'Use clearer page headings.')
  assert.equal(requestUrl, 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(requestOptions.headers['x-goog-api-key'], 'test-api-key')
  assert.equal(requestOptions.headers['Api-Revision'], '2026-05-20')
  assert.doesNotMatch(requestUrl, /test-api-key/)
  const body = JSON.parse(requestOptions.body)
  assert.equal(body.model, 'gemini-3.8-flash')
  assert.equal(body.input.length, 4)
  assert.equal(body.input[1].mime_type, 'image/png')
  assert.equal(body.input[2].mime_type, 'image/jpeg')
  assert.equal(body.input[3].mime_type, 'image/webp')
})

test('reads review text from the Interactions REST response steps', async () => {
  const result = await reviewScreenshots('test-api-key', screenshots, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: 'Reduce repeated controls.' }],
          },
        ],
      }),
    }),
  })

  assert.equal(result, 'Reduce repeated controls.')
})

test('falls back to Gemini 3.6 Flash when Gemini 3.8 Flash returns HTTP 503', async () => {
  const models = []
  const result = await reviewScreenshots('test-api-key', screenshots, {
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body)
      models.push(body.model)
      if (models.length === 1) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: { message: 'Model is at capacity.' } }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Use stronger page hierarchy.' }),
      }
    },
  })

  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.6-flash'])
  assert.equal(result, 'Use stronger page hierarchy.')
})

test('falls back when the first Gemini model times out', async () => {
  const models = []
  const result = await reviewScreenshots('test-api-key', screenshots, {
    requestTimeoutMs: 5,
    fetchImpl: async (url, options) => {
      models.push(JSON.parse(options.body).model)
      if (models.length === 1) {
        return new Promise((resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              const error = new Error('Request aborted.')
              error.name = 'AbortError'
              reject(error)
            },
            { once: true }
          )
        })
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Use stronger page hierarchy.' }),
      }
    },
  })

  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.6-flash'])
  assert.equal(result, 'Use stronger page hierarchy.')
})

test('keeps the timeout active while reading a Gemini response body', async () => {
  const models = []
  const result = await reviewScreenshots('test-api-key', screenshots, {
    requestTimeoutMs: 5,
    fetchImpl: async (url, options) => {
      models.push(JSON.parse(options.body).model)
      if (models.length === 1) {
        return {
          ok: true,
          status: 200,
          json: () =>
            new Promise((resolve, reject) => {
              options.signal.addEventListener(
                'abort',
                () => {
                  const error = new Error('Response body aborted.')
                  error.name = 'AbortError'
                  reject(error)
                },
                { once: true }
              )
            }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Use stronger page hierarchy.' }),
      }
    },
  })

  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.6-flash'])
  assert.equal(result, 'Use stronger page hierarchy.')
})

test('requires one valid screenshot for each app page', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots.slice(0, 2), {
      fetchImpl: async () => {
        throw new Error('should not fetch')
      },
    }),
    /one screenshot for each/
  )
  await assert.rejects(
    reviewScreenshots(
      'test-api-key',
      [screenshots[0], screenshots[1], { ...screenshots[2], label: 'Portfolio' }],
      {
        fetchImpl: async () => {
          throw new Error('should not fetch')
        },
      }
    ),
    /exactly one screenshot/
  )
})

test('rejects invalid image data and oversized screenshots before sending', async () => {
  await assert.rejects(
    reviewScreenshots(
      'test-api-key',
      [screenshots[0], screenshots[1], { ...screenshots[2], data: 'not-base64' }],
      {
        fetchImpl: async () => {
          throw new Error('should not fetch')
        },
      }
    ),
    /invalid image data/
  )
  await assert.rejects(
    reviewScreenshots(
      'test-api-key',
      [
        { ...screenshots[0], data: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64') },
        screenshots[1],
        screenshots[2],
      ],
      {
        fetchImpl: async () => {
          throw new Error('should not fetch')
        },
      }
    ),
    /4 MB or smaller/
  )
})

test('surfaces Gemini API errors and unexpected response shapes', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: { message: 'API key is invalid.' } }),
      }),
    }),
    /HTTP 403\): API key is invalid/
  )
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ output: [] }) }),
    }),
    /no review text/
  )
})

test('preserves request cancellation so the page can report a timeout', async () => {
  await assert.rejects(
    reviewScreenshots('test-api-key', screenshots, {
      fetchImpl: async () => {
        throw new DOMException('Aborted', 'AbortError')
      },
    }),
    (error) => error.name === 'AbortError'
  )
})
