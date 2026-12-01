#!/usr/bin/env bash
set -euo pipefail

CONF="${1:-deploy/customer0.conf}"
if [[ ! -f "$CONF" ]]; then
  echo "Missing deploy config: $CONF (copy deploy/example.conf)" >&2
  exit 1
fi

set -a
source "$CONF"
set +a

npm run typecheck
npm test
npm run build

cat > wrangler.deploy.local.jsonc <<JSON
{
  "name": "golem",
  "account_id": "${CLOUDFLARE_ACCOUNT_ID}",
  "main": "worker/index.ts",
  "compatibility_date": "2026-09-30",
  "compatibility_flags": ["nodejs_compat"],
  "workers_dev": false,
  "preview_urls": false,
  "routes": [
    {
      "pattern": "${GOLEM_HOSTNAME}",
      "custom_domain": true
    }
  ],
  "assets": {
    "directory": "./dist/web",
    "binding": "ASSETS",
    "not_found_handling": "404-page",
    "run_worker_first": ["/health", "/token", "/v1/*", "/api/*"]
  },
  "ai": {
    "binding": "AI"
  },
  "worker_loaders": [
    {
      "binding": "LOADER"
    }
  ],
  "durable_objects": {
    "bindings": [
      {
        "name": "GOLEM",
        "class_name": "GolemDO"
      }
    ]
  },
  "migrations": [
    {
      "tag": "v1",
      "new_sqlite_classes": ["GolemDO"]
    }
  ],
  "rules": [
    {
      "type": "Data",
      "globs": ["**/*.bin"],
      "fallthrough": false
    }
  ],
  "vars": {
    "MODEL_ID": "${MODEL_ID:-@cf/meta/llama-3.3-70b-instruct-fp8-fast}",
    "MODEL_NAME": "${MODEL_NAME:-Llama 3.3 70B FP8 (Workers AI)}",
    "SPORE_URL": "${SPORE_URL:-https://spore.customer0.dev}"
  }
}
JSON

trap 'rm -f wrangler.deploy.local.jsonc' EXIT

WRANGLER="${WRANGLER_BIN:-./node_modules/.bin/wrangler}"
"$WRANGLER" deploy --config wrangler.deploy.local.jsonc
