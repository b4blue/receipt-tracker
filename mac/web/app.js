// Receipt Stats UI. Receipts come from the Swift side (window.__RECEIPTS__ at start, then
// window.receiveReceipts after a refresh); every number is computed by stats.js.
'use strict';

const $ = (id) => document.getElementById(id);
// month: 'YYYY-MM' or null for all time. Until the user picks one, it follows the newest month.
const state = { data: null, currency: null, month: null, picked: false, open: new Set() };

const fmt = (n, currency) =>
  `${new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${currency}`;
const short = (n) => new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const monthName = (m, style = 'long') =>
  new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: style, year: style === 'long' ? 'numeric' : '2-digit', timeZone: 'UTC' });
const dayName = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');

function h(tag, attrs = {}, ...children) {
  const el = document.createElementNS(tag === 'svg' || attrs.svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'svg' || v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
const s = (tag, attrs = {}, ...children) => h(tag, { ...attrs, svg: true }, ...children);

// ---------- Tooltip ----------
const tip = $('tip');
function showTip(event, title, line) {
  tip.replaceChildren(h('b', { text: title }), line);
  tip.hidden = false;
  const x = Math.min(event.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.max(8, event.clientY - tip.offsetHeight - 12);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
const hideTip = () => (tip.hidden = true);

// ---------- Data in ----------
function receive(payload) {
  state.data = payload || { receipts: [] };
  $('refresh').disabled = false;
  const currencies = Stats.currencies(state.data.receipts || []);
  if (!currencies.includes(state.currency)) state.currency = currencies[0] || null;
  const months = Stats.months(state.data.receipts || [], state.currency);
  if (!state.picked || (state.month && !months.includes(state.month))) state.month = months[0] || null;
  render();
}
window.receiveReceipts = receive;

function refresh() {
  const bridge = window.webkit?.messageHandlers?.stats;
  if (!bridge) return loadSample();
  $('refresh').disabled = true;
  $('sync-status').textContent = 'Updating…';
  bridge.postMessage({ cmd: 'refresh' });
}

// Outside the Mac app (a browser preview) there is no bridge: show made-up sample data, labelled as such.
async function loadSample() {
  const res = await fetch('dev/sample.json');
  receive({ ...(await res.json()), sample: true, configured: true });
}

// ---------- Render ----------
function render() {
  const d = state.data;
  renderStatus(d);
  renderFilters(d);
  const main = $('main');
  if (!state.currency) {
    main.replaceChildren(h('p', { class: 'empty', text: d.configured ? 'No receipts yet. Scan one in the app, then press Refresh.' : 'Not set up yet (see above).' }));
    return;
  }
  const sum = Stats.summarize(d.receipts, { currency: state.currency, month: state.month });
  main.replaceChildren(
    kpis(sum),
    h('section', { class: 'card trend' }, h('h2', { text: `Spending by month, ${state.currency}` }), trendChart(sum)),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h2', { text: 'By store type' }), bars(sum.byStoreType, sum.currency, 'receipts')),
      h('section', { class: 'card' }, h('h2', { text: 'By product category' }), bars(sum.byProduct, sum.currency, 'items'),
        sum.byProduct.length ? h('p', { class: 'note', text: `Line items cover ${Math.round(sum.itemCoverage * 100)}% of the spending; the rest has no itemised lines.` }) : null)),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h2', { text: 'Top stores' }), table(['Store', 'Visits', 'Spent'], sum.topStores.map((g) => [g.name, g.count, fmt(g.total, sum.currency)]))),
      h('section', { class: 'card' }, h('h2', { text: 'Top products' }), table(['Product', 'Times', 'Spent'], sum.topItems.map((g) => [g.name, g.count, fmt(g.total, sum.currency)])))),
    receiptList(sum),
  );
}

function renderStatus(d) {
  const banner = $('banner');
  banner.hidden = true;
  banner.className = 'banner';
  if (d.sample) {
    banner.hidden = false;
    banner.textContent = 'Browser preview with made-up sample data. The Mac app shows your real receipts.';
  } else if (!d.configured) {
    banner.hidden = false;
    banner.replaceChildren('Not connected yet. Run ', h('code', { text: 'sh mac/setup.sh' }),
      ' once in the ReceiptTracker folder: it stores a read-only database key in your Keychain. Then press Refresh.');
  } else if (d.error) {
    banner.hidden = false;
    banner.classList.add('error');
    banner.textContent = `Couldn't update: ${d.error}${d.receipts?.length ? ' Showing the receipts from the last update.' : ''}`;
  }
  const when = d.syncedAt ? new Date(d.syncedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  $('sync-status').textContent = d.sample ? 'Sample data' : when ? `${d.receipts.length} receipts · updated ${when}` : 'Never updated';
}

function renderFilters(d) {
  const currencies = Stats.currencies(d.receipts || []);
  $('currency').hidden = currencies.length < 2;
  $('currency').replaceChildren(...currencies.map((c) =>
    h('button', { type: 'button', role: 'radio', 'aria-checked': String(c === state.currency), text: c,
      onclick: () => { state.currency = c; state.picked = false; state.month = Stats.months(d.receipts, c)[0] || null; render(); } })));
  const months = state.currency ? Stats.months(d.receipts, state.currency) : [];
  $('month').replaceChildren(
    h('option', { value: '', selected: state.month === null, text: 'All time' }),
    ...months.map((m) => h('option', { value: m, selected: m === state.month, text: monthName(m) })));
}

function kpis(sum) {
  const p = sum.previous;
  let changeTile = h('div', { class: 'kpi' }, h('div', { class: 'label', text: 'Months with receipts' }),
    h('div', { class: 'value', text: String(Stats.months(state.data.receipts, sum.currency).length) }),
    h('div', { class: 'detail', text: 'pick a month to compare' }));
  if (p) {
    const pct = p.changePercent;
    changeTile = h('div', { class: 'kpi' }, h('div', { class: 'label', text: `vs ${monthName(p.month)}` }),
      h('div', { class: `value ${pct > 0 ? 'up' : pct < 0 ? 'down' : ''}`, text: pct === null ? '—' : `${pct > 0 ? '+' : ''}${pct}%` }),
      h('div', { class: 'detail', text: p.count ? `${fmt(p.total, sum.currency)} in ${p.count} receipt${p.count === 1 ? '' : 's'}` : 'no receipts that month' }));
  }
  const period = sum.month ? monthName(sum.month) : 'all time';
  return h('section', { class: 'kpis', 'aria-label': 'Key figures' },
    h('div', { class: 'kpi' }, h('div', { class: 'label', text: `Spent, ${period}` }), h('div', { class: 'value', text: fmt(sum.total, sum.currency) })),
    h('div', { class: 'kpi' }, h('div', { class: 'label', text: 'Receipts' }), h('div', { class: 'value', text: String(sum.count) })),
    h('div', { class: 'kpi' }, h('div', { class: 'label', text: 'Average receipt' }), h('div', { class: 'value', text: fmt(sum.average, sum.currency) })),
    changeTile);
}

// Columns for the last 12 months; the selected month is full colour, the others dimmed.
function trendChart(sum) {
  const W = 760, H = 220, left = 44, right = 8, top = 18, bottom = 26;
  const max = Math.max(...sum.trend.map((t) => t.total), 0);
  const niceMax = max > 0 ? niceCeil(max) : 1;
  const plotW = W - left - right, plotH = H - top - bottom;
  const band = plotW / sum.trend.length;
  const barW = Math.min(24, band * 0.6);
  const y = (v) => top + plotH - (v / niceMax) * plotH;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Spending per month in ${sum.currency}, last ${sum.trend.length} months` });
  for (let i = 0; i <= 4; i++) {
    const v = (niceMax / 4) * i;
    svg.append(s('line', { class: 'gridline', x1: left, x2: W - right, y1: y(v), y2: y(v) }),
      s('text', { class: 'axis', x: left - 8, y: y(v) + 4, 'text-anchor': 'end', text: short(v) }));
  }
  sum.trend.forEach((t, i) => {
    const cx = left + band * i + band / 2;
    const hgt = Math.max(t.total > 0 ? 2 : 0, (t.total / niceMax) * plotH);
    const dim = sum.month && t.month !== sum.month;
    const col = s('path', { class: `col${dim ? ' dim' : ''}`, d: roundedTop(cx - barW / 2, top + plotH - hgt, barW, hgt, Math.min(4, hgt)) });
    const hit = s('rect', { class: 'hit', x: left + band * i, y: top, width: band, height: plotH,
      onmousemove: (e) => { col.classList.add('hover'); showTip(e, monthName(t.month), `${fmt(t.total, sum.currency)} · ${t.count} receipt${t.count === 1 ? '' : 's'}`); },
      onmouseleave: () => { col.classList.remove('hover'); hideTip(); },
      onclick: () => { if (t.count) { state.month = t.month; state.picked = true; render(); } } });
    svg.append(col, hit,
      s('text', { class: 'axis', x: cx, y: H - 8, 'text-anchor': 'middle', text: monthName(t.month, 'short') }));
    if (t.month === sum.month && t.total > 0) svg.append(s('text', { class: 'val', x: cx, y: top + plotH - hgt - 6, 'text-anchor': 'middle', text: short(t.total) }));
  });
  return svg;
}

const niceCeil = (v) => {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
};
// A column with 4px rounded corners at the data end and a square foot on the baseline.
const roundedTop = (x, y, w, hgt, r) =>
  hgt <= 0 ? '' : `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;

function bars(groups, currency, unit) {
  if (!groups.length) return h('p', { class: 'empty', text: unit === 'items' ? 'No itemised lines in this period.' : 'Nothing in this period.' });
  const max = groups[0].total || 1;
  const total = groups.reduce((t, g) => t + g.total, 0);
  return h('div', { class: 'bars' }, groups.map((g) => {
    const fill = h('div', { class: 'fill' });
    fill.style.width = `${(g.total / max) * 100}%`; // CSSOM, not a style attribute: the page's CSP allows no inline styles
    return h('div', { class: 'row',
      onmousemove: (e) => { fill.classList.add('hover'); showTip(e, g.name, `${fmt(g.total, currency)} · ${Math.round((g.total / total) * 100)}% · ${g.count} ${g.count === 1 ? unit.slice(0, -1) : unit}`); },
      onmouseleave: () => { fill.classList.remove('hover'); hideTip(); } },
      h('div', { class: 'name', title: g.name, text: g.name }),
      h('div', { class: 'track' }, fill),
      h('div', { class: 'amount', text: fmt(g.total, currency) }));
  }));
}

function table(headers, rows) {
  if (!rows.length) return h('p', { class: 'empty', text: 'Nothing in this period.' });
  return h('table', {},
    h('thead', {}, h('tr', {}, headers.map((t, i) => h('th', { class: i ? 'num' : undefined, text: t })))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((v, i) => h('td', { class: i ? 'num' : undefined, text: String(v) }))))));
}

function receiptList(sum) {
  const rows = sum.receipts.flatMap((r) => {
    const open = state.open.has(r.id);
    const toggle = () => { open ? state.open.delete(r.id) : state.open.add(r.id); render(); };
    const main = h('tr', { class: 'receipt', tabindex: '0', 'aria-expanded': String(open), onclick: toggle, onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle()) },
      h('td', { text: dayName(Stats.dayOf(r)) }),
      h('td', {}, r.merchant || 'Unknown store', r.source === 'fiscal' ? h('span', { class: 'tag', title: 'Read from the Tax Administration via the fiscal QR code', text: ' verified' }) : null),
      h('td', {}, h('span', { class: 'tag', text: r.category || 'Other' })),
      h('td', { class: 'num', text: String((r.items || []).length) }),
      h('td', { class: 'num', text: Number.isFinite(r.total) ? fmt(r.total, sum.currency) : 'no total' }));
    if (!open) return [main];
    const items = (r.items || []).filter((i) => i.description);
    return [main, h('tr', { class: 'items' }, h('td', { colspan: '5' }, items.length
      ? h('ul', {}, items.map((i) => h('li', {},
          h('span', {}, i.en || i.description, i.itemCategory ? ` · ${i.itemCategory}` : ''),
          h('span', { text: Number.isFinite(i.price) ? fmt(i.price, sum.currency) : '' }))))
      : 'No line items on this receipt.'))];
  });
  return h('section', { class: 'card receipts' }, h('h2', { text: `Receipts (${sum.receipts.length})` }),
    rows.length ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', { text: 'Date' }), h('th', { text: 'Store' }), h('th', { text: 'Type' }), h('th', { class: 'num', text: 'Items' }), h('th', { class: 'num', text: 'Total' }))),
      h('tbody', {}, rows)) : h('p', { class: 'empty', text: 'No receipts in this period.' }));
}

// ---------- Start ----------
$('refresh').addEventListener('click', refresh);
$('month').addEventListener('change', (e) => { state.month = e.target.value || null; state.picked = true; render(); });
if (window.__RECEIPTS__) receive(window.__RECEIPTS__);
else if (!window.webkit?.messageHandlers?.stats) loadSample();
