'use strict';

// A monthly summary written by Azure OpenAI ("you spent 18% more on drinks than in November").
//
// The split of work is the point: this code computes every number, including the percentage
// changes, from the user's receipts. The model only turns those facts into a few readable
// sentences, through a strict JSON schema. It is told never to calculate anything, so it has
// nothing to get wrong arithmetically, and a test checks the facts, not the prose.

const round2 = (n) => Math.round(n * 100) / 100;
const receiptDay = (r) => r.date || r.createdAt.slice(0, 10);

function previousMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

const change = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

function sumBy(entries) {
  const m = new Map();
  for (const [key, amount] of entries) if (Number.isFinite(amount)) m.set(key, (m.get(key) || 0) + amount);
  return m;
}

function compare(now, before, limit) {
  const keys = new Set([...now.keys(), ...before.keys()]);
  return [...keys]
    .map((name) => ({
      name,
      total: round2(now.get(name) || 0),
      previous_total: round2(before.get(name) || 0),
      change_percent: change(now.get(name) || 0, before.get(name) || 0),
    }))
    .sort((a, b) => b.total - a.total || b.previous_total - a.previous_total)
    .slice(0, limit);
}

/** Facts for one month compared with the month before, per currency. Pure, testable. */
function monthFacts(receipts, month) {
  const prev = previousMonth(month);
  const inMonth = (r, m) => receiptDay(r).startsWith(m) && Number.isFinite(r.total);
  const currencies = [...new Set(receipts.filter((r) => inMonth(r, month)).map((r) => r.currency))];

  const perCurrency = currencies.map((currency) => {
    const now = receipts.filter((r) => inMonth(r, month) && r.currency === currency);
    const before = receipts.filter((r) => inMonth(r, prev) && r.currency === currency);
    const total = now.reduce((s, r) => s + r.total, 0);
    const previousTotal = before.reduce((s, r) => s + r.total, 0);
    const items = (list) => list.flatMap((r) => (r.items || []).filter((i) => i.description && Number.isFinite(i.price)));
    const stores = sumBy(now.map((r) => [r.merchant || 'Unknown store', r.total]));
    const visits = sumBy(now.map((r) => [r.merchant || 'Unknown store', 1]));
    const biggest = [...now].sort((a, b) => b.total - a.total)[0];
    return {
      currency,
      total: round2(total),
      previous_total: round2(previousTotal),
      change_percent: change(total, previousTotal),
      receipts: now.length,
      previous_receipts: before.length,
      by_store_type: compare(sumBy(now.map((r) => [r.category || 'Other', r.total])), sumBy(before.map((r) => [r.category || 'Other', r.total])), 6),
      by_product: compare(
        sumBy(items(now).map((i) => [i.itemCategory || 'Not categorised', i.price])),
        sumBy(items(before).map((i) => [i.itemCategory || 'Not categorised', i.price])),
        8,
      ),
      top_stores: [...stores].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, t]) => ({ name, total: round2(t), visits: visits.get(name) })),
      biggest_receipt: biggest ? { merchant: biggest.merchant || 'Unknown store', date: receiptDay(biggest), total: round2(biggest.total) } : null,
    };
  });
  return { month, previous_month: prev, has_previous_month: perCurrency.some((c) => c.previous_receipts > 0), currencies: perCurrency };
}

const SUMMARY_SCHEMA = {
  name: 'month_summary',
  schema: {
    type: 'object',
    properties: {
      headline: { type: 'string', description: 'One short sentence, at most 12 words.' },
      points: { type: 'array', items: { type: 'string' }, description: 'Two to four one-sentence observations.' },
    },
    required: ['headline', 'points'],
    additionalProperties: false,
  },
};

async function writeSummary(facts, { chat, language = 'English' }) {
  const { message, usage } = await chat({
    messages: [
      {
        role: 'system',
        content: [
          'You write a short monthly spending summary for the user of a personal receipt tracker, from the facts given as JSON.',
          'Use only numbers that appear in the facts. Never calculate anything: percentages are in change_percent; null means there is nothing to compare with.',
          'Write amounts with two decimals, a thousands separator and the currency code, e.g. 5,353.40 RSD (in Serbian: 5.353,40 RSD).',
          'Point out the biggest changes against the previous month, the largest product categories, and anything unusual such as one very large receipt.',
          'If there is no previous month, say this is the first month and describe it. Never add different currencies together.',
          'Be neutral and factual: no investment, tax or budgeting advice, no judgement of the user.',
          `Write in ${language}. Headline at most 12 words; two to four points of one sentence each.`,
        ].join('\n'),
      },
      { role: 'user', content: JSON.stringify(facts) },
    ],
    jsonSchema: SUMMARY_SCHEMA,
    maxTokens: 2000,
  });
  const parsed = JSON.parse(message.content || '{}');
  return { headline: String(parsed.headline || '').trim(), points: (parsed.points || []).map(String).filter(Boolean).slice(0, 4), usage };
}

module.exports = { monthFacts, writeSummary, previousMonth, SUMMARY_SCHEMA };
