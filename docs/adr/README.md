# Architecture decision records

Short records of the decisions that shaped this app: the context, what was chosen, and what it costs.

| # | Decision |
|---|---|
| [0001](0001-fiscal-data-before-ocr.md) | Read Serbian receipts from the Tax Administration before OCR |
| [0002](0002-qr-decoding-on-the-server.md) | Decode the fiscal QR code on the server |
| [0003](0003-api-keys-not-managed-identity.md) | API keys in app settings, not managed identity |
| [0004](0004-rest-instead-of-sdks.md) | Call Azure services over REST, without SDKs |
| [0005](0005-code-computes-model-words.md) | Code computes the numbers; the model only words them |
| [0006](0006-free-tiers-with-quality-gates.md) | Free tiers everywhere, guarded by quality gates and limits |
