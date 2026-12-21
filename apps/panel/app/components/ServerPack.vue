<script setup lang="ts">
/** The Modrinth modpack a server follows, with its update when one is out. */
const props = defineProps<{ server: string }>()
const emit = defineEmits<{ applied: [] }>()
const toast = useToast()
const can = useCan()

interface PackStatus {
  modrinth: string
  version: string
  title: string
  versionNumber: string
  update: { from: string; to: string } | null
}
const { data, refresh } = await useFetch<{ pack: PackStatus | null }>(
  () => `/api/servers/${props.server}/modpack`,
  { server: false },
)
const pack = computed(() => data.value?.pack ?? null)

const change = ref<{ propose: (spec: unknown, o: { title: string }) => Promise<void> }>()
const preparing = ref(false)
async function update() {
  preparing.value = true
  try {
    const r = await $fetch<
      { ok: true; spec: unknown; title: string; to: string } | { ok: false; message: string }
    >(`/api/servers/${props.server}/modpack/update` as string, { method: 'POST' })
    if (!r.ok) {
      toast.add({ title: r.message, color: 'neutral' })
      return
    }
    await change.value?.propose(r.spec, { title: `Update ${r.title} to ${r.to}` })
  } catch (err) {
    toast.add({ title: "Couldn't get the update", description: errorMessage(err), color: 'error' })
  } finally {
    preparing.value = false
  }
}

async function applied() {
  await refresh()
  emit('applied')
}
</script>

<template>
  <div
    v-if="pack"
    class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-default px-4 py-3"
    data-e2e="server-pack"
  >
    <span class="flex min-w-0 items-center gap-3">
      <UIcon name="i-lucide-package" class="size-5 shrink-0 text-primary" />
      <span class="min-w-0">
        <span class="block font-medium">{{ pack.title }}</span>
        <span class="block text-sm text-muted">
          Modpack, version {{ pack.versionNumber
          }}<template v-if="pack.update"> · {{ pack.update.to }} is out</template>
        </span>
      </span>
    </span>
    <UButton
      v-if="pack.update && can('content.manage', server)"
      :label="`Update to ${pack.update.to}`"
      icon="i-lucide-arrow-up-circle"
      :loading="preparing"
      data-e2e="update-pack"
      @click="update"
    />
    <SpecChange ref="change" :server="server" @applied="applied" />
  </div>
</template>
