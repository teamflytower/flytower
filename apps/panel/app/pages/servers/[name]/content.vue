<script setup lang="ts">
type Kind = 'mod' | 'plugin' | 'datapack'
interface Item {
  source: 'modrinth' | 'hangar' | 'url' | 'vanillatweaks'
  projectId: string
  slug: string
  title: string
  versionNumber: string
  kind: Kind
  path: string
  asked: boolean
  enabled: boolean
  requiredBy: string[]
  page: string | null
}
type Wanted = (
  | { modrinth: string; version?: string; kind?: Kind }
  | { hangar: string; version?: string; kind?: 'plugin' }
  | { url: string; kind: Kind }
  | { vanillatweaks: string; tweak?: 'datapack' | 'crafting' }
) & { enabled?: boolean }
interface Listing {
  accepts: Kind[]
  items: Item[]
  pending: Wanted[]
  unmanaged: { path: string; kind: Kind; disabled?: true }[]
}
interface Hit {
  source: 'modrinth' | 'hangar'
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  iconUrl: string | null
  downloads: number
  kind: Kind
  serverSide: 'required' | 'optional' | 'unsupported' | 'unknown'
  installed: boolean
}
interface Update {
  label: string
  from?: string
  to?: string
}

const { server } = useServerContext()
const name = computed(() => server.value?.name ?? '')
const toast = useToast()

const { data, refresh } = await useFetch<Listing>(() => `/api/servers/${name.value}/content`)
const {
  data: updates,
  refresh: refreshUpdates,
  status: updatesStatus,
  error: updatesError,
} = await useFetch<{ updates: Update[] }>(() => `/api/servers/${name.value}/content/updates`, {
  server: false,
  lazy: true,
})
// The background check's last result, shown until (or if) the fresh check above answers.
const live = useLiveUpdates()
const stored = computed(() => live.value?.servers[name.value])
const updateList = computed<Update[]>(
  () => updates.value?.updates ?? stored.value?.content?.summary?.updates ?? [],
)
const updateFor = (title: string) => updateList.value.find((u) => u.label === title)
const checkFailed = computed(() => {
  if (updatesStatus.value === 'pending' || updates.value) return null
  const e = updatesError.value ? errorMessage(updatesError.value) : stored.value?.content?.error
  return e ? e.replace(/\.$/, '') : null
})
const lastChecked = computed(() => stored.value?.content?.checkedAt ?? null)
/** A newer Minecraft, mentioned only: changing version stays a choice in Settings. */
const minecraft = computed(() => {
  const m = stored.value?.minecraft?.summary
  return m?.newest && m.current === server.value?.mcVersion ? m : null
})
const missingOpen = ref(false)

const KIND_LABEL: Record<Kind, string> = { mod: 'Mod', plugin: 'Plugin', datapack: 'Datapack' }

// Changes go through a plan the person reviews.
const change = ref<{
  propose: (spec: unknown, o: { title: string; upgrade?: true | string[] }) => Promise<void>
} | null>(null)

/** Runs a change, saying so when it can't even get as far as a plan. */
async function changing(what: string, fn: () => Promise<void>) {
  try {
    await fn()
  } catch (err) {
    toast.add({ title: `Couldn't ${what}`, description: errorMessage(err), color: 'error' })
  }
}

async function currentSpec() {
  return (
    await $fetch<{ spec: { content: Wanted[] } & Record<string, unknown> }>(
      `/api/servers/${name.value}/spec` as string,
    )
  ).spec
}

const add = (hit: Hit) =>
  changing(`add ${hit.title}`, async () => {
    const spec = await currentSpec()
    spec.content = [
      ...spec.content,
      hit.source === 'hangar' ? { hangar: hit.slug } : { modrinth: hit.slug, kind: hit.kind },
    ]
    addOpen.value = false
    await change.value?.propose(spec, { title: `Add ${hit.title}` })
  })

/** Whether a spec entry is the one that asked for an installed item. */
function matches(c: Wanted, item: Item) {
  if ('modrinth' in c) return c.modrinth === item.slug || c.modrinth === item.projectId
  if ('hangar' in c) {
    const slug = c.hangar.slice(c.hangar.lastIndexOf('/') + 1).toLowerCase()
    return item.source === 'hangar' && slug === item.slug.toLowerCase()
  }
  if ('vanillatweaks' in c) {
    return (
      `${c.tweak ?? 'datapack'}:${c.vanillatweaks}`.toLowerCase() === item.projectId.toLowerCase()
    )
  }
  return c.url === item.projectId
}

const remove = (item: Item) => changing(`remove ${item.title}`, () => removeItem(item))
async function removeItem(item: Item) {
  const spec = await currentSpec()
  spec.content = spec.content.filter((c) => !matches(c, item))
  await change.value?.propose(spec, { title: `Remove ${item.title}` })
}

/**
 * Switches items on or off, as the Modrinth app does: the file stays, renamed so the server
 * skips it. It goes through a plan like any other change.
 */
const setEnabled = (items: Item[], on: boolean) => {
  const what = items.length === 1 ? items[0]!.title : `${items.length} items`
  return changing(`switch ${on ? 'on' : 'off'} ${what}`, async () => {
    const spec = await currentSpec()
    spec.content = spec.content.map((c) => {
      if (!items.some((i) => matches(c, i))) return c
      const rest = { ...c }
      delete rest.enabled
      return on ? rest : { ...rest, enabled: false }
    })
    await change.value?.propose(spec, { title: `Switch ${on ? 'on' : 'off'} ${what}` })
  })
}

// Showing and picking rows.
const show = ref<'all' | 'on' | 'off'>('all')
const anyOff = computed(() => data.value?.items.some((i) => !i.enabled) ?? false)
watch(anyOff, (o) => {
  if (!o) show.value = 'all'
})
const shown = computed(() =>
  (data.value?.items ?? []).filter((i) =>
    show.value === 'all' ? true : show.value === 'on' ? i.enabled : !i.enabled,
  ),
)
const showItems = computed(() => {
  const items = data.value?.items ?? []
  const off = items.filter((i) => !i.enabled).length
  return [
    { label: `All (${items.length})`, value: 'all' },
    { label: `On (${items.length - off})`, value: 'on' },
    { label: `Off (${off})`, value: 'off' },
  ]
})
/** Picked rows, by path, for switching several at once (say, halving to find a bad mod). */
const picked = ref(new Set<string>())
const pickable = computed(() => shown.value.filter((i) => i.asked))
const pickedItems = computed(() =>
  (data.value?.items ?? []).filter((i) => i.asked && picked.value.has(i.path)),
)
const allPicked = computed<boolean | 'indeterminate'>(() =>
  !pickedItems.value.length
    ? false
    : pickable.value.every((i) => picked.value.has(i.path))
      ? true
      : 'indeterminate',
)
function pick(item: Item, on: boolean) {
  const next = new Set(picked.value)
  if (on) next.add(item.path)
  else next.delete(item.path)
  picked.value = next
}
function pickAll(on: boolean) {
  picked.value = new Set(on ? pickable.value.map((i) => i.path) : [])
}
const switchPicked = async (on: boolean) => {
  const items = pickedItems.value.filter((i) => i.enabled !== on)
  if (items.length) await setEnabled(items, on)
}
/** What a dependency's switch says: it follows whatever needs it. */
const followsText = (item: Item) =>
  `Switched ${item.enabled ? 'on' : 'off'} with ${item.requiredBy.join(', ') || 'another item'}`

const update = (item?: Item) =>
  changing(item ? `update ${item.title}` : 'update everything', async () => {
    await change.value?.propose(null, {
      title: item ? `Update ${item.title}` : 'Update everything',
      upgrade: item ? [item.projectId] : true,
    })
  })

const copy = useCopy()
/** An item's actions, for its ⋯ button and its right-click menu (#106). */
const itemMenu = (item: Item) =>
  contentActions({
    item,
    updateTo: updateFor(item.title)?.to ?? null,
    update: () => void update(item),
    remove: () => void remove(item),
    toggle: (on) => void setEnabled([item], on),
    copy: (text, what) => void copy(text, what),
    openInNewTab: (url) => void window.open(url, '_blank', 'noopener'),
  })

function applied() {
  picked.value = new Set()
  refresh()
  refreshUpdates()
}

// Search.
const addOpen = ref(false)
const kind = ref<Kind>('mod')
const query = ref('')
const hits = ref<Hit[]>([])
const total = ref(0)
const searching = ref(false)
const searchError = ref('')
let timer: ReturnType<typeof setTimeout> | undefined

const source = ref<'modrinth' | 'hangar'>('modrinth')
/** Client-only mods usually do nothing on a server, but some server mods need one. */
const clientOnly = ref(false)
const canShowClientOnly = computed(
  () => kind.value !== 'datapack' && sourceName.value === 'Modrinth',
)
const sourceItems = [
  { label: 'Modrinth', value: 'modrinth' },
  { label: 'Hangar', value: 'hangar' },
]
const sourceName = computed(() =>
  kind.value === 'plugin' && source.value === 'hangar' ? 'Hangar' : 'Modrinth',
)

const kindTabs = computed(() =>
  (data.value?.accepts ?? ['datapack']).map((k) => ({
    label: { mod: 'Mods', plugin: 'Plugins', datapack: 'Datapacks' }[k],
    value: k,
  })),
)

/** Counts searches, so a slow answer to an older one can't replace newer results. */
let searchId = 0
async function search() {
  const mine = ++searchId
  searching.value = true
  searchError.value = ''
  try {
    const r = await $fetch<{ hits: Hit[]; total: number }>(
      `/api/servers/${name.value}/content/search` as string,
      {
        query: {
          kind: kind.value,
          q: query.value,
          source: kind.value === 'plugin' ? source.value : 'modrinth',
          clientOnly: canShowClientOnly.value && clientOnly.value ? 'true' : 'false',
        },
      },
    )
    if (mine !== searchId) return
    hits.value = r.hits
    total.value = r.total
  } catch (err) {
    if (mine !== searchId) return
    searchError.value = errorMessage(err)
    hits.value = []
  } finally {
    if (mine === searchId) searching.value = false
  }
}
watch([query, kind, source, clientOnly], () => {
  clearTimeout(timer)
  timer = setTimeout(search, 350)
})
watch(addOpen, (o) => {
  if (!o) return
  if (!data.value?.accepts.includes(kind.value)) kind.value = data.value?.accepts[0] ?? 'datapack'
  search()
})
onBeforeUnmount(() => clearTimeout(timer))

function count(n: number) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n)
}
const pendingLabel = (w: Wanted) =>
  'modrinth' in w
    ? w.modrinth
    : 'hangar' in w
      ? w.hangar
      : 'vanillatweaks' in w
        ? w.vanillatweaks
        : w.url

// Vanilla Tweaks: tick packs by category, then review.
interface VtPack {
  name: string
  display: string
  description: string
  version: string
}
interface VtCategory {
  name: string
  packs: VtPack[]
}
const vtOpen = ref(false)
const vtTab = ref<'datapack' | 'crafting'>('datapack')
const vtFilter = ref('')
const vtPicked = ref(new Set<string>())
const {
  data: vt,
  error: vtError,
  status: vtStatus,
  execute: loadVt,
} = useFetch<{ version: string; datapacks: VtCategory[]; crafting: VtCategory[] }>(
  () => `/api/servers/${name.value}/content/vanillatweaks`,
  { immediate: false, server: false },
)
const vtKey = (tweak: string, category: string, pack: string) => `${tweak}:${category}/${pack}`
watch(vtOpen, async (o) => {
  if (!o) return
  if (!vt.value) loadVt()
  await changing('read which packs are installed', async () => {
    const spec = await currentSpec()
    vtPicked.value = new Set(
      spec.content.flatMap((c) =>
        'vanillatweaks' in c ? [`${c.tweak ?? 'datapack'}:${c.vanillatweaks}`] : [],
      ),
    )
  })
})
const vtCategories = computed(() => {
  const list = (vtTab.value === 'crafting' ? vt.value?.crafting : vt.value?.datapacks) ?? []
  const q = vtFilter.value.trim().toLowerCase()
  return list
    .map((c) => ({
      ...c,
      packs: q
        ? c.packs.filter(
            (p) => p.display.toLowerCase().includes(q) || p.description.toLowerCase().includes(q),
          )
        : c.packs,
    }))
    .filter((c) => c.packs.length)
})
function toggleVt(key: string, on: boolean) {
  const next = new Set(vtPicked.value)
  if (on) next.add(key)
  else next.delete(key)
  vtPicked.value = next
}
const reviewVt = () => changing('review the Vanilla Tweaks', reviewVtPacks)
async function reviewVtPacks() {
  const spec = await currentSpec()
  const others = spec.content.filter((c) => !('vanillatweaks' in c))
  const picked: Wanted[] = [...vtPicked.value].map((key) => {
    const [tweak, pack] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
    return tweak === 'crafting'
      ? { vanillatweaks: pack, tweak: 'crafting' }
      : { vanillatweaks: pack }
  })
  spec.content = [...others, ...picked]
  vtOpen.value = false
  await change.value?.propose(spec, { title: 'Vanilla Tweaks' })
}

/** "a", "a and b", "a, b and c". */
const andList = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`
const pendingTitle = computed(() => {
  const n = data.value?.pending.length ?? 0
  return n === 1 ? "1 item isn't installed yet" : `${n} items aren't installed yet`
})
const pendingText = computed(() => {
  const names = (data.value?.pending ?? []).map(pendingLabel)
  return `The spec lists ${andList(names)}, but ${names.length === 1 ? "it hasn't" : "they haven't"} been installed. Review the plan to install ${names.length === 1 ? 'it' : 'them'}.`
})
</script>

<template>
  <div v-if="server" class="mx-auto w-full max-w-5xl space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="text-sm text-muted">
        {{
          server.loader === 'paper'
            ? `Plugins and datapacks from Modrinth, matched to Paper and Minecraft ${server.mcVersion}.`
            : server.loader !== 'fabric'
              ? 'Datapacks from Modrinth, kept in the world folder.'
              : `Mods and datapacks from Modrinth, matched to Fabric and Minecraft ${server.mcVersion}.`
        }}
      </p>
      <div class="flex gap-2">
        <UButton
          v-if="updateList.length"
          :label="`Update ${updateList.length}`"
          icon="i-lucide-arrow-up-circle"
          color="neutral"
          variant="outline"
          @click="update()"
        />
        <UButton
          label="Vanilla Tweaks"
          icon="i-lucide-sparkles"
          data-doc="content.vanilla-tweaks"
          color="neutral"
          variant="outline"
          @click="vtOpen = true"
        />
        <UButton
          label="Add content"
          icon="i-lucide-plus"
          data-doc="content.add"
          @click="addOpen = true"
        />
      </div>
    </div>

    <UAlert
      v-if="data?.pending.length"
      color="primary"
      variant="subtle"
      icon="i-lucide-package"
      :title="pendingTitle"
      :description="pendingText"
      :actions="[
        {
          label: 'Review and install',
          variant: 'outline',
          onClick: () => change?.propose(null, { title: 'Install content' }),
        },
      ]"
    />

    <div
      v-if="data?.items.length && (anyOff || pickedItems.length)"
      class="flex flex-wrap items-center justify-between gap-2"
    >
      <UTabs
        v-if="anyOff"
        v-model="show"
        :items="showItems"
        :content="false"
        size="sm"
        aria-label="Show"
        data-e2e="content-filter"
      />
      <div v-if="pickedItems.length" class="flex items-center gap-2" data-e2e="content-bulk">
        <span class="text-sm text-muted">{{ pickedItems.length }} picked</span>
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-toggle-left"
          label="Switch off"
          :disabled="!pickedItems.some((i) => i.enabled)"
          @click="switchPicked(false)"
        />
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-toggle-right"
          label="Switch on"
          :disabled="!pickedItems.some((i) => !i.enabled)"
          @click="switchPicked(true)"
        />
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          label="Clear"
          @click="picked = new Set()"
        />
      </div>
    </div>

    <div v-if="data?.items.length" class="overflow-x-auto rounded-md border border-default">
      <table class="w-full text-sm">
        <thead class="bg-elevated/50 text-left text-xs text-muted">
          <tr>
            <th class="w-8 py-2 pl-3">
              <UCheckbox
                :model-value="allPicked"
                :disabled="!pickable.length"
                aria-label="Pick every row"
                @update:model-value="(v) => pickAll(v === true)"
              />
            </th>
            <th class="w-12 py-2 pl-1"><span class="sr-only">On</span></th>
            <th class="px-3 py-2 font-medium">Name</th>
            <th class="px-3 py-2 font-medium">Version</th>
            <th class="hidden px-3 py-2 font-medium sm:table-cell">Kind</th>
            <th class="px-3 py-2"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <ActionTarget
            v-for="item in shown"
            :key="item.path"
            as="tr"
            :items="itemMenu(item)"
            :label="item.title"
            :data-e2e="item.enabled ? undefined : 'content-off'"
          >
            <td class="py-2 pl-3">
              <UCheckbox
                v-if="item.asked"
                :model-value="picked.has(item.path)"
                :aria-label="`Pick ${item.title}`"
                @update:model-value="(v) => pick(item, v === true)"
              />
            </td>
            <td class="py-2 pl-1">
              <UTooltip v-if="!item.asked" :text="followsText(item)">
                <USwitch
                  :model-value="item.enabled"
                  size="sm"
                  disabled
                  :aria-label="followsText(item)"
                />
              </UTooltip>
              <USwitch
                v-else
                :model-value="item.enabled"
                size="sm"
                :aria-label="`${item.title} is ${item.enabled ? 'on' : 'off'}`"
                @update:model-value="(v) => setEnabled([item], v)"
              />
            </td>
            <td class="px-3 py-2" :class="{ 'opacity-60': !item.enabled }">
              <p class="font-medium">
                {{ item.title }}
                <UBadge
                  v-if="!item.enabled"
                  class="ml-1 align-middle"
                  size="sm"
                  color="neutral"
                  variant="subtle"
                  label="Disabled"
                />
              </p>
              <p v-if="!item.asked" class="text-xs text-dimmed">
                Needed by {{ item.requiredBy.join(', ') || 'another item' }}
              </p>
            </td>
            <td class="px-3 py-2 font-mono text-xs" :class="{ 'opacity-60': !item.enabled }">
              {{ item.versionNumber }}
              <UBadge
                v-if="updateFor(item.title)"
                class="ml-1 font-sans"
                size="sm"
                color="info"
                variant="subtle"
                :label="`${updateFor(item.title)!.to} available`"
              />
            </td>
            <td
              class="hidden px-3 py-2 text-muted sm:table-cell"
              :class="{ 'opacity-60': !item.enabled }"
            >
              {{ KIND_LABEL[item.kind] }}
            </td>
            <td class="px-3 py-2 text-right whitespace-nowrap">
              <UButton
                v-if="updateFor(item.title)"
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-arrow-up"
                :aria-label="`Update ${item.title}`"
                @click="update(item)"
              />
              <ActionMenuButton :items="itemMenu(item)" :label="item.title" />
            </td>
          </ActionTarget>
        </tbody>
      </table>
    </div>
    <UEmpty
      v-else-if="data && !data.pending.length"
      icon="i-lucide-package"
      title="Nothing installed yet"
      :description="
        server.loader === 'paper'
          ? 'Add plugins for tools, protection or new things to do.'
          : server.loader !== 'fabric'
            ? 'Add a datapack to change how the world plays.'
            : 'Add mods for performance, tools or new things to do.'
      "
    />
    <p v-if="updatesStatus === 'pending'" class="text-xs text-dimmed">Checking for updates…</p>
    <p v-else-if="checkFailed" class="text-xs text-dimmed" data-e2e="content-check-failed">
      Couldn't check for updates: {{ checkFailed }}.
      <template v-if="lastChecked"
        >Showing what was found {{ formatDateTime(lastChecked) }}.</template
      >
    </p>

    <div
      v-if="minecraft"
      class="rounded-md border border-default px-4 py-3 text-sm"
      data-e2e="minecraft-update"
    >
      <p v-if="minecraft.ready === minecraft.newest">
        <UIcon name="i-lucide-info" class="mr-1 size-4 align-text-bottom text-info" />
        Minecraft {{ minecraft.newest }} is out, and everything installed has a build for it.
        <NuxtLink :to="`/servers/${name}/settings`" class="text-primary underline">
          Change the version in Settings</NuxtLink
        >
        when you're ready.
      </p>
      <template v-else>
        <p>
          <UIcon name="i-lucide-info" class="mr-1 size-4 align-text-bottom text-info" />
          Minecraft {{ minecraft.newest }} is out, but not everything installed has a build for it
          yet.
          <template v-if="minecraft.ready">
            Minecraft {{ minecraft.ready }} is ready, from
            <NuxtLink :to="`/servers/${name}/settings`" class="text-primary underline">
              Settings</NuxtLink
            >.
          </template>
        </p>
        <UButton
          v-if="minecraft.missing.length"
          class="mt-1 -ml-2.5"
          size="xs"
          color="neutral"
          variant="link"
          :trailing-icon="missingOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :label="missingOpen ? 'Hide what is missing' : 'What is missing'"
          @click="missingOpen = !missingOpen"
        />
        <ul v-if="missingOpen" class="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted">
          <li v-for="m in minecraft.missing" :key="m">{{ m }}</li>
        </ul>
      </template>
    </div>

    <section v-if="data?.unmanaged.length" class="space-y-2">
      <h2 class="text-sm font-semibold">Added by hand</h2>
      <p class="text-sm text-muted">
        Flytower leaves these alone. Manage them in Files, or remove them and add the same thing
        here to keep it updated.
      </p>
      <ul class="space-y-0.5 font-mono text-xs text-muted">
        <li v-for="u in data.unmanaged" :key="u.path">
          {{ u.path }}
          <UBadge
            v-if="u.disabled"
            class="ml-1 font-sans"
            size="sm"
            color="neutral"
            variant="subtle"
            label="Disabled"
          />
        </li>
      </ul>
    </section>

    <USlideover v-model:open="addOpen" title="Add content" :ui="{ content: 'w-full sm:max-w-xl' }">
      <template #body>
        <div class="space-y-4">
          <UTabs
            v-if="kindTabs.length > 1"
            v-model="kind"
            :items="kindTabs"
            :content="false"
            class="w-full"
          />
          <URadioGroup
            v-if="kind === 'plugin'"
            v-model="source"
            :items="sourceItems"
            orientation="horizontal"
            legend="Source"
            size="sm"
          />
          <UInput
            v-model="query"
            icon="i-lucide-search"
            :placeholder="`Search ${sourceName}`"
            :aria-label="`Search ${sourceName}`"
            class="w-full"
            :loading="searching"
            autofocus
          />
          <USwitch
            v-if="canShowClientOnly"
            v-model="clientOnly"
            size="sm"
            label="Show client-only"
            description="Modrinth marks these as running only on players' computers. Add one only if a server mod needs it."
          />
          <UAlert v-if="searchError" color="error" variant="subtle" :title="searchError" />
          <ul class="divide-y divide-default">
            <li v-for="h in hits" :key="h.projectId" class="flex items-start gap-3 py-3">
              <img
                v-if="h.iconUrl"
                :src="h.iconUrl"
                alt=""
                class="size-10 shrink-0 rounded-md bg-elevated object-cover"
                loading="lazy"
              />
              <div v-else class="size-10 shrink-0 rounded-md bg-elevated" />
              <div class="min-w-0 flex-1">
                <p class="font-medium">
                  {{ h.title }}
                  <span class="text-xs font-normal text-dimmed">by {{ h.author }}</span>
                  <UBadge
                    v-if="h.serverSide === 'unsupported'"
                    color="warning"
                    variant="subtle"
                    size="sm"
                    label="Client-only"
                    class="ml-1 align-middle"
                  />
                </p>
                <p class="line-clamp-2 text-sm text-muted">{{ h.description }}</p>
                <p class="text-xs text-dimmed">{{ count(h.downloads) }} downloads</p>
              </div>
              <UButton
                v-if="!h.installed"
                size="sm"
                label="Add"
                :aria-label="`Add ${h.title}`"
                @click="add(h)"
              />
              <UBadge v-else color="neutral" variant="subtle" label="Installed" />
            </li>
          </ul>
          <p v-if="!searching && !hits.length && !searchError" class="text-sm text-muted">
            Nothing found for this server's version.
          </p>
        </div>
      </template>
    </USlideover>

    <USlideover
      v-model:open="vtOpen"
      title="Vanilla Tweaks"
      :description="
        vt ? `Packs for Minecraft ${vt.version}. Tick what you want, untick to remove.` : undefined
      "
      :ui="{ content: 'w-full sm:max-w-xl' }"
    >
      <template #body>
        <div class="space-y-4">
          <UAlert
            v-if="vtError"
            color="warning"
            variant="subtle"
            icon="i-lucide-cloud-off"
            :title="errorMessage(vtError)"
          />
          <p v-else-if="vtStatus === 'pending'" class="text-sm text-muted">
            Loading the catalogue…
          </p>
          <template v-if="vt">
            <UTabs
              v-model="vtTab"
              :items="[
                { label: 'Datapacks', value: 'datapack' },
                { label: 'Crafting tweaks', value: 'crafting' },
              ]"
              :content="false"
              class="w-full"
            />
            <UInput
              v-model="vtFilter"
              icon="i-lucide-search"
              placeholder="Filter"
              aria-label="Filter Vanilla Tweaks"
              class="w-full"
            />
            <details v-for="c in vtCategories" :key="c.name" open class="group">
              <summary class="cursor-pointer py-1 text-sm font-semibold">
                {{ c.name.replace(/\//g, ' › ') }}
                <span class="font-normal text-dimmed">({{ c.packs.length }})</span>
              </summary>
              <ul class="space-y-2 py-2 pl-1">
                <li v-for="p in c.packs" :key="p.name">
                  <UCheckbox
                    :model-value="vtPicked.has(vtKey(vtTab, c.name, p.name))"
                    :label="p.display"
                    :description="p.description || undefined"
                    @update:model-value="(v) => toggleVt(vtKey(vtTab, c.name, p.name), v === true)"
                  />
                </li>
              </ul>
            </details>
          </template>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-between gap-2">
          <span class="text-sm text-muted">{{ vtPicked.size }} chosen</span>
          <UButton label="Review" icon="i-lucide-list-checks" :disabled="!vt" @click="reviewVt" />
        </div>
      </template>
    </USlideover>

    <SpecChange ref="change" :server="name" @applied="applied" />
  </div>
</template>
