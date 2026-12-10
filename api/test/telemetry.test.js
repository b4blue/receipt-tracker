'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { traced, withTelemetry, costOf } = require('../src/lib/telemetry');

function fakeContext() {
  const lines = [];
  return { lines, log: (line) => lines.push(line), parsed: (prefix) => lines.filter((l) => l.startsWith(`${prefix} `)).map((l) => JSON.parse(l.slice(prefix.length + 1))) };
}

test('Azure OpenAI cost comes from tokens at list price, cached input at a tenth', () => {
  // 10,000 input (2,000 cached) and 500 output tokens on gpt-5.4-mini
  const { costUsd } = costOf('Azure OpenAI', { kind: 'chat', inputTokens: 10000, cachedTokens: 2000, outputTokens: 500 });
  assert.equal(costUsd, 0.0084); // 8,000 x 0.75/1M + 2,000 x 0.075/1M + 500 x 4.5/1M
  assert.equal(costOf('Azure OpenAI', { kind: 'embedding', inputTokens: 1e6 }).costUsd, 0.022);
});

test('free tiers cost nothing, with the paid-tier price alongside', () => {
  assert.deepEqual(costOf('Document Intelligence', { pages: 2 }), { costUsd: 0, paidTierUsd: 0.02 });
  assert.deepEqual(costOf('Translator', { characters: 500 }), { costUsd: 0, paidTierUsd: 0.005 });
  assert.deepEqual(costOf('Speech', { audioSeconds: 36 }), { costUsd: 0, paidTierUsd: 0.01 });
  assert.deepEqual(costOf('Content Safety', { characters: 1500 }), { costUsd: 0, paidTierUsd: 0.00075 });
  assert.deepEqual(costOf('Language', { characters: 900 }), { costUsd: 0 });
});

test('each call writes a line and each request a summary, inside the right request', async () => {
  const chat = traced('Azure OpenAI', 'chat/completions', async () => ({ usage: {} }), {
    unitsOf: () => ({ kind: 'chat', inputTokens: 1000, outputTokens: 100 }),
  });
  const pages = traced('Document Intelligence', 'prebuilt-receipt', async () => ({ pages: [1] }), { unitsOf: (r) => ({ pages: r.pages.length }) });
  const ctx = fakeContext();
  const handler = withTelemetry('receipts', async () => {
    await pages();
    await chat();
    return { status: 201 };
  });
  const res = await handler({ method: 'POST' }, ctx);
  assert.equal(res.status, 201);
  const calls = ctx.parsed('ai-call');
  assert.deepEqual(calls.map((c) => [c.service, c.status, c.request]), [
    ['Document Intelligence', 'ok', 'receipts POST'],
    ['Azure OpenAI', 'ok', 'receipts POST'],
  ]);
  const [summary] = ctx.parsed('ai-request');
  assert.deepEqual(
    { request: summary.request, status: summary.status, calls: summary.calls, failures: summary.failures, costUsd: summary.costUsd, paidTierUsd: summary.paidTierUsd },
    { request: 'receipts POST', status: 201, calls: 2, failures: 0, costUsd: 0.0012, paidTierUsd: 0.01 },
  );
});

test('a failing call is recorded with its status and the error still reaches the caller', async () => {
  const failing = traced('Vision', 'tags + read', async () => {
    throw Object.assign(new Error('quota'), { status: 429 });
  });
  const ctx = fakeContext();
  const handler = withTelemetry('receipts', async () => {
    await failing().catch(() => {});
    return { status: 201 };
  });
  await handler({ method: 'POST' }, ctx);
  assert.equal(ctx.parsed('ai-call')[0].status, '429');
  assert.equal(ctx.parsed('ai-request')[0].failures, 1);
});

test('requests without AI calls write nothing, and concurrent requests stay apart', async () => {
  const quiet = fakeContext();
  await withTelemetry('me', async () => ({ status: 200 }))({ method: 'GET' }, quiet);
  assert.equal(quiet.lines.length, 0);

  const call = traced('Translator', 'translate', async () => new Promise((r) => setTimeout(r, 5)), { unitsOf: () => ({ characters: 10 }) });
  const a = fakeContext();
  const b = fakeContext();
  await Promise.all([
    withTelemetry('chat', async () => { await call(); await call(); return {}; })({ method: 'POST' }, a),
    withTelemetry('insights', async () => { await call(); return {}; })({ method: 'POST' }, b),
  ]);
  assert.equal(a.parsed('ai-request')[0].calls, 2);
  assert.equal(b.parsed('ai-request')[0].calls, 1);
  assert.ok(b.parsed('ai-call').every((c) => c.request === 'insights POST'));
});
