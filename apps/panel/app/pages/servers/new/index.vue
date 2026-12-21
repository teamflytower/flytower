<script setup lang="ts">
import type { StarterSummary } from '#shared/starters'

useHead({ title: 'New server' })

const { data: starters } = await useFetch<StarterSummary[]>('/api/starters', { default: () => [] })

const KIND = { vanilla: 'datapack', fabric: 'mod', paper: 'plugin' } as const
function tags(s: StarterSummary) {
  const out = [LOADERS[s.loader].label]
  if (s.memoryMb) out.push(`${s.memoryMb / 1024} GB`)
  if (s.content) out.push(`${s.content} ${KIND[s.loader]}${s.content === 1 ? '' : 's'}`)
  return out
}

/** The ways to start, each opening the wizard (or another page) at the right place. */
const others = [
  {
    title: 'Blank',
    description: 'Pick everything yourself.',
    icon: 'i-lucide-pencil-ruler',
    to: '/servers/new/blank',
  },
  {
    title: 'Import',
    description: 'A world, a server folder or a deleted server.',
    icon: 'i-lucide-folder-input',
    to: '/servers/import',
  },
  {
    title: 'From YAML',
    description: 'Paste a spec.',
    icon: 'i-lucide-file-code',
    to: '/servers/from-yaml',
  },
]
</script>

<template>
  <UDashboardPanel id="new-server-start">
    <template #header>
      <UDashboardNavbar title="New server">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            variant="ghost"
            color="neutral"
            to="/"
            aria-label="Back to servers"
          />
        </template>
        <template #right><HelpButton /></template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl space-y-6">
        <NewServerSteps :at="0" />
        <h2 class="font-display text-2xl tracking-wide uppercase">How do you want to start?</h2>
        <section v-if="starters.length" class="space-y-3" data-e2e="starters">
          <h3 class="text-sm font-medium text-muted">Starters</h3>
          <div class="grid gap-3 sm:grid-cols-2">
            <NewServerChoice
              v-for="s in starters"
              :key="s.id"
              :title="s.title"
              :description="s.description"
              :icon="s.icon"
              :tags="tags(s)"
              :to="`/servers/new/${s.id}`"
            />
          </div>
        </section>
        <section class="space-y-3">
          <h3 v-if="starters.length" class="text-sm font-medium text-muted">Other ways</h3>
          <div class="grid gap-3 sm:grid-cols-3">
            <NewServerChoice v-for="o in others" :key="o.to" v-bind="o" />
          </div>
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
