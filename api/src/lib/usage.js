'use strict';

// Per-user daily counters in the Cosmos `usage` container (documents expire after 2 days).
// They cap what a signed-in user can spend: chat questions and summaries on Azure OpenAI,
// speech on the Speech free tier.

const { usage } = require('./storage');

/** Counts one use of `kind` today; returns today's count including this one. */
async function countUse(userId, day, kind = 'chat') {
  const id = kind === 'chat' ? day : `${day}-${kind}`; // chat keeps its original ids
  const item = usage().item(id, userId);
  const increment = async () => (await item.patch([{ op: 'incr', path: '/count', value: 1 }])).resource.count;
  try {
    return await increment();
  } catch (err) {
    if (err.code !== 404) throw err;
  }
  try {
    await usage().items.create({ id, userId, kind, count: 1 });
    return 1;
  } catch (err) {
    if (err.code === 409) return increment(); // another request created it first
    throw err;
  }
}

module.exports = { countUse };
