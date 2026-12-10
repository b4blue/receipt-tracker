'use strict';

// Azure OpenAI over REST (the v1 API: `model` is the deployment name). No SDK, like the
// other services here, so every request the app makes is visible in one place.

const { env, ServiceError, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

// Smaller vectors than the model's native 1536: plenty for item names, and they keep the
// free AI Search tier's 50 MB far away.
const EMBEDDING_DIMENSIONS = 512;

/** Azure OpenAI's content filter blocked the prompt or the answer. */
class ContentFilterError extends Error {}

function headers() {
  return { 'api-key': env('OPENAI_KEY'), 'Content-Type': 'application/json' };
}

async function postUntraced(path, body, attempts) {
  const res = await fetchWithRetry(`${env('OPENAI_ENDPOINT')}/openai/v1/${path}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  }, attempts);
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 400 && /content_filter|ResponsibleAIPolicyViolation/i.test(text)) {
      throw new ContentFilterError('Blocked by the content filter');
    }
    throw new ServiceError('Azure OpenAI', res.status, text);
  }
  return res.json();
}

// Every call is recorded with its token counts, which is what Azure OpenAI bills.
const post = traced('Azure OpenAI', (path, body) => `${path} (${body.model})`, postUntraced, {
  unitsOf: (result, path) => ({
    kind: path === 'embeddings' ? 'embedding' : 'chat',
    inputTokens: result.usage?.prompt_tokens ?? 0,
    cachedTokens: result.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: result.usage?.completion_tokens ?? 0,
    reasoningTokens: result.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
  }),
});

/**
 * One chat completion. `tools` are JSON-schema function definitions; the model either
 * answers or asks for tool calls, which the caller runs and sends back. `jsonSchema`
 * ({ name, schema }) turns on structured outputs: the answer is guaranteed to match it.
 */
async function chat({ messages, tools, toolChoice = 'auto', maxTokens = 2500, jsonSchema }) {
  const body = await post('chat/completions', {
    model: env('OPENAI_CHAT_DEPLOYMENT'),
    messages,
    ...(tools ? { tools, tool_choice: toolChoice, parallel_tool_calls: true } : {}),
    ...(jsonSchema ? { response_format: { type: 'json_schema', json_schema: { ...jsonSchema, strict: true } } } : {}),
    // Reasoning models count their hidden reasoning in this budget too.
    max_completion_tokens: maxTokens,
    reasoning_effort: 'low',
  }, 2); // the Static Web Apps API has a 45 s limit: don't sit in long 429 back-offs
  const choice = body.choices?.[0];
  if (!choice) throw new ServiceError('Azure OpenAI', 502, 'No choices returned');
  if (choice.finish_reason === 'content_filter') throw new ContentFilterError('Answer filtered');
  return { message: choice.message, finishReason: choice.finish_reason, usage: body.usage };
}

/** Embeds texts for vector search. Returns one Float array per input, in order. */
async function embed(texts) {
  if (texts.length === 0) return [];
  const body = await post('embeddings', {
    model: env('OPENAI_EMBEDDING_DEPLOYMENT'),
    input: texts,
    dimensions: EMBEDDING_DIMENSIONS,
  });
  return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

module.exports = { chat, embed, ContentFilterError, EMBEDDING_DIMENSIONS };
