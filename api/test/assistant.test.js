'use strict';

// The assistant loop with a scripted fake model: no Azure calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runAssistant, spendingSummary, listReceipts, finishAnswer, todayIn } = require('../src/lib/assistant');
const { buildFilter, itemDocuments } = require('../src/lib/search');
const { validateMessages } = require('../src/functions/chat');

const RECEIPTS = [
  { id: 'a1', merchant: 'Maxi 12', date: '2026-11-03', createdAt: '2026-11-03T10:00:00Z', total: 1200.5, currency: 'RSD', category: 'Groceries', itemCount: 4 },
  { id: 'a2', merchant: 'АУ ЦВЕЈИЋ', date: '2026-11-20', createdAt: '2026-11-20T08:00:00Z', total: 798.99, currency: 'RSD', category: 'Health', itemCount: 2 },
  { id: 'a3', merchant: 'Maxi 7', date: '2026-12-01', createdAt: '2026-12-01T18:00:00Z', total: 300, currency: 'RSD', category: 'Groceries', itemCount: 1 },
  { id: 'a4', merchant: 'Cafe Wien', date: null, createdAt: '2026-11-15T09:00:00Z', total: 12.4, currency: 'EUR', category: 'Shopping & meals', itemCount: 2 },
];
const SETTINGS = { timeZone: 'Europe/Belgrade', currency: 'RSD', categories: ['Groceries', 'Health'] };

/** A fake chat model that plays back the given turns and records what it was sent. */
function scriptedModel(turns) {
  const calls = [];
  return {
    calls,
    chat: async (req) => {
      calls.push(JSON.parse(JSON.stringify(req)));
      const next = turns.shift();
      return { message: typeof next === 'function' ? next(req) : next, usage: { prompt_tokens: 10, completion_tokens: 5 } };
    },
  };
}

const toolCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('spending summary groups per currency and never mixes them', () => {
  const out = spendingSummary(RECEIPTS, { from: '2026-11-01', to: '2026-11-30', group_by: 'none' });
  assert.equal(out.receipt_count, 3); // a3 is in December; a4 has no date but was created in November
  assert.deepEqual(out.groups[0].totals.sort((a, b) => a.currency.localeCompare(b.currency)), [
    { currency: 'EUR', total: 12.4, receipts: 1 },
    { currency: 'RSD', total: 1999.49, receipts: 2 },
  ]);
  const byCat = spendingSummary(RECEIPTS, { group_by: 'category', category: 'groceries' });
  assert.deepEqual(byCat.groups, [{ group: 'Groceries', totals: [{ currency: 'RSD', total: 1500.5, receipts: 2 }] }]);
});

test('list receipts filters by store text and sorts', () => {
  const out = listReceipts(RECEIPTS, { merchant: 'maxi', sort: 'largest', limit: 1 });
  assert.equal(out.matching, 2);
  assert.deepEqual(out.receipts.map((r) => r.id), ['a1']);
  assert.deepEqual(listReceipts(RECEIPTS, {}).receipts.map((r) => r.id), ['a3', 'a2', 'a4', 'a1']);
});

test('runs tools, sends results back, and keeps only real citations', async () => {
  const model = scriptedModel([
    { content: null, tool_calls: [toolCall('c1', 'list_receipts', { category: 'Health' })] },
    { content: 'You spent **798.99 RSD** at the pharmacy [receipt:a2], not at [receipt:zz9].' },
  ]);
  const result = await runAssistant({
    messages: [{ role: 'user', content: 'How much at the pharmacy?' }],
    settings: SETTINGS,
    now: new Date('2026-12-10T12:00:00Z'),
    deps: { chat: model.chat, loadReceipts: async () => RECEIPTS, getReceipt: async () => null, searchItems: async () => [] },
  });

  assert.equal(result.answer, 'You spent **798.99 RSD** at the pharmacy [receipt:a2], not at.');
  assert.deepEqual(result.citations, [{ id: 'a2', merchant: 'АУ ЦВЕЈИЋ', date: '2026-11-20', total: 798.99, currency: 'RSD' }]);
  assert.deepEqual(result.steps, [{ tool: 'list_receipts', args: { category: 'Health' } }]);
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.usage, { prompt_tokens: 20, completion_tokens: 10 });

  // The model was told today's date, and got the tool result back on the second call.
  assert.match(model.calls[0].messages[0].content, /Today is Thursday, 2026-12-10/);
  const toolMessage = model.calls[1].messages.find((m) => m.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'c1');
  assert.equal(JSON.parse(toolMessage.content).receipts[0].id, 'a2');
});

test('tool errors go back to the model instead of failing the request', async () => {
  const model = scriptedModel([
    { content: null, tool_calls: [toolCall('c1', 'search_items', { query: 'coffee' })] },
    (req) => {
      const tool = req.messages.find((m) => m.role === 'tool');
      assert.match(tool.content, /search_items tool failed: AI Search returned 503/);
      return { content: 'Item search is unavailable right now.' };
    },
  ]);
  const result = await runAssistant({
    messages: [{ role: 'user', content: 'When did I buy coffee?' }],
    settings: SETTINGS,
    deps: {
      chat: model.chat,
      loadReceipts: async () => RECEIPTS,
      getReceipt: async () => null,
      searchItems: async () => { throw new Error('AI Search returned 503'); },
    },
  });
  assert.equal(result.answer, 'Item search is unavailable right now.');
});

test('stops calling tools after the round limit and forces an answer', async () => {
  const loop = { content: null, tool_calls: [toolCall('c', 'spending_summary', { group_by: 'none' })] };
  const model = scriptedModel([loop, loop, loop, loop, { content: 'Done.' }]);
  const result = await runAssistant({
    messages: [{ role: 'user', content: 'Total?' }],
    settings: SETTINGS,
    deps: { chat: model.chat, loadReceipts: async () => RECEIPTS, getReceipt: async () => null, searchItems: async () => [] },
  });
  assert.equal(result.rounds, 5);
  assert.equal(model.calls[4].toolChoice, 'none');
  assert.equal(result.answer, 'Done.');
});

test('finishAnswer falls back when the model says nothing', () => {
  assert.match(finishAnswer('', new Map()).answer, /couldn't come up with an answer/);
});

test('todayIn uses the configured time zone', () => {
  // 23:30 UTC on 31 Dec is already 1 Jan in Belgrade.
  assert.deepEqual(todayIn('Europe/Belgrade', new Date('2026-12-31T23:30:00Z')), { today: '2027-01-01', weekday: 'Friday' });
});

test('search filters are always scoped to the user and escape quotes', () => {
  assert.equal(buildFilter("u'1", { from: '2026-11-01', to: 'bad' }), "userId eq 'u''1' and date ge 2026-11-01T00:00:00Z");
  const docs = itemDocuments({
    id: 'r1', userId: 'u1', merchant: 'Maxi', date: null, createdAt: '2026-12-01T10:00:00Z', category: 'Groceries', currency: 'RSD',
    items: [{ description: ' HLEB ', quantity: 1, price: 89.99 }, { description: null, price: 5 }, { description: 'MLEKO', price: 150 }],
  });
  assert.deepEqual(docs.map((d) => [d.id, d.description, d.date]), [['r1-0', 'HLEB', '2026-12-01T00:00:00Z'], ['r1-2', 'MLEKO', '2026-12-01T00:00:00Z']]);
});

test('chat input validation', () => {
  assert.ok(validateMessages({ messages: [] }).error);
  assert.ok(validateMessages({ messages: [{ role: 'system', content: 'x' }] }).error);
  assert.ok(validateMessages({ messages: [{ role: 'user', content: 'x'.repeat(1001) }] }).error);
  assert.ok(validateMessages({ messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }] }).error);
  const ok = validateMessages({ messages: Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` })).concat({ role: 'user', content: ' last ' }) });
  assert.equal(ok.messages.length, 12);
  assert.equal(ok.question, 'last');
});

test('item spending adds up line items by item category across stores', () => {
  const { itemSpending } = require('../src/lib/assistant');
  const receipts = [
    { id: 'r1', date: '2026-12-01', createdAt: '2026-12-01T10:00:00Z', merchant: 'Maxi', total: 400, currency: 'RSD', items: [
      { description: 'PIVO JELEN', en: 'Jelen beer', price: 150, itemCategory: 'Alcohol' },
      { description: 'MLEKO', en: 'Milk', price: 120, itemCategory: 'Dairy & eggs' },
      { description: 'KESA', price: 5 }, // not categorised yet
      { description: 'POPUST', price: null },
    ] },
    { id: 'r2', date: '2026-12-05', createdAt: '2026-12-05T10:00:00Z', merchant: 'Lidl', total: 300, currency: 'RSD', items: [
      { description: 'VINO', en: 'Wine', price: 300, itemCategory: 'Alcohol' },
    ] },
    { id: 'r3', date: '2026-11-05', createdAt: '2026-11-05T10:00:00Z', merchant: 'Lidl', total: 90, currency: 'RSD', items: [
      { description: 'PIVO', price: 90, itemCategory: 'Alcohol' },
    ] },
  ];
  const all = itemSpending(receipts, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(all.receipts_searched, 2);
  assert.deepEqual(all.groups.map((g) => g.item_category), ['Alcohol', 'Dairy & eggs', 'Not categorised yet']);
  assert.deepEqual(all.groups[0].totals, [{ currency: 'RSD', total: 450, items: 2 }]);
  assert.deepEqual(all.groups[0].biggest_items.map((i) => i.english), ['Wine', 'Jelen beer']);
  assert.match(all.note, /^1 items/);

  const alcohol = itemSpending(receipts, { item_category: 'Alcohol', merchant: 'lidl' });
  assert.deepEqual(alcohol.groups.map((g) => [g.item_category, g.totals[0].total]), [['Alcohol', 390]]);
  // An unknown category is ignored rather than matching nothing.
  assert.equal(itemSpending(receipts, { item_category: 'Weapons' }).groups.length, 3);
});
