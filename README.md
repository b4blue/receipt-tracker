# Receipt Tracker

[![CI and deploy](https://github.com/b4blue/receipt-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/b4blue/receipt-tracker/actions/workflows/ci.yml)

Snap a receipt with your phone, and Azure AI reads it: merchant, date, total, line items and category.
Personal data in the receipt text is redacted before anything is stored. It runs as an installable PWA
(on an iPhone: **Share → Add to Home Screen**) and sits entirely on **Azure free tiers**.

Built as a hands-on portfolio for the Azure AI Engineer (AI-102) path: eight Azure AI services, each used for
what it's best at, with every AI call measured and every design choice written down in
[`docs/adr/`](docs/adr/).

```mermaid
flowchart LR
  phone["iPhone PWA<br/>camera, mic, charts"] -->|HTTPS, signed in| swa
  gh["GitHub Actions<br/>tests, then deploy (OIDC)"] -.-> swa
  subgraph swa["Azure Static Web Apps (Free)"]
    auth["/.auth: GitHub or Microsoft sign-in"]
    api["/api: managed Functions, Node 22"]
  end
  api --> suf["Tax Administration<br/>fiscal receipt (QR)"]
  api --> vision["AI Vision F0<br/>photo check"]
  api --> di["Document Intelligence F0<br/>prebuilt receipt"]
  api --> lang["Language F0<br/>PII redaction"]
  api --> tr["Translator F0<br/>item names"]
  api --> oai["Azure OpenAI<br/>gpt-5.4-mini, embeddings"]
  api --> cs["Content Safety F0<br/>Prompt Shields"]
  api --> speech["Speech F0<br/>voice in and out"]
  api --> search["AI Search Free<br/>hybrid item search"]
  api --> data[("Cosmos DB free tier<br/>Blob Storage")]
  api -.->|ai-call logs| appi["Application Insights<br/>workbook"]
```


## What happens when you scan

1. The PWA resizes the photo in the browser (2000 px max, JPEG) and POSTs it to `/api/receipts`.
2. The API stores the original in a **private** blob container.
3. If there's no fiscal QR code, **AI Vision** first checks the photo is a sharp receipt (see below), then
   **Document Intelligence** (`prebuilt-receipt`, REST v4.0) extracts the fields and classifies the receipt.
4. **Language** PII detection redacts names, card numbers, phone numbers and similar from the OCR text.
   If redaction fails, no text is stored at all.
5. **Translator** turns every item name into English and **Azure OpenAI** puts each item into a product
   category (see below). If either fails, the receipt is still saved; `npm run enrich` fills the gaps later.
6. The structured result goes into **Cosmos DB**, partitioned by user, and the app asks you to confirm it.
7. Each line item is embedded (`text-embedding-3-small`) and indexed in **AI Search** (hybrid keyword + vector), so
   the assistant can find items by meaning, in English or in the receipt's language.

Every AI call in these steps is timed and priced in Application Insights (see Monitoring below).

## Serbian fiscal receipts (QR code)

Receipts issued in Serbia carry a QR code linking to `https://suf.purs.gov.rs/v/?vl=…`. The API looks for it in
every uploaded photo with [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (zxing-cpp as WebAssembly, loaded from
the bundled `.wasm`, never a CDN). These codes hold ~850 characters; browser decoders like jsQR failed on real
phone photos, zxing-cpp reads them in ~40 ms. A photo of just the bottom of the receipt (QR code) is enough.

- The API decodes the `vl` payload offline (total, date, receipt number, MD5-checked), then fetches the same link
  with `Accept: application/json` to get the store, every item with quantity and unit, VAT and payments.
  These receipts skip Document Intelligence completely: exact data, and none of the 500 free pages used.
- If the Tax Administration doesn't answer, the photo is read with Document Intelligence as usual, and the
  total and date come from the QR code.
- Only `https://suf.purs.gov.rs/v/` links are accepted, and the request is rebuilt from the decoded payload, so the
  API can't be pointed at any other address (SSRF). Redirects are refused.
- **Read again** in a receipt's sheet re-runs the whole pipeline on the stored photo (`POST /api/receipts/{id}/reprocess`).
- Cashier and buyer-ID lines are removed from the receipt text before PII redaction and storage. The verification
  link is only stored when it carries no buyer ID.

The parser in `api/src/lib/fiscal.js` is a JavaScript port of
[turanjanin/serbian-fiscal-receipts-parser](https://github.com/turanjanin/serbian-fiscal-receipts-parser) (PHP, MIT),
and `api/test/fiscal.test.js` runs its test receipts.

## Ask your receipts (Azure OpenAI assistant)

Tap **Ask** and ask in plain language: *"How much did I spend this month?"*, *"What did I buy at the pharmacy?"*.

```
question ─► /api/chat ─► daily limit (Cosmos) ─► Prompt Shields (Content Safety)
                              │
                              ▼
               Azure OpenAI (gpt-5.4-mini) ⇄ tools, run on the server for the signed-in user only:
                 spending_summary · list_receipts · get_receipt   → Cosmos DB
                 search_items  (hybrid keyword + vector search)    → Azure AI Search
                              │
                              ▼
        answer with [receipt:ID] citations (IDs the tools never returned are removed)
```

- **Function calling, not RAG over raw text:** the model never sees the database and never does arithmetic
  over documents; totals come from code. It plans the calls (e.g. turns "last month" into dates), then explains.
- **AI Search** holds one document per line item with a `text-embedding-3-small` vector (512 dimensions), so
  "coffee" can find "NESCAFE CLASSIC 100G". The API pushes documents on every scan, edit, re-read and delete;
  `npm run reindex` rebuilds the index from Cosmos DB.
- **Safety and cost guards:** allow-listed users only; Prompt Shields on every question; Azure OpenAI's content
  filters on prompt and answer; 50 questions per user per day; at most 5 model calls per question; a 28-second
  deadline (the Static Web Apps API stops at 45 s); 50K tokens/minute deployment capacity.
- **Transparency:** every answer has a "How I found this" list of the tool calls it made, and tappable receipt links.

## Understanding line items (Translator + structured outputs)

Receipt totals say *where* you spent; line items say *on what*. Every item gets two extra fields:

- `en`: an English name from **Azure AI Translator** (F0). `FEBRICET TBL 12X500MG` → "Febricet tablets 12x500mg",
  `1.5L PROLOM VODA NEGAZIRANA(E)/PN` → "1.5l Prolom still water".
- `itemCategory`: one of 23 product categories (Dairy & eggs, Drinks, Medicine & supplements, Household & cleaning, …),
  chosen by **Azure OpenAI** with **structured outputs**: the response must match a strict JSON schema whose
  category is an `enum`, so the model can't invent a category or return broken JSON.

What made translation work, measured on real receipts:

| Approach | Result |
|---|---|
| Auto-detect each item name | Wrong: "HLEB BELI 500G" detected as English, "KESA VJZ" as Albanian, nothing translated |
| Auto-detect the whole item list | Still wrong: a drugstore receipt came back as Bengali (Latin script) |
| **Language per receipt** (fiscal QR, RSD or Cyrillic → Serbian; otherwise detect from the redacted full text), names **lowercased** and stripped of till codes like `(b)/KO` | "Golden delicious apple", "white bread", "sour cream 20% fat" |

Cyrillic names go as `sr-Cyrl`, Latin as `sr-Latn`. Only PII-redacted text is ever sent for detection.

Where it shows up:
- **Products** on the summary card: this month's spending by product category instead of store type,
  so one supermarket receipt splits into food, drinks and cleaning.
- The receipt detail shows the English name and category under each item.
- **AI Search** indexes the English name too, and embeds "original (English)", so "still water" finds `PROLOM VODA NEGAZIRANA`.
- The assistant has a fifth tool, `item_spending`, for "how much did I spend on drinks?" across all stores.

Code: `api/src/lib/items.js`, `api/src/lib/translator.js`. Backfill older receipts with `npm run enrich`
(`npm run enrich -- --all` redoes every receipt).

## Voice, photo check and monthly summary (Speech, Vision, Azure OpenAI)

### Photo quality gate: Azure AI Vision before Document Intelligence

A blurry photo or a picture of something else would still cost a Document Intelligence page and give
garbage. Image Analysis 4.0 (F0) checks it first with **tags** and **read** (OCR with per-word confidence).
Thresholds were set on real photos:

| Photo | `receipt` tag | Text lines | Mean word confidence | Verdict |
|---|---|---|---|---|
| Three real receipts | 0.99–1.00 | 16–100 | 0.86–0.94 | ok |
| Receipt blurred 2.5 px | 0.81 | 70 | 0.78 | blurry |
| Receipt blurred 6 px | 0.91 | 15 | 0.70 | blurry |
| App icon, QR sketch | none | 0 | none | not a receipt |

Rules: *not a receipt* = `receipt` tag < 0.5 and fewer than 5 text lines; *blurry* = mean word confidence < 0.8.
The app then asks "retake, or use it anyway?" (resent with `X-Photo-Check: skip`). If Vision is down or
over quota the photo goes through: the gate saves money, it never blocks. Receipts read from the fiscal
QR code skip it. Captions would be nicer, but Image Analysis captions aren't offered in Sweden Central.
Code: `api/src/lib/vision.js`.

### Ask by voice, hear the answer: Azure AI Speech

- The 🎤 button records in the browser (MediaRecorder), converts to 16 kHz mono WAV with the Web Audio API,
  and `POST /api/speech/transcribe?lang=en-US|sr-RS` sends it to the Speech **short-audio** API. The key never
  reaches the browser. A question asked by voice is answered by voice.
- **🔊 Read aloud** on every answer and on the monthly summary: `POST /api/speech/speak` picks the language
  with Translator and returns MP3 from a neural voice (`en-US-AvaNeural`, `sr-RS-SophieNeural`).
- Serbian lessons, measured by synthesising a sentence and recognising it again:
  - Fast transcription with automatic language identification picked English for Serbian speech
    ("Coloco Sampo Troyo…"), so the app has an EN/SR switch instead.
  - **The Serbian voices mispronounce Latin script**: the same sentence came back at 0.75 confidence as
    nonsense from Latin input and at **0.96, word for word** from Cyrillic. So answers are converted to
    Cyrillic before speaking (`api/src/lib/serbian.js`), and Cyrillic recognition results back to Latin.
- Markdown, citation markers and "RSD 969.58" are cleaned up into "969.58 dinars" before speaking.
- Limits: 100 voice requests per user per day (`SPEECH_DAILY_LIMIT`), recordings up to 30 s.
  Code: `api/src/lib/speech.js`, `api/src/functions/speech.js`.

### Monthly summary written by the model

**✦ Summarise this month with AI** on the summary card: `POST /api/insights` computes the facts in code
(totals and per-cent changes against the previous month, store types, product categories, top stores,
the biggest receipt) and Azure OpenAI only words them, with a strict JSON schema (`headline`, `points`).
The prompt forbids any arithmetic, so the model has nothing to get wrong; tests check the facts, not the prose.
Counts toward the daily AI limit. Code: `api/src/lib/insights.js`.

## Receipt Stats: a Mac app with no AI

`mac/` is a small macOS app that only shows statistics: spending per month, by store type and by
product category, top stores and products, the change from the month before, and every receipt with
its lines. It calls no AI and no other service. It reads the receipts straight from Cosmos DB with the
account's **read-only key**, which can't change or delete anything, and does all the sums on the Mac
(`mac/web/stats.js`, the same totals the monthly summary is built from).

| | |
|---|---|
| Data | Cosmos DB REST feed (`GET …/docs`, HMAC-signed), paged; one request per refresh, on launch and with Refresh or Cmd+R |
| Key | read-only key in the macOS Keychain, never in the repo or on disk in plain text |
| Kept on disk | `~/Library/Application Support/Receipt Stats/receipts.json`, only the fields the stats use (no receipt text, no image paths), so it opens offline |
| Page | a WKWebView with a strict CSP; it can load only its own bundled files |
| Build | `swiftc` from the Command Line Tools, no Xcode |

```bash
az login
sh mac/build.sh --install   # builds "Receipt Stats.app" into ~/Applications
sh mac/setup.sh             # read-only key into the Keychain, account address into the app's config
```

It counts every receipt in the database, from all signed-in users. Currencies are never added together:
with more than one, a switch picks which to show. The app is signed ad hoc, so after a rebuild macOS may
ask once whether it may read its Keychain item: choose Always Allow. To try the page in a browser without
the app, serve `mac/web` (it shows made-up sample data, labelled as such). Tests: `node --test mac/test/*.test.js`.

## Measuring Document Intelligence accuracy

Every Serbian fiscal receipt is its own answer key: its QR code links to the Tax Administration's copy, with
the exact store, date, total, VAT and items. **AI accuracy** (above the history list) runs the prebuilt receipt
model on each receipt photo that has a QR code and scores it against that copy.

| Field | Correct when |
|---|---|
| Store name | matches the company or shop name: bigram similarity ≥ 0.6 (or one contains the other), after Cyrillic → Latin, case and accents are ignored |
| Date | same day |
| Total, VAT | within 0.01 |
| Line items | each true item is paired with the most similar unused predicted item (similarity ≥ 0.5); correct when the line total is within 0.01. Recall = correct / true items, precision = correct / predicted items, plus F1 |

It also reports **calibration**: how often fields the model was ≥ 90% sure of were actually right.
Results are stored per receipt in the Cosmos `evaluations` container, so each photo uses one Document
Intelligence page once. API: `POST /api/evaluation/run` (a few receipts per call, under the 45 s limit) and
`GET /api/evaluation`. Code: `api/src/lib/evaluation.js`, `api/src/functions/evaluation.js`.

For a fair test, photograph the **whole** receipt including the QR code. With 15–20 such receipts, the same
ground truth can auto-label training data for a custom Document Intelligence model.

## Monitoring: every AI call in Application Insights

Each call to an AI service writes one structured line, and each API request one summary
(`api/src/lib/telemetry.js`):

```
ai-call    {"service":"Document Intelligence","operation":"prebuilt-receipt","ms":4128,"status":"ok","pages":1,"costUsd":0,"paidTierUsd":0.01,"request":"receipts POST"}
ai-call    {"service":"Azure OpenAI","operation":"chat/completions (chat)","ms":2156,"status":"ok","inputTokens":502,"cachedTokens":0,"outputTokens":169,"costUsd":0.001137,"request":"receipts POST"}
ai-request {"request":"receipts POST","status":200,"ms":8550,"calls":6,"aiMs":8545,"failures":0,"costUsd":0.001137,"paidTierUsd":0.01462,"services":["QR decoder","Vision","Document Intelligence","Language","Translator","Azure OpenAI"]}
```

- **Cost** is real money: Azure OpenAI tokens at list price (gpt-5.4-mini $0.75 / $0.075 cached / $4.50
  per million input / cached / output tokens). **paidTierUsd** is what the free-tier calls would cost on the
  paid tiers, for the "what if this had 10,000 users" question. Prices come from the Azure retail prices API.
- Services are wrapped with `traced()`, and an `AsyncLocalStorage` scope ties each call to its request,
  so no library needs a `context` parameter.
- The **"Receipt Tracker: AI calls"** workbook (`infra/workbook.json`, deployed by Bicep) shows calls,
  failures, p50/p95 latency and cost by service; cost per request type (a scan is `receipts POST`);
  Azure OpenAI tokens per day; free-tier use this month against each allowance; and failed calls.
- `api/host.json` keeps every trace out of adaptive sampling, so the cost totals are exact.
- Logs go to a Log Analytics workspace with a **0.1 GB daily cap** and 30-day retention: well inside the
  5 GB/month free ingestion, and it can never run up a bill.

Measured on real receipts (December 2026):

| Request | AI calls | Time | Azure OpenAI cost | On paid tiers |
|---|---|---|---|---|
| Scan, fiscal QR verified | QR, Tax Administration, Language, Translator, OpenAI | 4.2 s | $0.0005 | $0.0010 |
| Scan, photo read by OCR | QR, Vision, Document Intelligence, Language, Translator, OpenAI | 8.6 s | $0.0011 | $0.0158 |
| Chat question (2 model rounds) | Content Safety, OpenAI ×2 (1,152 tokens cached) | 3.6 s | $0.0019 | $0.0023 |
| Monthly summary | OpenAI | 1.4 s | $0.0014 | $0.0014 |

So 1,000 OCR scans cost about $1.14 in tokens on the free tiers, or about $16 if every service were
on its paid tier, mostly Document Intelligence pages. On paid tiers the fiscal-QR path is about 16 times cheaper.
"On paid tiers" adds the token cost to the paid-tier estimate; Language PII is left out (its price
isn't in the retail prices API).

## CI/CD: GitHub Actions with OpenID Connect

`.github/workflows/ci.yml` runs on every push and pull request: unit tests (no network), a parse check of
the PWA scripts and a Bicep build. Pushes to `main` then deploy, using the same tested `node_modules`.

There is **no Azure secret in GitHub**. The deploy job signs in with OpenID Connect: GitHub issues a
short-lived token for this repository's `production` environment, and Microsoft Entra ID trusts it
through a federated credential on an app registration that is Contributor on the Static Web App only.
The SWA deployment token is fetched at run time and masked.

One-time setup for your own copy, after creating the GitHub repository:

1. `sh scripts/setup-github-oidc.sh <owner>/<repo>` creates the app registration, its role on the Static
   Web App and the federated credentials. GitHub sends the token's subject either by name
   (`repo:owner/repo:environment:production`) or, for newer repositories, with immutable IDs
   (`repo:owner@123/repo@456:environment:production`); the script registers both, so either works.
2. In the repository settings, add the five **repository variables** it prints (`AZURE_CLIENT_ID`,
   `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `STATIC_WEB_APP_NAME`) and an
   **environment** named `production`. Add yourself as a required reviewer there if deploys should wait for approval.
3. Push to `main`. Pull requests run the tests only; they never deploy.

If the sign-in step fails with `AADSTS700213`, the subject in the error message is the one to register.

## Responsible AI

| Risk | What the app does |
|---|---|
| Personal data in receipts | Language PII redaction before any text is stored; if redaction fails, no text is stored. Only redacted text is sent for language detection. Photos sit in a private container, served only to their owner. |
| Made-up numbers | The assistant can only answer through tools that query the user's own data; citations to receipts the tools didn't return are removed. Monthly summaries get facts computed in code and are told never to calculate. |
| Prompt injection | Content Safety Prompt Shields on every question (fails closed); receipt text and item names are marked as data in every prompt; tools are scoped to the signed-in user on the server. |
| Wrong categories or broken output | Structured outputs with an enum of allowed categories; anything else becomes Other. |
| Over-trusting the OCR | Fields show the model's confidence; the AI accuracy screen measures it against government data; a Vision check stops blurry photos. |
| Cost and abuse | Allow list of users, daily limits per user for chat, summaries and speech, F0 tiers that fail instead of billing, capped log ingestion. |
| Scope | The assistant declines anything that isn't about the user's receipts, and gives no investment or tax advice. |

Design decisions and their trade-offs are written up in [`docs/adr/`](docs/adr/).

## Cost

| Resource | Tier | Free allowance |
|---|---|---|
| Static Web Apps + managed Functions | Free | 100 GB bandwidth/month |
| Document Intelligence | F0 | 500 pages/month |
| Language (PII) | F0 | 5,000 text records/month |
| Cosmos DB | Free tier, 400 RU/s shared | 1000 RU/s + 25 GB |
| Blob Storage | Standard LRS | 5 GB free for 12 months, then cents |
| Content Safety (Prompt Shields) | F0 | 5,000 text records/month |
| AI Vision (Image Analysis) | F0 | 5,000 transactions/month (a photo check uses 2) |
| Speech | F0 | 5 audio hours speech to text, 0.5 million characters text to speech per month |
| Translator | F0 | 2 million characters/month (a receipt uses a few hundred) |
| AI Search | Free | 50 MB, 3 indexes |
| Application Insights + Log Analytics | Pay as you go, capped at 0.1 GB/day | 5 GB/month ingestion free |
| Azure OpenAI | Standard, pay per token | none: a question or a receipt's item categories cost a fraction of a cent with gpt-5.4-mini |

The F0 tiers return an error when the allowance runs out; they never bill you. Azure OpenAI is the only
pay-per-use service; the daily question limit and the deployment's tokens-per-minute cap keep it to cents.
Limits: one F0 per AI service, one free AI Search service and one free-tier Cosmos DB account **per subscription**.

## Deploy

Prerequisites: Azure CLI, Azure Developer CLI (`azd`) and Node 22.

```bash
npm install                      # SWA CLI + Functions Core Tools (project-local)
az login && azd auth login
azd env new receipts             # pick a name
azd env set AZURE_LOCATION swedencentral
azd env set ALLOWED_USERS your-github-username   # comma-separated; GitHub username or Microsoft email
azd env set DEFAULT_CURRENCY EUR                 # optional
azd up
```

`azd up` provisions `infra/` with Bicep, then `scripts/deploy.sh` deploys the PWA and API.

After that, **a push to `main` deploys** the code through GitHub Actions (set up once, see CI/CD above).
`npm run deploy` still deploys your working tree straight from your machine, for quick tries.
Infrastructure changes (`infra/`, or `ALLOWED_USERS`) need `azd provision`; the workflow only checks
that the Bicep builds.

### On the iPhone

Open the Static Web App URL in **Safari** → sign in → **Share → Add to Home Screen**.
Sign in once more inside the home-screen app, because it keeps its own cookies separate from Safari.

## Local development

```bash
npm run settings   # copies the Azure app settings to api/local.settings.json (git-ignored, contains keys)
npm run dev        # http://localhost:4280 — SWA emulator with fake sign-in + the real Azure services
npm test           # offline API tests
```

When the local sign-in emulator asks for a username, enter the same value you put in `ALLOWED_USERS`.

## Tear down

```bash
azd down --purge
```

`--purge` also purges the soft-deleted AI resources, so their single F0 slot frees up for your next deploy.

## Troubleshooting

- **`ResourceKindRequireAcceptTerms` for TextAnalytics**: Azure wants you to accept the Responsible AI
  terms once per subscription. Create any Language resource in the portal (tick the box), delete it,
  purge it under *Azure AI services → Manage deleted resources*, then run `azd up` again.
- **Cosmos DB "high demand in region"**: choose another region (`azd env set AZURE_LOCATION northeurope`).
- **"Free tier already used"**: a subscription can have only one free-tier Cosmos DB account and one F0 per
  AI service. Delete the old one, or reuse it.

## Project layout

```
infra/       Bicep: main.bicep (resource group) + resources.bicep (everything else), workbook.json (dashboard)
api/         Azure Functions v4 (Node 22), every Azure service over REST
  src/functions/  HTTP endpoints: receipts, chat, evaluation, speech, insights
  src/lib/        one module per service, plus telemetry, assistant, items, insights, evaluation
  test/           node --test, no network
web/         PWA: no build step, strict CSP, service worker, manifest, icons
mac/         Receipt Stats: macOS stats app (Swift shell + web/stats.js), build.sh, setup.sh, no AI
scripts/     deploy.sh (azd postprovision hook), local-settings.sh, reindex.sh, enrich.sh, setup-github-oidc.sh
docs/adr/    architecture decision records
.github/     CI and deploy workflow
```
