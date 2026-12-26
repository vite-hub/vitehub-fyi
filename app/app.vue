<script setup lang="ts">
import { ArrowUpRight, CodeXml, Plus, X } from '@lucide/vue'
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@ui-sdk/vue/dialog'

const SubmitFormLoading = defineComponent({
  setup() {
    return () => h('div', { class: 'submission-status', 'aria-busy': 'true' }, [
      h(DialogTitle, null, () => 'Add your site'),
      h(DialogDescription, null, () => 'Loading form…'),
    ])
  },
})

const SubmitFormError = defineComponent({
  setup() {
    return () => h('div', { class: 'submission-status' }, [
      h(DialogTitle, null, () => 'Add your site'),
      h(DialogDescription, { role: 'alert' }, () => 'Couldn’t load the form. Close and try again.'),
    ])
  },
})

const AsyncSubmitForm = defineAsyncComponent({
  loader: () => import('./components/SubmitForm.vue'),
  delay: 0,
  suspensible: false,
  loadingComponent: SubmitFormLoading,
  errorComponent: SubmitFormError,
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
      <Dialog>
        <DialogTrigger data-variant="solid"><Plus :size="16" /> Add site</DialogTrigger>
        <DialogBackdrop />
        <DialogContent>
          <div>
            <AsyncSubmitForm />
            <DialogClose class="dismiss" aria-label="Close dialog"><X :size="18" /></DialogClose>
          </div>
        </DialogContent>
      </Dialog>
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
