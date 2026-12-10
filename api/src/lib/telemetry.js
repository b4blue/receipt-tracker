'use strict';

// Telemetry for every AI and external call, sent to Application Insights.
//
// Each call writes one structured log line, `ai-call {json}`: service, operation, duration,
// status, the units the service bills by (tokens, pages, characters, audio seconds) and the
// cost. Each API request writes one summary line, `ai-request {json}`, with its total AI time
// and cost, so "cost per receipt" is one query. The Functions host forwards context.log to
// Application Insights (traces table); infra/workbook.json turns the lines into a dashboard.
//
// A request-scoped store (AsyncLocalStorage) collects the calls, so the service modules need no
// `context` parameter: they wrap their calls with traced() and the right request gets the line.
//
// Costs: Azure OpenAI is billed per token, so `costUsd` is real money. Everything else runs on
// a free tier (costUsd 0); `paidTierUsd` estimates what the same call would cost on the paid
// tier, for the "what would this cost at scale" question.
// Prices are list prices (USD) from the Azure retail prices API, Sweden Central, December 2026.

const { AsyncLocalStorage } = require('node:async_hooks');
const { app } = require('@azure/functions');

const store = new AsyncLocalStorage();

const PRICES = {
  chat: { input: 0.75 / 1e6, cachedInput: 0.075 / 1e6, output: 4.5 / 1e6 }, // gpt-5.4-mini, Global Standard
  embedding: 0.022 / 1e6, // text-embedding-3-small; Data Zone price (Global isn't listed): an upper bound
  // Paid-tier equivalents of the free tiers this app uses:
  documentIntelligencePage: 10 / 1000, // S0 prebuilt pages
  translatorChar: 10 / 1e6, // S1 standard characters
  contentSafetyRecord: 0.375 / 1000, // standard text records (1 record = up to 1,000 characters)
  visionCheck: (1 + 1.5) / 1000, // Image Analysis: tags (group 1) + read (group 2)
  speechToTextHour: 1, // S1 standard
  neuralVoiceChar: 15 / 1e6, // S1 neural text to speech
};

const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** Estimated cost of one call from its units. */
function costOf(service, u) {
  switch (service) {
    case 'Azure OpenAI': {
      if (u.kind === 'embedding') return { costUsd: round6((u.inputTokens || 0) * PRICES.embedding) };
      const uncached = (u.inputTokens || 0) - (u.cachedTokens || 0);
      return {
        costUsd: round6(uncached * PRICES.chat.input + (u.cachedTokens || 0) * PRICES.chat.cachedInput + (u.outputTokens || 0) * PRICES.chat.output),
      };
    }
    case 'Document Intelligence':
      return { costUsd: 0, paidTierUsd: round6((u.pages || 0) * PRICES.documentIntelligencePage) };
    case 'Translator':
      return { costUsd: 0, paidTierUsd: round6((u.characters || 0) * PRICES.translatorChar) };
    case 'Content Safety':
      return { costUsd: 0, paidTierUsd: round6(Math.max(1, Math.ceil((u.characters || 0) / 1000)) * PRICES.contentSafetyRecord) };
    case 'Vision':
      return { costUsd: 0, paidTierUsd: round6(PRICES.visionCheck) };
    case 'Speech':
      return {
        costUsd: 0,
        paidTierUsd: round6(u.audioSeconds ? (u.audioSeconds / 3600) * PRICES.speechToTextHour : (u.characters || 0) * PRICES.neuralVoiceChar),
      };
    default:
      return { costUsd: 0 }; // Language PII (price not in the retail API), AI Search (flat monthly tiers), SUF
  }
}

function emit(prefix, data) {
  const line = `${prefix} ${JSON.stringify(data)}`;
  const ctx = store.getStore()?.context;
  if (ctx) ctx.log(line);
  else if (process.env.TELEMETRY_CONSOLE) console.log(line); // scripts and tests stay quiet by default
}

/** Records one finished call. `units` are what the service bills by. */
function recordCall({ service, operation, ms, status, units = {} }) {
  const entry = { service, operation, ms, status, ...units, ...costOf(service, units) };
  const s = store.getStore();
  if (s) s.calls.push(entry);
  emit('ai-call', { ...entry, request: s?.name ?? null });
  return entry;
}

/**
 * Wraps an async function so every call is timed and recorded. `operation` may be a function of the args.
 * unitsOf(result, args) returns the billing units; skip(args) leaves a call out (e.g. no input).
 */
function traced(service, operation, fn, { unitsOf = () => ({}), skip = () => false } = {}) {
  return async function tracedCall(...args) {
    if (skip(...args)) return fn.apply(this, args);
    const op = typeof operation === 'function' ? operation(...args) : operation;
    const started = Date.now();
    try {
      const result = await fn.apply(this, args);
      recordCall({ service, operation: op, ms: Date.now() - started, status: 'ok', units: unitsOf(result, ...args) });
      return result;
    } catch (err) {
      recordCall({ service, operation: op, ms: Date.now() - started, status: String(err.status || err.name || 'error') });
      throw err;
    }
  };
}

/** Runs an HTTP handler inside a telemetry scope and writes the per-request summary. */
function withTelemetry(name, handler) {
  return (request, context) => {
    const scope = { name: `${name} ${request.method}`, context, calls: [] };
    return store.run(scope, async () => {
      const started = Date.now();
      let status = 500;
      try {
        const response = await handler(request, context);
        status = response?.status ?? 200;
        return response;
      } finally {
        if (scope.calls.length) {
          const sum = (k) => round6(scope.calls.reduce((t, c) => t + (c[k] || 0), 0));
          emit('ai-request', {
            request: scope.name,
            status,
            ms: Date.now() - started,
            calls: scope.calls.length,
            aiMs: scope.calls.reduce((t, c) => t + c.ms, 0),
            failures: scope.calls.filter((c) => c.status !== 'ok').length,
            services: [...new Set(scope.calls.map((c) => c.service))],
            costUsd: sum('costUsd'),
            paidTierUsd: sum('paidTierUsd'),
          });
        }
      }
    });
  };
}

/** app.http with telemetry: use this instead of app.http in every function file. */
function http(name, options) {
  return app.http(name, { ...options, handler: withTelemetry(name, options.handler) });
}

module.exports = { http, traced, recordCall, withTelemetry, costOf, PRICES };
