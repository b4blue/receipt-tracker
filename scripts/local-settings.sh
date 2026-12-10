#!/bin/sh
# Copies the Static Web App's app settings into api/local.settings.json so
# `npm run dev` can use the real Azure services from your Mac.
# The file holds keys: it is git-ignored, never commit it.
set -eu
cd "$(dirname "$0")/.."

if [ -z "${STATIC_WEB_APP_NAME:-}" ]; then
  eval "$(azd env get-values)"
fi

az staticwebapp appsettings list \
  --name "$STATIC_WEB_APP_NAME" --resource-group "$AZURE_RESOURCE_GROUP" \
  --query properties -o json |
  node -e '
    let input = "";
    process.stdin.on("data", (d) => (input += d)).on("end", () => {
      const values = { FUNCTIONS_WORKER_RUNTIME: "node", ...JSON.parse(input) };
      require("fs").writeFileSync("api/local.settings.json",
        JSON.stringify({ IsEncrypted: false, Values: values }, null, 2) + "\n", { mode: 0o600 });
      console.log("Wrote api/local.settings.json");
    });
  '
