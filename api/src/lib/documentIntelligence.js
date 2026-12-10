'use strict';

const { env, ServiceError, sleep, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

// Document Intelligence v4.0 GA REST API.
const API_VERSION = '2024-11-30';
// SWA managed functions time out after ~45 s, so stop polling well before that.
const POLL_DEADLINE_MS = 30_000;

/**
 * Sends the image to the prebuilt receipt model and waits for the result.
 * The analyze call is asynchronous: POST returns 202 + Operation-Location, then we poll.
 */
async function analyzeReceipt(image, contentType) {
  const endpoint = env('DOCINTEL_ENDPOINT');
  const key = env('DOCINTEL_KEY');

  const start = await fetchWithRetry(
    `${endpoint}/documentintelligence/documentModels/prebuilt-receipt:analyze?api-version=${API_VERSION}`,
    {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': contentType },
      body: image,
    },
  );
  if (start.status !== 202) {
    throw new ServiceError('Document Intelligence', start.status, await start.text());
  }

  const operationUrl = start.headers.get('operation-location');
  const deadline = Date.now() + POLL_DEADLINE_MS;
  while (Date.now() < deadline) {
    await sleep(1500);
    const poll = await fetchWithRetry(operationUrl, { headers: { 'Ocp-Apim-Subscription-Key': key } });
    if (!poll.ok) throw new ServiceError('Document Intelligence', poll.status, await poll.text());
    const body = await poll.json();
    if (body.status === 'succeeded') return body.analyzeResult;
    if (body.status === 'failed') {
      throw new ServiceError('Document Intelligence', 422, JSON.stringify(body.error || body));
    }
  }
  throw new ServiceError('Document Intelligence', 504, 'Timed out waiting for the analysis');
}

// ---------- Mapping the model output to our receipt shape ----------

function text(field) {
  if (!field) return null;
  return field.valueString ?? field.content ?? null;
}

function money(field) {
  if (!field) return null;
  if (field.valueCurrency) {
    return { amount: field.valueCurrency.amount ?? null, currency: field.valueCurrency.currencyCode || null };
  }
  if (typeof field.valueNumber === 'number') return { amount: field.valueNumber, currency: null };
  return null;
}

// The receipt model classifies the document; turn that into a readable category.
const CATEGORIES = {
  'receipt.retailMeal': 'Shopping & meals',
  'receipt.creditCard': 'Card slip',
  'receipt.gas': 'Fuel',
  'receipt.parking': 'Parking',
  'receipt.hotel': 'Hotel',
};

function categoryFor(docType) {
  return CATEGORIES[docType] || 'Other';
}

/** Turns a Document Intelligence analyzeResult into the fields we store. */
function mapReceipt(analyzeResult) {
  const doc = analyzeResult?.documents?.[0];
  const f = doc?.fields || {};

  const total = money(f.Total);
  const subtotal = money(f.Subtotal);
  const tax = money(f.TotalTax);

  const items = (f.Items?.valueArray || [])
    .map((item) => {
      const o = item.valueObject || {};
      return {
        description: text(o.Description),
        quantity: o.Quantity?.valueNumber ?? null,
        price: money(o.TotalPrice)?.amount ?? money(o.Price)?.amount ?? null,
      };
    })
    .filter((i) => i.description || i.price !== null);

  return {
    merchant: text(f.MerchantName),
    date: f.TransactionDate?.valueDate ?? null,
    total: total?.amount ?? null,
    currency: total?.currency || subtotal?.currency || null,
    subtotal: subtotal?.amount ?? null,
    tax: tax?.amount ?? null,
    category: categoryFor(doc?.docType),
    items,
    confidence: doc?.confidence ?? null,
    fieldConfidence: {
      merchant: f.MerchantName?.confidence ?? null,
      date: f.TransactionDate?.confidence ?? null,
      total: f.Total?.confidence ?? null,
      tax: f.TotalTax?.confidence ?? null,
    },
    // Full OCR text. Never stored as-is: it goes through PII redaction first.
    text: analyzeResult?.content || '',
  };
}

const tracedAnalyzeReceipt = traced('Document Intelligence', 'prebuilt-receipt', analyzeReceipt, {
  unitsOf: (result) => ({ pages: result?.pages?.length ?? 1 }),
});

module.exports = { analyzeReceipt: tracedAnalyzeReceipt, mapReceipt, categoryFor, CATEGORIES, API_VERSION };
