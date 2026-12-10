// Receipt Tracker PWA. Plain JS, no build step.
// Auth is handled by Static Web Apps (/.auth/*); the API lives under /api/*.

const $ = (selector) => document.querySelector(selector);

const CATEGORIES = [
  'Shopping & meals', 'Groceries', 'Card slip', 'Fuel', 'Parking',
  'Hotel', 'Transport', 'Health', 'Pets', 'Home', 'Work', 'Other',
];
const MAX_EDGE = 2000; // px; plenty for OCR and keeps uploads well under the 4 MB limit

const state = { receipts: [], defaultCurrency: 'EUR', busy: false, chat: [], asking: false, summaryBy: 'store' };

// ---------- tiny DOM helper (textContent everywhere, so receipt text can't inject HTML) ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') Object.assign(el.style, value); // CSSOM: allowed by the strict CSP
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// ---------- API ----------

class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

async function api(path, options = {}) {
  const res = await fetch(`/api/${path}`, { credentials: 'same-origin', ...options });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

function handleError(err) {
  if (err.status === 401) return show('signin');
  console.error(err);
  return err.message || 'Something went wrong.';
}

// ---------- views ----------

const VIEWS = ['loading', 'signin', 'denied', 'error', 'app'];

function show(view) {
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  $('#actions').hidden = view !== 'app';
}

function showError(message) {
  $('#error-text').textContent = message;
  show('error');
}

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3000);
}

function setStatus(kind, message) {
  const el = $('#status');
  el.className = `status ${kind}`;
  el.replaceChildren(kind === 'busy' ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : '', message);
  el.hidden = false;
}

function clearStatus() {
  $('#status').hidden = true;
}

// ---------- formatting ----------

function formatMoney(amount, currency) {
  if (amount === null || amount === undefined) return '–';
  try {
    // Force 2 decimals: CLDR formats some currencies (e.g. RSD) with 0 by default.
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency: currency || state.defaultCurrency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency || ''}`.trim();
  }
}

function parseDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function receiptDay(r) {
  return r.date || r.createdAt.slice(0, 10);
}

function formatDay(iso) {
  return parseDay(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function monthLabel(key) {
  return parseDay(`${key}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function totalsByCurrency(receipts) {
  const totals = new Map();
  for (const r of receipts) {
    if (typeof r.total !== 'number') continue;
    const c = r.currency || state.defaultCurrency;
    totals.set(c, (totals.get(c) || 0) + r.total);
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}

function joinTotals(receipts) {
  const totals = totalsByCurrency(receipts);
  return totals.length ? totals.map(([c, sum]) => formatMoney(sum, c)).join(' + ') : formatMoney(0);
}

// ---------- main list ----------

function sortedReceipts() {
  return [...state.receipts].sort(
    (a, b) => receiptDay(b).localeCompare(receiptDay(a)) || b.createdAt.localeCompare(a.createdAt),
  );
}

function render() {
  const receipts = sortedReceipts();
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthReceipts = receipts.filter((r) => receiptDay(r).startsWith(thisMonth));

  // Summary card: this month's total and a breakdown by category (main currency only).
  const [mainCurrency] = totalsByCurrency(monthReceipts)[0] || [state.defaultCurrency];
  // "Stores" adds up receipt totals by the store's category; "Products" adds up line items by
  // the category the AI gave each item (Translator + Azure OpenAI), so one supermarket receipt
  // splits into food, drinks, cleaning and so on.
  const byCategory = new Map();
  const add = (key, amount) => byCategory.set(key, (byCategory.get(key) || 0) + amount);
  for (const r of monthReceipts) {
    if ((r.currency || state.defaultCurrency) !== mainCurrency || typeof r.total !== 'number') continue;
    if (state.summaryBy === 'store') add(r.category, r.total);
    else for (const { c, p } of r.itemTotals || []) if (typeof p === 'number') add(c || 'Not categorised', p);
  }
  const categories = [...byCategory].filter(([, sum]) => sum > 0).sort((a, b) => b[1] - a[1]);
  const max = categories[0]?.[1] || 1;
  const switchTo = (mode) => () => {
    state.summaryBy = mode;
    render();
  };

  $('#summary').replaceChildren(
    h('div', { class: 'summary-head' },
      h('p', { class: 'eyebrow' }, `This month · ${monthReceipts.length} receipt${monthReceipts.length === 1 ? '' : 's'}`),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Group spending by' },
        h('button', { type: 'button', 'aria-pressed': String(state.summaryBy === 'store'), onclick: switchTo('store') }, 'Stores'),
        h('button', { type: 'button', 'aria-pressed': String(state.summaryBy === 'item'), onclick: switchTo('item') }, 'Products'))),
    h('p', { class: 'big' }, joinTotals(monthReceipts)),
    categories.length
      ? h('ul', { class: 'bars' },
          categories.map(([name, sum]) =>
            h('li', {},
              h('span', { class: 'bar-label' }, name),
              h('span', { class: 'bar-track' }, h('span', { class: 'bar-fill', style: { width: `${Math.max(4, (sum / max) * 100)}%` } })),
              h('span', { class: 'bar-value' }, formatMoney(sum, mainCurrency)),
            ),
          ),
        )
      : null,
    monthReceipts.length ? insightBlock(thisMonth) : null,
  );

  // History grouped by month.
  const groups = new Map();
  for (const r of receipts) {
    const key = receiptDay(r).slice(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  $('#list').replaceChildren(
    ...[...groups].map(([key, items]) =>
      h('section', { class: 'month' },
        h('h3', {}, h('span', {}, monthLabel(key)), h('span', { class: 'muted' }, joinTotals(items))),
        h('ul', { class: 'card rows' },
          items.map((r) =>
            h('li', {},
              h('button', { type: 'button', class: 'row', onclick: () => openDetail(r.id) },
                h('span', { class: 'row-main' },
                  h('span', { class: 'row-title' }, r.merchant || 'Unknown merchant'),
                  h('span', { class: 'row-sub muted' }, `${r.category} · ${formatDay(receiptDay(r))}${r.source === 'fiscal' ? ' · ✓ verified' : ''}${r.edited ? ' · edited' : ''}`),
                ),
                h('span', { class: 'row-amount' }, formatMoney(r.total, r.currency)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  $('#empty').hidden = receipts.length > 0;
  $('#export').hidden = receipts.length === 0;
}

const summaryOf = ({ id, merchant, date, total, currency, category, createdAt, edited, source }) =>
  ({ id, merchant, date, total, currency, category, createdAt, edited, source });

function upsert(receipt) {
  const i = state.receipts.findIndex((r) => r.id === receipt.id);
  if (i === -1) state.receipts.unshift(summaryOf(receipt));
  else state.receipts[i] = summaryOf(receipt);
  render();
}

// ---------- scanning ----------

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not open that image.'));
    img.src = url;
  });
}

/** Downscale and re-encode as JPEG in the browser (also turns iPhone HEIC photos into JPEG). */
async function prepareImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const canvas = drawScaled(img, MAX_EDGE);
    for (const quality of [0.85, 0.7, 0.55, 0.4]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size < 3.5 * 1024 * 1024) return blob;
    }
    throw new Error('That image is too large.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function drawScaled(img, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = h('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// The fiscal QR code is found on the server (zxing-wasm): Serbian fiscal codes are too dense
// for the browser-side decoders we tried, and it keeps the app light.

function setBusy(busy) {
  state.busy = busy;
  for (const input of document.querySelectorAll('#actions input')) input.disabled = busy;
  $('#actions').classList.toggle('disabled', busy);
}

async function onFileChosen(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || state.busy) return;

  setBusy(true);
  setStatus('busy', 'Reading receipt… this usually takes a few seconds.');
  try {
    const blob = await prepareImage(file);
    const send = (headers = {}) => api('receipts', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', ...headers }, body: blob });
    let receipt;
    try {
      receipt = await send();
    } catch (err) {
      // Azure AI Vision thinks the photo is blurry or not a receipt: nothing was read or saved yet.
      if (err.status !== 422 || !err.body?.problem) throw err;
      const retake = err.body.problem === 'blurry' ? 'Retake it for a better reading, or use it anyway?' : 'Use it anyway?';
      if (!window.confirm(`${err.body.error}\n\n${retake}`)) {
        clearStatus();
        return;
      }
      setStatus('busy', 'Reading receipt…');
      receipt = await send({ 'X-Photo-Check': 'skip' });
    }
    upsert(receipt);
    clearStatus();
    showDetail(receipt, { justScanned: true });
    scanToast(receipt);
  } catch (err) {
    const message = handleError(err);
    if (message) setStatus('error', message);
  } finally {
    setBusy(false);
  }
}

// ---------- detail sheet ----------

async function openDetail(id) {
  const dialog = $('#detail');
  dialog.replaceChildren(h('div', { class: 'sheet center muted' }, 'Loading…'));
  dialog.showModal();
  try {
    showDetail(await api(`receipts/${encodeURIComponent(id)}`));
  } catch (err) {
    const message = handleError(err);
    if (message) dialog.replaceChildren(h('div', { class: 'sheet' }, h('p', {}, message), closeButton()));
  }
}

function closeButton(label = 'Close') {
  return h('button', { type: 'button', class: 'btn secondary', onclick: () => $('#detail').close() }, label);
}

function field(label, input, confidence) {
  const low = typeof confidence === 'number' && confidence < 0.8;
  return h('label', { class: `field${low ? ' low' : ''}` },
    h('span', {}, label, low ? h('em', {}, ' · please check') : null),
    input,
  );
}

function showDetail(r, { justScanned = false } = {}) {
  const dialog = $('#detail');
  const conf = r.fieldConfidence || {};

  const merchant = h('input', { name: 'merchant', value: r.merchant || '', maxlength: 120, autocomplete: 'off' });
  const date = h('input', { name: 'date', type: 'date', value: r.date || '' });
  const total = h('input', { name: 'total', inputmode: 'decimal', value: r.total ?? '', autocomplete: 'off' });
  const currency = h('input', { name: 'currency', value: r.currency || state.defaultCurrency, maxlength: 3, autocapitalize: 'characters', class: 'short' });
  const category = h('select', { name: 'category' },
    CATEGORIES.map((c) => h('option', { value: c, selected: c === r.category }, c)));

  const form = h('form', { class: 'sheet', method: 'dialog' },
    h('div', { class: 'sheet-head' },
      h('h2', {}, justScanned ? 'Check the details' : r.merchant || 'Receipt'),
      h('button', { type: 'button', class: 'link', onclick: () => dialog.close() }, 'Done'),
    ),
    justScanned
      ? h('p', { class: 'muted small' },
          r.source === 'fiscal' ? 'Pick the right category, then save.' : 'Fix anything the AI misread, then save.')
      : null,
    h('a', { href: `/api/receipts/${encodeURIComponent(r.id)}/image`, target: '_blank', rel: 'noopener', class: 'photo' },
      h('img', {
        src: `/api/receipts/${encodeURIComponent(r.id)}/image`,
        alt: 'Receipt photo',
        loading: 'lazy',
        onerror: (e) => e.target.parentElement.replaceWith(h('p', { class: 'photo missing muted small' }, 'Photo unavailable')),
      })),
    r.source === 'fiscal'
      ? h('p', { class: 'chip ok' }, '✓ Verified with the Tax Administration')
      : typeof r.confidence === 'number'
        ? h('p', { class: 'chip' }, `Read from the photo with ${Math.round(r.confidence * 100)}% confidence`)
        : null,
    r.photoCheck?.verdict === 'ok' && typeof r.photoCheck.meanWordConfidence === 'number'
      ? h('p', { class: 'chip' }, `Photo check (AI Vision): receipt ${Math.round(r.photoCheck.receiptTag * 100)}%, text sharpness ${Math.round(r.photoCheck.meanWordConfidence * 100)}%`)
      : null,
    r.fiscal && r.fiscal.type && r.fiscal.type !== 'Normal Sale'
      ? h('p', { class: 'chip warn' }, `${r.fiscal.type}: not a regular purchase`)
      : null,
    h('div', { class: 'fields' },
      field('Merchant', merchant, conf.merchant),
      field('Date', date, conf.date),
      h('div', { class: 'pair' }, field('Total', total, conf.total), field('Currency', currency)),
      field('Category', category),
    ),
    h('button', { type: 'submit', class: 'btn primary wide' }, 'Save'),
    r.items?.length
      ? h('details', { class: 'block' },
          h('summary', {}, `${r.items.length} line item${r.items.length === 1 ? '' : 's'}`),
          h('table', { class: 'items' },
            r.items.map((it) =>
              h('tr', {},
                h('td', {},
                  quantityLabel(it), it.description || '—',
                  it.en || it.itemCategory
                    ? h('span', { class: 'item-meta' },
                        it.en && it.en.toLowerCase() !== (it.description || '').toLowerCase() ? it.en : null,
                        it.itemCategory ? h('span', { class: 'tag' }, it.itemCategory) : null)
                    : null),
                h('td', { class: 'num' }, it.price === null ? '' : formatMoney(it.price, r.currency)),
              ),
            ),
          ),
        )
      : null,
    fiscalBlock(r),
    privacyBlock(r),
    h('button', { type: 'button', class: 'btn secondary wide', onclick: (e) => readAgain(r, e.currentTarget) }, 'Read again'),
    h('button', { type: 'button', class: 'btn danger wide', onclick: () => deleteReceipt(r) }, 'Delete receipt'),
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const rawTotal = total.value.trim().replace(',', '.');
    const changes = {
      merchant: merchant.value.trim() || null,
      date: date.value || null,
      total: rawTotal === '' ? null : Number(rawTotal),
      currency: currency.value.trim().toUpperCase(),
      category: category.value,
    };
    if (changes.total !== null && !Number.isFinite(changes.total)) return toast('Total must be a number.');
    try {
      upsert(await api(`receipts/${encodeURIComponent(r.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      }));
      dialog.close();
      toast('Saved');
    } catch (err) {
      const message = handleError(err);
      if (message) toast(message);
    }
  });

  dialog.replaceChildren(form);
  if (!dialog.open) dialog.showModal();
}

function quantityLabel(item) {
  const unit = (item.unit || '').toLowerCase();
  if (!item.quantity || (item.quantity === 1 && (!unit || unit === 'kom'))) return '';
  return `${item.quantity.toLocaleString()}${unit && unit !== 'kom' ? ` ${unit}` : ''} × `;
}

function fiscalBlock(r) {
  const f = r.fiscal;
  if (!f) return null;
  const row = (label, value) => (value ? h('tr', {}, h('td', { class: 'muted' }, label), h('td', {}, value)) : null);
  return h('details', { class: 'block' },
    h('summary', {}, 'Fiscal receipt'),
    f.status === 'unreachable'
      ? h('p', { class: 'muted small' }, 'The QR code was read, but the Tax Administration didn’t answer, so the items come from the photo. Total and date are from the QR code.')
      : null,
    h('table', { class: 'items' },
      row('Company', f.store?.companyName),
      row('Store', f.store?.locationName),
      row('Address', [f.store?.address, f.store?.city].filter(Boolean).join(', ')),
      row('PIB', f.store?.tin),
      row('Receipt no.', f.invoiceNumber),
      row('Time', f.time),
      ...(f.taxes || []).map((t) => row(`VAT ${t.label} (${t.rate}%)`, formatMoney(t.amount, 'RSD'))),
    ),
    f.verificationUrl
      ? h('a', { class: 'link small', href: f.verificationUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open on suf.purs.gov.rs')
      : null,
  );
}

function privacyBlock(r) {
  if (r.piiStatus !== 'ok') {
    return h('p', { class: 'muted small block' }, 'PII redaction was unavailable, so no receipt text was stored.');
  }
  const found = r.piiCategories?.length
    ? `Redacted: ${r.piiCategories.join(', ')}`
    : 'No personal data found in the text.';
  return h('details', { class: 'block' },
    h('summary', {}, 'Privacy · stored text'),
    h('p', { class: 'small' }, found),
    h('pre', { class: 'code' }, r.redactedText || '(no text)'),
    r.textTruncated ? h('p', { class: 'muted small' }, 'Only the first 5,000 characters were kept.') : null,
  );
}

function scanToast(receipt) {
  if (receipt.source === 'fiscal') toast('Verified with the Tax Administration');
  else if (receipt.fiscal?.status === 'unreachable') toast('Tax Administration didn’t answer, read from the photo');
}

/** Runs the reading pipeline again on the stored photo (e.g. after the app learned something new). */
async function readAgain(r, button) {
  if (r.edited && !confirm('Read this receipt again? Your manual corrections will be replaced.')) return;
  button.disabled = true;
  button.textContent = 'Reading…';
  try {
    const updated = await api(`receipts/${encodeURIComponent(r.id)}/reprocess`, { method: 'POST' });
    upsert(updated);
    showDetail(updated);
    scanToast(updated);
  } catch (err) {
    const message = handleError(err);
    if (message) toast(message);
    button.disabled = false;
    button.textContent = 'Read again';
  }
}

async function deleteReceipt(r) {
  if (!confirm('Delete this receipt and its photo? This cannot be undone.')) return;
  try {
    await api(`receipts/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
    state.receipts = state.receipts.filter((x) => x.id !== r.id);
    render();
    $('#detail').close();
    toast('Deleted');
  } catch (err) {
    const message = handleError(err);
    if (message) toast(message);
  }
}

// ---------- CSV export (share sheet on iPhone, download elsewhere) ----------

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

async function exportCsv() {
  const rows = [['date', 'merchant', 'category', 'total', 'currency', 'id']];
  for (const r of sortedReceipts()) rows.push([receiptDay(r), r.merchant, r.category, r.total, r.currency, r.id]);
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  const file = new File([csv], `receipts-${new Date().toISOString().slice(0, 10)}.csv`, { type: 'text/csv' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Receipts' });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- start-up ----------

async function start() {
  show('loading');
  let principal = null;
  try {
    principal = (await (await fetch('/.auth/me', { credentials: 'same-origin' })).json()).clientPrincipal;
  } catch {
    /* offline or not on SWA */
  }
  if (!principal) return show('signin');

  $('#who').textContent = principal.userDetails;
  $('#account').hidden = false;

  try {
    const me = await api('me');
    if (!me.allowed) {
      const login = me.userDetails || 'your-login';
      $('#denied-user').textContent = `${me.userDetails || 'an account with no username'} (${me.identityProvider})`;
      $('#denied-cmd').textContent = `azd env set ALLOWED_USERS "${login}"\nazd provision`;
      return show('denied');
    }
    state.defaultCurrency = me.defaultCurrency || 'EUR';
    state.receipts = await api('receipts');
    render();
    show('app');
  } catch (err) {
    const message = handleError(err);
    if (message) showError(message);
  }
}

// ---------- Document Intelligence accuracy (checked against fiscal receipts) ----------

const FIELD_LABELS = { merchant: 'Store name', date: 'Date', total: 'Total', tax: 'VAT' };
const FIELD_SHORT = { merchant: 'store', date: 'date', total: 'total', tax: 'VAT' };
const pct = (x) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`);

function scoreBar(label, correct, evaluated, rate) {
  return h('li', {},
    h('span', { class: 'bar-label' }, label),
    h('span', { class: 'bar-track' },
      h('span', { class: 'bar-fill', style: { width: `${rate ? Math.max(4, rate * 100) : 0}%` } })),
    h('span', { class: 'bar-value' }, evaluated ? `${correct} of ${evaluated} · ${pct(rate)}` : '–'),
  );
}

function accuracyRow(e) {
  const marks = e.fields
    ? Object.entries(FIELD_SHORT).filter(([k]) => e.fields[k]).map(([k, label]) => `${e.fields[k].correct ? '✓' : '✗'} ${label}`)
    : [];
  const sub = e.status === 'done'
    ? [...marks, `items ${e.items.correct} of ${e.items.truthCount}`].join(' · ')
    : e.reason;
  return h('li', {},
    h('button', { type: 'button', class: 'row', onclick: () => openDetail(e.receiptId) },
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, e.merchant || 'Receipt without a fiscal QR code'),
        h('span', { class: 'row-sub muted' }, sub)),
      h('span', { class: 'row-amount muted' }, e.date ? formatDay(e.date) : ''),
    ),
  );
}

function renderAccuracy(data, { busy = false, status = '' } = {}) {
  const { report, pending, receipts } = data;
  const dialog = $('#accuracy');
  const cal = report.calibration;
  dialog.replaceChildren(h('div', { class: 'sheet' },
    h('div', { class: 'sheet-head' },
      h('h2', {}, 'AI accuracy'),
      h('button', { type: 'button', class: 'link', onclick: () => dialog.close() }, 'Done')),
    h('p', { class: 'muted small' },
      'A Serbian receipt’s QR code links to the Tax Administration’s copy of it. That copy is the answer key: ',
      'Document Intelligence’s prebuilt receipt model reads the same photo and is scored against it.'),
    pending
      ? h('button', { type: 'button', class: 'btn primary wide', disabled: busy, onclick: () => runAccuracy(data) },
          busy ? 'Checking…' : `Check ${pending} receipt${pending === 1 ? '' : 's'}`)
      : null,
    status ? h('p', { class: 'muted small' }, status) : null,
    report.receipts === 0
      ? h('p', { class: 'block' }, 'No receipts checked against a fiscal receipt yet.')
      : [
          h('div', { class: 'block' },
            h('p', { class: 'eyebrow' }, `Fields · ${report.receipts} receipt${report.receipts === 1 ? '' : 's'}`),
            h('ul', { class: 'bars' },
              Object.entries(FIELD_LABELS).map(([k, label]) => {
                const f = report.fields[k];
                return scoreBar(label, f.correct, f.evaluated, f.accuracy);
              }))),
          h('div', { class: 'block' },
            h('p', { class: 'eyebrow' }, `Line items · F1 ${pct(report.items.f1)}`),
            h('ul', { class: 'bars' },
              scoreBar('Found', report.items.correct, report.items.truth, report.items.recall),
              scoreBar('Read right', report.items.correct, report.items.predicted, report.items.precision))),
          h('p', { class: 'block small' },
            cal.confident.fields
              ? `When the model was at least 90% sure of a field, it was right ${pct(cal.confident.accuracy)} of the time (${cal.confident.fields} fields).`
              : 'The model was not 90% sure of any field yet.',
            cal.unsure.fields ? ` Below 90%: right ${pct(cal.unsure.accuracy)} (${cal.unsure.fields} fields).` : ''),
        ],
    receipts.length ? h('ul', { class: 'card rows' }, receipts.map(accuracyRow)) : null,
    h('p', { class: 'muted small' },
      'For a fair test, photograph the whole receipt with its QR code. Each check uses one Document Intelligence page.'),
  ));
}

async function loadAccuracy(options) {
  const data = await api('evaluation');
  if ($('#accuracy').open) renderAccuracy(data, options);
  return data;
}

async function openAccuracy() {
  const dialog = $('#accuracy');
  dialog.replaceChildren(h('div', { class: 'sheet center muted' }, 'Loading…'));
  dialog.showModal();
  try {
    await loadAccuracy();
  } catch (err) {
    const message = handleError(err);
    if (message) dialog.replaceChildren(h('div', { class: 'sheet' }, h('p', {}, message),
      h('button', { type: 'button', class: 'btn secondary', onclick: () => dialog.close() }, 'Close')));
  }
}

/** Calls the API in small batches (each call stays under the 45 s limit) until nothing is left. */
async function runAccuracy(data) {
  let checked = 0;
  let skipped = 0;
  renderAccuracy(data, { busy: true, status: 'Reading photos and asking the Tax Administration…' });
  try {
    for (;;) {
      const res = await api('evaluation/run', { method: 'POST' });
      checked += res.evaluated;
      skipped += res.noGroundTruth;
      if (res.remaining === 0 || res.evaluated + res.noGroundTruth === 0) {
        const left = res.remaining ? ` ${res.remaining} could not be checked now (Tax Administration unreachable).` : '';
        await loadAccuracy({ status: `Checked ${checked}; ${skipped} had no fiscal QR code.${left}` });
        return;
      }
      renderAccuracy(data, { busy: true, status: `Checked ${checked}, ${res.remaining} to go…` });
    }
  } catch (err) {
    const message = handleError(err);
    await loadAccuracy({ status: message || 'The check failed.' }).catch(() => {});
  }
}


// ---------- monthly summary (facts computed by the API, worded by Azure OpenAI) ----------

function insightBlock(month) {
  const ins = state.insight?.month === month ? state.insight : null;
  if (!ins) {
    return h('button', { type: 'button', class: 'link small insight-open', onclick: () => loadInsight(month) }, '✦ Summarise this month with AI');
  }
  if (ins.loading) return h('p', { class: 'muted small insight' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Writing a summary…');
  if (ins.error) return h('p', { class: 'muted small insight' }, ins.error);
  const spoken = [ins.headline, ...ins.points].join('\n');
  return h('div', { class: 'insight' },
    h('p', { class: 'insight-head' }, h('b', {}, ins.headline)),
    h('ul', {}, ins.points.map((p) => h('li', {}, p))),
    h('div', { class: 'insight-actions' },
      speakButton(spoken),
      h('button', { type: 'button', class: 'link small', onclick: () => loadInsight(month) }, 'Rewrite')),
  );
}

async function loadInsight(month) {
  state.insight = { month, loading: true };
  render();
  try {
    const res = await api('insights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month, language: voice.lang === 'sr-RS' ? 'sr' : 'en' }),
    });
    state.insight = { month, headline: res.headline, points: res.points };
  } catch (err) {
    state.insight = { month, error: handleError(err) || 'Could not write the summary.' };
  }
  render();
}

// ---------- voice: Azure AI Speech through the API ----------

const voice = {
  lang: localStorage.getItem('voiceLang') || (navigator.language?.toLowerCase().startsWith('sr') ? 'sr-RS' : 'en-US'),
  recorder: null,
  stream: null,
  chunks: [],
  state: 'idle', // idle | recording | transcribing
  player: new Audio(),
  speaking: null, // the text being read aloud
  stopTimer: null,
};
const voiceSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.OfflineAudioContext);

/** 16-bit PCM WAV, the format the Speech short-audio API takes. */
function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true));
  return new Blob([view], { type: 'audio/wav' });
}

/** Whatever the browser recorded (AAC on iPhone, Opus elsewhere) -> 16 kHz mono WAV. */
async function toWav16k(blob) {
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return encodeWav((await offline.startRendering()).getChannelData(0), 16000);
}

/** iPhones only let audio play from a tap; playing silence during the mic tap unlocks the player. */
function unlockAudio() {
  voice.player.src = URL.createObjectURL(encodeWav(new Float32Array(1600), 16000));
  voice.player.play().catch(() => {});
}

async function toggleRecording() {
  if (voice.state === 'recording') return stopRecording();
  if (voice.state !== 'idle' || state.asking) return;
  unlockAudio();
  try {
    voice.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Microphone access was not allowed.');
    return;
  }
  voice.chunks = [];
  voice.recorder = new MediaRecorder(voice.stream);
  voice.recorder.ondataavailable = (e) => e.data.size && voice.chunks.push(e.data);
  voice.recorder.onstop = onRecordingStopped;
  voice.recorder.start();
  voice.state = 'recording';
  voice.stopTimer = setTimeout(stopRecording, 30_000);
  renderChat();
}

function stopRecording() {
  clearTimeout(voice.stopTimer);
  if (voice.recorder?.state === 'recording') voice.recorder.stop();
  voice.stream?.getTracks().forEach((t) => t.stop());
}

async function onRecordingStopped() {
  voice.state = 'transcribing';
  renderChat();
  try {
    const wav = await toWav16k(new Blob(voice.chunks, { type: voice.recorder.mimeType }));
    const res = await api(`speech/transcribe?lang=${encodeURIComponent(voice.lang)}`, {
      method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav,
    });
    voice.state = 'idle';
    ask(res.text, { spoken: true });
  } catch (err) {
    voice.state = 'idle';
    const message = handleError(err);
    if (message) toast(message);
    renderChat();
  }
}

function setVoiceLang(lang) {
  voice.lang = lang;
  localStorage.setItem('voiceLang', lang);
  renderChat();
}

async function speak(text) {
  if (voice.speaking === text) {
    voice.player.pause();
    voice.speaking = null;
    rerenderSpeakers();
    return;
  }
  voice.speaking = text;
  rerenderSpeakers();
  try {
    const res = await fetch('/api/speech/speak', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    if (voice.speaking !== text) return; // stopped while loading
    voice.player.src = URL.createObjectURL(await res.blob());
    voice.player.onended = () => { voice.speaking = null; rerenderSpeakers(); };
    await voice.player.play();
  } catch (err) {
    voice.speaking = null;
    rerenderSpeakers();
    if (err.name === 'NotAllowedError') return toast('Tap Read aloud to hear the answer.'); // autoplay blocked
    const message = handleError(err);
    if (message) toast(message);
  }
}

function speakButton(text) {
  return h('button', { type: 'button', class: 'link small speak', 'data-text': text, onclick: () => speak(text) },
    voice.speaking === text ? '■ Stop' : '🔊 Read aloud');
}

function rerenderSpeakers() {
  for (const b of document.querySelectorAll('button.speak')) b.textContent = voice.speaking === b.dataset.text ? '■ Stop' : '🔊 Read aloud';
}

// ---------- Ask your receipts (Azure OpenAI assistant) ----------

const SUGGESTIONS = [
  'How much did I spend this month?',
  'Where do I spend the most?',
  'What did I buy at the pharmacy?',
  'How much did I spend on drinks?',
  'Compare November and December',
];

function describeStep({ tool, args = {} }) {
  const range = args.from || args.to ? ` (${args.from || '…'} to ${args.to || '…'})` : '';
  const filters = [args.category, args.merchant && `“${args.merchant}”`].filter(Boolean).join(', ');
  switch (tool) {
    case 'spending_summary':
      return `Added up totals${args.group_by && args.group_by !== 'none' ? ` by ${args.group_by}` : ''}${filters ? ` for ${filters}` : ''}${range}`;
    case 'item_spending':
      return `Added up line items${args.item_category ? ` in ${args.item_category}` : ' by product category'}${args.merchant ? ` at “${args.merchant}”` : ''}${range}`;
    case 'list_receipts':
      return `Listed receipts${filters ? ` for ${filters}` : ''}${range}`;
    case 'search_items':
      return `Searched line items for “${args.query}”${range}`;
    case 'get_receipt':
      return 'Opened one receipt';
    default:
      return tool;
  }
}

/** Minimal, safe rendering: paragraphs, "- " bullets, **bold** and [receipt:ID] citations. */
function renderAnswer(text, citations = []) {
  const byId = new Map(citations.map((c) => [c.id, c]));
  const inline = (line) =>
    line.split(/(\*\*[^*]+\*\*|\[receipt:[A-Za-z0-9-]+\])/g).filter(Boolean).map((part) => {
      if (part.startsWith('**') && part.endsWith('**')) return h('b', {}, part.slice(2, -2));
      const cite = part.match(/^\[receipt:([A-Za-z0-9-]+)\]$/);
      if (cite) {
        const c = byId.get(cite[1]);
        if (!c) return null;
        const label = [c.merchant || 'Receipt', c.date ? formatDay(c.date) : null].filter(Boolean).join(' · ');
        return h('button', { type: 'button', class: 'cite', onclick: () => openDetail(c.id) }, label);
      }
      return part;
    });

  return text.split(/\n{2,}/).map((block) => {
    const lines = block.split('\n').filter((l) => l.trim());
    if (lines.length && lines.every((l) => /^\s*[-•*]\s+/.test(l))) {
      return h('ul', {}, lines.map((l) => h('li', {}, inline(l.replace(/^\s*[-•*]\s+/, '')))));
    }
    return h('p', {}, lines.flatMap((l, i) => (i ? [h('br'), ...inline(l)] : inline(l))));
  });
}

function chatMessage(m) {
  if (m.role === 'user') return h('div', { class: 'msg user' }, m.content);
  if (m.role === 'error') return h('div', { class: 'msg error' }, m.content);
  return h('div', { class: 'msg bot' },
    renderAnswer(m.content, m.citations),
    h('div', { class: 'msg-actions' }, speakButton(m.content)),
    m.steps?.length
      ? h('details', { class: 'steps' },
          h('summary', {}, 'How I found this'),
          h('ol', {}, m.steps.map((s) => h('li', {}, describeStep(s)))))
      : null,
  );
}

function renderChat() {
  const dialog = $('#chat');
  const input = h('textarea', {
    rows: 1, maxlength: 1000, placeholder: 'Ask a question…', 'aria-label': 'Your question',
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.currentTarget.form.requestSubmit();
      }
    },
  });
  const log = h('div', { class: 'chat-log', 'aria-live': 'polite' },
    state.chat.length === 0
      ? h('div', { class: 'chat-empty' },
          h('p', { class: 'muted' }, 'Ask anything about your receipts. Answers come from your own data, with links to the receipts used.'),
          h('div', { class: 'suggestions' },
            SUGGESTIONS.map((q) => h('button', { type: 'button', class: 'suggestion', onclick: () => ask(q) }, q))))
      : state.chat.map(chatMessage),
    state.asking ? h('div', { class: 'msg bot thinking' }, h('span', { class: 'spinner' }), 'Looking through your receipts…') : null,
  );
  const recording = voice.state === 'recording';
  const form = h('form', { class: 'chat-input' },
    voiceSupported()
      ? h('div', { class: 'voice' },
          h('button', {
            type: 'button', class: `mic${recording ? ' on' : ''}`, disabled: state.asking || voice.state === 'transcribing',
            'aria-label': recording ? 'Stop recording' : 'Ask by voice', onclick: toggleRecording,
          }, recording ? '■' : voice.state === 'transcribing' ? '…' : '🎤'),
          h('button', {
            type: 'button', class: 'lang', 'aria-label': `Voice language: ${voice.lang === 'sr-RS' ? 'Serbian' : 'English'}. Tap to switch.`,
            onclick: () => setVoiceLang(voice.lang === 'sr-RS' ? 'en-US' : 'sr-RS'),
          }, voice.lang === 'sr-RS' ? 'SR' : 'EN'))
      : null,
    input,
    h('button', { type: 'submit', class: 'btn primary', disabled: state.asking }, 'Send'),
  );
  if (recording) input.placeholder = 'Listening… tap ■ when you are done';
  if (voice.state === 'transcribing') input.placeholder = 'Turning your voice into text…';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (q) ask(q);
  });

  dialog.replaceChildren(h('div', { class: 'sheet chat' },
    h('div', { class: 'sheet-head' },
      h('h2', {}, 'Ask your receipts'),
      h('div', { class: 'head-actions' },
        state.chat.length
          ? h('button', { type: 'button', class: 'link', disabled: state.asking, onclick: () => { state.chat = []; renderChat(); } }, 'New chat')
          : null,
        h('button', { type: 'button', class: 'link', onclick: () => dialog.close() }, 'Done'))),
    log,
    state.remaining !== undefined ? h('p', { class: 'muted small quota' }, `${state.remaining} questions left today`) : null,
    form,
  ));
  log.scrollTop = log.scrollHeight;
  if (!state.asking) input.focus({ preventScroll: true });
}

async function ask(question, { spoken = false } = {}) {
  if (state.asking) return;
  state.chat.push({ role: 'user', content: question });
  state.asking = true;
  renderChat();
  try {
    const history = state.chat.filter((m) => m.role === 'user' || m.role === 'assistant')
      .map(({ role, content }) => ({ role, content }));
    const res = await api('chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history }),
    });
    state.chat.push({ role: 'assistant', content: res.answer, citations: res.citations, steps: res.steps });
    state.remaining = res.remainingToday;
    if (spoken) speak(res.answer); // asked by voice: answer by voice
  } catch (err) {
    const message = handleError(err);
    state.chat.pop(); // don't send a question that failed as history next time
    state.chat.push({ role: 'error', content: `“${question}”: ${message || 'Something went wrong.'}` });
  } finally {
    state.asking = false;
    if ($('#chat').open) renderChat();
  }
}

function openChat() {
  renderChat();
  $('#chat').showModal();
}

$('#camera').addEventListener('change', onFileChosen);
$('#pick').addEventListener('change', onFileChosen);
$('#export').addEventListener('click', exportCsv);
$('#retry').addEventListener('click', start);
$('#ask').addEventListener('click', openChat);
$('#accuracy-open').addEventListener('click', openAccuracy);
for (const id of ['#detail', '#chat', '#accuracy']) {
  $(id).addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close(); // tap the backdrop to close
  });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker not registered', err));
}

start();
