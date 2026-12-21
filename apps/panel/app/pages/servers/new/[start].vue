<script setup lang="ts">
import type { ServerSpecInput } from '#shared/spec'
import type { Starter } from '#shared/starters'

/**
 * The new server wizard after Start: Details, then Review (`?step=review`), then the build.
 * `blank` starts with nothing; starters and modpacks fill the same form.
 */
const route = useRoute()
const router = useRouter()
const start = computed(() => String(route.params.start))
useHead({ title: 'New server' })

type StarterDetails = Starter & {
  id: string
  minecraft: string | null
  newest: string | null
  kept?: boolean
}
const { data: starter, error: starterError } =
  start.value === 'blank'
    ? { data: ref<StarterDetails | null>(null), error: ref(null) }
    : await useFetch<StarterDetails>(`/api/starters/${start.value}`)
if (start.value !== 'blank' && !starter.value) {
  const status = (starterError.value as { statusCode?: number } | null)?.statusCode
  throw createError({
    statusCode: status === 404 || status === 400 ? 404 : (status ?? 500),
    statusMessage:
      status === 404 || status === 400 ? 'No such way to start' : "Couldn't load the starter",
    fatal: true,
  })
}

interface Version {
  id: string
  stable: boolean
}

const { data: loaders } = await useFetch<{ id: LoaderId; name: string }[]>('/api/loaders')
const { data: defaults } = await useFetch<{
  port: number
  memoryMb: number
  maxMemoryMb: number
  totalMemoryMb: number
}>('/api/servers/defaults')

// Kept while moving between steps, so Back and the browser's back button keep what was typed.
const form = useState(`new-server:${start.value}`, () => ({
  displayName: '',
  name: '',
  loader: (starter.value?.spec.loader.type ?? 'fabric') as LoaderId,
  mcVersion: starter.value?.minecraft ?? '',
  loaderVersion: starter.value?.spec.loader.version ?? 'latest-stable',
  memoryMb: 0,
  port: 0,
  nameTouched: false,
}))
watch(
  defaults,
  (d) => {
    if (!d) return
    if (!form.value.memoryMb) {
      const wanted = starter.value?.spec.memory
      form.value.memoryMb = wanted ? Math.min(wanted, Math.max(1024, d.maxMemoryMb)) : d.memoryMb
    }
    if (!form.value.port) form.value.port = d.port
  },
  { immediate: true },
)

// The folder name follows the name until it's edited by hand.
const editingFolder = ref(false)
watch(
  () => form.value.displayName,
  (v) => {
    if (form.value.nameTouched) return
    form.value.name = v
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .slice(0, 31)
      .replace(/-+$/, '')
  },
)

const snapshots = ref(false)
/** A saved starter's own version stays on offer, even a snapshot the list leaves out. */
const keptVersion = computed(() => (starter.value?.kept ? starter.value.minecraft : null))
const {
  data: mcVersions,
  status: mcStatus,
  error: mcError,
} = await useFetch<Version[]>(() => `/api/loaders/${form.value.loader}/minecraft`, {
  query: { snapshots },
  default: () => [],
})
watch(
  mcVersions,
  (list) => {
    const current = form.value.mcVersion
    if (current !== keptVersion.value && !list?.some((v) => v.id === current)) {
      form.value.mcVersion = list?.find((v) => v.stable)?.id ?? list?.[0]?.id ?? ''
    }
  },
  { immediate: true },
)

const { data: loaderVersions } = await useFetch<Version[]>(
  () => `/api/loaders/${form.value.loader}/versions`,
  {
    query: computed(() => ({ mc: form.value.mcVersion })),
    default: () => [],
    immediate: false,
    watch: [() => form.value.mcVersion, () => form.value.loader],
  },
)
const loaderVersionItems = computed(() => [
  { label: 'Latest stable', value: 'latest-stable' },
  ...(loaderVersions.value ?? []).map((v) => ({
    label: v.stable ? v.id : `${v.id} (beta)`,
    value: v.id,
  })),
])
watch(
  () => [form.value.loader, form.value.mcVersion],
  (now, before) => {
    if (before && (now[0] !== before[0] || now[1] !== before[1])) {
      form.value.loaderVersion = 'latest-stable'
    }
  },
)

/** Why the Minecraft version isn't the newest, for a starter whose mods lag behind. */
const mcHint = computed(() => {
  const s = starter.value
  if (s?.kept && form.value.mcVersion === s.minecraft) return 'The version it was saved with.'
  if (!s?.spec.content.length) return undefined
  if (!s.minecraft) return 'Nothing recent runs everything in this starter.'
  if (s.minecraft !== s.newest && form.value.mcVersion === s.minecraft) {
    return 'The newest everything in it supports.'
  }
  return undefined
})

const mcErrorText = computed(() =>
  mcError.value
    ? ((mcError.value.data as { statusMessage?: string } | undefined)?.statusMessage ??
      "Couldn't load versions")
    : undefined,
)
const mcItems = computed(() => {
  const list = (mcVersions.value ?? []).map((v) => ({
    label: v.stable ? v.id : `${v.id} (snapshot)`,
    value: v.id,
  }))
  const kept = keptVersion.value
  return kept && !list.some((i) => i.value === kept)
    ? [{ label: kept, value: kept }, ...list]
    : list
})
const loaderItems = computed(() =>
  (loaders.value ?? []).map((l) => ({
    label: l.name,
    value: l.id,
    description: LOADERS[l.id]?.description ?? '',
  })),
)

const NAME_RE = /^[a-z][a-z0-9-]{1,30}$/
const nameError = computed(() =>
  form.value.name && (!NAME_RE.test(form.value.name) || form.value.name.endsWith('-'))
    ? 'Lowercase letters, numbers and hyphens; starts with a letter.'
    : undefined,
)
watch(nameError, (e) => e && (editingFolder.value = true))
const ready = computed(
  () =>
    !!form.value.displayName.trim() &&
    !!form.value.name &&
    !nameError.value &&
    !!form.value.mcVersion,
)

const browserZone = import.meta.client
  ? Intl.DateTimeFormat().resolvedOptions().timeZone
  : undefined

/** The server this form describes, as a spec. */
const spec = computed<ServerSpecInput>(() => {
  const f = form.value
  // A starter brings its own properties, content and settings; the form fills in the rest.
  const { loader: _loader, memory: _memory, ...rest } = starter.value?.spec ?? {}
  return {
    // Schedules run in the browser's time zone rather than UTC, unless a starter says.
    timezone: browserZone,
    content: [],
    ...rest,
    name: f.name,
    displayName: f.displayName.trim(),
    loader: {
      type: f.loader,
      minecraft: f.mcVersion,
      ...(f.loaderVersion !== 'latest-stable' ? { version: f.loaderVersion } : {}),
    },
    memory: f.memoryMb,
    port: f.port,
  }
})

const step = computed(() => (route.query.step === 'review' ? 'review' : 'details'))
// Opened straight on Review (a reload, say) with nothing filled in: back to Details.
watch(
  step,
  (s) => {
    if (s === 'review' && !ready.value) router.replace({ query: {} })
  },
  { immediate: true },
)
const toReview = () => ready.value && router.push({ query: { step: 'review' } })
const toDetails = () => router.back()

const building = ref<{ jobId: number; name: string; hasContent: boolean } | null>(null)
const finished = ref<JobEvent | null>(null)
function created(c: { jobId: number; name: string; hasContent: boolean }) {
  building.value = c
  finished.value = null
}
function tryAgain() {
  building.value = null
  finished.value = null
  router.replace({ query: {} })
}
onBeforeRouteLeave(() => {
  // A finished build starts the next server from scratch.
  if (finished.value?.state === 'succeeded') clearNuxtState(`new-server:${start.value}`)
})
</script>

<template>
  <UDashboardPanel id="new-server">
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
      <div class="mx-auto w-full max-w-xl">
        <div v-if="building" class="space-y-6">
          <h2 class="font-display text-2xl tracking-wide uppercase">
            {{
              finished?.state === 'succeeded'
                ? `${form.displayName} is up`
                : `Building ${form.displayName}`
            }}
          </h2>
          <JobProgress
            :job-id="building.jobId"
            :steps="createSteps(building.hasContent)"
            @finished="finished = $event"
          />
          <NewServerDone v-if="finished?.state === 'succeeded'" :name="building.name" />
          <UButton
            v-else-if="finished"
            label="Change details and try again"
            icon="i-lucide-rotate-ccw"
            @click="tryAgain"
          />
        </div>

        <div v-else-if="step === 'review'" class="space-y-6">
          <NewServerSteps :at="2" />
          <NewServerReview :spec="spec" @back="toDetails" @created="created" />
        </div>

        <form v-else class="space-y-6" @submit.prevent="toReview">
          <NewServerSteps :at="1" />
          <div v-if="starter" class="flex items-center gap-3" data-e2e="starter">
            <UIcon :name="starter.icon" class="size-5 shrink-0 text-primary" />
            <span class="min-w-0">
              <span class="block font-medium">{{ starter.title }}</span>
              <span class="block text-sm text-muted">{{ starter.description }}</span>
            </span>
          </div>
          <UFormField label="Name" required data-doc="new-server.name">
            <UInput
              v-model="form.displayName"
              :placeholder="starter?.title ?? 'Survival'"
              autofocus
              class="w-full"
              maxlength="60"
            />
            <template #help>
              <span v-if="!editingFolder && form.name">
                Folder: <span class="font-mono">{{ form.name }}</span> ·
                <ULink class="text-primary" @click="editingFolder = true">Change</ULink>
              </span>
            </template>
          </UFormField>

          <UFormField
            v-if="editingFolder"
            label="Folder name"
            description="Can't be changed later."
            :error="nameError"
            required
          >
            <UInput
              v-model="form.name"
              class="w-full font-mono"
              placeholder="survival"
              @input="form.nameTouched = true"
            />
          </UFormField>

          <UFormField v-if="!starter" label="Loader" data-doc="new-server.loader">
            <URadioGroup
              v-model="form.loader"
              :items="loaderItems"
              orientation="horizontal"
              variant="card"
              :ui="{ fieldset: 'grid gap-2 sm:auto-cols-fr sm:grid-flow-col', item: 'w-full' }"
            />
          </UFormField>

          <UFormField label="Minecraft version" :error="mcErrorText" :help="mcHint">
            <USelectMenu
              v-model="form.mcVersion"
              :items="mcItems"
              value-key="value"
              :loading="mcStatus === 'pending'"
              class="w-full sm:w-64"
            />
          </UFormField>

          <UFormField
            label="Memory"
            data-doc="new-server.memory"
            :description="`${(form.memoryMb / 1024).toFixed(1)} GB of ${((defaults?.totalMemoryMb ?? 0) / 1024).toFixed(1)} GB.`"
          >
            <USlider
              v-model="form.memoryMb"
              :min="1024"
              :max="Math.max(1024, defaults?.maxMemoryMb ?? 4096)"
              :step="512"
            />
          </UFormField>

          <UCollapsible class="rounded-md border border-default">
            <UButton
              label="More options"
              color="neutral"
              variant="ghost"
              trailing-icon="i-lucide-chevron-down"
              block
              class="justify-between"
              :ui="{ trailingIcon: 'group-data-[state=open]:rotate-180 transition-transform' }"
              data-e2e="more-options"
            />
            <template #content>
              <div class="space-y-5 border-t border-default p-4">
                <UFormField label="Port" data-doc="new-server.port">
                  <UInputNumber
                    v-model="form.port"
                    :min="1024"
                    :max="65535"
                    :format-options="{ useGrouping: false, maximumFractionDigits: 0 }"
                    class="w-40"
                  />
                </UFormField>
                <UFormField
                  v-if="LOADERS[form.loader].versionLabel"
                  :label="LOADERS[form.loader].versionLabel!"
                >
                  <USelect
                    v-model="form.loaderVersion"
                    :items="loaderVersionItems"
                    class="w-full sm:w-64"
                  />
                </UFormField>
                <USwitch v-model="snapshots" label="Show snapshots" size="sm" />
              </div>
            </template>
          </UCollapsible>

          <UButton
            type="submit"
            label="Review"
            icon="i-lucide-arrow-right"
            trailing
            size="lg"
            :disabled="!ready"
            data-e2e="to-review"
          />
        </form>
      </div>
    </template>
  </UDashboardPanel>
</template>
