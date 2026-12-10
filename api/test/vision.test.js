'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assessPhoto } = require('../src/lib/vision');

// Image Analysis results shaped like the real ones measured on the app's photos.
function analysis({ tags = [], lines = 0, confidence = 0.9 }) {
  return {
    tagsResult: { values: tags.map(([name, c]) => ({ name, confidence: c })) },
    readResult: {
      blocks: [{
        lines: Array.from({ length: lines }, () => ({ words: [{ confidence }, { confidence }] })),
      }],
    },
  };
}

test('a sharp receipt passes', () => {
  const r = assessPhoto(analysis({ tags: [['text', 1], ['receipt', 1]], lines: 76, confidence: 0.911 }));
  assert.equal(r.verdict, 'ok');
  assert.deepEqual([r.receiptTag, r.textLines, r.words, r.meanWordConfidence], [1, 76, 152, 0.911]);
});

test('a photo of only the bottom of a receipt still passes', () => {
  assert.equal(assessPhoto(analysis({ tags: [['text', 1], ['receipt', 0.99]], lines: 16, confidence: 0.863 })).verdict, 'ok');
});

test('blurred receipts are flagged by OCR confidence', () => {
  assert.equal(assessPhoto(analysis({ tags: [['receipt', 0.81]], lines: 70, confidence: 0.775 })).verdict, 'blurry');
  assert.equal(assessPhoto(analysis({ tags: [['receipt', 0.91]], lines: 15, confidence: 0.70 })).verdict, 'blurry');
});

test('pictures without a receipt or text are rejected', () => {
  const icon = assessPhoto(analysis({ tags: [['screenshot', 0.92], ['design', 0.92]], lines: 0 }));
  assert.equal(icon.verdict, 'not-receipt');
  assert.deepEqual(icon.tags, ['screenshot', 'design']);
  assert.equal(icon.meanWordConfidence, null);
});

test('a document full of text is not rejected just because the tagger missed "receipt"', () => {
  assert.equal(assessPhoto(analysis({ tags: [['text', 1], ['paper', 0.9]], lines: 40, confidence: 0.92 })).verdict, 'ok');
});
