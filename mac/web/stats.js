// Receipt Stats: every number the Mac app shows, computed here from the receipts alone.
// No AI and no network: the same totals the web app's monthly summary is built from
// (api/src/lib/insights.js), without the model that words them. Pure functions, so
// `node --test mac/test` checks them.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Stats = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const round2 = (n) => Math.round(n * 100) / 100;
  const dayOf = (r) => r.date || (r.createdAt || '').slice(0, 10);
  const monthOf = (r) => dayOf(r).slice(0, 7);
  const hasTotal = (r) => Number.isFinite(r.total);
  const itemName = (i) => (i.en || i.description || '').trim();
  const pricedItems = (list) => list.flatMap((r) => (r.items || []).filter((i) => itemName(i) && Number.isFinite(i.price)));

  function previousMonth(month) {
    const [y, m] = month.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }

  /** The last `count` months up to and including `last`, oldest first. */
  function monthRange(last, count) {
    const out = [last];
    while (out.length < count) out.unshift(previousMonth(out[0]));
    return out;
  }

  const change = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

  /** Groups entries by key: [{ name, total, count }], biggest total first. */
  function group(entries) {
    const m = new Map();
    for (const [name, amount] of entries) {
      const g = m.get(name) || { name, total: 0, count: 0 };
      g.total += amount;
      g.count += 1;
      m.set(name, g);
    }
    return [...m.values()]
      .map((g) => ({ ...g, total: round2(g.total) }))
      .sort((a, b) => b.total - a.total || b.count - a.count || a.name.localeCompare(b.name));
  }

  /** Currencies, most receipts first: amounts in different currencies are never added together. */
  function currencies(receipts) {
    return group(receipts.filter(hasTotal).map((r) => [r.currency || '?', 1])).map((g) => g.name);
  }

  /** Months that have receipts in this currency, newest first. */
  function months(receipts, currency) {
    return [...new Set(receipts.filter((r) => hasTotal(r) && r.currency === currency).map(monthOf))].filter(Boolean).sort().reverse();
  }

  /**
   * Everything one screen shows, for one currency and either one month ('YYYY-MM') or all time (null).
   * Receipts without a total are listed but not counted in any sum.
   */
  function summarize(receipts, { currency, month = null, trendMonths = 12 }) {
    const mine = receipts.filter((r) => r.currency === currency);
    const inPeriod = (r) => month === null || monthOf(r) === month;
    const now = mine.filter((r) => hasTotal(r) && inPeriod(r));
    const total = now.reduce((s, r) => s + r.total, 0);

    let previous = null;
    if (month) {
      const prev = previousMonth(month);
      const before = mine.filter((r) => hasTotal(r) && monthOf(r) === prev);
      const previousTotal = round2(before.reduce((s, r) => s + r.total, 0));
      previous = { month: prev, total: previousTotal, count: before.length, changePercent: change(total, previousTotal) };
    }

    const all = months(receipts, currency);
    const last = month || all[0];
    const trend = last
      ? monthRange(last, trendMonths).map((m) => {
          const rs = mine.filter((r) => hasTotal(r) && monthOf(r) === m);
          return { month: m, total: round2(rs.reduce((s, r) => s + r.total, 0)), count: rs.length };
        })
      : [];

    const items = pricedItems(now);
    const itemTotal = round2(items.reduce((s, i) => s + i.price, 0));

    return {
      currency,
      month,
      total: round2(total),
      count: now.length,
      average: now.length ? round2(total / now.length) : 0,
      previous,
      trend,
      byStoreType: group(now.map((r) => [r.category || 'Other', r.total])),
      byProduct: group(items.map((i) => [i.itemCategory || 'Not categorised', i.price])),
      // Items whose prices don't add up to the receipt totals (OCR misses lines, discounts) are
      // shown as a share, so the product chart is never read as the full spend.
      itemCoverage: total > 0 ? Math.min(1, itemTotal / total) : 0,
      topStores: group(now.map((r) => [r.merchant || 'Unknown store', r.total])).slice(0, 8),
      topItems: topItems(items),
      receipts: receipts
        .filter((r) => r.currency === currency && inPeriod(r))
        .sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || (b.createdAt || '').localeCompare(a.createdAt || '')),
    };
  }

  /** "everclean lavender 10 l" and "EverClean Lavender 10 L" are the same product: shown as first spelled. */
  function topItems(items) {
    const shown = new Map();
    for (const i of items) if (!shown.has(itemName(i).toLowerCase())) shown.set(itemName(i).toLowerCase(), itemName(i));
    return group(items.map((i) => [itemName(i).toLowerCase(), i.price]))
      .slice(0, 10)
      .map((g) => ({ ...g, name: shown.get(g.name) }));
  }

  return { summarize, currencies, months, previousMonth, monthRange, group, dayOf, monthOf };
});
