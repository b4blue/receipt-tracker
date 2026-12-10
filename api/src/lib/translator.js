'use strict';

// Azure AI Translator (Text Translation v3) over REST.

const { env, ServiceError, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

const MAX_PER_REQUEST = 100; // the API allows 1,000 texts and 50,000 characters per call

async function postUntraced(path, query, texts) {
  const res = await fetchWithRetry(`${env('TRANSLATOR_ENDPOINT')}/${path}?api-version=3.0${query}`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': env('TRANSLATOR_KEY'),
      'Ocp-Apim-Subscription-Region': env('TRANSLATOR_REGION'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(texts.map((Text) => ({ Text }))),
  }, 3);
  if (!res.ok) throw new ServiceError('Translator', res.status, await res.text());
  return res.json();
}

const post = traced('Translator', (path) => path, postUntraced, {
  unitsOf: (_result, _path, _query, texts) => ({ characters: texts.reduce((n, t) => n + t.length, 0) }),
});

/** Language of a text, e.g. { language: 'bs', score: 0.98 }. */
async function detectLanguage(text) {
  const [result] = await post('detect', '', [text]);
  return { language: result.language, score: result.score };
}

/** Translates texts from one language (BCP-47 code, e.g. 'sr-Latn') to another. Keeps order. */
async function translate(texts, { from, to = 'en' }) {
  const out = [];
  for (let i = 0; i < texts.length; i += MAX_PER_REQUEST) {
    const batch = texts.slice(i, i + MAX_PER_REQUEST);
    const body = await post('translate', `&to=${encodeURIComponent(to)}${from ? `&from=${encodeURIComponent(from)}` : ''}`, batch);
    out.push(...body.map((r) => r.translations[0].text));
  }
  return out;
}

module.exports = { translate, detectLanguage };
