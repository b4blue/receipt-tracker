'use strict';

// Azure AI Vision (Image Analysis 4.0) as a quality gate in front of Document Intelligence:
// a photo that isn't a receipt, or is too blurry to read, is caught before a Document
// Intelligence page is spent on it. The user can still choose "Use anyway".
//
// Two features in one call: tags ("receipt", "text", "paper"…) and read (OCR with a
// confidence per word). Thresholds were set on real photos:
//   sharp receipts      receipt tag 0.99-1.00, 16-100 text lines, mean word confidence 0.86-0.94
//   blurred 2.5 px      mean word confidence 0.78        blurred 6 px     0.70
//   app icon, QR sketch no receipt tag, no text lines

const { env, ServiceError, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

const API_VERSION = '2024-02-01';
const MIN_RECEIPT_TAG = 0.5;
const MIN_TEXT_LINES = 5;
const MIN_WORD_CONFIDENCE = 0.8;

class PhotoQualityError extends Error {
  constructor(problem, message, check) {
    super(message);
    this.problem = problem; // 'not-receipt' | 'blurry'
    this.check = check;
  }
}

async function analyzePhotoUntraced(image) {
  const res = await fetchWithRetry(
    `${env('VISION_ENDPOINT')}/computervision/imageanalysis:analyze?api-version=${API_VERSION}&features=tags,read&language=en`,
    { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': env('VISION_KEY'), 'Content-Type': 'application/octet-stream' }, body: image },
    2,
  );
  if (!res.ok) throw new ServiceError('Vision', res.status, await res.text());
  return res.json();
}

const analyzePhoto = traced('Vision', 'tags + read', analyzePhotoUntraced, { unitsOf: () => ({ transactions: 2 }) });

/** Turns an analysis into a verdict: 'ok', 'not-receipt' or 'blurry', with the numbers behind it. */
function assessPhoto(result) {
  const tags = result.tagsResult?.values || [];
  const lines = (result.readResult?.blocks || []).flatMap((b) => b.lines);
  const words = lines.flatMap((l) => l.words || []);
  const receiptTag = Math.max(0, ...tags.filter((t) => t.name === 'receipt').map((t) => t.confidence));
  const meanConfidence = words.length ? words.reduce((s, w) => s + w.confidence, 0) / words.length : null;
  const check = {
    receiptTag: Math.round(receiptTag * 100) / 100,
    textLines: lines.length,
    words: words.length,
    meanWordConfidence: meanConfidence === null ? null : Math.round(meanConfidence * 1000) / 1000,
    tags: tags.slice(0, 5).map((t) => t.name),
  };
  let verdict = 'ok';
  if (receiptTag < MIN_RECEIPT_TAG && lines.length < MIN_TEXT_LINES) verdict = 'not-receipt';
  else if (words.length >= 5 && meanConfidence < MIN_WORD_CONFIDENCE) verdict = 'blurry';
  return { verdict, ...check };
}

/**
 * Runs the check. Throws PhotoQualityError for a bad photo; returns the check otherwise.
 * If Vision itself is unavailable (quota, outage) the photo is let through: the check is a
 * money saver, not a reason to block the user.
 */
async function checkReceiptPhoto(image, log = console) {
  let check;
  try {
    check = assessPhoto(await analyzePhoto(image));
  } catch (err) {
    log.warn?.('Vision photo check unavailable, skipping it', err);
    return { verdict: 'unchecked' };
  }
  if (check.verdict === 'not-receipt') {
    const seen = check.tags.length ? ` (it looks like: ${check.tags.slice(0, 3).join(', ')})` : '';
    throw new PhotoQualityError('not-receipt', `This doesn't look like a receipt${seen}.`, check);
  }
  if (check.verdict === 'blurry') {
    throw new PhotoQualityError('blurry', `This photo looks blurry: the text was read with only ${Math.round(check.meanWordConfidence * 100)}% confidence.`, check);
  }
  return check;
}

module.exports = { checkReceiptPhoto, assessPhoto, analyzePhoto, PhotoQualityError };
