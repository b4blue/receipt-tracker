'use strict';

// Server-side QR decoding. The fixture is a synthetic phone-style photo of the
// public sample QR from turanjanin/serbian-fiscal-receipts-parser (not a real user's receipt).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { findFiscalQr } = require('../src/lib/qr');

const urls = require('./fixtures/fiscal/urls.json');

test('finds the fiscal QR link in a photo without touching the network', async () => {
  const realFetch = global.fetch;
  global.fetch = async (u) => { throw new Error(`network used: ${u}`); };
  try {
    const photo = fs.readFileSync(path.join(__dirname, 'fixtures', 'qr-sample-photo.jpg'));
    assert.equal(await findFiscalQr(photo), urls.it_can_decode_valid_url);
  } finally {
    global.fetch = realFetch;
  }
});

test('returns null for images without a fiscal QR, and for garbage', async () => {
  const icon = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'icons', 'icon-512.png'));
  assert.equal(await findFiscalQr(icon), null);
  assert.equal(await findFiscalQr(Buffer.from('not an image')), null);
});
