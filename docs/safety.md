# What enters the gallery

The Bluesky Daemon reads new public posts through Jetstream. It looks for `#BuiltWithViteHub` or a phrase such as “Made with ViteHub” and accepts one eligible project hostname per post. It ignores unrelated links, link roundups and repost operations. It sends no replies. The form asks people to submit a site they own.

Both entry points use the same review. A submission refers to a hostname, even when the link includes a path. The app requests the HTTPS homepage with ViteHub’s public fetch policy, a 15-second timeout and redirects disabled. A successful HTML response must include `Built-With: ViteHub`. Anyone can set that header. It is a public claim, not proof of ownership or an endorsement. The gallery neither requests nor stores a framework version.

## What becomes public

- Without `AI_GATEWAY_API_KEY`, the gallery lists the domain and submission time. No browser opens and no title or screenshot is published.
- With a key, a Browser job captures the homepage. The configured vision model receives its JPEG, page text, URL and domain. Only a safe, usable result can publish a title and screenshot. Approved images are publicly readable through Blob. A rejected or unfinished review stays out of the gallery.
- The gallery API returns listed projects only. Searches bypass shared caches. Default result pages can be cached for 30 seconds and served stale during revalidation.

The [Browser definition](../server/browsers/capture.ts) restricts requests to public destinations. Compose runs Chromium separately from Postgres and the app. Keep the CDP service internal and use a separate random token. Review your browser provider’s network isolation and the model provider’s data handling before enabling previews.

## Volume and removal

Defaults allow 60 reviews per hour. Bluesky can use the first 40 slots in that shared count. Image review allows 50 calls per day, including up to 20 for form submissions. [The environment example](../.env.example) lists the controls. Queue retries are bounded. A fresh announcement or submission can request review again after 30 days for a listed site or one hour for an unlisted site.

Removing the header prevents a future review from listing the domain. It does not recall an existing listing. To remove an existing project, the operator should remove its row from `fyi_projects`, delete the associated screenshot from Blob and invalidate any cached copies. Browsers that already showed the screenshot keep their copy for up to a year; shared caches do not keep it. Stop the Daemon with `FIREHOSE_ENABLED=0` if ingestion needs to pause.
