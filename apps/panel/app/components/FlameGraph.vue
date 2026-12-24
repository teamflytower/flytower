<script setup lang="ts">
/**
 * A profile's call tree as a flame graph, root at the top: each bar is a method, as wide as
 * the share of samples it was on the stack for, with what it called beneath it. Click a bar to
 * zoom in on it, and a bar above to zoom back out. Bars too thin to see aren't drawn.
 */
import type { ProfileReport } from '#shared/profiles'

const props = defineProps<{
  report: ProfileReport
  tree: 'all' | 'slow'
  /** A source to pick out; the rest fade. */
  highlight?: number | null
  /** Text to pick out in method names. */
  search?: string
}>()

const ROW = 20
const t = computed(() => props.report.trees[props.tree])
const kids = computed(() => {
  const out: number[][] = t.value.frame.map(() => [])
  t.value.parent.forEach((p, i) => i > 0 && out[p]!.push(i))
  return out
})

const focus = ref(0)
watch(t, () => (focus.value = 0))

const box = ref<HTMLElement>()
const width = ref(800)
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([e]) => (width.value = Math.max(200, e!.contentRect.width)))
  if (box.value) observer.observe(box.value)
})
onBeforeUnmount(() => observer?.disconnect())

interface Bar {
  node: number
  depth: number
  left: number
  width: number
  above: boolean
}

/** The focused node's ancestors at full width, then everything under it, laid out by share. */
const bars = computed<Bar[]>(() => {
  const out: Bar[] = []
  const chain: number[] = []
  for (let n = focus.value; n > 0; n = t.value.parent[n]!) chain.unshift(n)
  chain.forEach((n, depth) =>
    out.push({ node: n, depth, left: 0, width: 1, above: n !== focus.value }),
  )
  const base = chain.length - (focus.value === 0 ? 0 : 1)
  const minWidth = 1.5 / width.value
  const total = t.value.total[focus.value] || 1
  const walk = (node: number, depth: number, left: number) => {
    let x = left
    for (const k of kids.value[node]!) {
      const w = t.value.total[k]! / total
      if (w < minWidth) break
      out.push({ node: k, depth, left: x, width: w, above: false })
      if (depth < 400) walk(k, depth + 1, x)
      x += w
    }
  }
  walk(focus.value, base + (focus.value === 0 ? 0 : 1), 0)
  return out
})
const height = computed(() => (Math.max(0, ...bars.value.map((b) => b.depth)) + 1) * ROW)

const frameOf = (node: number) => props.report.frames[t.value.frame[node]!] ?? null
const sourceOf = (node: number) => {
  const f = frameOf(node)
  return f ? props.report.sources[f.source] : undefined
}

/** `net.minecraft.server.level.ServerLevel.tick` as `ServerLevel.tick`. */
function short(name: string) {
  const parts = name.split('.')
  return parts.length > 2 ? parts.slice(-2).join('.') : name
}

function hue(text: string) {
  let h = 0
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

/** Minecraft warm, Java grey, each mod or plugin its own colour. */
function colour(node: number) {
  const s = sourceOf(node)
  if (!s) return 'hsl(0 0% 70%)'
  switch (s.kind) {
    case 'game':
      return `hsl(${25 + (hue(s.name) % 20)} 80% 62%)`
    case 'java':
      return 'hsl(220 8% 68%)'
    case 'library':
      return 'hsl(200 25% 70%)'
    case 'thread':
      return 'hsl(220 10% 80%)'
    case 'flytower':
      return 'hsl(150 45% 60%)'
    default:
      return `hsl(${(hue(s.name) % 240) + 90} 60% 62%)`
  }
}

const needle = computed(() => props.search?.trim().toLowerCase() ?? '')
function faded(node: number) {
  const f = frameOf(node)
  if (props.highlight != null && f?.source !== props.highlight) return true
  return !!needle.value && !f?.name.toLowerCase().includes(needle.value)
}

const rootTotal = computed(() => t.value.total[0] || 1)
const pct = (n: number) => {
  const p = (n / rootTotal.value) * 100
  return p >= 10 ? `${p.toFixed(0)}%` : `${p.toFixed(1)}%`
}

const hover = ref<number | null>(null)
const shown = computed(() => hover.value ?? (focus.value > 0 ? focus.value : null))
function describe(node: number) {
  const f = frameOf(node)
  return {
    name: f?.name ?? 'All',
    source: sourceOf(node)?.name ?? '',
    total: pct(t.value.total[node]!),
    self: pct(t.value.self[node]!),
  }
}
function label(b: Bar) {
  const d = describe(b.node)
  return `${d.name}, ${d.source}: ${d.total} of samples, ${d.self} itself`
}

function pick(b: Bar) {
  focus.value =
    b.node === focus.value ? (t.value.parent[b.node]! > 0 ? t.value.parent[b.node]! : 0) : b.node
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <UButton
        v-if="focus > 0"
        size="xs"
        color="neutral"
        variant="outline"
        icon="i-lucide-zoom-out"
        label="Show all"
        @click="focus = 0"
      />
      <template v-if="shown !== null">
        <span class="min-w-0 truncate font-mono text-xs" :title="describe(shown).name">{{
          describe(shown).name
        }}</span>
        <span class="text-muted">{{ describe(shown).source }}</span>
        <span class="text-muted tabular-nums"
          >{{ describe(shown).total }} total · {{ describe(shown).self }} self</span
        >
      </template>
      <span v-else class="text-muted">Click a bar to zoom in.</span>
    </div>
    <p v-if="t.total[0] === 0" class="py-8 text-center text-sm text-muted">
      {{ tree === 'slow' ? 'No slow ticks while recording.' : 'No samples.' }}
    </p>
    <div
      v-else
      class="max-h-[60vh] overflow-x-hidden overflow-y-auto rounded-md border border-default"
    >
      <div
        ref="box"
        class="relative w-full"
        :style="{ height: `${height}px` }"
        role="group"
        aria-label="Flame graph"
        data-e2e="flame-graph"
        @pointerleave="hover = null"
      >
        <button
          v-for="b in bars"
          :key="b.node"
          type="button"
          class="absolute truncate border-r border-b border-[var(--ui-bg)] px-1 text-left font-mono text-[11px] leading-[19px] text-neutral-900 transition-opacity hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[var(--ui-primary)]"
          :class="{ 'opacity-25': faded(b.node), 'opacity-60': b.above && !faded(b.node) }"
          :style="{
            left: `${b.left * 100}%`,
            width: `${b.width * 100}%`,
            top: `${b.depth * ROW}px`,
            height: `${ROW}px`,
            background: colour(b.node),
          }"
          :aria-label="label(b)"
          @pointerenter="hover = b.node"
          @focus="hover = b.node"
          @click="pick(b)"
        >
          {{ b.width * width > 40 ? short(describe(b.node).name) : '' }}
        </button>
      </div>
    </div>
  </div>
</template>
