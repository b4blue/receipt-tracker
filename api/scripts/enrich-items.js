'use strict';

// Adds English names and item categories to stored receipts that don't have them yet (or to
// all receipts with --all), then reindexes their line items in AI Search.
// Usage: scripts/enrich.sh [--all]  (pipes the Static Web App's settings in on stdin)

const { CosmosClient } = require('@azure/cosmos');

const all = process.argv.includes('--all');
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', async () => {
  Object.assign(process.env, JSON.parse(input));
  const { enrichItems, needsEnrichment } = require('../src/lib/items');
  const { translate, detectLanguage } = require('../src/lib/translator');
  const { chat } = require('../src/lib/openai');
  const { indexReceipt } = require('../src/lib/search');
  const container = new CosmosClient({ endpoint: process.env.COSMOS_ENDPOINT, key: process.env.COSMOS_KEY })
    .database('receipts')
    .container('receipts');
  const { resources } = await container.items.query('SELECT * FROM c').fetchAll();
  const todo = resources.filter((doc) => all || needsEnrichment(doc));
  let items = 0;
  for (const doc of todo) {
    const { items: enriched, enrichment } = await enrichItems(doc, { translate, detectLanguage, chat });
    const updated = { ...doc, items: enriched, enrichment };
    await container.item(doc.id, doc.userId).replace(updated);
    items += await indexReceipt(updated);
    console.log(`${doc.date || doc.createdAt.slice(0, 10)} ${doc.merchant}: translation ${enrichment.translation}, categories ${enrichment.categories}`);
  }
  console.log(`Enriched ${todo.length} of ${resources.length} receipts (${items} line items reindexed).`);
});
