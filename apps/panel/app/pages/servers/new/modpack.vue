<script setup lang="ts">
import type { ModpackHit } from '@flytower/providers'

/** Start: pick a Modrinth modpack, or upload a `.mrpack`. It opens in the wizard. */
useHead({ title: 'New server from a modpack' })
const toast = useToast()

const query = ref('')
const debounced = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
watch(query, (q) => {
  clearTimeout(timer)
  timer = setTimeout(() => (debounced.value = q.trim()), 300)
})
const { data: hits, status } = await useFetch<ModpackHit[]>('/api/modpacks/search', {
  query: computed(() => ({ q: debounced.value })),
  default: () => [],
  server: false,
})

const busy = ref<string | null>(null)
async function choose(project: string) {
  busy.value = project
  try {
    const r = await $fetch<{ id: string }>('/api/modpacks', { method: 'POST', body: { project } })
    await navigateTo(`/servers/new/${r.id}`)
  } catch (err) {
    toast.add({ title: "Couldn't open the pack", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = null
  }
}

const fileInput = ref<HTMLInputElement | null>(null)
async function upload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (fileInput.value) fileInput.value.value = ''
  if (!file) return
  if (file.size > 100 * 2 ** 20) {
    toast.add({ title: 'That pack is too big', color: 'error' })
    return
  }
  busy.value = 'upload'
  try {
    const r = await $fetch<{ id: string }>('/api/modpacks/upload', {
      method: 'POST',
      body: file,
      headers: { 'x-file-name': encodeURIComponent(file.name) },
    })
    await navigateTo(`/servers/new/${r.id}`)
  } catch (err) {
    toast.add({ title: "Couldn't read the pack", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = null
  }
}

const downloads = (n: number) => new Intl.NumberFormat(undefined, { notation: 'compact' }).format(n)
</script>

<template>
  <UDashboardPanel id="new-server-modpack">
    <template #header>
      <UDashboardNavbar title="New server">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            variant="ghost"
            color="neutral"
            to="/servers/new"
            aria-label="Back to ways to start"
          />
        </template>
        <template #right><HelpButton /></template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl space-y-6">
        <NewServerSteps :at="0" />
        <h2 class="font-display text-2xl tracking-wide uppercase">Modpack</h2>
        <div class="flex flex-wrap gap-2">
          <UInput
            v-model="query"
            icon="i-lucide-search"
            placeholder="Search Modrinth"
            class="min-w-0 flex-1"
            :loading="status === 'pending'"
            autofocus
            data-e2e="modpack-search"
          />
          <UButton
            label="Upload .mrpack"
            icon="i-lucide-upload"
            color="neutral"
            variant="outline"
            :loading="busy === 'upload'"
            :disabled="!!busy"
            @click="fileInput?.click()"
          />
          <input
            ref="fileInput"
            type="file"
            accept=".mrpack"
            class="hidden"
            data-e2e="modpack-file"
            @change="upload"
          />
        </div>
        <p class="text-sm text-muted">
          Fabric, Quilt and NeoForge packs. Mods are checked against Modrinth.
        </p>

        <ul class="space-y-2" data-e2e="modpack-hits">
          <li
            v-for="h in hits"
            :key="h.projectId"
            class="flex items-center gap-3 rounded-lg border border-default bg-elevated/40 p-3"
          >
            <img
              v-if="h.iconUrl"
              :src="h.iconUrl"
              alt=""
              class="size-10 shrink-0 rounded-md"
              loading="lazy"
            />
            <UIcon v-else name="i-lucide-package" class="size-10 shrink-0 text-muted" />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{{ h.title }}</span>
              <span class="line-clamp-2 text-sm text-muted">{{ h.description }}</span>
              <span class="text-xs text-dimmed">{{ downloads(h.downloads) }} downloads</span>
            </span>
            <UButton
              label="Use"
              :loading="busy === h.projectId"
              :disabled="!!busy"
              @click="choose(h.projectId)"
            />
          </li>
          <li v-if="status === 'success' && !hits.length" class="text-sm text-muted">
            No packs found.
          </li>
        </ul>
      </div>
    </template>
  </UDashboardPanel>
</template>
