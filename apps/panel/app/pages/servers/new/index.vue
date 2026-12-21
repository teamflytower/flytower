<script setup lang="ts">
useHead({ title: 'New server' })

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
        <div class="grid gap-3 sm:grid-cols-2">
          <NewServerChoice v-for="o in others" :key="o.to" v-bind="o" />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
