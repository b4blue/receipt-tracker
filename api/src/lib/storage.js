'use strict';

const { CosmosClient } = require('@azure/cosmos');
const { BlobServiceClient } = require('@azure/storage-blob');
const { env } = require('./config');

// Clients are created once per Functions worker and reused across requests.
let cosmosClient;
let receiptsContainer;
let usageContainer;
let evaluationsContainer;
let photosContainer;

function database() {
  cosmosClient ??= new CosmosClient({ endpoint: env('COSMOS_ENDPOINT'), key: env('COSMOS_KEY') });
  return cosmosClient.database('receipts');
}

function receipts() {
  receiptsContainer ??= database().container('receipts');
  return receiptsContainer;
}

/** Per-user, per-day question counters for the assistant (documents expire after 2 days). */
function usage() {
  usageContainer ??= database().container('usage');
  return usageContainer;
}

/** Document Intelligence accuracy results, keyed by receipt id. */
function evaluations() {
  evaluationsContainer ??= database().container('evaluations');
  return evaluationsContainer;
}

function photos() {
  if (!photosContainer) {
    photosContainer = BlobServiceClient.fromConnectionString(env('STORAGE_CONNECTION_STRING')).getContainerClient(
      'receipts',
    );
  }
  return photosContainer;
}

module.exports = { receipts, usage, evaluations, photos };
