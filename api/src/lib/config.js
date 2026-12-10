'use strict';

/** Read a required app setting (set by Bicep in Azure, or api/local.settings.json locally). */
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing app setting ${name}`);
  return value.replace(/\/+$/, '');
}

function optionalEnv(name, fallback) {
  return process.env[name] || fallback;
}

class ServiceError extends Error {
  constructor(service, status, detail) {
    super(`${service} returned ${status}`);
    this.service = service;
    this.status = status;
    this.detail = detail;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** fetch that waits and retries when a free tier answers 429 (too many requests). */
async function fetchWithRetry(url, init, attempts = 5) {
  for (let i = 1; ; i++) {
    const res = await fetch(url, init);
    if (res.status !== 429 || i >= attempts) return res;
    const retryAfter = Number(res.headers.get('retry-after')) || 2;
    await sleep(Math.min(retryAfter, 10) * 1000);
  }
}

module.exports = { env, optionalEnv, ServiceError, sleep, fetchWithRetry };
