#!/bin/sh
# One-time setup for the Receipt Stats Mac app. Run from the ReceiptTracker folder after
# `az login`. It fetches the Cosmos DB READ-ONLY key (it can read receipts, never change or
# delete them) into the macOS Keychain, and writes the account address to the app's
# config. Nothing is written into the repository.
set -eu

RG="${AZURE_RESOURCE_GROUP:-$(azd env get-value AZURE_RESOURCE_GROUP 2>/dev/null || echo rg-receipts)}"
ACCOUNT="${COSMOS_ACCOUNT_NAME:-$(azd env get-value COSMOS_ACCOUNT_NAME 2>/dev/null || true)}"
if [ -z "$ACCOUNT" ]; then
  ACCOUNT=$(az cosmosdb list -g "$RG" --query "[0].name" -o tsv)
fi
echo "Cosmos DB account: $ACCOUNT (resource group $RG)"

ENDPOINT=$(az cosmosdb show -n "$ACCOUNT" -g "$RG" --query documentEndpoint -o tsv)
KEY=$(az cosmosdb keys list -n "$ACCOUNT" -g "$RG" --type read-only-keys --query primaryReadonlyMasterKey -o tsv)
[ -n "$KEY" ] || { echo "Couldn't get the read-only key." >&2; exit 1; }

# -U replaces an older key; -T lets only the app read it without asking.
APP_BIN="${HOME}/Applications/Receipt Stats.app"
[ -d "$APP_BIN" ] || APP_BIN="$(cd "$(dirname "$0")" && pwd)/build/Receipt Stats.app"
if [ -d "$APP_BIN" ]; then
  security add-generic-password -U -s "Receipt Stats" -a cosmos-read-only -w "$KEY" -T "$APP_BIN" -T /usr/bin/security
else
  security add-generic-password -U -s "Receipt Stats" -a cosmos-read-only -w "$KEY"
fi
unset KEY

DIR="$HOME/Library/Application Support/Receipt Stats"
mkdir -p "$DIR" && chmod 700 "$DIR"
printf '{"endpoint":"%s","database":"receipts","container":"receipts"}\n' "$ENDPOINT" > "$DIR/config.json"
echo "Saved. Open Receipt Stats and press Refresh (or Cmd+R)."
