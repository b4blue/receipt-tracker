'use strict';

// Azure AI Content Safety: Prompt Shields. Detects jailbreak / prompt-injection attempts in
// the user's question before it reaches the model. (Azure OpenAI's own content filters
// still run on top of this, on both the prompt and the answer.)

const { env, ServiceError, fetchWithRetry } = require('./config');
const { traced } = require('./telemetry');

const API_VERSION = '2024-09-01';

/** Returns { attackDetected: boolean }. Throws ServiceError if the check itself fails. */
async function shieldPrompt(userPrompt) {
  const res = await fetchWithRetry(
    `${env('CONTENT_SAFETY_ENDPOINT')}/contentsafety/text:shieldPrompt?api-version=${API_VERSION}`,
    {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': env('CONTENT_SAFETY_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ userPrompt, documents: [] }),
    },
    2,
  );
  if (!res.ok) throw new ServiceError('Content Safety', res.status, await res.text());
  const body = await res.json();
  return { attackDetected: Boolean(body.userPromptAnalysis?.attackDetected) };
}

module.exports = {
  shieldPrompt: traced('Content Safety', 'Prompt Shields', shieldPrompt, {
    unitsOf: (_result, prompt) => ({ characters: String(prompt).length }),
  }),
};
