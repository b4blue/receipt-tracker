#!/bin/sh
# One-time setup so GitHub Actions can deploy without any stored Azure secret.
#   sh scripts/setup-github-oidc.sh <github-owner>/<repo>
# Creates an app registration with a federated credential that trusts only this repository's
# `production` environment, and gives it Contributor on the Static Web App alone (enough to read
# the deployment token, nothing else in the subscription). Prints the repository variables to set.
set -eu
cd "$(dirname "$0")/.."
REPO="${1:?Usage: setup-github-oidc.sh <owner>/<repo>}"

if [ -z "${STATIC_WEB_APP_NAME:-}" ]; then
  eval "$(azd env get-values)"
fi

APP_NAME="receipt-tracker-github-deploy"
CLIENT_ID=$(az ad app list --display-name "$APP_NAME" --query "[0].appId" -o tsv)
if [ -z "$CLIENT_ID" ]; then
  CLIENT_ID=$(az ad app create --display-name "$APP_NAME" --query appId -o tsv)
fi
az ad sp show --id "$CLIENT_ID" >/dev/null 2>&1 || az ad sp create --id "$CLIENT_ID" >/dev/null

# Trust GitHub's OIDC tokens for jobs in the repository's `production` environment only.
# GitHub sends the subject either by name (repo:owner/repo:...) or, for newer repositories, with
# immutable IDs (repo:owner@<id>/repo@<id>:...), so both forms are registered.
IDS=$(node -e 'fetch("https://api.github.com/repos/'"$REPO"'",{headers:{"User-Agent":"setup-github-oidc"}})
  .then(r=>r.json()).then(j=>console.log(j.owner.login+"@"+j.owner.id+"/"+j.name+"@"+j.id))')
add_credential() {
  cat > /tmp/receipt-tracker-fic.json <<JSON
{
  "name": "$1",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:$2:environment:production",
  "audiences": ["api://AzureADTokenExchange"]
}
JSON
  az ad app federated-credential create --id "$CLIENT_ID" --parameters /tmp/receipt-tracker-fic.json >/dev/null 2>&1 \
    || echo "(federated credential $1 already exists)"
  rm -f /tmp/receipt-tracker-fic.json
}
add_credential github-production "$REPO"
add_credential github-production-ids "$IDS"

SWA_ID=$(az staticwebapp show --name "$STATIC_WEB_APP_NAME" --resource-group "$AZURE_RESOURCE_GROUP" --query id -o tsv)
az role assignment create --assignee "$CLIENT_ID" --role Contributor --scope "$SWA_ID" >/dev/null 2>&1 \
  || echo "(role assignment already exists)"

echo ""
echo "Set these repository variables (GitHub > Settings > Secrets and variables > Actions > Variables):"
echo "  AZURE_CLIENT_ID=$CLIENT_ID"
echo "  AZURE_TENANT_ID=$(az account show --query tenantId -o tsv)"
echo "  AZURE_SUBSCRIPTION_ID=$(az account show --query id -o tsv)"
echo "  AZURE_RESOURCE_GROUP=$AZURE_RESOURCE_GROUP"
echo "  STATIC_WEB_APP_NAME=$STATIC_WEB_APP_NAME"
echo "and create an environment named 'production' (optionally with required reviewers)."
