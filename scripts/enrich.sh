#!/bin/sh
# Translates and categorises line items of stored receipts that lack it (--all: every receipt).
set -eu
cd "$(dirname "$0")/.."

if [ -z "${STATIC_WEB_APP_NAME:-}" ]; then
  eval "$(azd env get-values)"
fi

az staticwebapp appsettings list \
  --name "$STATIC_WEB_APP_NAME" --resource-group "$AZURE_RESOURCE_GROUP" \
  --query properties -o json | node api/scripts/enrich-items.js "$@"
