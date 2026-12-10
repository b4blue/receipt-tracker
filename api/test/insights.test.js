'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { monthFacts, writeSummary, previousMonth } = require('../src/lib/insights');

const R = (id, date, merchant, total, category, items = [], currency = 'RSD') => ({ id, date, createdAt: `${date}T10:00:00Z`, merchant, total, category, currency, items });
const RECEIPTS = [
  R('n1', '2026-11-05', 'Maxi', 1000, 'Groceries', [{ description: 'PIVO', price: 200, itemCategory: 'Alcohol' }, { description: 'HLEB', price: 800, itemCategory: 'Bread & bakery' }]),
  R('d1', '2026-12-02', 'Maxi', 1500, 'Groceries', [{ description: 'PIVO', price: 500, itemCategory: 'Alcohol' }, { description: 'MLEKO', price: 1000, itemCategory: 'Dairy & eggs' }]),
  R('d2', '2026-12-08', 'Apoteka', 800, 'Health', [{ description: 'FEBRICET', price: 800, itemCategory: 'Medicine & supplements' }]),
  R('d3', '2026-12-09', 'Maxi', 700, 'Groceries'),
  R('e1', '2026-12-09', 'Lidl Wien', 20, 'Groceries', [], 'EUR'),
];

test('previous month wraps the year', () => {
  assert.equal(previousMonth('2026-01'), '2025-12');
  assert.equal(previousMonth('2026-12'), '2026-11');
});

test('facts compare the month with the one before, per currency, with percentages precomputed', () => {
  const f = monthFacts(RECEIPTS, '2026-12');
  assert.equal(f.has_previous_month, true);
  assert.deepEqual(f.currencies.map((c) => c.currency), ['RSD', 'EUR']);
  const rsd = f.currencies[0];
  assert.deepEqual([rsd.total, rsd.previous_total, rsd.change_percent, rsd.receipts, rsd.previous_receipts], [3000, 1000, 200, 3, 1]);
  assert.deepEqual(rsd.by_store_type[0], { name: 'Groceries', total: 2200, previous_total: 1000, change_percent: 120 });
  assert.deepEqual(rsd.by_product.find((p) => p.name === 'Alcohol'), { name: 'Alcohol', total: 500, previous_total: 200, change_percent: 150 });
  assert.deepEqual(rsd.by_product.find((p) => p.name === 'Bread & bakery'), { name: 'Bread & bakery', total: 0, previous_total: 800, change_percent: -100 });
  assert.deepEqual(rsd.top_stores[0], { name: 'Maxi', total: 2200, visits: 2 });
  assert.deepEqual(rsd.biggest_receipt, { merchant: 'Maxi', date: '2026-12-02', total: 1500 });
  assert.equal(f.currencies[1].change_percent, null); // nothing in EUR last month to compare with
});

test('the model gets the facts and a strict schema, and only words them', async () => {
  let request;
  const chat = async (req) => {
    request = req;
    return { message: { content: JSON.stringify({ headline: 'Spending tripled', points: ['a', 'b', 'c', 'd', 'e'] }) } };
  };
  const facts = monthFacts(RECEIPTS, '2026-12');
  const out = await writeSummary(facts, { chat, language: 'Serbian (Latin script)' });
  assert.deepEqual(JSON.parse(request.messages[1].content), facts);
  assert.equal(request.jsonSchema.name, 'month_summary');
  assert.match(request.messages[0].content, /Never calculate anything/);
  assert.match(request.messages[0].content, /Write in Serbian \(Latin script\)/);
  assert.equal(out.points.length, 4); // capped
});
