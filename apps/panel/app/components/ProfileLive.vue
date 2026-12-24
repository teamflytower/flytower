<script setup lang="ts">
/** A recording as it runs (#423): tick times and what the server thread is busy with. */
import type { ProfileLive } from '#shared/profiles'

const props = defineProps<{ live: ProfileLive }>()

const KIND: Record<string, string> = {
  game: 'Game',
  mod: 'Mod',
  plugin: 'Plugin',
  library: 'Library',
  java: 'Java',
  flytower: 'Flytower',
}

/** Each report's longest tick, kept here while the recording runs. */
const history = ref<{ at: number; max: number }[]>([])
watch(
  () => props.live,
  (l) => {
    if (!l.ticks.count) return
    history.value = [
      ...history.value.slice(-299),
      { at: Date.now() / 1000, max: l.ticks.recentMaxMs },
    ]
  },
  { immediate: true },
)
const maxPoints = computed(() => history.value.map((h) => ({ at: h.at, value: h.max })))

const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`
const pct = (v: number) => (v >= 10 ? `${v.toFixed(0)}%` : `${v.toFixed(1)}%`)
</script>

<template>
  <div class="w-full space-y-4 pt-2" data-e2e="profile-live">
    <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <div>
        <dt class="text-muted">Ticks</dt>
        <dd class="tabular-nums">{{ live.ticks.count }}</dd>
      </div>
      <div>
        <dt class="text-muted">Mean tick</dt>
        <dd class="tabular-nums">{{ ms(live.ticks.meanMs) }}</dd>
      </div>
      <div>
        <dt class="text-muted">Longest</dt>
        <dd class="tabular-nums">{{ ms(live.ticks.maxMs) }}</dd>
      </div>
      <div>
        <dt class="text-muted">Over 50 ms</dt>
        <dd class="tabular-nums">{{ live.ticks.slow }}</dd>
      </div>
    </dl>

    <MetricChart
      v-if="history.length > 1"
      label="Longest tick"
      :points="maxPoints"
      :format="ms"
      :target="{ value: 50, label: '50 ms' }"
      since="Started"
    />

    <div v-if="live.sources.length" class="space-y-1">
      <p class="text-sm text-muted">Server thread so far</p>
      <div
        v-for="s in live.sources"
        :key="`${s.kind}:${s.name}`"
        class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-1 py-1"
      >
        <span class="min-w-0">
          <span class="flex items-baseline gap-2">
            <span class="truncate font-medium">{{ s.name }}</span>
            <span class="text-xs text-muted">{{ KIND[s.kind] ?? s.kind }}</span>
          </span>
          <span class="mt-1 block h-1.5 rounded-full bg-elevated">
            <span
              class="block h-full rounded-full bg-primary transition-[width] duration-500"
              :style="{ width: `${s.stack}%` }"
            />
          </span>
        </span>
        <span class="text-right text-sm tabular-nums">
          {{ pct(s.stack) }}
          <span class="block text-xs text-muted">{{ pct(s.self) }} itself</span>
        </span>
      </div>
    </div>
    <p v-else class="text-sm text-muted">Waiting for samples.</p>
  </div>
</template>
