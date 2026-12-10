# 0003: API keys in app settings, not managed identity

**Status:** accepted, revisit if the app moves off the free tiers

## Context
The textbook setup is managed identity: the API's identity gets RBAC roles on each service, keys
are disabled (`disableLocalAuth`), and any remaining secrets live in Key Vault.

The API runs as Static Web Apps **managed functions**, which have no managed identity and no Key
Vault references. A "bring your own" Function App (for example Flex Consumption, with a system-assigned
identity) can be linked to a Static Web App only on the **Standard** plan, about $9 a month: more than
everything else in this app together.

## Decision
Keep the keys, and limit what they expose:
- Keys live only in the Static Web App's app settings (encrypted at rest) and in the git-ignored
  `api/local.settings.json`. They never reach the browser: every AI call goes through the API.
- Bicep reads keys with `listKeys()` at deploy time; none are written in the repository.
- Every AI service is on an F0 tier, which fails rather than bills when its allowance runs out, and
  per-user daily limits cap what a signed-in user can use.
- CI/CD uses OpenID Connect (no stored Azure secret), with a role scoped to the Static Web App.

## Migration path
Standard plan, a linked Flex Consumption Function App with a system-assigned identity, and role
assignments: Cognitive Services User (AI services), Cognitive Services OpenAI User, Cosmos DB Built-in
Data Contributor, Storage Blob Data Contributor, Search Index Data Contributor. Then set
`disableLocalAuth: true` on every account and remove the keys from app settings. The service modules
call REST with one header each, so the switch is a token from `DefaultAzureCredential` per call.

## Consequences
A leaked key works until it is rotated (`az cognitiveservices account keys regenerate`, then
`azd provision`). The free tiers bound the damage.
