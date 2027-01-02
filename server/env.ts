import { defineEnv, env } from 'vite-hub/env'

const DAY_MS = 24 * 60 * 60 * 1000

// The variables of the app, read by the build, `vitehub env push`, `vitehub env example`, the
// Cloudflare `vars` and server code. An empty value counts as missing, so the default applies.
export default defineEnv({
  prefix: false,
  server: {
    aiGatewayApiKey: env({ secret: true, optional: true, source: env.source('AI_GATEWAY_API_KEY') }),
    githubToken: env({ secret: true, optional: true, source: env.source('GITHUB_TOKEN') }),
    visionModel: env({ default: 'google/gemini-3.5-flash-lite', source: env.source('VISION_MODEL') }),
    /** Most submissions in one hour, from the firehose and the submit form together. */
    maxDetectsPerHour: env.number({ default: 60, source: env.source('MAX_DETECTS_PER_HOUR') }),
    /** Most of those submissions that the firehose may use. The rest stay for submissions. */
    maxFirehoseDetectsPerHour: env.number({ default: 40, source: env.source('MAX_FIREHOSE_DETECTS_PER_HOUR') }),
    maxVisionPerDay: env.number({ default: 50, source: env.source('MAX_VISION_PER_DAY') }),
    /** Most of those vision calls that submit-form scans may use in one day. */
    maxSubmitVisionPerDay: env.number({ default: 20, source: env.source('MAX_SUBMIT_VISION_PER_DAY') }),
    /** Age after which a seen domain is scanned again. */
    rescanAfterMs: env.number({ default: 30 * DAY_MS, source: env.source('RESCAN_AFTER_MS') }),
    /** The firehose reads Jetstream unless this is false. */
    firehoseEnabled: env.boolean({ default: true, source: env.source('FIREHOSE_ENABLED') }),
    /** How long a firehose batch waits for more posts before it is stored. */
    firehoseFlushMs: env.number({ default: 2000, source: env.source('FIREHOSE_FLUSH_MS') }),
    /** Public base URL of the gallery, included in the review user agent. */
    publicUrl: env({ default: 'http://localhost:3000', source: env.source('PUBLIC_URL') }),
  },
})
