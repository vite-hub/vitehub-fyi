# vitehub.fyi

**A gallery of sites built with [ViteHub](https://vitehub.dev).** Share your site on Bluesky or submit it through **Add site**. The gallery checks the site's public attribution, takes a moderated screenshot, and lists it.

<a href="https://fyi.vitehub.dev">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/gallery-dark.jpg">
    <img alt="The vitehub.fyi gallery: a Built with ViteHub heading, a sunset illustration, and screenshots of community sites" src=".github/assets/gallery-light.jpg">
  </picture>
</a>

[Open the gallery](https://fyi.vitehub.dev) · [Use this template](https://github.com/vite-hub/vitehub-fyi/generate) · [Deploy your gallery](docs/deploy.md) · [Review and moderation](docs/safety.md)

## Share a site

1. Serve the HTML homepage at its final HTTPS address with the response header `Built-With: ViteHub`. The gallery never needs a version. On ViteHub 0.12, set `security: { headers: { 'Built-With': 'ViteHub' } }` inside your ViteHub options.
2. Share a public Bluesky post such as `Built with ViteHub! https://example.com` or `https://example.com #BuiltWithViteHub`. Include one project per post. You can also use **Add site** for a domain you own.
3. Search the gallery by domain or title after review. If your homepage redirects, share its final hostname, including `www` when needed.

To show a GitHub link, link directly to the repository from your homepage and set the repository’s **Website** field to your site’s HTTPS URL. During review, the gallery checks the first repository link against GitHub’s public API. If it can’t verify the link, the site can still appear.

## Run locally

Use Node 24, Corepack and PostgreSQL. Skip the Docker command if you have a database and set `DATABASE_URL` in `.env` instead.

```sh
corepack enable
cp .env.example .env
docker run -d --name fyi-pg -p 127.0.0.1:54329:5432 \
  -e POSTGRES_USER=fyi -e POSTGRES_PASSWORD=fyi -e POSTGRES_DB=fyi postgres:17
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev
```

Open [localhost:3000](http://localhost:3000). A fresh database starts empty. The example environment leaves the Bluesky feed off. Set `FIREHOSE_ENABLED=1` to read public announcements. Without an AI Gateway key, listings show a domain and a generated initial. Screenshots require both a configured browser and moderation.

## Adapt the template

- Change the wordmark, template link and illustration in [app.vue](app/app.vue), the [favicon](public/favicon.svg), and the title and social metadata in [nuxt.config.ts](nuxt.config.ts). Set your package name and `PUBLIC_URL` before deploying.
- [The Daemon](server/daemons/firehose.ts) uses the Bluesky Channel to process new posts. On Cloudflare a [Schedule](server/schedules/feed.ts) reads them every ten minutes instead. [Announcement rules](server/lib/extract.ts) and the [submission form](server/forms/submit.ts) feed the same transactional [Queue](server/lib/submit.ts).
- [Review](server/lib/review.ts) checks public attribution and optionally queues a moderated [Browser preview](server/browsers/capture.ts). [The read API](server/api/hits.get.ts) serves listed projects in pages of 24. [The gallery](app/pages/index.vue) uses ViteHub UI and Kit.
- Run `pnpm test`, `pnpm test:types`, `pnpm check:doctor` and `pnpm build`. The tests use in-memory Postgres and fixture posts. The Node browser tests need Chromium.

## Credits

vitehub.fyi started as Tidepool, a port of Daniel Roe’s [nuxt.fyi](https://github.com/danielroe/nuxt.fyi) to ViteHub. [docs/history.md](docs/history.md) shows how the port compared to nuxt.fyi. Released under the [MIT License](LICENSE).

The original Tidepool demos were hosted on [Cloudflare Workers](https://tidepool.vitehub.dev), [Vercel](https://tidepool-rouge.vercel.app), and [Docker](https://tidepool.onmax.me). For current gallery deployment instructions, see [the deployment guide](docs/deploy.md).
