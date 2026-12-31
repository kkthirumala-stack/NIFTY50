'use strict'

;(function attachGeminiLayoutReview(root) {
  const API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'
  const MODELS = [
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
  ]
  const DEFAULT_REQUEST_TIMEOUT_MS = 45_000
  const PAGE_LABELS = ['Strategy Builder', 'Portfolio', 'Options Simulator']
  const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
  const MAX_IMAGE_BYTES = 4 * 1024 * 1024
  const MAX_TOTAL_BYTES = 10 * 1024 * 1024

  function getBase64ByteLength(data) {
    if (typeof data !== 'string' || !data || data.length % 4 !== 0) {
      throw new Error('A screenshot has invalid image data. Choose the files again and retry.')
    }
    if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
      throw new Error('Each screenshot must be 4 MB or smaller.')
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
    for (let index = 0; index < data.length - padding; index += 1) {
      const code = data.charCodeAt(index)
      const isBase64Char =
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 43 ||
        code === 47
      if (!isBase64Char) {
        throw new Error('A screenshot has invalid image data. Choose the files again and retry.')
      }
    }
    for (let index = data.length - padding; index < data.length; index += 1) {
      if (data[index] !== '=') {
        throw new Error('A screenshot has invalid image data. Choose the files again and retry.')
      }
    }
    return (data.length / 4) * 3 - padding
  }

  function validateScreenshots(screenshots) {
    if (!Array.isArray(screenshots) || screenshots.length !== PAGE_LABELS.length) {
      throw new Error('Choose one screenshot for each of the three pages.')
    }

    const labels = new Set()
    let totalBytes = 0
    for (const screenshot of screenshots) {
      if (!screenshot || !PAGE_LABELS.includes(screenshot.label) || labels.has(screenshot.label)) {
        throw new Error('Each page must have exactly one screenshot.')
      }
      if (!ALLOWED_MIME_TYPES.has(screenshot.mimeType)) {
        throw new Error('Use PNG, JPEG, or WebP screenshots.')
      }
      const byteLength = getBase64ByteLength(screenshot.data)
      if (byteLength === 0 || byteLength > MAX_IMAGE_BYTES) {
        throw new Error('Each screenshot must be 4 MB or smaller.')
      }
      totalBytes += byteLength
      labels.add(screenshot.label)
    }

    if (PAGE_LABELS.some((label) => !labels.has(label))) {
      throw new Error('Choose one screenshot for each of the three pages.')
    }
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('The three screenshots must total 10 MB or less.')
    }
    return screenshots
  }

  function buildPrompt() {
    return [
      'Review the attached screenshots of three pages in a NIFTY options strategy app.',
      'Give layout and UX feedback only. Do not assess trading strategies, financial claims, or numerical correctness.',
      'For each page, list the three highest-impact improvements, focusing on visual hierarchy, spacing, readability, navigation, consistency, and desktop/mobile responsiveness.',
      'Make each suggestion concrete and explain why it would help. Separate observations visible in the screenshots from assumptions, and mention what is already working well.',
      'The images are supplied in this order: Strategy Builder, Portfolio, Options Simulator.',
    ].join(' ')
  }

  function getResponseText(payload) {
    if (payload && typeof payload.output_text === 'string' && payload.output_text.trim()) {
      return payload.output_text.trim()
    }
    if (payload && Array.isArray(payload.output)) {
      const text = payload.output
        .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text.trim())
        .filter(Boolean)
        .join('\n\n')
      if (text) return text
    }
    if (payload && Array.isArray(payload.steps)) {
      const text = payload.steps
        .filter((step) => step && step.type === 'model_output' && Array.isArray(step.content))
        .flatMap((step) => step.content)
        .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text.trim())
        .filter(Boolean)
        .join('\n\n')
      if (text) return text
    }
    throw new Error('Gemini returned no review text. Check the selected model and try again.')
  }

  function createRequestSignal(parentSignal, timeoutMs) {
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const abortFromParent = () => controller.abort()

    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort()
      } else {
        parentSignal.addEventListener('abort', abortFromParent, { once: true })
      }
    }

    return {
      signal: controller.signal,
      timedOut: () => timedOut,
      cleanup: () => {
        clearTimeout(timeout)
        if (parentSignal) parentSignal.removeEventListener('abort', abortFromParent)
      },
    }
  }

  function shouldRetryTimedOutRequest(error, parentSignal, requestSignal, modelIndex, timeoutMs) {
    if (!error || error.name !== 'AbortError') return false
    if (parentSignal && parentSignal.aborted) throw error
    if (!requestSignal.timedOut()) throw error
    if (modelIndex < MODELS.length - 1) return true
    throw new Error(`Gemini request timed out after ${Math.round(timeoutMs / 1000)} seconds.`)
  }

  async function reviewScreenshots(apiKey, screenshots, options) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new Error('Enter your Gemini API key.')
    }
    validateScreenshots(screenshots)

    const settings = options || {}
    const fetchImpl = settings.fetchImpl || root.fetch
    if (typeof fetchImpl !== 'function') {
      throw new Error('This browser does not support secure Gemini requests.')
    }

    const input = [{ type: 'text', text: buildPrompt() }]
    for (const screenshot of screenshots) {
      input.push({
        type: 'image',
        data: screenshot.data,
        mime_type: screenshot.mimeType,
      })
    }

    const requestTimeoutMs = Number.isFinite(settings.requestTimeoutMs)
      ? settings.requestTimeoutMs
      : DEFAULT_REQUEST_TIMEOUT_MS
    // Retryable statuses fall through to the next model: 404 (model
    // unavailable/retired), 429 (rate limited), 503 (overloaded). A total
    // deadline bounds the whole fallback chain.
    const RETRYABLE_STATUSES = new Set([404, 429, 503])
    const totalDeadlineMs = Number.isFinite(settings.totalDeadlineMs)
      ? settings.totalDeadlineMs
      : 180000
    const startedAt = Date.now()
    for (let modelIndex = 0; modelIndex < MODELS.length; modelIndex += 1) {
      if (Date.now() - startedAt > totalDeadlineMs) break
      const requestSignal = createRequestSignal(settings.signal, requestTimeoutMs)
      try {
        let response
        try {
          response = await fetchImpl(API_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey.trim(),
              'Api-Revision': '2026-05-20',
            },
            body: JSON.stringify({ model: MODELS[modelIndex], input }),
            signal: requestSignal.signal,
          })
        } catch (error) {
          if (
            shouldRetryTimedOutRequest(
              error,
              settings.signal,
              requestSignal,
              modelIndex,
              requestTimeoutMs
            )
          ) {
            continue
          }
          throw new Error(`Gemini request could not be completed: ${error.message}`)
        }

        let payload
        try {
          payload = await response.json()
        } catch (error) {
          if (
            shouldRetryTimedOutRequest(
              error,
              settings.signal,
              requestSignal,
              modelIndex,
              requestTimeoutMs
            )
          ) {
            continue
          }
          if (RETRYABLE_STATUSES.has(response.status) && modelIndex < MODELS.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 1000 * (modelIndex + 1)))
            continue
          }
          throw new Error(`Gemini returned an unreadable response (HTTP ${response.status}).`)
        }
        if (!response.ok) {
          if (RETRYABLE_STATUSES.has(response.status) && modelIndex < MODELS.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 1000 * (modelIndex + 1)))
            continue
          }
          const providerMessage = payload && payload.error && payload.error.message
          throw new Error(
            providerMessage
              ? `Gemini request failed (HTTP ${response.status}): ${providerMessage}`
              : `Gemini request failed (HTTP ${response.status}).`
          )
        }
        return getResponseText(payload)
      } finally {
        requestSignal.cleanup()
      }
    }

    throw new Error('Gemini review could not be completed with the available models.')
  }

  const api = Object.freeze({ PAGE_LABELS, reviewScreenshots })
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  if (root) root.GeminiLayoutReview = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
