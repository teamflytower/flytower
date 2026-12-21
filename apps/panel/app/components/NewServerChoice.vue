<script setup lang="ts">
/** One way to start a server, as a card that links to it. */
defineProps<{
  title: string
  description: string
  icon: string
  to: string
  /** Small facts under the description, like the loader and memory. */
  tags?: string[]
}>()
</script>

<template>
  <NuxtLink
    :to="to"
    class="flex gap-3 rounded-lg border border-default bg-elevated/40 p-4 transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-primary"
    data-e2e="start-choice"
  >
    <UIcon :name="icon" class="mt-0.5 size-5 shrink-0 text-primary" />
    <span class="min-w-0">
      <span class="block font-medium">{{ title }}</span>
      <span class="block text-sm text-muted">{{ description }}</span>
      <span v-if="tags?.length" class="mt-2 flex flex-wrap gap-1">
        <UBadge v-for="t in tags" :key="t" :label="t" color="neutral" variant="subtle" size="sm" />
      </span>
    </span>
  </NuxtLink>
</template>
