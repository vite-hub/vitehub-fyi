#!/usr/bin/env bash
# Build and deploy the Cloudflare Worker.
#
#   HYPERDRIVE_ID=<id> MIGRATE_DATABASE_URL=<postgres url> PUBLIC_URL=<worker url> scripts/deploy-cloudflare.sh
#
# The plain values below, and every other plain variable of .env.example set in this shell
# (FIREHOSE_ENABLED, VISION_MODEL, ...), go to the Worker `vars`
# (`cloudflare.vars` in nuxt.config.ts).
# Secrets are not here: set them once with `vitehub env push --host cloudflare --yes`.
# `env push` needs a deployed Worker version, so the first deploy passes the secrets with
# `wrangler deploy --secrets-file <json>` instead (`SECRETS_FILE=<json>` here).
# MIGRATE_DATABASE_URL reaches the Database from this machine (for example over an SSH tunnel).
# The build applies the pending migrations with it (`migrateOnDeploy`). The Worker itself
# reaches the Database through Hyperdrive.
# Wrangler comes from PATH (`npm i -g wrangler`), logged in with `wrangler login`.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${HYPERDRIVE_ID:?set HYPERDRIVE_ID}"
: "${MIGRATE_DATABASE_URL:?set MIGRATE_DATABASE_URL}"
: "${PUBLIC_URL:?set PUBLIC_URL, the https URL of the Worker, e.g. https://fyi.vitehub.dev}"

export VITEHUB_HOST=cloudflare
export PUBLIC_URL
export MAX_DETECTS_PER_HOUR=${MAX_DETECTS_PER_HOUR:-60}
export MAX_FIREHOSE_DETECTS_PER_HOUR=${MAX_FIREHOSE_DETECTS_PER_HOUR:-40}
export MAX_VISION_PER_DAY=${MAX_VISION_PER_DAY:-50}
export FIREHOSE_ENABLED=${FIREHOSE_ENABLED:-1}

VITEHUB_MIGRATE_ON_DEPLOY=1 DATABASE_URL=$MIGRATE_DATABASE_URL pnpm exec nuxt build
wrangler deploy --config .output/server/wrangler.json ${SECRETS_FILE:+--secrets-file "$SECRETS_FILE"}
