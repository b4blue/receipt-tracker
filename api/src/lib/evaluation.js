'use strict';

// Measures Document Intelligence against ground truth from the Serbian Tax Administration.
//
// Every Serbian fiscal receipt carries a QR code that links to the government's own copy of
// the receipt: store, date, total, VAT and every line item. That is a free, exact label for
// the same photo Document Intelligence reads. This module compares the two field by field.
// The rules are deliberately simple and written down, so every number can be explained:
//
//   store name  correct if it matches the company or the shop name (bigram similarity >= 0.6,
//               or one contains the other) after Cyrillic -> Latin, case and accents are ignored
//   date        exact day
//   total, VAT  within 0.01
//   line items  each true item is paired with the most similar unused predicted item
//               (similarity >= 0.5); a pair is correct when its line total is within 0.01.
//               recall = correct / true items, precision = correct / predicted items

const CYRILLIC = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'dj', е: 'e', ж: 'z', з: 'z', и: 'i', ј: 'j', к: 'k',
  л: 'l', љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'c', у: 'u',
  ф: 'f', х: 'h', ц: 'c', ч: 'c', џ: 'dz', ш: 's',
};

/** Lowercase, Cyrillic to Latin, no accents, letters and digits only. */
function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[Ѐ-ӿ]/g, (ch) => CYRILLIC[ch] ?? ch)
    .replace(/đ/g, 'dj')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Sørensen–Dice similarity of character bigrams (0..1), robust to OCR typos and word order. */
function similarity(a, b) {
  const x = normalize(a).replace(/ /g, '');
  const y = normalize(b).replace(/ /g, '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s) => {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let common = 0;
  for (const [g, n] of gx) common += Math.min(n, gy.get(g) ?? 0);
  const total = Math.max(x.length - 1, 1) + Math.max(y.length - 1, 1);
  return (2 * common) / total;
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const sameAmount = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.01;

function merchantResult(truth, predicted) {
  const candidates = [truth.fiscal?.store?.companyName, truth.fiscal?.store?.locationName, truth.merchant]
    .filter((c) => c && normalize(c));
  let best = 0;
  for (const c of candidates) {
    const a = normalize(c).replace(/ /g, '');
    const b = normalize(predicted.merchant).replace(/ /g, '');
    const contained = a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
    best = Math.max(best, contained ? 1 : similarity(c, predicted.merchant));
  }
  return { truth: candidates, predicted: predicted.merchant ?? null, similarity: round3(best), correct: best >= 0.6 };
}

function itemsResult(trueItems, predictedItems) {
  const truth = trueItems.filter((i) => i.description);
  const predicted = predictedItems.filter((i) => i.description || Number.isFinite(i.price));
  const used = new Set();
  const pairs = truth.map((t) => {
    let best = -1;
    let bestScore = 0;
    predicted.forEach((p, i) => {
      if (used.has(i)) return;
      const score = similarity(t.description, p.description);
      if (score > bestScore) [best, bestScore] = [i, score];
    });
    if (best < 0 || bestScore < 0.5) return { truth: t.description, predicted: null, correct: false };
    used.add(best);
    const p = predicted.at(best);
    return {
      truth: t.description,
      predicted: p.description,
      similarity: round3(bestScore),
      truePrice: t.price,
      predictedPrice: p.price,
      correct: sameAmount(t.price, p.price),
    };
  });
  const correct = pairs.filter((p) => p.correct).length;
  return {
    truthCount: truth.length,
    predictedCount: predicted.length,
    correct,
    recall: truth.length ? round3(correct / truth.length) : null,
    precision: predicted.length ? round3(correct / predicted.length) : null,
    pairs,
  };
}

/**
 * Compares one Document Intelligence reading (`mapReceipt` output) with the Tax
 * Administration's receipt (`fromFiscal` output).
 */
function compareReceipt(truth, predicted) {
  const conf = predicted.fieldConfidence || {};
  const field = (name, t, p, correct) => ({ truth: t ?? null, predicted: p ?? null, correct, confidence: conf[name] ?? null });
  const merchant = { ...merchantResult(truth, predicted), confidence: conf.merchant ?? null };
  return {
    fields: {
      merchant,
      date: field('date', truth.date, predicted.date, Boolean(truth.date) && truth.date === predicted.date),
      total: field('total', truth.total, predicted.total, sameAmount(truth.total, predicted.total)),
      tax: Number.isFinite(truth.tax) ? field('tax', truth.tax, predicted.tax, sameAmount(truth.tax, predicted.tax)) : null,
    },
    items: itemsResult(truth.items || [], predicted.items || []),
    documentConfidence: predicted.confidence ?? null,
  };
}

const FIELDS = ['merchant', 'date', 'total', 'tax'];

/** Totals across evaluated receipts: per-field accuracy, item precision/recall, calibration. */
function aggregate(evaluations) {
  const done = evaluations.filter((e) => e.status === 'done');
  const fields = Object.fromEntries(FIELDS.map((name) => {
    const results = done.map((e) => e.fields?.[name]).filter(Boolean);
    const correct = results.filter((r) => r.correct).length;
    return [name, { evaluated: results.length, correct, accuracy: results.length ? round3(correct / results.length) : null }];
  }));

  const items = done.reduce(
    (acc, e) => ({
      truth: acc.truth + e.items.truthCount,
      predicted: acc.predicted + e.items.predictedCount,
      correct: acc.correct + e.items.correct,
    }),
    { truth: 0, predicted: 0, correct: 0 },
  );
  const recall = items.truth ? items.correct / items.truth : null;
  const precision = items.predicted ? items.correct / items.predicted : null;
  const f1 = recall && precision ? (2 * recall * precision) / (recall + precision) : recall === 0 || precision === 0 ? 0 : null;

  // Calibration: is the model right when it says it is sure?
  const scored = done.flatMap((e) => FIELDS.map((n) => e.fields?.[n]).filter((r) => r && Number.isFinite(r.confidence)));
  const sure = scored.filter((r) => r.confidence >= 0.9);
  const unsure = scored.filter((r) => r.confidence < 0.9);
  const rate = (list) => (list.length ? round3(list.filter((r) => r.correct).length / list.length) : null);

  return {
    receipts: done.length,
    skipped: evaluations.length - done.length,
    allKeyFieldsCorrect: done.filter((e) => ['merchant', 'date', 'total'].every((n) => e.fields?.[n]?.correct)).length,
    fields,
    items: {
      ...items,
      recall: recall === null ? null : round3(recall),
      precision: precision === null ? null : round3(precision),
      f1: f1 === null ? null : round3(f1),
    },
    calibration: {
      confident: { fields: sure.length, accuracy: rate(sure) },
      unsure: { fields: unsure.length, accuracy: rate(unsure) },
    },
  };
}

module.exports = { compareReceipt, aggregate, similarity, normalize, FIELDS };
