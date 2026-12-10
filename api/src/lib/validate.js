'use strict';

const { CATEGORIES } = require('./documentIntelligence');

const ALLOWED_CATEGORIES = new Set([...Object.values(CATEGORIES), 'Other', 'Groceries', 'Transport', 'Health', 'Pets', 'Home', 'Work']);

/** Validates a PATCH body. Returns { changes } with only the fields that were sent, or { error }. */
function validatePatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be a JSON object.' };
  const changes = {};

  if ('merchant' in body) {
    if (body.merchant !== null && (typeof body.merchant !== 'string' || body.merchant.length > 120)) {
      return { error: 'merchant must be text up to 120 characters.' };
    }
    changes.merchant = body.merchant ? body.merchant.trim() : null;
  }

  if ('date' in body) {
    if (body.date !== null && !(typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) && !isNaN(Date.parse(body.date)))) {
      return { error: 'date must be YYYY-MM-DD.' };
    }
    changes.date = body.date;
  }

  if ('total' in body) {
    if (body.total !== null && !(typeof body.total === 'number' && Number.isFinite(body.total) && Math.abs(body.total) < 1e9)) {
      return { error: 'total must be a number.' };
    }
    changes.total = body.total;
  }

  if ('currency' in body) {
    if (typeof body.currency !== 'string' || !/^[A-Za-z]{3}$/.test(body.currency)) {
      return { error: 'currency must be a 3-letter code like EUR.' };
    }
    changes.currency = body.currency.toUpperCase();
  }

  if ('category' in body) {
    if (!ALLOWED_CATEGORIES.has(body.category)) return { error: 'Unknown category.' };
    changes.category = body.category;
  }

  if (Object.keys(changes).length === 0) return { error: 'Nothing to update.' };
  return { changes };
}

module.exports = { validatePatch, ALLOWED_CATEGORIES };
