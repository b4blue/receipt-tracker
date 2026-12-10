'use strict';

// Ported from turanjanin/serbian-fiscal-receipts-parser's PHPUnit tests (MIT).
// Fixtures in test/fixtures/fiscal are the library's own sample receipts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseJournal, parseApiResponse, decodePayload, normalizeVerificationUrl,
  belgradeDateTime, guessCategory, merchantName, stripPersonalLines, FiscalError,
} = require('../src/lib/fiscal');

const dir = path.join(__dirname, 'fixtures', 'fiscal');
const load = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const journal = (n) => parseJournal(load(`${n}.txt`));
const urls = JSON.parse(load('urls.json'));
const decode = (url) => decodePayload(normalizeVerificationUrl(url).vl);

test('rejects arbitrary text', () => {
  assert.throws(() => parseJournal('test'), FiscalError);
});

test('normal sale receipt (1.txt)', () => {
  const r = journal(1);
  assert.equal(r.number, '746DUV64-746DUV64-16898');
  assert.equal(r.counter, '16887/16898ПП');
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items[0], { name: 'BANANA', quantity: 1.482, unit: 'KG', unitPrice: 199.99, total: 296.39, taxLabel: 'Е' });
  assert.equal(r.items[3].name, 'KESA VJZ 7KG 51 MIKRON');
  assert.equal(r.items[3].unit, 'KOM');
  assert.equal(r.items[3].quantity, 1);
  assert.equal(r.taxes.length, 2);
  assert.deepEqual(r.taxes[0], { label: r.taxes[0].label, name: 'П-ПДВ', rate: 10, amount: 74.19 });
  assert.equal(r.payments['Готовина'], 1000);
  assert.equal(r.totalPurchase, 829.12);
  assert.equal(r.totalRefund, 0);
  assert.equal(r.totalTax, 76.36);
});

test('item names spanning multiple lines (2.txt)', () => {
  const r = journal(2);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].name, 'Torba MY BLUE BAG Š18xD70xV60 recikl.');
  assert.equal(r.items[0].total, 1);
  assert.equal(r.items[0].taxLabel, 'Ђ');
  assert.equal(r.items[1].name, 'Stolnjak BLOMME 140x240 žuta');
  assert.equal(r.items[1].total, 2025);
});

test('proforma receipt (3.txt)', () => {
  const r = journal(3);
  assert.equal(r.items.length, 3);
  assert.equal(r.taxes.length, 1);
  assert.equal(r.totalPurchase, 1500);
  assert.equal(r.totalTax, 250);
});

test('item name / unit variants', () => {
  const cases = [
    [4, 0, '0.5L AQUA VIVA VODA', 'FL'],
    [4, 1, '18.5G NESCAFE CAPP.V', 'KO'],
    [5, 0, 'ESPRESSO', 'KOM'],
    [5, 2, 'CEDJENA NARANDZA 0.2', 'KOM'],
    [7, 0, 'BATERIJE', 'KO'],
    [8, 0, 'TRAKA ZA PROZORE I VRATA "D"-BRAON 9MM X 6'],
    [9, 0, 'OPTI BMB 95'],
    [10, 0, 'Dzemper'],
    [11, 0, 'Pesto'],
    [11, 4, 'Blue cheese'],
    [14, 1, 'Kuhinjski ubrus Maxi 2 1 2sl'],
    [15, 0, 'Beskvasni hleb'],
    [15, 2, 'Filet lososa', 'KG'],
    [16, 0, 'KASIKA PLASTICNA BELA FRESH 20/1'],
    [17, 0, 'A4 jed 1-5'],
    [18, 1, 'M. JEANS', 'KOM'],
    [19, 0, 'Biba Toys igračka mekana kocka za bebe'],
    [19, 1, 'Avent flašica za bebe natural response 260ml 9639 - SCY903/01'],
    [20, 1, 'CLEANIC BLAZ. 107KOM'],
    [20, 3, 'alverde gel/ tuširanje 250ml'],
    [21, 0, '200/1 FRESH ŠTAPIAI', 'KO'],
    [21, 3, '100/1 AVIS PAP. KORP', 'KO'],
    [21, 4, '0.5L MG MIVELA VODA', 'FL'],
    [22, 0, 'ESPRESSO SA MLEKOM', 'KOM'],
    [22, 1, 'KNJAZ MILOS 0.25', 'KOM'],
    [23, 0, 'Shell FuelSave Unleaded 95 2710 12 45 00', 'LIT'],
  ];
  for (const [file, index, name, unit] of cases) {
    const item = journal(file).items[index];
    assert.equal(item.name, name, `${file}.txt item ${index}`);
    if (unit) assert.equal(item.unit, unit, `${file}.txt item ${index} unit`);
  }
  assert.equal(journal(4).items.length, 5);
  assert.equal(journal(14).items.length, 5);
  assert.equal(journal(23).items[0].unitPrice, 176);
  assert.equal(journal(23).items[0].quantity, 19.89);
});

test('taxes, numbers and refunds', () => {
  const six = journal(6);
  assert.deepEqual(six.taxes.map((t) => t.name), ['О-ПДВ', 'Без ПДВ']);
  assert.equal(six.number, '9VMEKMSN-DBV8GPO0-1599033');
  assert.equal(six.counter, '1598723/1599033ПП');

  const eleven = journal(11);
  assert.equal(eleven.taxes[0].label, 'А');
  assert.equal(eleven.taxes[0].name, 'Није у ПДВ');

  const refund = journal(12);
  assert.equal(refund.items[0].name, 'BODI ŽERSEJ - MAJICA');
  assert.equal(refund.items[0].total, -599);
  assert.equal(refund.items[1].total, -1299);
  assert.equal(refund.totalRefund, 1898);
  assert.equal(refund.totalPurchase, 0);
  assert.equal(refund.totalTax, 316.33);

  assert.equal(journal(13).number, 'GZWTHS6F-GZWTHS6F-214275');

  const advance = journal(19);
  assert.equal(advance.items.length, 5);
  assert.equal(advance.totalPurchase, 6370);
  assert.equal(advance.totalTax, 1061.67);
});

test('every fixture parses with amounts that add up', () => {
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.txt'))) {
    const r = parseJournal(load(file));
    assert.ok(r.items.length > 0, `${file} has items`);
    const itemsSum = Math.round(r.items.reduce((s, i) => s + i.total, 0) * 100) / 100;
    const expected = r.totalPurchase || -r.totalRefund;
    assert.equal(itemsSum, expected, `${file}: items add up to the total`);
  }
});

test('API response (1.json)', () => {
  const r = parseApiResponse(JSON.parse(load('1.json')));
  assert.deepEqual(r.store, {
    companyName: 'Mercator-S doo', tin: '101670560', locationId: '1108934',
    locationName: 'Roda Megamarket 345', address: 'ВИЗАНТИЈСКИ БУЛЕВАР 1', city: 'Ниш-Медијана',
  });
  assert.equal(r.number, '746DUV64-746DUV64-16898');
  assert.equal(r.counter, '16887/16898ПП');
  assert.equal(r.type, 'Normal Sale');
  assert.equal(r.refund, false);
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items[0], { name: 'JABUKA ZLATNI DELISES', quantity: 1.066, unit: 'KG', unitPrice: 119.99, total: 127.91, taxLabel: 'Е' });
  assert.equal(r.totalAmount, 829.12);
  assert.equal(r.totalTax, 76.36);
  assert.deepEqual(belgradeDateTime(r.date), { date: '2022-12-31', time: '15:51:57' });
  assert.equal(guessCategory(r.store), 'Groceries');
  assert.throws(() => parseApiResponse({ invoiceRequest: {}, journal: '' }), FiscalError);
});

test('decodes the QR payload offline', () => {
  const p = decode(urls.it_can_decode_valid_url);
  assert.equal(p.version, 3);
  assert.equal(p.buyerId, null);
  assert.equal(p.requestedBy, 'VBMHX9SX');
  assert.equal(p.signedBy, 'W6UBPZO0');
  assert.equal(p.totalCounter, 76722);
  assert.equal(p.transactionTypeCounter, 26878);
  assert.equal(p.totalAmount, 1500);
  assert.equal(p.type, 'Normal Sale');
  assert.equal(p.receiptNumber, 'VBMHX9SX-W6UBPZO0-76722');
  assert.equal(p.receiptCounter, '26878/76722ПП');
  assert.deepEqual(belgradeDateTime(p.date), { date: '2023-01-03', time: '11:15:33' });

  assert.equal(decode(urls.it_can_properly_decode_total_amount).totalAmount, 1414.95);
  assert.equal(decode(urls.it_can_properly_decode_total_amount_with_trailing_decimal_zeros).totalAmount, 191.9);
  assert.equal(decode(urls.it_can_properly_decode_proforma_sale_receipt_urls).type, 'Proforma Sale');
  assert.equal(decode(urls.it_can_properly_decode_advance_sale_receipt_urls).type, 'Advance Sale');

  const buyer = decode(urls.it_can_decode_buyer_id_from_receipt_url);
  assert.equal(buyer.buyerIdLength, 20);
  assert.equal(buyer.buyerId, '10:100181732');
  const shortBuyer = decode(urls.it_can_decode_valid_url_with_buyer_id_smaller_than_20_characters);
  assert.equal(shortBuyer.buyerIdLength, 12);
  assert.equal(shortBuyer.buyerId, '10:111507569');
});

test('rejects tampered payloads and foreign URLs (SSRF guard)', () => {
  // The library's tampered sample ends in ';' (not base64), so our URL check already rejects it.
  const tampered = urls.it_will_throw_an_exception_if_the_hash_does_not_match_the_payload;
  assert.equal(normalizeVerificationUrl(tampered), null);
  // Valid base64 with one changed byte must fail the MD5 check.
  assert.throws(() => decode(tampered.replace(/%3B$/, '%3D')), FiscalError);

  const vl = urls.it_can_decode_valid_url.split('vl=')[1];
  for (const bad of [
    'https://www.google.com',
    'random string',
    `https://example.org/v/?vl=${vl}`,
    `https://suf.purs.gov.rs.evil.com/v/?vl=${vl}`,
    `https://user@suf.purs.gov.rs/v/?vl=${vl}`,
    `https://suf.purs.gov.rs:8443/v/?vl=${vl}`,
    `https://suf.purs.gov.rs/api/other?vl=${vl}`,
    'https://suf.purs.gov.rs/v/?vl=<script>',
  ]) {
    assert.equal(normalizeVerificationUrl(bad), null, bad);
  }
  const ok = normalizeVerificationUrl(urls.it_can_decode_valid_url);
  assert.ok(ok.url.startsWith('https://suf.purs.gov.rs/v/?vl='));
  // Raw '+' in the link must survive (it is base64, not a space).
  const raw = normalizeVerificationUrl(`https://suf.purs.gov.rs/v/?vl=${decodeURIComponent(vl)}`);
  assert.equal(raw.vl, ok.vl);
});

test('removes buyer and cashier lines', () => {
  const text = stripPersonalLines(load('23.txt'));
  assert.doesNotMatch(text, /Aleksandra/);
  assert.match(text, /Касир: \[removed\]/);
  assert.match(text, /Shell FuelSave/);
});

test('API flow: verified lookup and offline fallback (fetch mocked)', async () => {
  const { readFiscalReceipt, applyQrPayload } = require('../src/lib/fiscalReceipt');
  const log = { warn: () => {} };
  const realFetch = global.fetch;
  try {
    let requested;
    global.fetch = async (url, init) => {
      requested = { url, init };
      return new Response(load('1.json'), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const ok = await readFiscalReceipt(urls.it_can_decode_valid_url, log);
    assert.equal(ok.status, 'verified');
    assert.ok(requested.url.startsWith('https://suf.purs.gov.rs/v/?vl='));
    assert.equal(requested.init.redirect, 'error');
    assert.equal(requested.init.headers.Accept, 'application/json');
    const r = ok.receipt;
    assert.equal(r.merchant, 'Roda Megamarket 345');
    assert.equal(r.currency, 'RSD');
    assert.equal(r.total, 829.12);
    assert.equal(r.date, '2022-12-31');
    assert.equal(r.category, 'Groceries');
    assert.deepEqual(r.items[0], { description: 'JABUKA ZLATNI DELISES', quantity: 1.066, unit: 'KG', price: 127.91 });
    assert.equal(r.fiscal.status, 'verified');
    assert.equal(r.fiscal.store.tin, '101670560');
    assert.ok(r.fiscal.verificationUrl);
    assert.doesNotMatch(r.text, /Касир:\s+\d/);

    global.fetch = async () => { throw new TypeError('fetch failed'); };
    const offline = await readFiscalReceipt(urls.it_can_decode_buyer_id_from_receipt_url, log);
    assert.equal(offline.status, 'unreachable');
    const fromOcr = applyQrPayload({ merchant: 'OCR guess', total: 1, date: '1999-01-01', fieldConfidence: {} }, offline);
    assert.equal(fromOcr.merchant, 'OCR guess');
    assert.equal(fromOcr.currency, 'RSD');
    assert.equal(fromOcr.fiscal.status, 'unreachable');
    assert.equal(fromOcr.fiscal.verificationUrl, null, 'link with a buyer ID is not stored');

    assert.equal(await readFiscalReceipt('https://example.org/v/?vl=abc', log), null);
    assert.equal(await readFiscalReceipt(null, log), null);
  } finally {
    global.fetch = realFetch;
  }
});

test('guesses categories from store names, Latin and Cyrillic', () => {
  const cases = [
    [{ companyName: 'АУ  ЦВЕЈИЋ', locationName: 'ogranak Niš 1' }, 'Health'],
    [{ companyName: 'ZU APOTEKA BENU', locationName: 'Benu 25' }, 'Health'],
    [{ companyName: 'Dr.Max BH doo', locationName: 'Apoteka 12' }, 'Health'],
    [{ companyName: 'DELHAIZE SERBIA', locationName: 'МАКСИ 123' }, 'Groceries'],
    [{ companyName: 'Mercator-S doo', locationName: 'Roda Megamarket 345' }, 'Groceries'],
    [{ companyName: 'NIS a.d. Novi Sad', locationName: 'BS Niš 4' }, 'Fuel'],
    [{ companyName: 'НИС А.Д. НОВИ САД', locationName: 'БС Београд' }, 'Fuel'],
    [{ companyName: 'Garaža doo', locationName: 'Parking Centar' }, 'Parking'],
    [{ companyName: 'PET SPOT DOO', locationName: 'PET SPOT VETERINARSKA APOTEKA D.O.O BEOGRAD' }, 'Pets'],
    [{ companyName: 'ВЕТЕРИНАРСКА АМБУЛАНТА ЛАЈКА', locationName: 'Нови Београд' }, 'Pets'],
    [{ companyName: 'Zoo Shop Mačak doo', locationName: 'ogranak 2' }, 'Pets'],
    // Must not match: a city called Nis, "eko" inside a word, "dis" inside a word.
    [{ companyName: 'Ekonomik doo', locationName: 'ogranak Nis 1' }, 'Shopping & meals'],
    [{ companyName: 'Disko klub', locationName: 'Radnja 2' }, 'Shopping & meals'],
    [{ companyName: 'Pet brata doo', locationName: 'Radnja 5' }, 'Shopping & meals'], // "pet" = five
  ];
  for (const [store, expected] of cases) assert.equal(guessCategory(store), expected, JSON.stringify(store));
});

test('uses the company name when the shop name is generic', () => {
  assert.equal(merchantName({ companyName: 'АУ  ЦВЕЈИЋ', locationName: 'ogranak Niš 1' }), 'АУ ЦВЕЈИЋ');
  assert.equal(merchantName({ companyName: 'Mercator-S doo', locationName: 'Roda Megamarket 345' }), 'Roda Megamarket 345');
  assert.equal(merchantName({ companyName: 'Firma doo', locationName: '' }), 'Firma doo');
  assert.equal(merchantName({ companyName: '', locationName: '' }), null);
});
