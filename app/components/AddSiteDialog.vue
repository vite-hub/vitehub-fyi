<script setup lang="ts">
import { X } from '@lucide/vue'
import { Dialog, DialogBackdrop, DialogClose, DialogContent } from '@ui-sdk/vue/dialog'
import SubmitForm from './SubmitForm.vue'

const open = defineModel<boolean>('open', { required: true })
const { triggerEl } = defineProps<{ triggerEl?: HTMLElement | null }>()
</script>

<template>
  <Dialog v-model:open="open">
    <DialogBackdrop />
    <DialogContent :final-focus="() => triggerEl ?? null">
      <div>
        <SubmitForm />
        <DialogClose class="dismiss" aria-label="Close dialog"><X :size="18" /></DialogClose>
      </div>
    </DialogContent>
  </Dialog>
</template>
