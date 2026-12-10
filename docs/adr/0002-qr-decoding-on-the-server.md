# 0002: Decode the fiscal QR code on the server

**Status:** accepted

## Context
The fiscal QR code encodes a URL of about 850 characters, so the code is very dense. In the browser, jsQR
and @zxing/library both failed on a real phone photo of a receipt.

## Decision
Decode on the server with zxing-wasm (the C++ ZXing compiled to WebAssembly), with the wasm file
bundled so it needs no network.

## Consequences
- Reads the real photo in about 40 ms.
- The PWA stays light and the photo is decoded once, in the same request that reads it.
- One more dependency in the API (the reader wasm is about 0.95 MB).
