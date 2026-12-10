'use strict';

// Offline tests: no Azure calls. Run with `npm test` in api/.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapReceipt } = require('../src/lib/documentIntelligence');
const { validatePatch } = require('../src/lib/validate');
const { requireUser } = require('../src/lib/auth');

// Trimmed-down shape of a real prebuilt-receipt v4.0 analyzeResult.
const sample = {
  content: 'CAFE AURORA\nMain St 12\n2x Espresso 5.00\nTotal 7.40\nCard ****1234',
  documents: [
    {
      docType: 'receipt.retailMeal',
      confidence: 0.98,
      fields: {
        MerchantName: { type: 'string', valueString: 'Cafe Aurora', confidence: 0.97 },
        TransactionDate: { type: 'date', valueDate: '2026-11-20', confidence: 0.95 },
        Total: { type: 'currency', valueCurrency: { amount: 7.4, currencyCode: 'EUR' }, confidence: 0.96 },
        Subtotal: { type: 'currency', valueCurrency: { amount: 6.2, currencyCode: 'EUR' } },
        TotalTax: { type: 'currency', valueCurrency: { amount: 1.2 } },
        Items: {
          type: 'array',
          valueArray: [
            {
              type: 'object',
              valueObject: {
                Description: { type: 'string', valueString: 'Espresso' },
                Quantity: { type: 'number', valueNumber: 2 },
                TotalPrice: { type: 'currency', valueCurrency: { amount: 5 } },
              },
            },
            { type: 'object', valueObject: {} },
          ],
        },
      },
    },
  ],
};

test('maps a receipt analyzeResult to our fields', () => {
  const r = mapReceipt(sample);
  assert.equal(r.merchant, 'Cafe Aurora');
  assert.equal(r.date, '2026-11-20');
  assert.equal(r.total, 7.4);
  assert.equal(r.currency, 'EUR');
  assert.equal(r.tax, 1.2);
  assert.equal(r.category, 'Shopping & meals');
  assert.deepEqual(r.items, [{ description: 'Espresso', quantity: 2, price: 5 }]);
  assert.equal(r.fieldConfidence.total, 0.96);
  assert.match(r.text, /CAFE AURORA/);
});

test('copes with an empty result', () => {
  const r = mapReceipt({ content: '', documents: [] });
  assert.equal(r.merchant, null);
  assert.equal(r.total, null);
  assert.equal(r.category, 'Other');
  assert.deepEqual(r.items, []);
});

test('validates corrections', () => {
  assert.deepEqual(validatePatch({ merchant: ' Lidl ', total: 12.5, currency: 'rsd' }).changes, {
    merchant: 'Lidl',
    total: 12.5,
    currency: 'RSD',
  });
  assert.ok(validatePatch({ date: '20.11.2026' }).error);
  assert.ok(validatePatch({ total: '12' }).error);
  assert.ok(validatePatch({ category: 'Bitcoin' }).error);
  assert.ok(validatePatch({}).error);
});

function requestWith(principal) {
  const headers = new Map();
  if (principal) headers.set('x-ms-client-principal', Buffer.from(JSON.stringify(principal)).toString('base64'));
  return { headers: { get: (k) => headers.get(k) ?? null } };
}

test('only allowed users get through', () => {
  process.env.ALLOWED_USERS = 'alice, Bob@example.com';
  assert.equal(requireUser(requestWith(null)).response.status, 401);
  assert.equal(requireUser(requestWith({ userId: 'x', userDetails: 'mallory' })).response.status, 403);
  assert.equal(requireUser(requestWith({ userId: 'y', userDetails: 'bob@EXAMPLE.com' })).user.userId, 'y');
  process.env.ALLOWED_USERS = '';
  assert.equal(requireUser(requestWith({ userId: 'y', userDetails: 'alice' })).response.status, 403);
});

test('PATCH accepts the Pets category and still rejects unknown ones', () => {
  assert.deepEqual(validatePatch({ category: 'Pets' }), { changes: { category: 'Pets' } });
  assert.ok(validatePatch({ category: 'Llamas' }).error);
});
