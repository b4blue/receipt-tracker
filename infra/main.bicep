// Receipt Tracker - everything on free tiers.
// Deployed by `azd up`; removed (with all data) by `azd down --purge`.
targetScope = 'subscription'

@minLength(1)
@maxLength(40)
@description('azd environment name, used to name the resource group')
param environmentName string

@minLength(1)
@description('Region for Cosmos DB, Storage, Document Intelligence and Language')
param location string

@description('Static Web Apps only runs in a few regions; West Europe is closest for most of Europe')
@allowed(['westeurope', 'eastus2', 'centralus', 'westus2', 'eastasia'])
param swaLocation string = 'westeurope'

@description('Comma-separated logins allowed to use the app (GitHub username or Microsoft account email)')
param allowedUsers string = ''

@description('Currency used when a receipt does not show one')
param defaultCurrency string = 'EUR'

@description('Language hint for PII redaction (e.g. en, de, fr)')
param piiLanguage string = 'en'

@description('Chat model for the assistant (must have GlobalStandard quota in the region)')
param chatModel string = 'gpt-5.4-mini'
param chatModelVersion string = '2026-03-17'
param embeddingModel string = 'text-embedding-3-small'
param embeddingModelVersion string = '1'

@description('Questions per user per day, a guard against runaway token costs')
param chatDailyLimit int = 50

var resourceToken = toLower(uniqueString(subscription().id, environmentName, location))
var tags = { 'azd-env-name': environmentName, app: 'receipt-tracker' }

resource rg 'Microsoft.Resources/resourceGroups@2022-09-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module resources 'resources.bicep' = {
  name: 'receipt-tracker-resources'
  scope: rg
  params: {
    location: location
    swaLocation: swaLocation
    resourceToken: resourceToken
    tags: tags
    allowedUsers: allowedUsers
    defaultCurrency: defaultCurrency
    piiLanguage: piiLanguage
    chatModel: chatModel
    chatModelVersion: chatModelVersion
    embeddingModel: embeddingModel
    embeddingModelVersion: embeddingModelVersion
    chatDailyLimit: chatDailyLimit
  }
}

output AZURE_LOCATION string = location
output AZURE_RESOURCE_GROUP string = rg.name
output STATIC_WEB_APP_NAME string = resources.outputs.staticWebAppName
output STATIC_WEB_APP_URL string = resources.outputs.staticWebAppUrl
output COSMOS_ACCOUNT_NAME string = resources.outputs.cosmosAccountName
output STORAGE_ACCOUNT_NAME string = resources.outputs.storageAccountName
output DOCINTEL_NAME string = resources.outputs.docIntelName
output LANGUAGE_NAME string = resources.outputs.languageName
output OPENAI_NAME string = resources.outputs.openAiName
output SEARCH_NAME string = resources.outputs.searchName
output CONTENT_SAFETY_NAME string = resources.outputs.contentSafetyName
output TRANSLATOR_NAME string = resources.outputs.translatorName
output SPEECH_NAME string = resources.outputs.speechName
output VISION_NAME string = resources.outputs.visionName
output APPLICATION_INSIGHTS_NAME string = resources.outputs.appInsightsName
