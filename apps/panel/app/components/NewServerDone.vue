<script setup lang="ts">
/** After a new server is built: its address to share, and what most people do next. */
const props = defineProps<{ name: string }>()
const { data: server } = await useFetch<Server>(() => `/api/servers/${props.name}`, {
  server: false,
})

const next = computed(() => [
  {
    title: 'Who can join',
    description: 'Whitelist and operators.',
    icon: 'i-lucide-shield-check',
    to: `/servers/${props.name}/players`,
  },
  {
    title: 'Add content',
    description: 'Mods, plugins and datapacks.',
    icon: 'i-lucide-package-plus',
    to: `/servers/${props.name}/content`,
  },
  {
    title: 'Backups',
    description: 'Schedules and off-site copies.',
    icon: 'i-lucide-archive',
    to: `/servers/${props.name}/world#backups`,
  },
])
</script>

<template>
  <div class="space-y-5" data-e2e="new-server-done">
    <p v-if="server" class="flex flex-wrap items-center gap-2 text-sm">
      <span class="text-muted">Players join at</span>
      <CopyAddress :server="server" />
    </p>
    <div class="grid gap-3 sm:grid-cols-3">
      <NewServerChoice v-for="n in next" :key="n.to" v-bind="n" />
    </div>
    <UButton label="Go to server" icon="i-lucide-arrow-right" trailing :to="`/servers/${name}`" />
  </div>
</template>
