'use strict';

const crypto = require('node:crypto');
const { http } = require('../lib/telemetry');
const { getPrincipal, isAllowed, requireUser } = require('../lib/auth');
const { analyzeReceipt, mapReceipt } = require('../lib/documentIntelligence');
const { redactPii } = require('../lib/language');
const { receipts, evaluations, photos } = require('../lib/storage');
const { optionalEnv, ServiceError } = require('../lib/config');
const { validatePatch } = require('../lib/validate');
const { readFiscalReceipt, applyQrPayload } = require('../lib/fiscalReceipt');
const { findFiscalQr } = require('../lib/qr');
const { indexReceipt, updateReceiptFields, removeReceipt } = require('../lib/search');
const { enrichItems } = require('../lib/items');
const { translate, detectLanguage } = require('../lib/translator');
const { chat } = require('../lib/openai');
const { checkReceiptPhoto, PhotoQualityError } = require('../lib/vision');

/**
 * Keeps the AI Search item index in step with Cosmos DB. Search is a secondary copy for the
 * assistant, so a failure here is logged and never fails the user's scan, edit or delete.
 */
async function syncSearch(context, action, work) {
  try {
    await work();
  } catch (err) {
    context.warn(`AI Search ${action} failed; run "npm run reindex" to repair`, err);
  }
}

// Document Intelligence F0 accepts files up to 4 MB. The PWA resizes photos well below this.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png' };

/** What the browser gets back: everything except internal fields. */
function toClient(doc) {
  const { userId, image, _rid, _self, _etag, _attachments, _ts, ...rest } = doc;
  return rest;
}

function errorResponse(context, err, fallbackMessage) {
  if (err instanceof PhotoQualityError) {
    // Not a failure: the app asks "use it anyway?" and resends with X-Photo-Check: skip.
    return { status: 422, jsonBody: { error: err.message, problem: err.problem, check: err.check } };
  }
  context.error(err);
  if (err instanceof ServiceError) {
    const quota = err.status === 403 || err.status === 429;
    return {
      status: quota ? 429 : 502,
      jsonBody: {
        error: quota
          ? `${err.service} free-tier limit reached. Try again later (limits reset monthly).`
          : `${err.service} could not process the request (${err.status}).`,
      },
    };
  }
  return { status: 500, jsonBody: { error: fallbackMessage } };
}

// ---------- GET /api/me : who am I, and am I on the allowed list? ----------

http('me', {
  route: 'me',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request) => {
    const principal = getPrincipal(request);
    if (!principal) return { status: 401, jsonBody: { error: 'Please sign in first.' } };
    return {
      jsonBody: {
        userDetails: principal.userDetails,
        identityProvider: principal.identityProvider,
        allowed: isAllowed(principal),
        defaultCurrency: optionalEnv('DEFAULT_CURRENCY', 'EUR'),
      },
    };
  },
});

// ---------- /api/receipts : list (GET) and scan a new receipt (POST) ----------

http('receipts', {
  route: 'receipts',
  methods: ['GET', 'POST'],
  authLevel: 'anonymous', // SWA route rules + requireUser() do the auth
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    return request.method === 'GET' ? listReceipts(user, context) : createReceipt(request, user, context);
  },
});

async function listReceipts(user, context) {
  try {
    const { resources } = await receipts()
      .items.query(
        {
          query:
            'SELECT c.id, c.merchant, c.date, c.total, c.currency, c.category, c.createdAt, c.edited, c.source, ' +
            // Just category and price per line item: enough for the "Products" chart, and small.
            // (objects, not [category, price] pairs: Cosmos drops undefined values, which would shift a pair)
            'ARRAY(SELECT VALUE { c: i.itemCategory, p: i.price } FROM i IN c.items) AS itemTotals ' +
            'FROM c WHERE c.userId = @userId ORDER BY c.createdAt DESC',
          parameters: [{ name: '@userId', value: user.userId }],
        },
        { partitionKey: user.userId },
      )
      .fetchAll();
    return { jsonBody: resources };
  } catch (err) {
    return errorResponse(context, err, 'Could not load receipts.');
  }
}

/**
 * The reading pipeline, shared by "scan" and "read again":
 *  1. Serbian fiscal receipt? Find its QR code in the photo (or take a link a client sent) and get
 *     exact items from the Tax Administration, for free.
 *  2. Otherwise, or if that lookup fails, read the photo with Document Intelligence. On a new
 *     scan, Vision first checks it is a sharp receipt, so a bad photo doesn't cost a page.
 *  3. Redact personal data from the text. If redaction fails, no text is stored at all.
 *  4. Translate item names to English and put each item in a category (Translator + Azure OpenAI).
 *     Failures here never block saving; `npm run enrich` fills gaps later.
 */
async function readReceiptImage(image, contentType, clientQrLink, context, { checkPhoto = false } = {}) {
  const qrLink = clientQrLink || (await findFiscalQr(image, context));
  const fiscal = await readFiscalReceipt(qrLink, context);
  let receipt;
  let photoCheck = null;
  if (fiscal?.status === 'verified') {
    receipt = fiscal.receipt;
  } else {
    if (checkPhoto) photoCheck = await checkReceiptPhoto(image, context); // throws for a bad photo
    receipt = mapReceipt(await analyzeReceipt(image, contentType));
    if (fiscal) applyQrPayload(receipt, fiscal);
  }

  let pii = { redactedText: null, categories: [], truncated: false, status: 'failed' };
  try {
    pii = { ...(await redactPii(receipt.text, optionalEnv('PII_LANGUAGE', 'en'))), status: 'ok' };
  } catch (err) {
    context.warn('PII redaction failed, storing receipt without text', err);
  }

  const result = {
    merchant: receipt.merchant,
    date: receipt.date,
    total: receipt.total,
    currency: receipt.currency || optionalEnv('DEFAULT_CURRENCY', 'EUR'),
    subtotal: receipt.subtotal,
    tax: receipt.tax,
    category: receipt.category,
    items: receipt.items,
    confidence: receipt.confidence,
    fieldConfidence: receipt.fieldConfidence,
    redactedText: pii.redactedText,
    piiCategories: pii.categories,
    piiStatus: pii.status,
    textTruncated: pii.truncated,
    source: fiscal?.status === 'verified' ? 'fiscal' : 'ocr',
    fiscal: receipt.fiscal ?? null,
    photoCheck,
  };
  const { items, enrichment } = await enrichItems(result, { translate, detectLanguage, chat }, context);
  return { ...result, items, enrichment };
}

async function createReceipt(request, user, context) {
  const contentType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const extension = IMAGE_TYPES[contentType];
  if (!extension) {
    return { status: 415, jsonBody: { error: 'Send a JPEG or PNG image.' } };
  }
  const image = Buffer.from(await request.arrayBuffer());
  if (image.length === 0) return { status: 400, jsonBody: { error: 'The image is empty.' } };
  if (image.length > MAX_IMAGE_BYTES) {
    return { status: 413, jsonBody: { error: 'The image is larger than 4 MB.' } };
  }

  const id = crypto.randomUUID();
  const blobName = `${user.userId}/${id}.${extension}`;
  const blob = photos().getBlockBlobClient(blobName);

  try {
    // 1. Keep the original photo in a private blob container.
    await blob.uploadData(image, { blobHTTPHeaders: { blobContentType: contentType } });

    // 2-3. Read it (fiscal QR or Document Intelligence) and redact the text.
    const now = new Date().toISOString();
    const doc = {
      id,
      userId: user.userId,
      createdAt: now,
      updatedAt: now,
      ...(await readReceiptImage(image, contentType, request.headers.get('x-fiscal-url'), context, {
        checkPhoto: request.headers.get('x-photo-check') !== 'skip',
      })),
      edited: false,
      image: { blobName, contentType },
    };
    await receipts().items.create(doc);
    await syncSearch(context, 'index', () => indexReceipt(doc));
    return { status: 201, jsonBody: toClient(doc) };
  } catch (err) {
    await blob.deleteIfExists().catch(() => {});
    return errorResponse(context, err, 'Could not process the receipt.');
  }
}

// ---------- /api/receipts/{id} : read, correct, delete ----------

http('receipt', {
  route: 'receipts/{id}',
  methods: ['GET', 'PATCH', 'DELETE'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;

    try {
      // Reading with the user's partition key means nobody can open someone else's receipt.
      const item = receipts().item(request.params.id, user.userId);
      const { resource: doc } = await item.read();
      if (!doc) return { status: 404, jsonBody: { error: 'Receipt not found.' } };

      if (request.method === 'GET') return { jsonBody: toClient(doc) };

      if (request.method === 'DELETE') {
        await photos().getBlockBlobClient(doc.image.blobName).deleteIfExists();
        await item.delete();
        await evaluations().item(doc.id, user.userId).delete().catch((err) => {
          if (err.code !== 404) context.warn('Could not delete the accuracy result', err);
        });
        await syncSearch(context, 'delete', () => removeReceipt(doc.id));
        return { status: 204 };
      }

      // PATCH: let the user fix fields the model got wrong.
      let body;
      try {
        body = await request.json();
      } catch {
        return { status: 400, jsonBody: { error: 'Body must be JSON.' } };
      }
      const { changes, error } = validatePatch(body);
      if (error) return { status: 400, jsonBody: { error } };
      const updated = { ...doc, ...changes, edited: true, updatedAt: new Date().toISOString() };
      await item.replace(updated);
      await syncSearch(context, 'update', () => updateReceiptFields(updated));
      return { jsonBody: toClient(updated) };
    } catch (err) {
      return errorResponse(context, err, 'Something went wrong.');
    }
  },
});

// ---------- POST /api/receipts/{id}/reprocess : run the reading pipeline again on the stored photo ----------

http('receiptReprocess', {
  route: 'receipts/{id}/reprocess',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    try {
      const item = receipts().item(request.params.id, user.userId);
      const { resource: doc } = await item.read();
      if (!doc) return { status: 404, jsonBody: { error: 'Receipt not found.' } };
      const image = await photos().getBlockBlobClient(doc.image.blobName).downloadToBuffer();
      const fresh = await readReceiptImage(image, doc.image.contentType, null, context);
      const updated = { ...doc, ...fresh, photoCheck: fresh.photoCheck ?? doc.photoCheck ?? null, edited: false, updatedAt: new Date().toISOString() };
      await item.replace(updated);
      await syncSearch(context, 'index', () => indexReceipt(updated));
      return { jsonBody: toClient(updated) };
    } catch (err) {
      return errorResponse(context, err, 'Could not read the receipt again.');
    }
  },
});

// ---------- GET /api/receipts/{id}/image : the photo, only for its owner ----------

http('receiptImage', {
  route: 'receipts/{id}/image',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    try {
      const { resource: doc } = await receipts().item(request.params.id, user.userId).read();
      if (!doc) return { status: 404, jsonBody: { error: 'Receipt not found.' } };
      const body = await photos().getBlockBlobClient(doc.image.blobName).downloadToBuffer();
      return {
        body,
        headers: { 'Content-Type': doc.image.contentType, 'Cache-Control': 'private, max-age=86400' },
      };
    } catch (err) {
      return errorResponse(context, err, 'Could not load the photo.');
    }
  },
});
