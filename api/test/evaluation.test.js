'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compareReceipt, aggregate, similarity, normalize } = require('../src/lib/evaluation');

const TRUTH = {
  merchant: 'Roda Megamarket 345',
  date: '2022-12-31',
  total: 829.12,
  tax: 76.36,
  items: [
    { description: 'JABUKA ZLATNI DELISES', price: 127.91 },
    { description: 'BANANA', price: 296.39 },
    { description: 'KESA VJZ 7KG 51 MIKRON', price: 4.99 },
  ],
  fiscal: { store: { companyName: 'Mercator-S doo', locationName: 'Roda Megamarket 345' } },
};

test('normalizes Serbian Cyrillic and Latin to the same text', () => {
  assert.equal(normalize('АУ  ЦВЕЈИЋ'), 'au cvejic');
  assert.equal(normalize('Đorđe Šećerović'), 'djordje secerovic');
  assert.equal(similarity('ЉУБИЧИЦА', 'Ljubicica'), 1);
  assert.equal(similarity('', 'x'), 0);
});

test('a perfect reading is correct everywhere', () => {
  const r = compareReceipt(TRUTH, {
    merchant: 'RODA MEGAMARKET 345', date: '2022-12-31', total: 829.12, tax: 76.36,
    items: TRUTH.items.map((i) => ({ ...i })),
    fieldConfidence: { merchant: 0.95, date: 0.99, total: 0.98, tax: 0.9 },
  });
  assert.deepEqual(Object.values(r.fields).map((f) => f.correct), [true, true, true, true]);
  assert.deepEqual([r.items.correct, r.items.recall, r.items.precision], [3, 1, 1]);
});

test('typical OCR mistakes are scored field by field', () => {
  const r = compareReceipt(TRUTH, {
    merchant: 'R0DA MEGAMARKFT', // OCR typos, branch number missing
    date: '2022-12-30', // wrong day
    total: 828.12, // off by one dinar
    tax: null,
    items: [
      { description: 'JABUKA ZLATNI DEL1SES', price: 127.91 }, // typo, right price
      { description: 'BANANA', price: 29.639 }, // decimal point misread
      { description: 'MEDJUZBIR', price: 424.30 }, // subtotal read as an item
    ],
    fieldConfidence: { merchant: 0.7, date: 0.95, total: 0.6 },
  });
  assert.equal(r.fields.merchant.correct, true);
  assert.equal(r.fields.date.correct, false);
  assert.equal(r.fields.total.correct, false);
  assert.equal(r.fields.tax.correct, false);
  assert.deepEqual([r.items.truthCount, r.items.predictedCount, r.items.correct], [3, 3, 1]);
  assert.deepEqual([r.items.recall, r.items.precision], [0.333, 0.333]);
  assert.equal(r.items.pairs.at(2).predicted, null); // the bag was never read
});

test('store names match across alphabets and against the company name', () => {
  const truth = { ...TRUTH, merchant: 'АУ ЦВЕЈИЋ', fiscal: { store: { companyName: 'АУ  ЦВЕЈИЋ', locationName: 'ogranak Niš 1' } } };
  assert.equal(compareReceipt(truth, { merchant: 'AU CVEJIC', items: [] }).fields.merchant.correct, true);
  assert.equal(compareReceipt(truth, { merchant: 'Maxi', items: [] }).fields.merchant.correct, false);
  assert.equal(compareReceipt(truth, { merchant: null, items: [] }).fields.merchant.correct, false);
});

test('aggregates accuracy, item F1 and calibration', () => {
  const good = compareReceipt(TRUTH, { ...TRUTH, merchant: 'Roda', fieldConfidence: { merchant: 0.95, date: 0.95, total: 0.95, tax: 0.95 } });
  const bad = compareReceipt(TRUTH, { merchant: 'Lidl', date: null, total: 1, tax: 76.36, items: [], fieldConfidence: { merchant: 0.5, date: 0.4, total: 0.3, tax: 0.92 } });
  const report = aggregate([
    { status: 'done', ...good },
    { status: 'done', ...bad },
    { status: 'no-ground-truth' },
  ]);
  assert.equal(report.receipts, 2);
  assert.equal(report.skipped, 1);
  assert.equal(report.allKeyFieldsCorrect, 1);
  assert.deepEqual(report.fields.total, { evaluated: 2, correct: 1, accuracy: 0.5 });
  assert.deepEqual(report.fields.tax, { evaluated: 2, correct: 2, accuracy: 1 });
  assert.deepEqual(report.items, { truth: 6, predicted: 3, correct: 3, recall: 0.5, precision: 1, f1: 0.667 });
  // Confident fields: the good receipt's 4 + the bad receipt's tax, all right. Unsure: 3, all wrong.
  assert.deepEqual(report.calibration, { confident: { fields: 5, accuracy: 1 }, unsure: { fields: 3, accuracy: 0 } });
});

test('an empty report has no made-up numbers', () => {
  const report = aggregate([]);
  assert.equal(report.receipts, 0);
  assert.equal(report.fields.total.accuracy, null);
  assert.deepEqual([report.items.recall, report.items.precision, report.items.f1], [null, null, null]);
});
