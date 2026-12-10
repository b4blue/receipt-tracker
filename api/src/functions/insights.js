'use strict';

// POST /api/insights { month: 'YYYY-MM', language?: 'en' | 'sr' } -> { headline, points, facts }
// Facts are computed here; Azure OpenAI only words them. Counts toward the daily chat limit.

const { http } = require('../lib/telemetry');
const { requireUser } = require('../lib/auth');
const { optionalEnv, ServiceError } = require('../lib/config');
const { countUse } = require('../lib/usage');
const { todayIn } = require('../lib/assistant');
const { chat, ContentFilterError } = require('../lib/openai');
const { monthFacts, writeSummary } = require('../lib/insights');
const { loadReceipts } = require('./chat');

http('insights', {
  route: 'insights',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const { user, response } = requireUser(request);
    if (response) return response;
    let body;
    try {
      body = await request.json();
    } catch {
      return { status: 400, jsonBody: { error: 'Body must be JSON.' } };
    }
    const month = body?.month;
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return { status: 400, jsonBody: { error: 'month must be YYYY-MM.' } };
    }
    const timeZone = optionalEnv('TIME_ZONE', 'Europe/Belgrade');
    const limit = Number(optionalEnv('CHAT_DAILY_LIMIT', '50'));
    try {
      const facts = monthFacts(await loadReceipts(user.userId), month);
      if (facts.currencies.length === 0) return { status: 404, jsonBody: { error: 'No receipts in that month yet.' } };
      const used = await countUse(user.userId, todayIn(timeZone).today, 'chat');
      if (used > limit) return { status: 429, jsonBody: { error: `That's today's limit of ${limit} AI requests. It resets at midnight.` } };
      const summary = await writeSummary(facts, { chat, language: body.language === 'sr' ? 'Serbian (Latin script)' : 'English' });
      context.log('summary written', { month, ...summary.usage });
      return { jsonBody: { headline: summary.headline, points: summary.points, facts, remainingToday: Math.max(limit - used, 0) } };
    } catch (err) {
      context.error(err);
      if (err instanceof ContentFilterError) return { status: 422, jsonBody: { error: 'The content filter blocked the summary.' } };
      if (err instanceof ServiceError && err.status === 429) return { status: 429, jsonBody: { error: 'Azure OpenAI is busy. Try again in a minute.' } };
      return { status: 502, jsonBody: { error: 'Could not write the summary.' } };
    }
  },
});
