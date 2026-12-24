<script setup lang="ts">
const { server, refresh } = useServerContext()
const can = useCan()
const toast = useToast()
const saving = ref(false)

interface ProbeView {
  live: boolean
  reason: string | null
  summary: { windows: Record<'1m', { tps: number; mean: number }> } | null
}

const { data: probe, refresh: refreshProbe } = await useFetch<ProbeView>(
  () => `/api/servers/${server.value?.name}/probe` as string,
  { immediate: !!server.value, watch: [() => server.value?.name] },
)

async function set(on: boolean) {
  if (!server.value) return
  saving.value = true
  try {
    await $fetch(`/api/servers/${server.value.name}/probe` as string, {
      method: 'PATCH',
      body: { on },
    })
    await Promise.all([refresh(), refreshProbe()])
  } catch (err) {
    toast.add({ title: "Couldn't save that", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = false
  }
}

const status = computed(() => {
  const p = probe.value
  if (!p) return ''
  if (p.live && p.summary) {
    const m = p.summary.windows['1m']
    return `Running: ${m.tps} TPS, ${m.mean} ms a tick`
  }
  return `Using tick query: ${p.reason ?? 'no report'}`
})
</script>

<template>
  <section v-if="server" class="rounded-lg border border-default p-5">
    <div class="flex items-center justify-between gap-3">
      <h2 class="font-display text-lg tracking-wide uppercase">Tick timing</h2>
      <UButton
        v-if="server.probe && can('server.profile', server.name)"
        label="Open the profiler"
        icon="i-lucide-flame"
        color="neutral"
        variant="outline"
        size="sm"
        :to="{ query: { profiler: '' } }"
        data-e2e="open-profiler"
      />
    </div>
    <p class="mt-1 text-sm text-muted">Times every tick, not one a minute.</p>
    <USwitch
      class="mt-4"
      :model-value="server.probe"
      :loading="saving"
      :disabled="saving"
      label="Time every tick"
      description="From the next restart. Minecraft 26.1 and later."
      data-e2e="tick-probe"
      @update:model-value="(v: boolean) => set(v)"
    />
    <p v-if="status" class="mt-3 text-sm text-muted" data-e2e="tick-probe-status">{{ status }}</p>
  </section>
</template>
