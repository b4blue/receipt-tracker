# 0001: Read Serbian receipts from the Tax Administration before OCR

**Status:** accepted

## Context
Every Serbian fiscal receipt has a QR code linking to the Tax Administration's copy of it
(suf.purs.gov.rs). That copy has the exact store, date, total, VAT and every line item. OCR of a
crumpled thermal-paper photo never will.

## Decision
Look for the QR code first. If the government copy can be fetched, use it (marked "verified") and
skip Document Intelligence. Fall back to Document Intelligence only when there is no QR code or the
lookup fails, and then still take the total and date from the QR payload, which is signed.

## Consequences
- Verified receipts are exact and cost no Document Intelligence page.
- The same data becomes free ground truth for measuring Document Intelligence (the AI accuracy screen).
- The app depends on an external public service; failures fall back to OCR and are logged as
  `Tax Administration` calls in Application Insights.
