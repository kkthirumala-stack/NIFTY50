'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { captureScreenshots, reviewAppLayout } = require('./gemini-page-review')

function makeBrowserType({ failRoute } = {}) {
  const visited = []
  const state = { viewport: null, contextClosed: false, browserClosed: false }
  const browserType = {
    launch: async (options) => {
      assert.deepEqual(options, { headless: true })
      return {
        newContext: async (options) => {
          state.viewport = options.viewport
          return {
            newPage: async () => {
              let route = ''
              return {
                goto: async (url, options) => {
                  route = new URL(url).pathname
                  visited.push(route)
                  assert.equal(options.waitUntil, 'domcontentloaded')
                  assert.equal(options.timeout, 30_000)
                  if (route === failRoute) throw new Error('Navigation failed.')
                },
                evaluate: async () => {},
                waitForTimeout: async (duration) => assert.equal(duration, 300),
                screenshot: async (options) => {
                  assert.equal(options.type, 'png')
                  assert.equal(options.animations, 'disabled')
                  return Buffer.from(route)
                },
                close: async () => {},
              }
            },
            close: async () => {
              state.contextClosed = true
            },
          }
        },
        close: async () => {
          state.browserClosed = true
        },
      }
    },
  }
  return { browserType, visited, state }
}

test('captures only the three local pages at a fixed desktop viewport and closes Chromium', async () => {
  const { browserType, visited, state } = makeBrowserType()
  const screenshots = await captureScreenshots('http://127.0.0.1:8765', browserType)

  assert.deepEqual(visited, ['/', '/portfolio', '/backtest'])
  assert.deepEqual(state.viewport, { width: 1440, height: 1000 })
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
  assert.deepEqual(
    screenshots.map(({ label }) => label),
    ['Strategy Builder', 'Portfolio', 'Options Simulator']
  )
  assert.deepEqual(
    screenshots.map(({ data }) => Buffer.from(data, 'base64').toString()),
    visited
  )
})

test('sends the in-memory screenshots to Gemini and returns the review', async () => {
  const { browserType } = makeBrowserType()
  let requestUrl
  let requestBody
  const review = await reviewAppLayout({
    apiKey: 'test-api-key',
    baseUrl: 'http://127.0.0.1:8765',
    browserType,
    fetchImpl: async (url, options) => {
      requestUrl = url
      requestBody = JSON.parse(options.body)
      assert.equal(options.headers['x-goog-api-key'], 'test-api-key')
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: 'Improve heading hierarchy.' }),
      }
    },
  })

  assert.equal(review, 'Improve heading hierarchy.')
  assert.equal(requestUrl, 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(requestBody.input.length, 4)
  assert.deepEqual(
    requestBody.input.slice(1).map(({ data }) => Buffer.from(data, 'base64').toString()),
    ['/', '/portfolio', '/backtest']
  )
})

test('closes Chromium when a page capture fails', async () => {
  const { browserType, state } = makeBrowserType({ failRoute: '/portfolio' })
  await assert.rejects(
    captureScreenshots('http://127.0.0.1:8765', browserType),
    /Navigation failed/
  )
  assert.equal(state.contextClosed, true)
  assert.equal(state.browserClosed, true)
})
