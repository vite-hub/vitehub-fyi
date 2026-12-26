<script setup lang="ts">
import type { ImageSources } from '#shared/api'

const { image, domain, eager } = defineProps<{
  image: ImageSources
  domain: string
  eager: boolean
}>()

const img = useTemplateRef('img')
const failed = ref(false)
const format = useRuntimeConfig().public.imageFormat === 'jpeg' ? 'jpeg' : undefined
const source = computed(() => {
  const key = image.nsfwLabel === 'safe' && (image.screenshotKey || image.ogImageKey)
  return key ? buildHitImage(key, { format }) : null
})
const hue = computed(() => Array.from(domain).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0))

onMounted(() => {
  if (img.value?.complete && img.value.naturalWidth === 0) failed.value = true
})
</script>

<template>
  <div class="preview" :style="{ '--hue': hue }">
    <img
      v-if="source && !failed"
      ref="img"
      :src="source.src"
      :srcset="source.srcset"
      :sizes="source.sizes"
      :alt="image.screenshotKey ? image.altText || '' : ''"
      :loading="eager ? 'eager' : 'lazy'"
      :fetchpriority="eager ? 'high' : undefined"
      decoding="async"
      @error="failed = true"
    >
    <span v-else aria-hidden="true">{{ domain.at(0)?.toUpperCase() }}</span>
  </div>
</template>

<style scoped>
.preview {
  position: relative;
  aspect-ratio: 8 / 5;
  border-radius: .75rem;
  overflow: hidden;
  container-type: inline-size;
  background: oklch(90% .08 var(--hue));
}
.preview::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--foreground) 10%, transparent);
}
.preview img, .preview span { display: block; width: 100%; height: 100%; position: absolute; }
.preview img { object-fit: cover; object-position: center top; }
.preview span {
  display: grid;
  place-items: center;
  font: 680 25cqw/1 var(--font-sans);
  color: oklch(32% .1 var(--hue));
  background: radial-gradient(oklch(66% .11 var(--hue)) .65px, transparent .85px) center / 5px 5px;
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .preview img { transition: transform 230ms cubic-bezier(.2,.8,.2,1); }
  a:hover .preview img { transform: scale(1.025); }
}
</style>
