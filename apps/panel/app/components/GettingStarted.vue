<script setup lang="ts">
import type { GettingStartedItem } from '#shared/getting-started'

/**
 * What a new install usually wants next, ticked from what's already set up. Shown until the
 * person hides it or everything is done.
 */
const { data, refresh } = await useFetch<{ hidden: boolean; items: GettingStartedItem[] }>(
  '/api/getting-started',
  { server: false },
)
const items = computed(() => data.value?.items ?? [])
const done = computed(() => items.value.filter((i) => i.done).length)
// Only the passkey item means there's nothing here this person can act on.
const shown = computed(
  () =>
    data.value && !data.value.hidden && items.value.length > 1 && done.value < items.value.length,
)

const hiding = ref(false)
async function hide() {
  hiding.value = true
  try {
    await $fetch('/api/getting-started/hide', { method: 'POST' })
    await refresh()
  } finally {
    hiding.value = false
  }
}
</script>

<template>
  <section
    v-if="shown"
    class="rounded-lg border border-default bg-elevated/40 p-4"
    aria-labelledby="getting-started"
    data-e2e="getting-started"
  >
    <div class="flex items-center justify-between gap-3">
      <h2 id="getting-started" class="font-medium">Getting started</h2>
      <div class="flex items-center gap-2 text-sm text-muted">
        <span>{{ done }} of {{ items.length }}</span>
        <UButton
          label="Hide"
          size="xs"
          color="neutral"
          variant="ghost"
          :loading="hiding"
          @click="hide"
        />
      </div>
    </div>
    <ul class="mt-2 divide-y divide-default">
      <li v-for="i in items" :key="i.id" class="flex items-center gap-3 py-2 text-sm">
        <UIcon
          :name="i.done ? 'i-lucide-circle-check' : 'i-lucide-circle'"
          class="size-4 shrink-0"
          :class="i.done ? 'text-success' : 'text-dimmed'"
        />
        <span v-if="i.done" class="text-muted line-through">{{ i.label }}</span>
        <ULink v-else-if="i.to" :to="i.to" class="text-default hover:text-primary">
          {{ i.label }}
        </ULink>
        <span v-else>{{ i.label }}</span>
        <span class="sr-only">{{ i.done ? '(done)' : '(to do)' }}</span>
      </li>
    </ul>
  </section>
</template>
