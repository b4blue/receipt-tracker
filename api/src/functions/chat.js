'use strict';

// POST /api/chat : "Ask your receipts".
//
// Pipeline for every question:
//   1. Auth: signed in and on the allowed list (requireUser).
//   2. Validation: short history of plain-text turns, last one from the user.
//   3. Cost guard: a per-user daily question limit (Cosmos DB counter).
//   4. Safety: Azure AI Content Safety Prompt Shields checks the question for prompt injection.
//   5. The assistant: Azure OpenAI with function calling over the user's own data.

const { http } = require('../lib/telemetry');
const { requireUser } = require('../lib/auth');
const { receipts } = require('../lib/storage');
const { countUse } = require('../lib/usage');
const { optionalEnv, ServiceError } = require('../lib/config');
const { chat, ContentFilterError } = require('../lib/openai');
const { shieldPrompt } = require('../lib/contentSafety');
const { searchItems } = require('../lib/search');
const { runAssistant, todayIn } = require('../lib/assistant');
const { ALLOWED_CATEGORIES } = require('../lib/validate');

const MAX_QUESTION = 1000;
const MAX_TURN = 4000;
const MAX_TURNS = 12;

function validateMessages(body) {
  const list = body?.messages;
  if (!Array.isArray(list) || list.length === 0) return { error: 'messages must be a non-empty array.' };
  const recent = list.slice(-MAX_TURNS);
  const messages = [];
  for (const m of recent) {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') {
      return { error: 'Each message needs a role (user or assistant) and text content.' };
    }
    messages.push({ role: m.role, content: m.content.slice(0, MAX_TURN) });
  }
  const last = messages[messages.length - 1];
  if (last.role !== 'user' || !last.content.trim()) return { error: 'The last message must be your question.' };
  if (last.content.length > MAX_QUESTION) return { error: `Questions can be up to ${MAX_QUESTION} characters.` };
  return { messages, question: last.content.trim() };
}

async function loadReceipts(userId) {
  const { resources } = await receipts()
    .items.query(
      {
        query:
          'SELECT c.id, c.merchant, c.date, c.createdAt, c.total, c.currency, c.category, c.items, ' +
          'ARRAY_LENGTH(c.items) AS itemCount FROM c WHERE c.userId = @userId',
        parameters: [{ name: '@userId', value: userId }],
      },
      { partitionKey: userId, maxItemCount: 1000 },
    )
    .fetchAll();
  return resources;
}

async function getReceipt(userId, id) {
  const { resource } = await receipts().item(id, userId).read();
  return resource ?? null;
}

http('chat', {
  route: 'chat',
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
    const { messages, question, error } = validateMessages(body);
    if (error) return { status: 400, jsonBody: { error } };

    const timeZone = optionalEnv('TIME_ZONE', 'Europe/Belgrade');
    const limit = Number(optionalEnv('CHAT_DAILY_LIMIT', '50'));

    try {
      const asked = await countUse(user.userId, todayIn(timeZone).today, 'chat');
      if (asked > limit) {
        return { status: 429, jsonBody: { error: `That's today's limit of ${limit} questions. It resets at midnight.` } };
      }

      const { attackDetected } = await shieldPrompt(question);
      if (attackDetected) {
        context.warn('Prompt Shields flagged a question', { userId: user.userId });
        return {
          status: 422,
          jsonBody: { error: 'That question looks like an attempt to change how the assistant works, so it was blocked.' },
        };
      }

      const started = Date.now();
      const result = await runAssistant({
        messages,
        settings: {
          timeZone,
          currency: optionalEnv('DEFAULT_CURRENCY', 'EUR'),
          categories: [...ALLOWED_CATEGORIES],
        },
        deps: {
          chat,
          loadReceipts: () => loadReceipts(user.userId),
          getReceipt: (id) => getReceipt(user.userId, id),
          searchItems: (query, opts) => searchItems(user.userId, query, opts),
        },
      });
      context.log('assistant answered', {
        ms: Date.now() - started,
        rounds: result.rounds,
        tools: result.steps.map((s) => s.tool),
        ...result.usage,
      });
      return { jsonBody: { ...result, remainingToday: Math.max(limit - asked, 0) } };
    } catch (err) {
      if (err instanceof ContentFilterError) {
        return { status: 422, jsonBody: { error: 'Azure OpenAI\'s content filter blocked this question or its answer.' } };
      }
      context.error(err);
      const service = err instanceof ServiceError ? err.service : null;
      return {
        status: err instanceof ServiceError && err.status === 429 ? 429 : 502,
        jsonBody: { error: service ? `${service} is unavailable right now. Try again in a minute.` : 'The assistant failed. Try again.' },
      };
    }
  },
});

module.exports = { validateMessages, loadReceipts };
