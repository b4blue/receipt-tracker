'use strict';

// Rebuilds the AI Search item index from Cosmos DB (all users' receipts).
// Usage: scripts/reindex.sh  (pipes the Static Web App's settings in on stdin)

const { CosmosClient } = require('@azure/cosmos');

let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', async () => {
  Object.assign(process.env, JSON.parse(input));
  const { indexReceipt } = require('../src/lib/search');
  const container = new CosmosClient({ endpoint: process.env.COSMOS_ENDPOINT, key: process.env.COSMOS_KEY })
    .database('receipts')
    .container('receipts');
  const { resources } = await container.items.query('SELECT * FROM c').fetchAll();
  let items = 0;
  for (const doc of resources) {
    items += await indexReceipt(doc);
    process.stdout.write('.');
  }
  console.log(`\nIndexed ${items} line items from ${resources.length} receipts.`);
});
