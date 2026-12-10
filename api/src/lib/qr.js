'use strict';

// Finds the Serbian fiscal QR code in a receipt photo, on the server.
//
// Uses zxing-wasm (zxing-cpp compiled to WebAssembly, MIT). Fiscal QR codes hold ~850 characters,
// which makes them dense; pure-JS decoders such as jsQR fail on real phone photos, zxing-cpp reads
// them in ~10 ms. It also decodes the JPEG itself, so no image library is needed.

const fs = require('node:fs');
const { prepareZXingModule, readBarcodes } = require('zxing-wasm/reader');

const FISCAL_QR = /^https?:\/\/suf\.purs\.gov\.rs\/v\/?\?/i;
let ready;

/** Loads the bundled .wasm once per worker. By default zxing-wasm would download it from a CDN. */
function init() {
  ready ??= prepareZXingModule({
    overrides: { wasmBinary: fs.readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm')) },
    fireImmediately: true,
  });
  return ready;
}

/** Returns the suf.purs.gov.rs link in the image (JPEG/PNG bytes), or null. Never throws. */
async function findFiscalQr(image, log) {
  try {
    await init();
    const results = await readBarcodes(new Uint8Array(image), {
      formats: ['QRCode'],
      tryHarder: true,
      maxNumberOfSymbols: 4,
    });
    const hit = results.find((r) => r.isValid && FISCAL_QR.test(r.text.trim()));
    return hit ? hit.text.trim() : null;
  } catch (err) {
    log?.warn?.(`QR scan failed: ${err.message}`);
    return null;
  }
}

const { traced } = require('./telemetry');

// Local (zxing-wasm), free: traced for its latency next to the cloud calls.
module.exports = { findFiscalQr: traced('QR decoder', 'zxing-wasm (local)', findFiscalQr) };
