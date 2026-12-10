#!/bin/sh
# Deploys web/ (PWA) and api/ (managed Functions) to the Static Web App.
# Runs automatically after `azd up` / `azd provision`; run `npm run deploy` for code-only updates.
set -eu
cd "$(dirname "$0")/.."

# Outside an azd hook, load the environment values (resource names) from azd.
if [ -z "${STATIC_WEB_APP_NAME:-}" ]; then
  eval "$(azd env get-values)"
fi
: "${STATIC_WEB_APP_NAME:?Run azd up first}"
: "${AZURE_RESOURCE_GROUP:?Run azd up first}"

echo "==> Installing tools and API dependencies"
npm install --no-audit --no-fund --silent
(cd api && npm ci --omit=dev --no-audit --no-fund --silent)

echo "==> Fetching the Static Web App deployment token"
SWA_CLI_DEPLOYMENT_TOKEN=$(az staticwebapp secrets list \
  --name "$STATIC_WEB_APP_NAME" --resource-group "$AZURE_RESOURCE_GROUP" \
  --query properties.apiKey -o tsv)
export SWA_CLI_DEPLOYMENT_TOKEN

echo "==> Deploying web/ and api/"
npx swa deploy ./web \
  --api-location ./api \
  --api-language node \
  --api-version 22 \
  --env production

echo ""
echo "Done. Open ${STATIC_WEB_APP_URL:-the Static Web App URL} on your iPhone in Safari,"
echo "sign in, then Share -> Add to Home Screen."
