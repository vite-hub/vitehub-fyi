<script setup lang="ts">
import { Button } from '@ui-sdk/vue/button'
import { DialogClose, DialogDescription, DialogTitle } from '@ui-sdk/vue/dialog'
import { Input } from '@ui-sdk/vue/input'
import { CircleAlert } from '@lucide/vue'
import type submit from '~~/server/forms/submit'

const { attrs, data, errors, error, pending, clear } = useFormAction<typeof submit>('submit')
const listed = computed(() => data.value?.status === 'recently-scanned')
const confirmed = computed(() => data.value?.status === 'queued' || listed.value)
const vFocus = { mounted: (element: HTMLElement) => element.focus({ preventScroll: true }) }

function clearFeedback() {
  clear('url')
  error.value = undefined
  data.value = undefined
}

const message = computed(() => {
  if (errors.value.url) return errors.value.url
  if (data.value?.status === 'busy') return 'The review queue is full. Try again in an hour.'
  if (data.value?.status === 'cooldown') return 'This site didn’t pass review. Try again one hour after the last submission.'
  if (data.value && !confirmed.value) return 'We couldn’t confirm the review status. Submit the same address again to check.'
  if (!error.value) return
  if (error.value.status === 0) return 'We couldn’t reach the server. Check your connection and try again.'
  if (error.value.status === 429) return 'Too many submissions. Wait a minute and try again.'
  return 'We couldn’t confirm your submission. Try again later.'
})
</script>

<template>
  <div class="submission">
    <template v-if="confirmed">
      <DialogTitle v-focus tabindex="-1">{{ listed ? 'Already listed' : 'Site submitted' }}</DialogTitle>
      <DialogDescription>
        <strong>{{ data?.domain }}</strong>
        {{ listed ? 'was checked recently. No need to submit it again.' : 'will appear in the gallery if it passes review.' }}
      </DialogDescription>
      <DialogClose data-variant="solid">Done</DialogClose>
    </template>
    <template v-else>
      <DialogTitle>Add your site</DialogTitle>
      <DialogDescription>
        Your site must send the <code>Built-With: ViteHub</code> header. Only submit sites you own.
      </DialogDescription>
      <!-- Forms resets on any successful response, even when the queue is full. -->
      <form v-bind="attrs" novalidate @reset.prevent>
        <label for="site-url">Site address</label>
        <Input
          id="site-url"
          name="url"
          inputmode="url"
          autocomplete="url"
          placeholder="example.com"
          autocapitalize="off"
          spellcheck="false"
          :aria-invalid="!!errors.url"
          :data-invalid="errors.url ? '' : undefined"
          :aria-describedby="errors.url ? 'submit-error' : undefined"
          :readonly="pending"
          maxlength="512"
          required
          @input="clearFeedback"
        />
        <p v-if="message" id="submit-error" role="alert">
          <CircleAlert :size="16" aria-hidden="true" /> {{ message }}
        </p>
        <Button type="submit" data-variant="solid" :disabled="pending" focusable-when-disabled>
          {{ pending ? 'Submitting…' : 'Submit for review' }}
        </Button>
      </form>
    </template>
  </div>
</template>

<style scoped>
.submission { display: grid; gap: 1rem; }
[data-slot="dialog-title"] { width: fit-content; max-width: calc(100% - 2rem); }
form { display: grid; gap: .5rem; }
label { font-weight: 550; }
form button { margin-top: .75rem; }
input { width: 100%; min-width: 0; }
code { white-space: nowrap; }
[role="alert"] { display: flex; gap: .375rem; color: var(--vh-text-error); }
[role="alert"] svg { margin-top: .15rem; }
strong { overflow-wrap: anywhere; }
</style>
