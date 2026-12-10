# 0004: Call Azure services over REST, without SDKs

**Status:** accepted

## Context
Ten services are used. Their SDKs differ in style and size, and Static Web Apps managed functions
upload `node_modules` on every deploy.

## Decision
One small module per service in `api/src/lib/`, each calling the REST API with `fetch` and a shared
`fetchWithRetry` that honours `Retry-After` on 429. Only Cosmos DB and Blob Storage use SDKs.

## Consequences
- Every request the app makes is visible in one place, with exact API versions.
- One wrapper (`traced()`) instruments all of them for Application Insights.
- Retries, polling (Document Intelligence) and pagination are hand-written and covered by tests.
