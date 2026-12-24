<script setup lang="ts">
/**
 * What the server's flytower-probe says right now: tick times, heap, garbage collection and
 * slow ticks, updated as each report arrives (every ten seconds, and each slow tick).
 */
import type { ProbeView } from '~~/server/utils/probe'

const props = defineProps<{ server: string }>()

const { data: view } = await useFetch<ProbeView>(() => `/api/servers/${props.server}/probe`)
useTopic<ProbeView>(
  () => `probe:${props.server}`,
  (v) => (view.value = v),
)

/** Each report's 10-second figures, kept here while the page is open. */
const history = ref<{ at: number; mean: number; max: number }[]>([])
watch(
  () => view.value?.summary,
  (s) => {
    if (!s) return
    const last = history.value.at(-1)
    if (last && Date.now() / 1000 - last.at < 5) return
    history.value = [
      ...history.value.slice(-179),
      { at: Date.now() / 1000, mean: s.windows['10s'].mean, max: s.windows['10s'].max },
    ]
  },
  { immediate: true },
)
const maxPoints = computed(() => history.value.map((h) => ({ at: h.at, value: h.max })))

const s = computed(() => view.value?.summary ?? null)
const worlds = computed(() => ((s.value?.worlds.length ?? 0) > 1 ? s.value!.worlds : []))
const spikes = computed(() => [...(view.value?.spikes ?? [])].reverse().slice(0, 5))

const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`
const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`
</script>

<template>
  <section v-if="s" class="space-y-4 rounded-lg border border-default p-4" data-e2e="probe-now">
    <div class="flex items-center gap-2">
      <span class="size-2 rounded-full bg-success" aria-hidden="true" />
      <h3 class="font-medium">Right now</h3>
    </div>
    <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <div>
        <dt class="text-muted">TPS</dt>
        <dd class="text-lg tabular-nums">{{ s.windows['10s'].tps }}</dd>
      </div>
      <div>
        <dt class="text-muted">Tick time</dt>
        <dd class="text-lg tabular-nums">{{ ms(s.windows['10s'].mean) }}</dd>
        <dd class="text-xs text-muted tabular-nums">
          {{ ms(s.windows['1m'].p95) }} slowest 1 in 20, last minute
        </dd>
      </div>
      <div>
        <dt class="text-muted">Java heap</dt>
        <dd class="text-lg tabular-nums">{{ gb(s.heap.usedMb) }}</dd>
        <dd class="text-xs text-muted tabular-nums">of {{ gb(s.heap.maxMb) }}</dd>
      </div>
      <div>
        <dt class="text-muted">Garbage collection</dt>
        <dd class="text-lg tabular-nums">{{ ms(s.gc.pauseMs) }}</dd>
        <dd class="text-xs text-muted tabular-nums">{{ s.gc.pauses }} pauses, last 10 s</dd>
      </div>
    </dl>

    <MetricChart
      v-if="history.length > 1"
      label="Longest tick, every 10 s"
      :points="maxPoints"
      :format="ms"
      :target="{ value: 50, label: '50 ms' }"
      since="Opened"
    />

    <div v-if="worlds.length" class="text-sm">
      <p class="mb-1 text-muted">Each world, last minute</p>
      <ul class="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <li v-for="w in worlds" :key="w.name" class="flex justify-between gap-3">
          <span class="truncate">{{ w.name }}</span>
          <span class="tabular-nums">{{ ms(w['1m'].mean) }}</span>
        </li>
      </ul>
    </div>

    <div v-if="spikes.length" class="text-sm">
      <p class="mb-1 text-muted">Slow ticks</p>
      <ul class="space-y-1">
        <li v-for="k in spikes" :key="k.at" class="flex justify-between gap-3">
          <span>{{ formatWeekdayTime(k.at) }}</span>
          <span class="tabular-nums">
            {{ ms(k.ms)
            }}<span v-if="k.gcMs" class="text-muted">, {{ ms(k.gcMs) }} collecting</span>
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
