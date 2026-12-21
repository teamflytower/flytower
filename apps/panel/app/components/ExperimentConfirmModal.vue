<script setup lang="ts">
/**
 * Confirms a step with points to read first: trying a test build or going back from one (both
 * put the database somewhere), or an update with breaking notes.
 */
defineProps<{ title: string; description: string; confirmLabel: string; points: string[] }>()
const emit = defineEmits<{ close: [boolean] }>()
</script>

<template>
  <UModal
    :title="title"
    :description="description"
    :close="false"
    @update:open="(v) => !v && emit('close', false)"
  >
    <template #body>
      <ul class="list-disc space-y-1 ps-5 text-sm text-muted">
        <li v-for="p in points" :key="p">{{ p }}</li>
      </ul>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Cancel" color="neutral" variant="ghost" @click="emit('close', false)" />
        <UButton
          :label="confirmLabel"
          color="warning"
          data-e2e="experiment-confirm"
          @click="emit('close', true)"
        />
      </div>
    </template>
  </UModal>
</template>
