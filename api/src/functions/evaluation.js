'use strict';

// Document Intelligence accuracy, measured against the Tax Administration's copy of each receipt.
//
//   POST /api/evaluation/run  checks up to a few not-yet-checked receipts per call (the Static Web
//                             Apps API stops at 45 s); the app calls it until nothing is left.
//   GET  /api/evaluation      the report: per-field accuracy, line items, calibration, per receipt.
//
// For each receipt: find the fiscal QR code in its photo, fetch the government's receipt (the
// ground truth), run the prebuilt receipt model on the same photo, compare, store the result.
// Uses 1 Document Intelligence page per receipt; results are kept, so each photo is read once.

const { http } = require('../lib/telemetry');
const { requireUser } = require('../lib/auth');
const { receipts, evaluations, photos } = require('../lib/storage');
const { ServiceError } = require('../lib/config');
const { analyzeReceipt, mapReceipt, API_VERSION } = require('../lib/documentIntelligence');
const { findFiscalQr } = require('../lib/qr');
const { readFiscalReceipt } = require('../lib/fiscalReceipt');
const { compareReceipt, aggregate } = require('../lib/evaluation');

const MAX_PER_RUN = 4;
const RUN_BUDGET_MS = 25_000; // don't start another receipt after this

async function userEvaluations(userId) {
  const { resources } = await evaluations()
    .items.query({ query: 'SELECT * FROM c WHERE c.userId = @u', parameters: [{ name: '@u', value: userId }] }, { partitionKey: userId })
    .fetchAll();
  return resources;
}

async function userReceipts(userId) {
  const { resources } = await receipts()
    .items.query(
      { query: 'SELECT c.id, c.createdAt, c.image FROM c WHERE c.userId = @u', parameters: [{ name: '@u', value: userId }] },
      { partitionKey: userId },
    )
    .fetchAll();
  return resources;
}

/** Evaluates one receipt. Returns the stored record, or { status: 'retry' } to try again later. */
async function evaluateReceipt(doc, userId, context) {
  const image = await photos().getBlockBlobClient(doc.image.blobName).downloadToBuffer();
  const base = { id: doc.id, userId, receiptId: doc.id, evaluatedAt: new Date().toISOString() };

  const link = await findFiscalQr(image, context);
  const fiscal = link ? await readFiscalReceipt(link, context) : null;
  if (fiscal?.status === 'unreachable') return { status: 'retry' }; // not the receipt's fault
  if (fiscal?.status !== 'verified') {
    const reason = link ? 'The QR code is not a valid fiscal receipt.' : 'No fiscal QR code in the photo.';
    const record = { ...base, status: 'no-ground-truth', reason };
    await evaluations().items.upsert(record);
    return record;
  }

  const truth = fiscal.receipt;
  const predicted = mapReceipt(await analyzeReceipt(image, doc.image.contentType));
  const record = {
    ...base,
    status: 'done',
    model: 'prebuilt-receipt',
    apiVersion: API_VERSION,
    merchant: truth.merchant,
    receiptDate: truth.date,
    ...compareReceipt(truth, predicted),
  };
  await evaluations().items.upsert(record);
  return record;
}

function summary(e) {
  return {
    receiptId: e.receiptId,
    status: e.status,
    reason: e.reason,
    merchant: e.merchant,
    date: e.receiptDate,
    fields: e.fields
      ? Object.fromEntries(Object.entries(e.fields).filter(([, f]) => f).map(([k, f]) => [k, { correct: f.correct, truth: f.truth, predicted: f.predicted, confidence: f.confidence }]))
      : null,
    items: e.items ? { truthCount: e.items.truthCount, predictedCount: e.items.predictedCount, correct: e.items.correct } : null,
  };
}

http('evaluationReport', {
  route: 'evaluation',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    try {
      const [evals, docs] = await Promise.all([userEvaluations(user.userId), userReceipts(user.userId)]);
      const checked = new Set(evals.map((e) => e.receiptId));
      return {
        jsonBody: {
          report: aggregate(evals),
          pending: docs.filter((d) => !checked.has(d.id)).length,
          receipts: evals
            .sort((a, b) => (b.receiptDate || b.evaluatedAt).localeCompare(a.receiptDate || a.evaluatedAt))
            .map(summary),
        },
      };
    } catch (err) {
      context.error(err);
      return { status: 500, jsonBody: { error: 'Could not load the accuracy report.' } };
    }
  },
});

http('evaluationRun', {
  route: 'evaluation/run',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    const started = Date.now();
    try {
      const [evals, docs] = await Promise.all([userEvaluations(user.userId), userReceipts(user.userId)]);
      const checked = new Set(evals.map((e) => e.receiptId));
      const todo = docs.filter((d) => !checked.has(d.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const results = [];
      for (const doc of todo.slice(0, MAX_PER_RUN)) {
        if (Date.now() - started > RUN_BUDGET_MS) break;
        results.push((await evaluateReceipt(doc, user.userId, context)).status);
      }
      const stored = results.filter((s) => s !== 'retry').length;
      return {
        jsonBody: {
          evaluated: results.filter((s) => s === 'done').length,
          noGroundTruth: results.filter((s) => s === 'no-ground-truth').length,
          retryLater: results.filter((s) => s === 'retry').length,
          remaining: todo.length - stored,
        },
      };
    } catch (err) {
      context.error(err);
      if (err instanceof ServiceError) {
        const quota = err.status === 403 || err.status === 429;
        return {
          status: quota ? 429 : 502,
          jsonBody: { error: quota ? `${err.service} free-tier limit reached. Try again later.` : `${err.service} failed (${err.status}).` },
        };
      }
      return { status: 500, jsonBody: { error: 'The accuracy check failed.' } };
    }
  },
});

module.exports = { evaluateReceipt };
