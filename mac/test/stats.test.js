'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Stats = require('../web/stats');

const receipts = [
  { id: 'a', merchant: 'MAXI', date: '2026-12-02', total: 1000, currency: 'RSD', category: 'Groceries',
    items: [{ description: 'MLEKO 1L', en: 'Milk 1l', itemCategory: 'Dairy & eggs', price: 150 },
            { description: 'VODA', en: 'Water', itemCategory: 'Drinks', price: 100 }] },
  { id: 'b', merchant: 'MAXI', date: '2026-12-09', total: 500, currency: 'RSD', category: 'Groceries',
    items: [{ description: 'mleko 1l', en: 'milk 1L', itemCategory: 'Dairy & eggs', price: 150 }] },
  { id: 'c', merchant: 'PET SPOT', date: '2026-12-08', total: 2990, currency: 'RSD', category: 'Pets',
    items: [{ description: 'EverClean 10 L', en: 'Everclean 10 l', itemCategory: 'Pets', price: 2990 }] },
  { id: 'd', merchant: 'BENU', date: '2026-11-20', total: 1245, currency: 'RSD', category: 'Health', items: [] },
  { id: 'e', merchant: 'Café', date: '2026-12-01', total: 12.5, currency: 'EUR', category: 'Shopping & meals', items: [] },
  { id: 'f', merchant: 'Unknown', date: '2026-12-03', total: null, currency: 'RSD', category: 'Other', items: [] },
];

test('currencies are kept apart, the most used first', () => {
  assert.deepEqual(Stats.currencies(receipts), ['RSD', 'EUR']);
  assert.deepEqual(Stats.months(receipts, 'RSD'), ['2026-12', '2026-11']);
  assert.deepEqual(Stats.months(receipts, 'EUR'), ['2026-12']);
});

test('a month: totals, average and the change from the month before', () => {
  const s = Stats.summarize(receipts, { currency: 'RSD', month: '2026-12' });
  assert.equal(s.total, 4490);
  assert.equal(s.count, 3); // the receipt without a total is not counted...
  assert.equal(s.receipts.length, 4); // ...but it is listed
  assert.equal(s.average, 1496.67);
  assert.deepEqual(s.previous, { month: '2026-11', total: 1245, count: 1, changePercent: 261 });
  assert.deepEqual(s.byStoreType.map((g) => [g.name, g.total, g.count]), [['Pets', 2990, 1], ['Groceries', 1500, 2]]);
  assert.deepEqual(s.topStores.map((g) => [g.name, g.total, g.count]), [['PET SPOT', 2990, 1], ['MAXI', 1500, 2]]);
});

test('products: grouped by category and by name regardless of case', () => {
  const s = Stats.summarize(receipts, { currency: 'RSD', month: '2026-12' });
  assert.deepEqual(s.byProduct.map((g) => [g.name, g.total]), [['Pets', 2990], ['Dairy & eggs', 300], ['Drinks', 100]]);
  assert.deepEqual(s.topItems[1], { name: 'Milk 1l', total: 300, count: 2 });
  assert.equal(Math.round(s.itemCoverage * 100), 76); // 3,390 of 4,490 is itemised
});

test('all time, a 12-month trend with empty months as zero, and the receipts newest first', () => {
  const s = Stats.summarize(receipts, { currency: 'RSD', month: null });
  assert.equal(s.total, 5735);
  assert.equal(s.previous, null);
  assert.equal(s.trend.length, 12);
  assert.deepEqual(s.trend.slice(-3).map((t) => [t.month, t.total]), [['2026-10', 0], ['2026-11', 1245], ['2026-12', 4490]]);
  assert.deepEqual(s.receipts.map((r) => r.id), ['b', 'c', 'f', 'a', 'd']);
});

test('months wrap across the year, and an empty currency gives an empty summary', () => {
  assert.equal(Stats.previousMonth('2026-01'), '2025-12');
  assert.deepEqual(Stats.monthRange('2026-02', 3), ['2025-12', '2026-01', '2026-02']);
  const s = Stats.summarize(receipts, { currency: 'USD', month: null });
  assert.deepEqual([s.total, s.count, s.average, s.trend.length, s.receipts.length], [0, 0, 0, 0, 0]);
});
