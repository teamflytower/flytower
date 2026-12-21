<script setup lang="ts">
/** Where the new server wizard is: Start, Details, Review. */
defineProps<{ at: 0 | 1 | 2 }>()
const STEPS = ['Start', 'Details', 'Review']
</script>

<template>
  <ol class="flex flex-wrap gap-2 text-sm" aria-label="Steps">
    <li
      v-for="(s, i) in STEPS"
      :key="s"
      class="rounded-full px-3 py-0.5"
      :class="i === at ? 'bg-primary/15 text-primary' : 'bg-elevated text-muted'"
      :aria-current="i === at ? 'step' : undefined"
    >
      {{ i + 1 }} {{ s }}
    </li>
  </ol>
</template>
