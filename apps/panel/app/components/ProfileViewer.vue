<script setup lang="ts">
/** One saved profile: a flame graph, time by mod, the busiest methods, ticks, and memory. */
import type { ProfileReport } from '#shared/profiles'

const props = defineProps<{ server: string; id: string }>()

const { data: report, error } = await useFetch<ProfileReport>(
  () => `/api/servers/${props.server}/profiles/${props.id}`,
)

const view = ref('flame')
const tree = ref<'all' | 'slow'>('all')
const highlight = ref<number | null>(null)
const search = ref('')

const views = [
  { label: 'Flame graph', value: 'flame', icon: 'i-lucide-flame' },
  { label: 'By mod', value: 'sources', icon: 'i-lucide-package' },
  { label: 'Methods', value: 'methods', icon: 'i-lucide-list' },
  { label: 'Ticks', value: 'ticks', icon: 'i-lucide-activity' },
  { label: 'Memory', value: 'memory', icon: 'i-lucide-memory-stick' },
]

const samples = computed(() => report.value?.samples || 1)
const pct = (n: number, of = samples.value) => {
  const p = (n / (of || 1)) * 100
  return p >= 10 ? `${p.toFixed(0)}%` : `${p.toFixed(1)}%`
}

const KIND: Record<string, string> = {
  game: 'Game',
  mod: 'Mod',
  plugin: 'Plugin',
  library: 'Library',
  java: 'Java',
  flytower: 'Flytower',
}
const sources = computed(() =>
  (report.value?.sources ?? [])
    .map((s, index) => ({ ...s, index }))
    .filter((s) => s.kind !== 'thread' && s.total > 0)
    .sort((a, b) => b.self - a.self || b.total - a.total),
)
const topSelf = computed(() => Math.max(1, ...sources.value.map((s) => s.self)))

const methods = computed(() =>
  (report.value?.methods ?? []).map((m) => {
    const f = report.value!.frames[m.frame]!
    return { ...m, name: f.name, source: report.value!.sources[f.source]?.name ?? '' }
  }),
)

function showSource(index: number) {
  highlight.value = highlight.value === index ? null : index
  view.value = 'flame'
}
const highlighted = computed(() =>
  highlight.value === null ? null : report.value?.sources[highlight.value],
)

const tickPoints = computed(() =>
  (report.value?.ticks.perSecond ?? []).map((s, i) => ({
    at: Math.round(report.value!.startedAt / 1000) + i,
    value: s.count ? s.max : null,
  })),
)
const meanPoints = computed(() =>
  (report.value?.ticks.perSecond ?? []).map((s, i) => ({
    at: Math.round(report.value!.startedAt / 1000) + i,
    value: s.count ? s.mean : null,
  })),
)
const ms = (v: number) => `${v.toFixed(v >= 10 ? 0 : 1)} ms`
</script>

<template>
  <div class="space-y-4">
    <UAlert
      v-if="error"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      title="Couldn't open this profile"
      :description="errorMessage(error)"
    />
    <template v-else-if="report">
      <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt class="text-muted">Recorded</dt>
          <dd>{{ formatWeekdayTime(report.startedAt) }}, {{ report.seconds }} s</dd>
        </div>
        <div>
          <dt class="text-muted">Ticks per second</dt>
          <dd class="tabular-nums">{{ report.ticks.tps }}</dd>
        </div>
        <div>
          <dt class="text-muted">Tick time</dt>
          <dd class="tabular-nums">
            {{ ms(report.ticks.mean) }} mean, {{ ms(report.ticks.max) }} longest
          </dd>
        </div>
        <div>
          <dt class="text-muted">Slow ticks</dt>
          <dd class="tabular-nums">{{ report.ticks.slow }} over {{ report.ticks.slowMs }} ms</dd>
        </div>
      </dl>

      <UTabs
        v-model="view"
        :items="views"
        :content="false"
        variant="link"
        :ui="{ list: 'overflow-x-auto overflow-y-hidden', trigger: 'shrink-0' }"
      />

      <div v-if="view === 'flame'" class="space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <div class="flex gap-1" role="group" aria-label="Which samples">
            <UButton
              size="xs"
              label="Everything"
              :color="tree === 'all' ? 'primary' : 'neutral'"
              :variant="tree === 'all' ? 'soft' : 'ghost'"
              :aria-pressed="tree === 'all'"
              @click="tree = 'all'"
            />
            <UButton
              size="xs"
              :label="`Slow ticks only`"
              :color="tree === 'slow' ? 'primary' : 'neutral'"
              :variant="tree === 'slow' ? 'soft' : 'ghost'"
              :aria-pressed="tree === 'slow'"
              @click="tree = 'slow'"
            />
          </div>
          <UInput
            v-model="search"
            size="xs"
            icon="i-lucide-search"
            placeholder="Find a method"
            class="w-48"
            aria-label="Find a method"
          />
          <UBadge
            v-if="highlighted"
            color="neutral"
            variant="subtle"
            class="cursor-pointer"
            trailing-icon="i-lucide-x"
            :label="highlighted.name"
            @click="highlight = null"
          />
        </div>
        <FlameGraph :report="report" :tree="tree" :highlight="highlight" :search="search" />
        <p v-if="report.truncated" class="text-xs text-muted">
          {{ pct(report.truncated) }} of stacks were cut short. Restart the server for full ones.
        </p>
      </div>

      <div v-else-if="view === 'sources'" class="space-y-1" data-e2e="profile-sources">
        <p class="text-sm text-muted">Where the time went. Click one to find it in the graph.</p>
        <button
          v-for="s in sources"
          :key="s.index"
          type="button"
          class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1.5 text-left hover:bg-elevated"
          @click="showSource(s.index)"
        >
          <span class="min-w-0">
            <span class="flex items-baseline gap-2">
              <span class="truncate font-medium">{{ s.name }}</span>
              <span class="text-xs text-muted">{{ KIND[s.kind] }}</span>
            </span>
            <span class="mt-1 block h-1.5 rounded-full bg-elevated">
              <span
                class="block h-full rounded-full bg-primary"
                :style="{ width: `${(s.self / topSelf) * 100}%` }"
              />
            </span>
          </span>
          <span class="text-right text-sm tabular-nums">
            {{ pct(s.self) }}
            <span class="block text-xs text-muted">{{ pct(s.total) }} on stack</span>
          </span>
        </button>
      </div>

      <div v-else-if="view === 'methods'" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="text-left text-muted">
            <tr>
              <th class="py-1 pr-3 font-normal">Method</th>
              <th class="py-1 pr-3 font-normal">From</th>
              <th class="py-1 pr-3 text-right font-normal">Self</th>
              <th class="py-1 text-right font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in methods" :key="m.frame" class="border-t border-default">
              <td class="max-w-0 truncate py-1 pr-3 font-mono text-xs" :title="m.name">
                {{ m.name }}
              </td>
              <td class="py-1 pr-3 whitespace-nowrap text-muted">{{ m.source }}</td>
              <td class="py-1 pr-3 text-right tabular-nums">{{ pct(m.self) }}</td>
              <td class="py-1 text-right tabular-nums">{{ pct(m.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="view === 'ticks'" class="grid gap-4 sm:grid-cols-2">
        <MetricChart
          label="Longest tick each second"
          :points="tickPoints"
          :format="ms"
          :target="{ value: 50, label: '50 ms: lag above this' }"
        />
        <MetricChart
          label="Mean tick each second"
          :points="meanPoints"
          :format="ms"
          :target="{ value: 50, label: '50 ms: lag above this' }"
        />
        <dl class="grid grid-cols-2 gap-3 text-sm sm:col-span-2 sm:grid-cols-4">
          <div>
            <dt class="text-muted">Ticks</dt>
            <dd class="tabular-nums">{{ report.ticks.count }}</dd>
          </div>
          <div>
            <dt class="text-muted">Median</dt>
            <dd class="tabular-nums">{{ ms(report.ticks.median) }}</dd>
          </div>
          <div>
            <dt class="text-muted">95th percentile</dt>
            <dd class="tabular-nums">{{ ms(report.ticks.p95) }}</dd>
          </div>
          <div>
            <dt class="text-muted">Server thread</dt>
            <dd class="truncate">{{ report.serverThread || 'Not seen' }}</dd>
          </div>
        </dl>
      </div>

      <div v-else class="grid gap-6 md:grid-cols-2">
        <section>
          <h3 class="text-sm font-medium">Garbage collection</h3>
          <p class="mt-1 text-sm text-muted tabular-nums">
            {{ report.gc.count }} pauses, {{ ms(report.gc.pauseMs) }} in all, longest
            {{ ms(report.gc.longestMs) }}
          </p>
          <ul class="mt-2 space-y-1 text-sm">
            <li v-for="c in report.gc.collectors" :key="c.name" class="flex justify-between gap-3">
              <span class="truncate">{{ c.name }}</span>
              <span class="text-muted tabular-nums">{{ c.count }} · {{ ms(c.pauseMs) }}</span>
            </li>
          </ul>
          <h3 class="mt-6 text-sm font-medium">Waiting on locks</h3>
          <p v-if="!report.locks.length" class="mt-1 text-sm text-muted">None over 10 ms.</p>
          <ul class="mt-2 space-y-1 text-sm">
            <li v-for="l in report.locks" :key="l.class" class="flex justify-between gap-3">
              <span class="truncate font-mono text-xs" :title="l.class">{{ l.class }}</span>
              <span class="text-muted tabular-nums">{{ l.count }} · {{ ms(l.ms) }}</span>
            </li>
          </ul>
        </section>
        <section>
          <h3 class="text-sm font-medium">Most allocated</h3>
          <p class="mt-1 text-sm text-muted">Estimated from samples.</p>
          <ul class="mt-2 space-y-1 text-sm">
            <li v-for="a in report.allocation" :key="a.class" class="flex justify-between gap-3">
              <span class="truncate font-mono text-xs" :title="a.class">{{ a.class }}</span>
              <span class="text-muted tabular-nums">{{ a.mb.toFixed(1) }} MB</span>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </div>
</template>
