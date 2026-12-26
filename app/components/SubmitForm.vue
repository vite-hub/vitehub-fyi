<script setup lang="ts">
import { Button } from '@ui-sdk/vue/button'
import { DialogClose, DialogDescription, DialogTitle } from '@ui-sdk/vue/dialog'
import { Input } from '@ui-sdk/vue/input'
import { Check } from '@lucide/vue'
import type submit from '~~/server/forms/submit'

const { attrs, data, sent, errors, error, pending, clear } = useFormAction<typeof submit>('submit')
const busy = computed(() => data.value?.status === 'busy')
const message = computed(() => errors.value.url ?? (error.value?.issues.length ? undefined : error.value?.message))
</script>

<template>
  <div class="submission">
    <DialogTitle>{{ sent && !busy ? 'Site submitted' : 'Add your site' }}</DialogTitle>
    <template v-if="sent && !busy">
      <DialogDescription role="status">
        <strong>{{ data?.domain }}</strong>
        {{ data?.status === 'recently-scanned' ? 'was checked recently.' : 'will appear here once it passes review.' }}
      </DialogDescription>
      <DialogClose data-variant="solid"><Check :size="16" /> Done</DialogClose>
    </template>
    <template v-else>
      <DialogDescription>
        Submit a site you own. We check its public <code>Built-With: ViteHub</code> header before listing it.
      </DialogDescription>
      <form v-bind="attrs">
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
          :aria-describedby="message ? 'submit-error' : undefined"
          :readonly="pending"
          maxlength="512"
          required
          @input="clear('url')"
        />
        <p v-if="message" id="submit-error" role="alert">{{ message }}</p>
        <p v-else-if="busy" role="status">The queue is full. Try again in an hour.</p>
        <Button type="submit" data-variant="solid" :disabled="pending">
          {{ pending ? 'Submitting…' : 'Submit site' }}
        </Button>
      </form>
    </template>
  </div>
</template>

<style scoped>
.submission { display: grid; gap: 1rem; }
form { display: grid; gap: .5rem; }
label { font-weight: 550; }
form button { margin-top: .75rem; }
input { width: 100%; }
[role="alert"] { color: var(--vh-text-error); }
strong { overflow-wrap: anywhere; }
</style>
