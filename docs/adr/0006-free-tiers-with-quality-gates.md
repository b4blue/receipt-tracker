# 0006: Free tiers everywhere, guarded by quality gates and limits

**Status:** accepted

## Context
A portfolio app should cost close to nothing while idle and can't be allowed to run up a bill.

## Decision
- F0 / free tiers for every AI service, AI Search, Cosmos DB and Static Web Apps. Azure OpenAI is
  the only pay-per-use service (cents a month at this volume).
- Spend the expensive calls only when they're needed: the fiscal QR lookup first (free), then a Vision
  check that rejects blurry or non-receipt photos before a Document Intelligence page is used.
- Per-user daily limits for chat, summaries and speech; an allow list of users.
- Log Analytics capped at 0.1 GB a day.
- Telemetry records units and estimated paid-tier cost for every call, so the cost at scale is known.

## Consequences
Free tiers have rate limits (for example 20 Vision calls a minute) and monthly allowances; the app
handles 429s with retries and clear messages. One F0 resource per service per subscription.
