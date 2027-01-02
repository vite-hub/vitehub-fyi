import appEnv from '../env.ts'

// Each value is read when it is used, so a test can set a variable before the call, and a
// Worker reads the value of the current deploy.
const env = () => appEnv.useServerEnv()

export const config = {
  get firehoseFlushMs() { return env().firehoseFlushMs },
  get firehoseEnabled() { return env().firehoseEnabled },
  get rescanAfterMs() { return env().rescanAfterMs },
  get maxDetectsPerHour() { return env().maxDetectsPerHour },
  get maxFirehoseDetectsPerHour() { return env().maxFirehoseDetectsPerHour },
  get maxVisionPerDay() { return env().maxVisionPerDay },
  get maxSubmitVisionPerDay() { return env().maxSubmitVisionPerDay },
  /** The vision model reads screenshots only when the AI Gateway key is set. */
  get visionEnabled() { return env().aiGatewayApiKey !== undefined },
  get visionModel() { return env().visionModel },
  get githubToken() { return env().githubToken?.unseal().trim() || undefined },
  get publicUrl() { return env().publicUrl.replace(/\/$/, '') },
}

// Cloudflare bills a Daemon for each second it is awake, so there a Schedule reads the feed.
export const feedRunsOnSchedule = () => import.meta.preset?.startsWith('cloudflare') ?? false
