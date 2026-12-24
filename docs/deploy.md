# Deploy vitehub.fyi

Set `PUBLIC_URL` to the final HTTPS origin of **your** gallery. The production target for this repository is `https://fyi.vitehub.dev`. A copy of the template should use its own domain, package name, database and storage.

Use [the environment example](../.env.example) for defaults. Keep secrets in the host's secret store. Generate a stable `VITEHUB_SECRET` with `openssl rand -base64 32`. Read [how previews work](safety.md) before enabling `AI_GATEWAY_API_KEY`. No Bluesky login is needed.

## Cloudflare Workers

1. Configure a Postgres database and a Hyperdrive binding to it. Enable Queues, R2, Durable Objects and Browser Run on the account. Use a zone you control for the custom domain. Install Wrangler on your PATH and sign in.
2. Export `HYPERDRIVE_ID` and `MIGRATE_DATABASE_URL` in the deployment shell. The latter must connect to Postgres from the build machine. The Worker connects through Hyperdrive.
3. On the first deployment set `SECRETS_FILE` to an absolute path **outside the checkout** containing a JSON object with `VITEHUB_SECRET` and any optional secrets. For an existing Worker, synchronize secrets with `pnpm exec vitehub env push --host cloudflare --yes`.
4. Run the following from the checked-out release after installing dependencies. For a template copy, substitute your own URL.

```sh
PUBLIC_URL=https://fyi.vitehub.dev scripts/deploy-cloudflare.sh
```

The [script](../scripts/deploy-cloudflare.sh) applies migrations during the build and deploys the generated Wrangler configuration. ViteHub derives the custom domain from `PUBLIC_URL` and the Worker name from the package name. The new name is `vitehub-fyi`. Resources and secrets belonging to the former Worker do not automatically follow a name change. Check the generated bindings and commit any new Durable Object migration tags in `vitehub.lock.json` before release.

The script enables the feed by default. Cloudflare bills a Daemon for each second it is awake, so there the [feed schedule](../server/schedules/feed.ts) reads the new posts every ten minutes and the Daemon stays off. Set `FIREHOSE_ENABLED=0` for a deployment without ingestion. The outbox schedule runs every five minutes.

## Node and Docker

For Node, set `DATABASE_URL`, `PUBLIC_URL` and `VITEHUB_SECRET`. Run `pnpm db:migrate`, `pnpm build` and `pnpm preview`. Persist `.vitehub/data` for local Blob storage.

For Docker Compose, copy the example environment and set independent random values for `VITEHUB_SECRET` and `BROWSER_CDP_TOKEN`. Run `docker compose up -d --build`. The app uses the internal Postgres service, starts a single Daemon and connects to the separate Chromium container. Database and Blob data live in named volumes. The app binds to localhost on port 3000. Set `VITEHUB_TRUST_PROXY=1` only behind a trusted proxy that controls forwarded headers.

For a remote Docker host, [deploy-docker.sh](../scripts/deploy-docker.sh) accepts an SSH target, remote directory and health URL. It deploys a pushed commit and preserves the server's environment and Compose override.

## Vercel

Connect Postgres (`DATABASE_URL`), a private Vercel Blob store and Vercel Queues. Set the public URL and secret. Configure `BROWSER_CDP_URL` for moderated screenshots. The production build migrates the database. The firehose runs as one Vercel Daemon and the outbox schedule runs daily. After changing Daemons run `VITEHUB_HOST=vercel pnpm exec vitehub prepare` and commit the generated Dockerfile and Vercel config.

## Upgrade and verification

Back up Postgres and let the old queues drain before switching applications. Apply all pending migrations in order. The [gallery migration](../server/databases/default/migrations/20261213095101_fyi_projects/migration.sql) adds a separate table and leaves historical Nuxt data in place. There is no automatic conversion of old listings. Use a fresh database and bucket for a new template deployment.

Fresh Compose installs use the `fyi` role and database. PostgreSQL does not recreate roles or databases when it opens an initialized volume. To keep a volume initialized with the former defaults, add these values to the Compose host's `.env` before redeploying:

```dotenv
POSTGRES_USER=tidepool
POSTGRES_PASSWORD=tidepool
POSTGRES_DB=tidepool
COMPOSE_DATABASE_URL=postgres://tidepool:tidepool@db:5432/tidepool
```

If the host used custom credentials, use those instead and percent-encode any reserved characters in the connection URL. Do not remove the Compose volumes to change the database name: that deletes persisted data, including screenshots.

Check the homepage, its `Built-With` header and `/api/hits`. Submit a site you own, then confirm it appears after review. Check `pnpm exec vitehub channels cursors bluesky` for the feed position. Remote Console calls require a configured Console key.
