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

// Lag alerts (#422): the form keeps its own copy until saved.
const lag = reactive({ on: true, tickMs: 50, spikeMs: 1000 })
watch(
  () => server.value?.lagAlerts,
  (v) => v && Object.assign(lag, v),
  { immediate: true },
)
const lagChanged = computed(() => {
  const v = server.value?.lagAlerts
  return !!v && (v.on !== lag.on || v.tickMs !== lag.tickMs || v.spikeMs !== lag.spikeMs)
})
const savingLag = ref(false)
async function saveLag(on = lag.on) {
  if (!server.value) return
  savingLag.value = true
  try {
    await $fetch(`/api/servers/${server.value.name}/lag-alerts` as string, {
      method: 'PATCH',
      body: { ...lag, on },
    })
    await refresh()
    toast.add({ title: 'Saved', color: 'success' })
  } catch (err) {
    toast.add({ title: "Couldn't save that", description: errorMessage(err), color: 'error' })
  } finally {
    savingLag.value = false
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

    <div v-if="server.probe" class="mt-5 border-t border-default pt-4" data-e2e="lag-alerts">
      <USwitch
        :model-value="lag.on"
        :loading="savingLag"
        :disabled="savingLag"
        label="Lag alerts"
        description="Sent to channels that pick lag."
        @update:model-value="(v: boolean) => saveLag(v)"
      />
      <form v-if="lag.on" class="mt-3 flex flex-wrap items-end gap-3" @submit.prevent="saveLag()">
        <UFormField label="Lagging over" hint="ms" description="Slowest 1 in 20 ticks">
          <UInputNumber v-model="lag.tickMs" :min="20" :max="1000" :step="10" class="w-32" />
        </UFormField>
        <UFormField label="Frozen over" hint="ms" description="One tick">
          <UInputNumber v-model="lag.spikeMs" :min="100" :max="60000" :step="100" class="w-32" />
        </UFormField>
        <UButton
          v-if="lagChanged"
          type="submit"
          label="Save"
          :loading="savingLag"
          data-e2e="lag-alerts-save"
        />
      </form>
    </div>
  </section>
</template>
