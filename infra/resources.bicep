// All resources live in one resource group so `azd down` removes everything.
// Every SKU here is a free tier. The F0 tiers return errors when the monthly
// allowance runs out instead of billing you.

param location string
param swaLocation string
@minLength(13) // uniqueString() output
param resourceToken string
param tags object
param allowedUsers string
param defaultCurrency string
param piiLanguage string
param chatModel string
param chatModelVersion string
param embeddingModel string
param embeddingModelVersion string
param chatDailyLimit int

// ---------- Azure AI services (free F0 tiers, one of each per subscription) ----------

// Document Intelligence: prebuilt receipt model. F0 = 500 pages/month, first 2 pages per document.
resource docIntel 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'di-${resourceToken}'
  location: location
  tags: tags
  kind: 'FormRecognizer'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'di-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Language: PII detection + redaction. F0 = 5,000 text records/month.
resource language 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'lang-${resourceToken}'
  location: location
  tags: tags
  kind: 'TextAnalytics'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'lang-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Content Safety: Prompt Shields checks chat questions for prompt-injection attempts. F0 = 5,000 records/month.
resource contentSafety 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'cs-${resourceToken}'
  location: location
  tags: tags
  kind: 'ContentSafety'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'cs-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Translator: item names to English. F0 = 2 million characters/month.
resource translator 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'tr-${resourceToken}'
  location: location
  tags: tags
  kind: 'TextTranslation'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'tr-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Speech: ask the assistant by voice, hear answers read back. F0 = 5 audio hours speech to text
// and 0.5 million characters text to speech per month.
resource speech 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'speech-${resourceToken}'
  location: location
  tags: tags
  kind: 'SpeechServices'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'speech-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Vision (Image Analysis 4.0): checks a photo is a sharp receipt before Document Intelligence
// spends a page on it. F0 = 5,000 transactions/month, 20 per minute.
resource vision 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: 'vision-${resourceToken}'
  location: location
  tags: tags
  kind: 'ComputerVision'
  sku: { name: 'F0' }
  properties: {
    customSubDomainName: 'vision-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// ---------- Azure OpenAI (pay per token, no monthly fee) ----------

// The "Ask your receipts" assistant: a small chat model with function calling, plus an
// embedding model for semantic item search. GlobalStandard routes requests to any Azure
// region with capacity; stored data stays in this region.
resource openAi 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: 'oai-${resourceToken}'
  location: location
  tags: tags
  kind: 'OpenAI'
  sku: { name: 'S0' }
  properties: {
    customSubDomainName: 'oai-${resourceToken}'
    publicNetworkAccess: 'Enabled'
  }
}

// Capacity is in thousands of tokens per minute: a low ceiling doubles as a cost guard.
resource chatDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: openAi
  name: 'chat'
  sku: { name: 'GlobalStandard', capacity: 50 }
  properties: {
    model: { format: 'OpenAI', name: chatModel, version: chatModelVersion }
    versionUpgradeOption: 'OnceNewDefaultVersionAvailable'
  }
}

resource embeddingDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: openAi
  name: 'embedding'
  sku: { name: 'GlobalStandard', capacity: 50 }
  properties: {
    model: { format: 'OpenAI', name: embeddingModel, version: embeddingModelVersion }
  }
  dependsOn: [chatDeployment] // deployments on one account must be created one at a time
}

// ---------- Azure AI Search (Free: 50 MB, 3 indexes, one per subscription) ----------

// Holds one document per receipt line item, with a vector for semantic search.
// The API creates the index itself on first use (index schemas are data-plane, not ARM).
resource search 'Microsoft.Search/searchServices@2023-11-01' = {
  name: 'srch-${resourceToken}'
  location: location
  tags: tags
  sku: { name: 'free' }
  properties: {
    replicaCount: 1
    partitionCount: 1
    hostingMode: 'default'
    publicNetworkAccess: 'enabled'
  }
}

// ---------- Storage for receipt photos (private container) ----------

resource storage 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: 'st${resourceToken}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-01-01' = {
  parent: storage
  name: 'default'
}

resource photosContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-01-01' = {
  parent: blobService
  name: 'receipts'
  properties: { publicAccess: 'None' }
}

// ---------- Cosmos DB (free tier: 1000 RU/s + 25 GB, one account per subscription) ----------

resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = {
  name: 'cosmos-${resourceToken}'
  location: location
  tags: tags
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableFreeTier: true
    consistencyPolicy: { defaultConsistencyLevel: 'Session' }
    locations: [
      { locationName: location, failoverPriority: 0, isZoneRedundant: false }
    ]
  }
}

resource cosmosDb 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-05-15' = {
  parent: cosmos
  name: 'receipts'
  properties: {
    resource: { id: 'receipts' }
    // Shared database throughput, well inside the 1000 RU/s free allowance.
    options: { throughput: 400 }
  }
}

resource cosmosContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: cosmosDb
  name: 'receipts'
  properties: {
    resource: {
      id: 'receipts'
      partitionKey: { paths: ['/userId'], kind: 'Hash' }
    }
  }
}

// Per-user daily question counter for the assistant (a cost guard). Old days expire after 2 days.
resource usageContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: cosmosDb
  name: 'usage'
  properties: {
    resource: {
      id: 'usage'
      partitionKey: { paths: ['/userId'], kind: 'Hash' }
      defaultTtl: 172800
    }
  }
}

// Document Intelligence accuracy results, one per receipt checked against its fiscal receipt.
resource evaluationsContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: cosmosDb
  name: 'evaluations'
  properties: {
    resource: {
      id: 'evaluations'
      partitionKey: { paths: ['/userId'], kind: 'Hash' }
    }
  }
}

// ---------- Monitoring: Application Insights on a capped Log Analytics workspace ----------

// The first 5 GB a month of ingestion are free; the daily cap keeps logging from ever costing much.
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${resourceToken}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.1') }
  }
}

resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${resourceToken}'
  location: location
  tags: tags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    IngestionMode: 'LogAnalytics'
  }
}

// Dashboard over the ai-call / ai-request log lines the API writes (api/src/lib/telemetry.js).
resource aiWorkbook 'Microsoft.Insights/workbooks@2023-06-01' = {
  name: guid(resourceGroup().id, 'receipt-tracker-ai-calls')
  location: location
  tags: tags
  kind: 'shared'
  properties: {
    displayName: 'Receipt Tracker: AI calls'
    category: 'workbook'
    sourceId: appInsights.id
    serializedData: loadTextContent('workbook.json')
  }
}

// ---------- Static Web App (Free plan): PWA frontend + managed Functions API + login ----------

resource swa 'Microsoft.Web/staticSites@2022-09-01' = {
  name: 'swa-${resourceToken}'
  location: swaLocation
  tags: union(tags, { 'azd-service-name': 'web' })
  sku: { name: 'Free', tier: 'Free' }
  properties: {}
}

// App settings are only visible to the API, never to the browser.
resource swaSettings 'Microsoft.Web/staticSites/config@2022-09-01' = {
  parent: swa
  name: 'appsettings'
  properties: {
    DOCINTEL_ENDPOINT: docIntel.properties.endpoint
    DOCINTEL_KEY: docIntel.listKeys().key1
    LANGUAGE_ENDPOINT: language.properties.endpoint
    LANGUAGE_KEY: language.listKeys().key1
    COSMOS_ENDPOINT: cosmos.properties.documentEndpoint
    COSMOS_KEY: cosmos.listKeys().primaryMasterKey
    STORAGE_CONNECTION_STRING: 'DefaultEndpointsProtocol=https;AccountName=${storage.name};AccountKey=${storage.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'
    ALLOWED_USERS: allowedUsers
    DEFAULT_CURRENCY: defaultCurrency
    PII_LANGUAGE: piiLanguage
    OPENAI_ENDPOINT: openAi.properties.endpoint
    OPENAI_KEY: openAi.listKeys().key1
    OPENAI_CHAT_DEPLOYMENT: chatDeployment.name
    OPENAI_EMBEDDING_DEPLOYMENT: embeddingDeployment.name
    SEARCH_ENDPOINT: 'https://${search.name}.search.windows.net'
    SEARCH_KEY: search.listAdminKeys().primaryKey
    CONTENT_SAFETY_ENDPOINT: contentSafety.properties.endpoint
    CONTENT_SAFETY_KEY: contentSafety.listKeys().key1
    // The global Translator endpoint; a regional key needs its region in a header.
    TRANSLATOR_ENDPOINT: 'https://api.cognitive.microsofttranslator.com'
    TRANSLATOR_KEY: translator.listKeys().key1
    TRANSLATOR_REGION: location
    APPLICATIONINSIGHTS_CONNECTION_STRING: appInsights.properties.ConnectionString
    SPEECH_KEY: speech.listKeys().key1
    SPEECH_REGION: location
    VISION_ENDPOINT: vision.properties.endpoint
    VISION_KEY: vision.listKeys().key1
    CHAT_DAILY_LIMIT: string(chatDailyLimit)
  }
  dependsOn: [cosmosContainer, usageContainer, evaluationsContainer, photosContainer]
}

output staticWebAppName string = swa.name
output staticWebAppUrl string = 'https://${swa.properties.defaultHostname}'
output cosmosAccountName string = cosmos.name
output storageAccountName string = storage.name
output docIntelName string = docIntel.name
output languageName string = language.name
output openAiName string = openAi.name
output searchName string = search.name
output contentSafetyName string = contentSafety.name
output translatorName string = translator.name
output speechName string = speech.name
output visionName string = vision.name
output appInsightsName string = appInsights.name
