'use strict';

// Turns a Serbian fiscal QR link into the receipt shape the app stores.
const {
  normalizeVerificationUrl, decodePayload, fetchReceipt: fetchReceiptUntraced, belgradeDateTime, guessCategory, merchantName, stripPersonalLines,
} = require('./fiscal');
const { traced } = require('./telemetry');

/**
 * Reads a receipt from its QR link.
 * Returns null when there's no valid link, { status: 'verified', receipt } when the Tax Administration
 * answered, or { status: 'unreachable', payload } when only the offline QR data is available.
 */
// The Tax Administration's public receipt service (not AI, but an external call worth timing).
const fetchReceipt = traced('Tax Administration', 'fiscal receipt lookup', fetchReceiptUntraced);

async function readFiscalReceipt(rawLink, log) {
  const link = normalizeVerificationUrl(rawLink);
  if (!link) return null;

  let payload;
  try {
    payload = decodePayload(link.vl);
  } catch (err) {
    log.warn(`Ignoring invalid fiscal QR payload: ${err.message}`);
    return null;
  }

  try {
    const fiscal = await fetchReceipt(link.url);
    return { status: 'verified', receipt: fromFiscal(fiscal, payload, link) };
  } catch (err) {
    log.warn(`Tax Administration lookup failed, falling back to OCR: ${err.message}`);
    return { status: 'unreachable', payload, link };
  }
}

function fiscalInfo(status, payload, link, extra = {}) {
  const { time } = belgradeDateTime(payload.date);
  return {
    status,
    invoiceNumber: payload.receiptNumber,
    counter: payload.receiptCounter,
    type: payload.type,
    time,
    // The link can carry the buyer's ID (company PIB or personal JMBG); only keep it when it doesn't.
    verificationUrl: payload.buyerId ? null : link.url,
    ...extra,
  };
}

function fromFiscal(r, payload, link) {
  const sign = r.refund ? -1 : 1;
  return {
    merchant: merchantName(r.store),
    date: belgradeDateTime(r.date).date,
    total: sign * r.totalAmount,
    currency: 'RSD',
    subtotal: null,
    tax: r.totalTax,
    category: guessCategory(r.store),
    items: r.items.map((i) => ({ description: i.name, quantity: i.quantity, unit: i.unit, price: i.total })),
    confidence: 1,
    fieldConfidence: { merchant: 1, date: 1, total: 1 },
    text: stripPersonalLines(r.journal),
    fiscal: fiscalInfo('verified', payload, link, {
      invoiceNumber: r.number,
      counter: r.counter,
      type: r.type,
      store: r.store,
      taxes: r.taxes,
      payments: r.payments,
    }),
  };
}

/** The QR code was readable but the Tax Administration wasn't: trust the QR for total and date. */
function applyQrPayload(receipt, { payload, link }) {
  const sign = payload.transactionType === 'Refund' ? -1 : 1;
  receipt.total = sign * payload.totalAmount;
  receipt.date = belgradeDateTime(payload.date).date;
  receipt.currency = 'RSD';
  receipt.fieldConfidence = { ...receipt.fieldConfidence, total: 1, date: 1 };
  receipt.fiscal = fiscalInfo('unreachable', payload, link);
  return receipt;
}

module.exports = { readFiscalReceipt, applyQrPayload };
