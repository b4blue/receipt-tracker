'use strict';

const { env, ServiceError, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

const API_VERSION = '2023-04-01';
// Synchronous PII requests accept up to 5,120 characters per document.
const MAX_CHARS = 5000;

/**
 * Detects personal data (names, card numbers, phone numbers, emails, ...) in the
 * receipt text and returns a redacted copy, so raw OCR text is never stored.
 */
async function redactPii(text, language = 'en') {
  if (!text || !text.trim()) return { redactedText: '', categories: [], truncated: false };

  const endpoint = env('LANGUAGE_ENDPOINT');
  const res = await fetchWithRetry(`${endpoint}/language/:analyze-text?api-version=${API_VERSION}`, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': env('LANGUAGE_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'PiiEntityRecognition',
      parameters: { modelVersion: 'latest' },
      analysisInput: { documents: [{ id: '1', language, text: text.slice(0, MAX_CHARS) }] },
    }),
  });
  if (!res.ok) throw new ServiceError('Language', res.status, await res.text());

  const body = await res.json();
  const doc = body.results?.documents?.[0];
  if (!doc) {
    const err = body.results?.errors?.[0]?.error;
    throw new ServiceError('Language', 422, err ? `${err.code}: ${err.message}` : 'No result');
  }
  return {
    redactedText: doc.redactedText,
    categories: [...new Set((doc.entities || []).map((e) => e.category))],
    truncated: text.length > MAX_CHARS,
  };
}

module.exports = {
  redactPii: traced('Language', 'PII redaction', redactPii, {
    skip: (text) => !text || !text.trim(),
    unitsOf: (_result, text) => ({ characters: text.length }),
  }),
};
