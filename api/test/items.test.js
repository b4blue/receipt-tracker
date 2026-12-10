'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { enrichItems, cleanName, receiptLanguage, needsEnrichment, ITEM_CATEGORIES } = require('../src/lib/items');

// Fake Translator: records calls, "translates" by prefixing the source language.
function fakeTranslator(detected = 'en') {
  const calls = [];
  return {
    calls,
    detectLanguage: async (text) => (calls.push({ detect: text }), { language: detected, score: 0.9 }),
    translate: async (texts, { from }) => (calls.push({ from, texts }), texts.map((t) => `${from}:${t}`)),
  };
}

// Fake chat model with structured output: answers from a lookup by item text.
function fakeChat(pick) {
  const calls = [];
  const chat = async (req) => {
    calls.push(req);
    const lines = req.messages[1].content.split('\n').filter((l) => /^\d+\. /.test(l));
    return { message: { content: JSON.stringify({ items: lines.map((l) => ({ i: Number(l.split('.')[0]), category: pick(l) })) }) } };
  };
  return { chat, calls };
}

test('till codes and line breaks are removed before translating', () => {
  assert.equal(cleanName('1.5L\nPROLOM VODA NEGAZIRANA(E)/PN'), '1.5l prolom voda negazirana');
  assert.equal(cleanName('700G KRAVICA KIS.PAVLAKA 20%MM(b)/KO'), '700g kravica kis.pavlaka 20%mm');
  assert.equal(cleanName('FEBRICET TBL 12X500MG'), 'febricet tbl 12x500mg');
  assert.equal(cleanName('ХЛЕБ (Ђ)'), 'хлеб');
});

test('Serbian receipts are never sent to auto-detect', async () => {
  const t = fakeTranslator('bn-Latn');
  assert.equal(await receiptLanguage({ currency: 'RSD' }, ['ALWAYS ULTRA'], t.detectLanguage), 'sr');
  assert.equal(await receiptLanguage({ fiscal: {} }, ['X'], t.detectLanguage), 'sr');
  assert.equal(await receiptLanguage({ merchant: 'Складиште' }, ['X'], t.detectLanguage), 'sr');
  assert.equal(t.calls.length, 0);
});

test('other receipts are detected from their full text; Bosnian or Croatian count as Serbian', async () => {
  const de = fakeTranslator('de');
  assert.equal(await receiptLanguage({ currency: 'EUR', redactedText: 'VOLLMILCH 3,5% SUMME EUR' }, ['VOLLMILCH'], de.detectLanguage), 'de');
  assert.equal(de.calls[0].detect, 'vollmilch 3,5% summe eur');
  const hr = fakeTranslator('hr');
  assert.equal(await receiptLanguage({ currency: 'EUR' }, ['KRUH BIJELI'], hr.detectLanguage), 'sr');
});

test('each item gets an English name and a category; Cyrillic and Latin go separately', async () => {
  const t = fakeTranslator();
  const { chat, calls } = fakeChat((line) => (/febricet/i.test(line) ? 'Medicine & supplements' : 'Dairy & eggs'));
  const receipt = {
    merchant: 'Apoteka', currency: 'RSD',
    items: [
      { description: 'FEBRICET TBL 12X500MG', price: 250 },
      { description: 'МЛЕКО 1Л', price: 120 },
      { description: null, price: 5 },
    ],
  };
  const { items, enrichment } = await enrichItems(receipt, { ...t, chat });
  assert.deepEqual(t.calls.map((c) => c.from), ['sr-Latn', 'sr-Cyrl']);
  assert.equal(items[0].en, 'Sr-Latn:febricet tbl 12x500mg');
  assert.equal(items[1].en, 'Sr-Cyrl:млеко 1л');
  assert.deepEqual(items.map((i) => i.itemCategory), ['Medicine & supplements', 'Dairy & eggs', undefined]);
  assert.deepEqual([enrichment.translation, enrichment.categories, enrichment.language], ['ok', 'ok', 'sr']);
  assert.equal(receipt.items[0].en, undefined); // the input is not modified
  // Structured outputs: the request carries a strict schema whose categories are an enum.
  assert.deepEqual(calls[0].jsonSchema.schema.properties.items.items.properties.category.enum, ITEM_CATEGORIES);
});

test('English receipts are not translated, only tidied', async () => {
  const t = fakeTranslator('en');
  const { chat } = fakeChat(() => 'Drinks');
  const { items } = await enrichItems({ currency: 'USD', items: [{ description: 'ORANGE JUICE 1L' }] }, { ...t, chat });
  assert.equal(items[0].en, 'Orange juice 1l');
  assert.equal(t.calls.filter((c) => c.texts).length, 0);
});

test('a category the schema does not allow, or a missing one, becomes Other', async () => {
  const t = fakeTranslator();
  const chat = async () => ({ message: { content: JSON.stringify({ items: [{ i: 0, category: 'Weapons' }] }) } });
  const { items } = await enrichItems({ currency: 'RSD', items: [{ description: 'A' }, { description: 'B' }] }, { ...t, chat });
  assert.deepEqual(items.map((i) => i.itemCategory), ['Other', 'Other']);
});

test('a failing service leaves its field empty for a later run, and keeps the other', async () => {
  const t = fakeTranslator();
  t.translate = async () => { throw new Error('Translator down'); };
  const { chat } = fakeChat(() => 'Pantry');
  const quiet = { warn: () => {} };
  const { items, enrichment } = await enrichItems({ currency: 'RSD', items: [{ description: 'SO 1KG' }] }, { ...t, chat }, quiet);
  assert.equal(items[0].en, undefined);
  assert.equal(items[0].itemCategory, 'Pantry');
  assert.deepEqual([enrichment.translation, enrichment.categories], ['failed', 'ok']);
  assert.equal(needsEnrichment({ items }), true);
  assert.equal(needsEnrichment({ items: [{ description: 'X', en: 'X', itemCategory: 'Other' }, { description: null }] }), false);
});
