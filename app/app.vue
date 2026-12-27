<script setup lang="ts">
import { ArrowUpRight, CodeXml, Plus, X } from '@lucide/vue'

const dialogMounted = ref(false)
const dialogOpen = ref(false)
const dialogTrigger = useTemplateRef<HTMLButtonElement>('dialogTrigger')

function openDialog() {
  dialogMounted.value = true
  dialogOpen.value = true
}

function createDialogFallback(message: string, options: { busy?: boolean, alert?: boolean }) {
  return defineComponent({
    inheritAttrs: false,
    setup() {
      const modal = ref<HTMLDialogElement | null>(null)
      onMounted(() => modal.value?.showModal())
      onBeforeUnmount(() => modal.value?.close())

      function dismiss() {
        modal.value?.close()
        dialogOpen.value = false
        dialogMounted.value = false
        dialogTrigger.value?.focus()
      }

      return () => h('dialog', {
        ref: modal,
        'data-slot': 'dialog-backdrop',
        'aria-labelledby': 'add-site-fallback-title',
        onCancel(event: Event) {
          event.preventDefault()
          dismiss()
        },
        onClick(event: MouseEvent) {
          if (event.target === event.currentTarget) dismiss()
        },
        onKeydown(event: KeyboardEvent) {
          // Close is the only tab stop in either fallback.
          if (event.key === 'Tab') event.preventDefault()
        },
      }, [
        h('div', { 'data-slot': 'dialog-content' }, [
          h('div', [
            h('div', { class: 'submission-status', 'aria-busy': options.busy ? 'true' : undefined }, [
              h('h2', { id: 'add-site-fallback-title', 'data-slot': 'dialog-title' }, 'Add your site'),
              h('p', { 'data-slot': 'dialog-description', role: options.alert ? 'alert' : undefined }, message),
            ]),
            h('button', {
              type: 'button',
              'data-slot': 'dialog-close',
              class: 'dismiss',
              'aria-label': 'Close dialog',
              autofocus: true,
              onClick: dismiss,
            }, [h(X, { size: 18 })]),
          ]),
        ]),
      ])
    },
  })
}

const AddSiteDialogLoading = createDialogFallback('Loading form…', { busy: true })
const AddSiteDialogError = createDialogFallback('Couldn’t load the form. Close and try again.', { alert: true })

const AsyncAddSiteDialog = defineAsyncComponent({
  loader: () => import('./components/AddSiteDialog.vue'),
  delay: 0,
  suspensible: false,
  loadingComponent: AddSiteDialogLoading,
  errorComponent: AddSiteDialogError,
})
</script>

<template>
  <div class="shell">
    <a class="skip" href="#sites">Skip to sites</a>
    <header>
      <NuxtLink class="brand" to="/" aria-label="vitehub.fyi home">
        <img src="/favicon.svg" width="28" height="28" alt="">
        vitehub.fyi
      </NuxtLink>
      <a class="template" href="https://github.com/vite-hub/vitehub-fyi/generate">
        <CodeXml :size="17" /> Use template
      </a>
      <button
        ref="dialogTrigger"
        type="button"
        data-slot="dialog-trigger"
        data-variant="solid"
        aria-haspopup="dialog"
        :aria-expanded="dialogOpen"
        @click="openDialog"
      >
        <Plus :size="16" /> Add site
      </button>
      <AsyncAddSiteDialog v-if="dialogMounted" v-model:open="dialogOpen" :trigger-el="dialogTrigger" />
    </header>
    <main>
      <div class="masthead">
        <h1>Built with ViteHub</h1>
        <p>A gallery of sites from the ViteHub community.</p>
        <img src="/sunset.svg" alt="" width="320" height="116">
      </div>
      <NuxtPage />
    </main>
    <footer>
      <span>Share your site on Bluesky with <strong>#BuiltWithViteHub</strong></span>
      <a href="https://vitehub.dev">ViteHub <ArrowUpRight :size="16" /></a>
    </footer>
  </div>
</template>

<style>
* { box-sizing: border-box; }
body, h1, h2, p, ul { margin: 0; }
body { line-height: 1.5; -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: none; }
a:hover { color: var(--foreground); }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 3px; }
button, input { min-height: 44px; }
input { font-size: 1rem; }
svg { flex-shrink: 0; }
.shell { width: min(74rem, 92%); margin: auto; min-height: 100svh; display: flex; flex-direction: column; }
.skip { position: absolute; top: .5rem; padding: .5rem; background: var(--background); }
.skip:not(:focus) { clip-path: inset(50%); }
header, footer, header a, footer a { display: flex; align-items: center; gap: .5rem; }
header, footer { font-size: .875rem; gap: 1.5rem; }
header { min-height: 5rem; border-bottom: 1px solid var(--border); }
header a, footer a { min-height: 44px; }
.brand { margin-right: auto; font-size: 1.25rem; letter-spacing: -.05em; font-weight: 670; }
.template, footer { color: var(--ui-text-toned); }
.template:hover, footer a:hover { text-decoration: underline; text-underline-offset: .25em; }
main { flex: 1; }
.masthead { position: relative; padding-block: 3.5rem 2.75rem; }
.masthead h1 { font-size: clamp(2.1rem, 5vw, 3.65rem); line-height: 1.1; letter-spacing: -.062em; font-weight: 620; }
.masthead p { margin-top: .75rem; color: var(--ui-text-toned); text-wrap: pretty; }
.masthead img { position: absolute; width: min(32%, 20rem); height: auto; right: 0; bottom: 2.75rem; pointer-events: none; }
footer { margin-top: 4rem; border-top: 1px solid var(--border); padding-block: 1rem; justify-content: space-between; }
footer strong { font-weight: 550; color: var(--foreground); }
dialog[data-slot="dialog-backdrop"] { max-width: none; max-height: none; }
dialog[data-slot="dialog-backdrop"]::backdrop { background: transparent; }
.submission-status { display: grid; gap: 1rem; }
.submission-status [role="alert"] { color: var(--vh-text-error); }
.dismiss { position: absolute; top: .65rem; right: .65rem; width: 44px; border: 0; background: none; }
@media (max-width: 42rem) {
  header { gap: .75rem; min-height: 4.5rem; }
  .template svg, .masthead img { display: none; }
  .masthead { padding-block: 2.25rem 1.75rem; }
  .brand { font-size: 1.125rem; gap: .375rem; }
  .brand img { width: 23px; height: auto; }
  footer { margin-top: 2rem; font-size: .8125rem; }
}
@media (max-width: 23rem) {
  .template { font-size: 0; gap: 0; width: 44px; justify-content: center; }
  .template svg { display: block; }
}
</style>
