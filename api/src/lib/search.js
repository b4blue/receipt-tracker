'use strict';

// Azure AI Search: one document per receipt line item, searchable by keywords (BM25) and by
// meaning (vectors from Azure OpenAI embeddings) at once — "hybrid search". The assistant
// uses it to answer "when did I last buy coffee?" even when the receipt says "NESCAFE 100G".
//
// Documents are pushed by the API whenever a receipt is created, re-read, edited or deleted,
// so no indexer or Cosmos DB connection is needed.

const { env, ServiceError, fetchWithRetry } = require('./config');
const { embed, EMBEDDING_DIMENSIONS } = require('./openai');
const { traced } = require('./telemetry');

const INDEX = 'receipt-items';
const API_VERSION = '2024-07-01';

const INDEX_DEFINITION = {
  name: INDEX,
  fields: [
    { name: 'id', type: 'Edm.String', key: true, filterable: true },
    { name: 'userId', type: 'Edm.String', filterable: true, retrievable: false },
    { name: 'receiptId', type: 'Edm.String', filterable: true },
    { name: 'merchant', type: 'Edm.String', searchable: true, filterable: true },
    { name: 'date', type: 'Edm.DateTimeOffset', filterable: true, sortable: true },
    { name: 'category', type: 'Edm.String', filterable: true, facetable: true },
    { name: 'description', type: 'Edm.String', searchable: true },
    { name: 'descriptionEn', type: 'Edm.String', searchable: true, analyzer: 'en.microsoft' },
    { name: 'itemCategory', type: 'Edm.String', filterable: true, facetable: true },
    { name: 'quantity', type: 'Edm.Double' },
    { name: 'unit', type: 'Edm.String' },
    { name: 'price', type: 'Edm.Double', sortable: true },
    { name: 'currency', type: 'Edm.String', filterable: true },
    {
      name: 'descriptionVector',
      type: 'Collection(Edm.Single)',
      searchable: true,
      retrievable: false,
      stored: false, // only needed for search, never returned: saves index space
      dimensions: EMBEDDING_DIMENSIONS,
      vectorSearchProfile: 'items-hnsw',
    },
  ],
  vectorSearch: {
    algorithms: [{ name: 'hnsw', kind: 'hnsw', hnswParameters: { metric: 'cosine' } }],
    profiles: [{ name: 'items-hnsw', algorithm: 'hnsw' }],
  },
};

async function requestUntraced(path, init = {}) {
  const res = await fetchWithRetry(`${env('SEARCH_ENDPOINT')}/${path}${path.includes('?') ? '&' : '?'}api-version=${API_VERSION}`, {
    ...init,
    headers: { 'api-key': env('SEARCH_KEY'), 'Content-Type': 'application/json', ...(init.headers || {}) },
  }, 3);
  if (!res.ok && res.status !== 207) throw new ServiceError('AI Search', res.status, await res.text());
  return res.status === 204 ? null : res.json();
}

const request = traced('AI Search', (path) => (path.endsWith('/docs/search') ? 'search' : path.endsWith('/docs/index') ? 'index documents' : 'index definition'), requestUntraced);

let indexReady;

/** Creates or updates the index once per worker (PUT is idempotent). */
function ensureIndex() {
  indexReady ??= request(`indexes/${INDEX}`, { method: 'PUT', body: JSON.stringify(INDEX_DEFINITION) })
    .catch((err) => {
      indexReady = undefined; // try again on the next call
      throw err;
    });
  return indexReady;
}

/** OData string literal: single quotes doubled. */
const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The filter every query gets: this user's items only, optionally within dates (inclusive). */
function buildFilter(userId, { from, to } = {}) {
  const parts = [`userId eq ${quote(userId)}`];
  if (from && DAY.test(from)) parts.push(`date ge ${from}T00:00:00Z`);
  if (to && DAY.test(to)) parts.push(`date le ${to}T00:00:00Z`);
  return parts.join(' and ');
}

const receiptDay = (doc) => doc.date || doc.createdAt.slice(0, 10);

/** Search documents for a receipt's line items (without vectors). */
function itemDocuments(doc) {
  return (doc.items || [])
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => item.description && item.description.trim())
    .map(({ item, i }) => ({
      id: `${doc.id}-${i}`,
      userId: doc.userId,
      receiptId: doc.id,
      merchant: doc.merchant || null,
      date: `${receiptDay(doc)}T00:00:00Z`,
      category: doc.category || null,
      description: item.description.trim(),
      descriptionEn: item.en || null,
      itemCategory: item.itemCategory || null,
      quantity: Number.isFinite(item.quantity) ? item.quantity : null,
      unit: item.unit || null,
      price: Number.isFinite(item.price) ? item.price : null,
      currency: doc.currency || null,
    }));
}

async function existingIds(receiptId) {
  const body = await request(`indexes/${INDEX}/docs/search`, {
    method: 'POST',
    body: JSON.stringify({ search: '*', filter: `receiptId eq ${quote(receiptId)}`, select: 'id', top: 1000 }),
  });
  return body.value.map((d) => d.id);
}

/** (Re)indexes all line items of a receipt: embeds descriptions, replaces old documents. */
async function indexReceipt(doc) {
  await ensureIndex();
  const docs = itemDocuments(doc);
  // Embedding the original and the English name together lets "painkiller" find "FEBRICET TBL".
  const vectors = await embed(docs.map((d) => (d.descriptionEn ? `${d.description} (${d.descriptionEn})` : d.description)));
  const keep = new Set(docs.map((d) => d.id));
  const stale = (await existingIds(doc.id)).filter((id) => !keep.has(id));
  const actions = [
    ...stale.map((id) => ({ '@search.action': 'delete', id })),
    ...docs.map((d, i) => ({ '@search.action': 'mergeOrUpload', ...d, descriptionVector: vectors[i] })),
  ];
  if (actions.length) {
    await request(`indexes/${INDEX}/docs/index`, { method: 'POST', body: JSON.stringify({ value: actions }) });
  }
  return docs.length;
}

/** After an edit: update merchant/date/category/currency on the items without re-embedding. */
async function updateReceiptFields(doc) {
  await ensureIndex();
  const fields = itemDocuments(doc).map(({ description, descriptionEn, quantity, unit, price, ...rest }) => ({
    '@search.action': 'merge',
    ...rest,
  }));
  if (fields.length) {
    // A 207 with per-item 404s just means the receipt was never indexed: fine.
    await request(`indexes/${INDEX}/docs/index`, { method: 'POST', body: JSON.stringify({ value: fields }) });
  }
}

async function removeReceipt(receiptId) {
  await ensureIndex();
  const ids = await existingIds(receiptId);
  if (ids.length) {
    await request(`indexes/${INDEX}/docs/index`, {
      method: 'POST',
      body: JSON.stringify({ value: ids.map((id) => ({ '@search.action': 'delete', id })) }),
    });
  }
}

/**
 * Hybrid search over the user's line items: keyword matching on item and store names, plus
 * vector similarity on the item name, merged by Reciprocal Rank Fusion.
 */
async function searchItems(userId, query, { from, to, top = 10 } = {}) {
  await ensureIndex();
  const [vector] = await embed([query]);
  const body = await request(`indexes/${INDEX}/docs/search`, {
    method: 'POST',
    body: JSON.stringify({
      search: query,
      searchFields: 'description,descriptionEn,merchant',
      filter: buildFilter(userId, { from, to }),
      vectorQueries: [{ kind: 'vector', vector, fields: 'descriptionVector', k: 30 }],
      select: 'receiptId,merchant,date,category,description,descriptionEn,itemCategory,quantity,unit,price,currency',
      top,
    }),
  });
  return body.value.map(({ '@search.score': score, date, ...hit }) => ({
    ...hit,
    date: date ? date.slice(0, 10) : null,
    score: Math.round(score * 1000) / 1000,
  }));
}

module.exports = { indexReceipt, updateReceiptFields, removeReceipt, searchItems, buildFilter, itemDocuments, INDEX };
