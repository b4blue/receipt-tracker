'use strict';

/**
 * Serbian fiscal receipts (e-fiskalizacija, since 2022).
 *
 * Every receipt carries a QR code with a link to https://suf.purs.gov.rs/v/?vl=...
 *  - The `vl` payload can be decoded offline: total, date/time, counters, receipt type, buyer ID.
 *    It does NOT contain the items.
 *  - Requesting the same link with `Accept: application/json` returns the store details and the
 *    full receipt text ("journal"), from which the items, VAT and payments are parsed.
 *
 * Ported to JavaScript from turanjanin/serbian-fiscal-receipts-parser (PHP),
 * MIT License, Copyright (c) Jovan Turanjanin. See test/fixtures/fiscal/LICENSE-serbian-fiscal-receipts-parser.md
 */

const crypto = require('node:crypto');

const HOST = 'suf.purs.gov.rs';
const SECTION = '='.repeat(40);
const SUB_SECTION = '-'.repeat(40);
const FETCH_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1_000_000;

class FiscalError extends Error {}

// ---------- verification URL ----------

/**
 * Returns { url, vl } for a genuine verification link, or null for anything else.
 * The rebuilt URL always points at the fixed host, so the API can never be steered
 * into requesting some other address (SSRF).
 */
function normalizeVerificationUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.hostname !== HOST) return null;
  if (url.port || url.username || url.password) return null;
  if (url.pathname !== '/v/' && url.pathname !== '/v') return null;

  // Don't use URLSearchParams: it turns '+' (valid base64) into a space.
  let vl = null;
  for (const part of url.search.replace(/^\?/, '').split('&')) {
    if (part.startsWith('vl=')) {
      try {
        vl = decodeURIComponent(part.slice(3));
      } catch {
        return null;
      }
      break;
    }
  }
  if (!vl || !/^[A-Za-z0-9+/=]+$/.test(vl)) return null;
  return { url: `https://${HOST}/v/?vl=${encodeURIComponent(vl)}`, vl };
}

const INVOICE_TYPES = ['Normal', 'Proforma', 'Copy', 'Training', 'Advance'];
const TRANSACTION_TYPES = ['Sale', 'Refund'];
const COUNTER_SUFFIX = {
  'Normal Sale': 'ПП', 'Normal Refund': 'ПР', 'Proforma Sale': 'ПП', 'Proforma Refund': 'ПР',
  'Copy Sale': 'КП', 'Copy Refund': 'КР', 'Training Sale': 'ОП', 'Training Refund': 'ОР',
  'Advance Sale': 'АП', 'Advance Refund': 'АР',
};

/** Decodes the `vl` payload offline (no network). Throws FiscalError if it isn't valid. */
function decodePayload(vl) {
  const bytes = Buffer.from(vl, 'base64');
  if (bytes.length < 572 || bytes.length > 848) throw new FiscalError('The length of payload is out of bounds.');

  const data = bytes.subarray(0, -16);
  const hash = bytes.subarray(-16);
  if (!crypto.createHash('md5').update(data).digest().equals(hash)) {
    throw new FiscalError('The hash does not correspond with the given data.');
  }

  const requestedBy = bytes.toString('latin1', 1, 9);
  const signedBy = bytes.toString('latin1', 9, 17);
  const totalCounter = bytes.readUInt32LE(17);
  const transactionTypeCounter = bytes.readUInt32LE(21);
  const invoiceType = INVOICE_TYPES[bytes[41]] || 'Unknown';
  const transactionType = TRANSACTION_TYPES[bytes[42]] || 'Unknown';
  const buyerIdLength = bytes[43];
  // PHP's trim() also strips NUL padding; JS trim() doesn't.
  const buyerId = buyerIdLength > 0
    ? bytes.toString('latin1', 44, 44 + buyerIdLength).replace(/^[\s\0]+|[\s\0]+$/g, '')
    : null;
  const type = `${invoiceType} ${transactionType}`;

  return {
    version: bytes[0],
    requestedBy,
    signedBy,
    totalCounter,
    transactionTypeCounter,
    // Amount is stored in 1/10000 of a dinar.
    totalAmount: Number(bytes.readBigUInt64LE(25)) / 10_000,
    date: new Date(Number(bytes.readBigUInt64BE(33))),
    invoiceType,
    transactionType,
    type,
    buyerIdLength,
    buyerId,
    receiptNumber: `${requestedBy}-${signedBy}-${totalCounter}`,
    receiptCounter: `${transactionTypeCounter}/${totalCounter}${COUNTER_SUFFIX[type] || ''}`,
  };
}

// ---------- fetching ----------

/** Asks the Tax Administration for the receipt. Only ever called with a normalized URL. */
async function fetchReceipt(normalizedUrl) {
  const res = await fetch(normalizedUrl, {
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status !== 200) throw new FiscalError(`SUF returned status ${res.status}`);
  const body = await res.text();
  if (body.length > MAX_RESPONSE_BYTES) throw new FiscalError('SUF response too large');
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new FiscalError('SUF did not return JSON');
  }
  return parseApiResponse(data);
}

// ---------- parsing ----------

/** '1.500,00' -> 1500, '-599,00' -> -599 */
function amount(text) {
  const s = String(text ?? '').trim();
  if (!s) return 0;
  const negative = s.startsWith('-');
  const [int, frac = '0'] = s.replace(/^-/, '').split(',', 2);
  const value = Number(`${int.replace(/\./g, '') || '0'}.${frac.replace(/\D/g, '') || '0'}`);
  return Math.round((negative ? -value : value) * 100) / 100;
}

/** '1,482' -> 1.482 (quantities keep all decimals) */
function decimal(text) {
  const [int, frac = '0'] = String(text ?? '0').trim().split(',', 2);
  return Number(`${int.replace(/\./g, '') || '0'}.${frac || '0'}`);
}

/** Like PHP preg_split with a limit: the last piece keeps the rest of the string. */
function splitLimit(str, separator, limit) {
  const parts = [];
  let rest = str;
  const re = new RegExp(separator.source, separator.flags.replace('g', ''));
  while (parts.length < limit - 1) {
    const m = re.exec(rest);
    if (!m) break;
    parts.push(rest.slice(0, m.index));
    rest = rest.slice(m.index + m[0].length);
  }
  parts.push(rest);
  return parts;
}

function keyValuePairs(content) {
  const pairs = {};
  let lastKey = null;
  for (const line of content.split('\n')) {
    const parts = splitLimit(line, /: /, 2);
    if (parts.length !== 2) {
      if (lastKey) pairs[lastKey] += line.trim();
      continue;
    }
    lastKey = parts[0].trim();
    pairs[lastKey] = parts[1].trim();
  }
  return pairs;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Note: '\-' (fine in PHP) is an invalid escape in a JS /u regex, so '-' is written bare.
const ITEM_CODE_PREFIX = '(?:\\[?[0-9]{3,}\\]?(?: |,|-))';
const ITEM_CODE_SUFFIX = '(?:(?: |,|-| - |\\/|#)[0-9]{3,})';
const ITEM_NAME = '(?<name>.*?)';
const UNIT =
  '(?: \\/ |\\/ | \\/|\\/| \\\\ | \\\\|\\\\ |\\\\| +|\\(|\\[)(\\(|\\[)?' +
  '(?<unit>kom|kom\\.|kg|kgr|l|lit|lit\\.|kut|por|m|pce|ko|fl|ком|ком\\.|кг|кгр|л|кут|пор|м|ко|фл)(\\)|\\])?';

function itemPatterns(taxIds) {
  const tax = ` ?\\((?<taxIdentifier>${taxIds.map(escapeRegex).join('|') || '[^)]+'})\\)`;
  return [
    `${ITEM_CODE_PREFIX}${ITEM_NAME}${UNIT}${tax}`,
    `${ITEM_NAME}${ITEM_CODE_SUFFIX}${UNIT}${tax}`,
    `${ITEM_NAME}${UNIT}${ITEM_CODE_SUFFIX}${tax}`,
    `${ITEM_NAME}${UNIT}${tax}`,
    `${ITEM_CODE_PREFIX}${ITEM_NAME}${tax}`,
    `${ITEM_NAME}${ITEM_CODE_SUFFIX}${tax}`,
    `${ITEM_NAME}${tax}`,
  ].map((p) => new RegExp(`^${p}$`, 'iu'));
}

const AMOUNT_LINE = /^\s*([0-9,.]+)\s+([0-9,.]+)\s+(-?[0-9,.]+)$/;

function parseItems(itemData, taxesById) {
  const lines = itemData.trim().split('\n');
  const patterns = itemPatterns(Object.keys(taxesById));
  const items = [];
  let itemLine = '';

  // Line 0 is the column header. A name can wrap over several lines, so look for the amounts line first.
  for (let i = 1; i < lines.length; i++) {
    const amounts = AMOUNT_LINE.exec(lines[i]);
    if (!amounts) {
      itemLine += lines[i];
      continue;
    }
    itemLine = itemLine.trim();

    let match = null;
    for (const pattern of patterns) {
      match = pattern.exec(itemLine);
      if (match) break;
    }
    const groups = match?.groups ?? { name: itemLine.replace(/\s*\([^()]*\)\s*$/, '') };
    const tax = taxesById[groups.taxIdentifier] ?? null;

    items.push({
      name: groups.name.trim(),
      quantity: decimal(amounts[2]),
      unit: (groups.unit || 'KOM').trim().toUpperCase(),
      unitPrice: amount(amounts[1]),
      total: amount(amounts[3]),
      taxLabel: tax?.label ?? groups.taxIdentifier ?? null,
    });
    itemLine = '';
  }
  return items;
}

/** Parses the plain-text receipt ("journal"). */
function parseJournal(journal) {
  let content = String(journal ?? '').replace(/\r\n/g, '\n');
  if (!content.includes('\n')) throw new FiscalError('The receipt content should span multiple lines.');

  // The first and last lines are the "ФИСКАЛНИ РАЧУН" / "КРАЈ ФИСКАЛНОГ РАЧУНА" banners.
  content = content.slice(content.indexOf('\n') + 1);
  content = content.slice(0, content.lastIndexOf('\n'));

  // 0 header, 1 items + payments, 2 taxes (or a "not a fiscal receipt" notice), then fiscalization data.
  const sections = content.split(SECTION);
  if (sections.length < 5) throw new FiscalError('Receipt structure not found.');

  let taxKey = 2;
  if (!sections[taxKey].trim().startsWith('Ознака')) taxKey++;

  const taxes = [];
  const taxesById = {};
  let totalTax = 0;
  const taxLines = sections[taxKey].trim().split('\n');
  for (let i = 1; i < taxLines.length; i++) {
    if (taxLines[i] === SUB_SECTION) {
      totalTax = amount(keyValuePairs(taxLines[i + 1] ?? '')['Укупан износ пореза']);
      break;
    }
    const [label, name, rate, taxAmount] = splitLimit(taxLines[i], / {2,}/, 4);
    const tax = { label, name, rate: parseInt(rate, 10) || 0, amount: amount(taxAmount) };
    taxesById[label] = tax;
    taxes.push(tax);
  }

  const fiscalization = keyValuePairs(sections[taxKey + 1] ?? '');
  const [itemData, paymentData = ''] = splitLimit(sections[1], new RegExp(escapeRegex(SUB_SECTION)), 2);
  const payments = Object.fromEntries(Object.entries(keyValuePairs(paymentData)).map(([k, v]) => [k, amount(v)]));

  return {
    items: parseItems(itemData, taxesById),
    taxes,
    totalTax,
    payments,
    totalPurchase: payments['Укупан износ'] ?? 0,
    totalRefund: payments['Укупна рефундација'] ?? 0,
    number: (fiscalization['ПФР број рачуна'] ?? '').replace(/\s+/g, ''),
    counter: fiscalization['Бројач рачуна'] ?? '',
    pfrTime: fiscalization['ПФР време'] ?? null,
  };
}

/** Parses the JSON the verification link returns for `Accept: application/json`. */
function parseApiResponse(data) {
  if (!data || typeof data !== 'object' || !data.invoiceRequest || !data.invoiceResult || typeof data.journal !== 'string') {
    throw new FiscalError('The data should represent a valid API response.');
  }
  const req = data.invoiceRequest;
  const res = data.invoiceResult;
  const journal = parseJournal(data.journal);

  const location = String(req.locationName ?? '');
  const dash = location.indexOf('-');
  const refund = req.transactionType === 1;

  return {
    store: {
      companyName: String(req.businessName ?? '').trim(),
      tin: String(req.taxId ?? '').trim(),
      locationId: dash > 0 ? location.slice(0, dash).trim() : '',
      locationName: (dash > 0 ? location.slice(dash + 1) : location).trim(),
      address: String(req.address ?? '').trim(),
      city: String(req.administrativeUnit ?? '').trim(),
    },
    number: res.invoiceNumber,
    counter: `${res.transactionTypeCounter}/${res.totalCounter}${res.invoiceCounterExtension ?? ''}`,
    type: `${INVOICE_TYPES[req.invoiceType] ?? 'Unknown'} ${TRANSACTION_TYPES[req.transactionType] ?? 'Unknown'}`,
    refund,
    date: new Date(res.sdcTime),
    totalAmount: Math.round(Number(res.totalAmount) * 100) / 100,
    items: journal.items,
    taxes: journal.taxes,
    totalTax: journal.totalTax,
    payments: journal.payments,
    journal: data.journal.replace(/\r\n/g, '\n'),
  };
}

// ---------- helpers for the app ----------

/** Calendar date and time as printed on the receipt (Serbian time). */
function belgradeDateTime(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Belgrade', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

// JS `\b` only knows ASCII letters, so Cyrillic names need Unicode-aware boundaries.
const words = (alts) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts})(?![\\p{L}\\p{N}])`, 'iu');
const stems = (alts) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts})`, 'iu');

// Checked in order against "<company> <location>"; the first match wins.
const CATEGORY_RULES = [
  // Before Health: a "veterinarska apoteka" (vet pharmacy) is a pet store. Not a bare "pet": it means "five".
  ['Pets', stems('veterin|ветерин|ljubimc|љубимц')],
  ['Pets', words('pet ?shop|pet ?spot|pet ?cent(?:a|e)r|zoo ?shop|zoo ?centar|зоо ?шоп|зоо ?центар|петшоп')],
  // АУ = apotekarska ustanova (pharmacy), ЗУ = zdravstvena ustanova (health institution).
  ['Health', /^\s*(?:АУ|AU|ЗУ|ZU|ЗУА|ZUA)(?![\p{L}\p{N}])/iu],
  ['Health', stems('apotek|апотек|pharm|фарм|drogerie|дрогерие')],
  ['Health', words('benu|бену|dr\\.? ?max|др\\.? ?макс|lilly|лили|dm')],
  ['Fuel', words('nis a\\.? ?d\\.?|nis petrol|нис а\\.? ?д\\.?|нис петрол|omv|mol|lukoil|лукоил|gazprom|газпром|shell|eko serbia|еко србија|knez petrol|кнез петрол')],
  ['Fuel', stems('benzinsk|бензинск|pumpa|пумпа')],
  ['Parking', stems('parking|паркинг')],
  ['Hotel', stems('hotel|хотел|apartman|апартман|hostel|хостел')],
  ['Groceries', words('maxi|макси|idea|идеа|roda|рода|lidl|лидл|univerexport|универекспорт|aman|аман|tempo|темпо|mercator|меркатор|gomex|гомекс|dis|дис|super ?vero|супер ?веро')],
  ['Groceries', stems('market|маркет|samoposlug|самопослуг|supermarket|супермаркет|hipermarket|хипермаркет')],
];

/** Best guess from the store name; the user can change it in the app. */
function guessCategory(store) {
  const text = `${store.companyName ?? ''} ${store.locationName ?? ''}`;
  return CATEGORY_RULES.find(([, re]) => re.test(text))?.[0] ?? 'Shopping & meals';
}

// Location names like "ogranak Niš 1" (branch Niš 1) say nothing about the shop.
const GENERIC_LOCATION = stems('ogranak|огранак|poslovnica|пословница|prodavnica|продавница|objekat|објекат|radnja|радња');

/** A readable merchant name: the shop's own name, or the company's when the shop's is generic. */
function merchantName(store) {
  const clean = (v) => (v ?? '').replace(/\s+/g, ' ').trim();
  const location = clean(store.locationName);
  const company = clean(store.companyName);
  if (location && !GENERIC_LOCATION.test(location)) return location;
  return company || location || null;
}

/** Lines that name the buyer or the cashier are removed before the text is stored or sent anywhere. */
function stripPersonalLines(journal) {
  return journal
    .split('\n')
    .map((line) => (/^\s*(Касир|ИД купца|Купац|Опционо поље купца)\s*:/u.test(line) ? line.replace(/:.*/, ': [removed]') : line))
    .join('\n');
}

module.exports = {
  FiscalError,
  normalizeVerificationUrl,
  decodePayload,
  fetchReceipt,
  parseJournal,
  parseApiResponse,
  belgradeDateTime,
  guessCategory,
  merchantName,
  stripPersonalLines,
  amount,
};
