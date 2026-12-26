import { detectHost } from 'vite-hub'
import { env } from 'vite-hub/env'
import appEnv from './server/env.ts'

// The host of this build. `detectHost()` reads VITEHUB_HOST, NITRO_PRESET, SERVER_PRESET,
// and provider variables (WORKERS_CI, VERCEL, VERCEL_ENV, etc.); Node is the default.
const host = detectHost() ?? 'node'

// Vercel Hobby runs a cron job at most once a day, so every Schedule runs daily there.
const vercelCron = { feed: '0 1 * * *', outbox: '0 1 * * *' }
const description = 'Discover sites built with ViteHub and share your own project.'

export default defineNuxtConfig({
  compatibilityDate: '2025-01-01',
  devtools: { enabled: false },
  css: ['~/assets/styles.css'],
  modules: ['@nuxt/image', 'vite-hub/nuxt', 'vite-doctor/nuxt'],
  image: {
    // Every image is served through ViteHub Blob; setting the default provider avoids bundling the unused `/_ipx/**` server.
    provider: 'vitehub',
    // Photon only writes lossless WebP, about 3 times the size of the same JPEG. Sharp keeps its lossy WebP, which is smaller than JPEG.
    ...(host === 'cloudflare' && { providers: { vitehub: { options: { modifiers: { format: 'jpeg' } } } } }),
  },
  vitehub: {
    publicUrl: process.env.PUBLIC_URL,
    queue: true,
    channels: true,
    security: { headers: { 'Built-With': 'ViteHub' } },
    // On Vercel, Rate Limit counts in KV. Keep KV in the Postgres Database, so no Upstash.
    kv: host === 'vercel' ? { driver: 'database' } : true,
    // Remote Daemon inspection needs VITEHUB_CONSOLE_KEY_<NAME> on the host.
    console: true,
    schedule: host === 'vercel' ? { cron: vercelCron } : true,
    // The app tables come from the hand-written SQL in server/databases/default/migrations, so the app has no Definition file.
    // `vitehub database generate` adds the tables of ViteHub packages, such as the Forms submissions, to the same folder.
    database: {
      dialect: 'postgresql',
      // A Cloudflare deploy and a Vercel production build apply the pending migrations first.
      migrateOnDeploy: host !== 'node',
      driver: 'node-postgres',
      connection: { url: env({ secret: true, source: env.source('DATABASE_URL') }) },
      cloudflare: { hyperdriveId: env({ source: env.source('HYPERDRIVE_ID') }) },
    },
    rateLimit: true,
    blob: {
      // Each screenshot key holds a fresh UUID and is never overwritten, so a browser keeps the image without asking again.
      // `s-maxage=0` keeps shared caches asking: an operator who removes a listing deletes the object, and a CDN must stop serving it.
      serve: { access: 'public', headers: { 'Cache-Control': 'public, max-age=31536000, s-maxage=0, immutable' } },
      // The Vercel Blob store of this project is private. The serve route sends the objects.
      ...(host === 'vercel' && { driver: 'vercel' as const, access: 'private' as const }),
      // Workers have no sharp, so Photon (WebAssembly) makes the `?w=` variants there.
      ...(host === 'cloudflare' && { images: { transformer: 'photon' as const } }),
    },
    // Local Chromium on node, Browser Run on Cloudflare, BROWSER_CDP_URL on Vercel.
    browser: true,
    env: appEnv,
    ...(host === 'cloudflare' && { cloudflare: { vars: true } }),
  },
  experimental: {
    typedPages: true,
    defaults: {
      nuxtLink: {
        prefetchOn: { interaction: true },
      },
    },
  },
  routeRules: {
    '/api/**': { headers: { 'x-robots-tag': 'noindex' } },
  },
  app: {
    head: {
      title: 'vitehub.fyi',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'description', content: description },
        { name: 'theme-color', content: '#0a0a0a' },
        { property: 'og:title', content: 'vitehub.fyi' },
        { property: 'og:description', content: description },
        { property: 'og:type', content: 'website' },
        { name: 'twitter:card', content: 'summary' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      ],
    },
  },
})
