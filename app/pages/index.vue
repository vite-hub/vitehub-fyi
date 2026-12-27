<script setup lang="ts">
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ArrowUpRight, ChevronLeft, ChevronRight, CodeXml, Search } from '@lucide/vue'

const route = useRoute()
const router = useRouter()
const cacheControl = useResponseHeader('cache-control')
const query = computed(() => normalizeHitsQuery(route.query))
const { data, status, refresh } = await useFetch('/api/hits', { query })
if (import.meta.server && status.value === 'error') {
  cacheControl.value = 'no-store'
}
const search = ref(query.value.q)
const now = useState('gallery-now', () => Date.now())
const mounted = ref(false)

let timer: ReturnType<typeof setInterval> | undefined
const onVisibility = () => {
  if (document.visibilityState !== 'hidden') now.value = Date.now()
}

onMounted(() => {
  mounted.value = true
  now.value = Date.now()
  timer = setInterval(onVisibility, 30_000)
  document.addEventListener('visibilitychange', onVisibility)
})

onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibility)
})

const sites = computed(() => (data.value?.hits ?? []).map(site => ({
  site,
  time: formatRelativeTime(site.scannedAt, {
    now: now.value,
    style: 'short',
    timeZone: mounted.value ? undefined : 'UTC',
  }),
})))

watch(() => query.value.q, q => { search.value = q })
watch(search, (text, _, onCleanup) => {
  const q = sanitizeSearchTerm(text)
  if (q === query.value.q) return
  const timer = setTimeout(() => {
    router.replace({ query: { ...route.query, q: q || undefined, page: undefined } })
  }, 250)
  onCleanup(() => clearTimeout(timer))
})

const oldest = computed(() => query.value.sort === 'oldest')
function toggleSort() {
  router.push({ query: { ...route.query, sort: oldest.value ? undefined : 'oldest', page: undefined } })
}
</script>

<template>
  <section id="sites" tabindex="-1" aria-labelledby="gallery-title" :aria-busy="status === 'pending'">
    <div class="toolbar">
      <h2 id="gallery-title" aria-live="polite">
        {{ query.q ? 'Results' : 'All sites' }}
        <span v-if="data" data-slot="roll-number">{{ data.total }}</span>
      </h2>
      <label class="search">
        <Search :size="17" />
        <input v-model="search" data-slot="input" type="search" aria-label="Search sites" placeholder="Search sites" maxlength="100">
      </label>
      <button type="button" data-slot="button" class="sort" @click="toggleSort">
        <ArrowUpNarrowWide v-if="oldest" :size="16" />
        <ArrowDownWideNarrow v-else :size="16" />
        {{ oldest ? 'Oldest first' : 'Newest first' }}
      </button>
    </div>

    <div v-if="status === 'error'" class="notice" role="alert">
      <h2>Couldn’t load the gallery</h2>
      <button type="button" data-slot="button" @click="refresh()">Try again</button>
    </div>
    <ul v-else-if="!data" class="grid" aria-hidden="true">
      <li v-for="i in 6" :key="i" data-slot="skeleton" />
    </ul>
    <template v-else-if="data.hits.length">
      <ul class="grid">
        <li v-for="({ site, time }, index) in sites" :key="site.domain">
          <a :href="`https://${site.domain}`" class="site" rel="ugc noreferrer" target="_blank">
            <HitImage :image="site.image" :domain="site.domain" :eager="index < 3" />
            <div class="caption">
              <strong>{{ site.title || site.domain }}</strong>
              <ArrowUpRight :size="16" />
            </div>
            <div class="meta">
              <span>{{ site.title ? site.domain : site.siteCategory || 'Website' }}</span>
              <time data-slot="relative-time" :data-mode="time?.mode" :datetime="time?.datetime">{{ time ? time.label : String(site.scannedAt) }}</time>
            </div>
          </a>
          <a
            v-if="site.githubRepo"
            class="source"
            :href="`https://github.com/${site.githubRepo}`"
            :aria-label="`View ${site.githubRepo} on GitHub`"
            rel="ugc noreferrer"
            target="_blank"
          >
            <CodeXml :size="15" /> GitHub
          </a>
        </li>
      </ul>
      <nav v-if="data.pageCount > 1" aria-label="Gallery pages">
        <NuxtLink v-if="data.page > 1" :to="{ query: { ...route.query, page: data.page > 2 ? data.page - 1 : undefined } }" rel="prev">
          <ChevronLeft :size="16" /> Back
        </NuxtLink>
        <span>Page {{ data.page }} of {{ data.pageCount }}</span>
        <NuxtLink v-if="data.page < data.pageCount" :to="{ query: { ...route.query, page: data.page + 1 } }" rel="next">
          Next <ChevronRight :size="16" />
        </NuxtLink>
      </nav>
    </template>
    <div v-else-if="query.q || query.page > 1" class="notice">
      <h2>No sites found</h2>
      <NuxtLink to="/">View all sites</NuxtLink>
    </div>
    <div v-else class="notice">
      <div class="stack" aria-hidden="true"><i /><i /><i /></div>
      <h2>Be the first to share a site</h2>
      <p>Choose <strong>Add site</strong> above or post a link on Bluesky with <strong>#BuiltWithViteHub</strong>.</p>
    </div>
  </section>
</template>

<style scoped>
.toolbar, h2, .caption, .meta, nav a { display: flex; align-items: center; gap: .625rem; }
.toolbar { padding-bottom: 1.25rem; }
h2 { font-size: 1.125rem; font-weight: 580; letter-spacing: -.03em; margin-right: auto; }
h2 > span { font-size: .8125rem; color: var(--ui-text-toned); background: var(--muted); padding: .125rem .5rem; border-radius: .375rem; }
.search { position: relative; }
.search svg { position: absolute; left: .875rem; top: 50%; transform: translateY(-50%); color: var(--muted-foreground); }
.search input { padding-left: 2.5rem; width: 100%; }
.sort { min-width: 8.5rem; }
.grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2.25rem 1.375rem; list-style: none; padding: 0; }
[data-slot="skeleton"] { aspect-ratio: 8 / 5; border-radius: .75rem; }
.grid li { position: relative; }
.source { display: flex; align-items: center; gap: .25rem; position: absolute; right: 0; bottom: 1.375rem; min-height: 1.75rem; font-size: .8125rem; color: var(--ui-text-toned); }
.source:hover { color: var(--foreground); text-decoration: underline; text-underline-offset: .2em; }
.site:has(+ .source) .caption { padding-right: 5rem; }
.site { display: block; border-radius: .75rem; }
.caption { margin-top: .75rem; }
.caption strong { font-weight: 580; letter-spacing: -.025em; }
.caption svg { color: var(--ui-text-toned); }
.site:hover strong { text-decoration: underline; text-underline-offset: .2em; }
.meta { justify-content: space-between; font-size: .875rem; margin-top: .125rem; color: var(--ui-text-toned); }
.caption strong, .meta span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.meta time { flex: none; }
nav { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; margin-top: 2.5rem; font-size: .875rem; }
nav span { grid-column: 2; font-variant-numeric: tabular-nums; color: var(--ui-text-toned); }
nav a { width: fit-content; min-height: 44px; gap: .25rem; font-weight: 550; }
nav a[rel="next"] { justify-self: end; }
nav a:hover, .notice a { text-decoration: underline; text-underline-offset: .25em; }
.notice { padding: clamp(2.5rem, 7vw, 5rem) 1rem; text-align: center; background: var(--ui-bg-muted); border: 1px solid var(--border); border-radius: .875rem; }
.notice h2 { justify-content: center; margin-block: 0 .5rem; }
.notice p { font-size: .9375rem; color: var(--ui-text-toned); max-width: 38ch; margin-inline: auto; text-wrap: pretty; }
.notice strong { color: var(--foreground); font-weight: 550; }
.stack { display: grid; justify-items: center; margin-bottom: 2rem; }
.stack i {
  grid-area: 1 / 1;
  width: 6rem;
  aspect-ratio: 8 / 5;
  border: 3px solid var(--background);
  border-radius: .5rem;
  box-shadow: var(--shadow-popover);
  background: repeating-linear-gradient(45deg, #89c6ff, #89c6ff 3px, #beddff 3px, #beddff 5px);
  transform: translate(-45%, 12%) rotate(-12deg);
}
.stack i:nth-child(2) { background: #fee390; transform: translate(45%, 12%) rotate(12deg); }
.stack i:last-child { background: var(--background) url('/favicon.svg') center / 30% no-repeat; transform: translateY(-10%); }
@media (max-width: 58rem) {
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 40rem) {
  .toolbar { flex-wrap: wrap; }
  .toolbar h2 { flex-basis: 100%; }
  .search { flex: 1; min-width: 0; }
  .sort { min-width: auto; }
  .grid { grid-template-columns: minmax(0, 1fr); gap: 1.625rem; }
}
</style>
