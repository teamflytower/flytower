<script setup lang="ts">
import type { ServerSpecInput } from '#shared/spec'

/**
 * The wizard's Review step: what creating this server will download, the EULA, and Create.
 * The spec goes to the server as YAML, the same way From YAML creates one.
 */
const props = defineProps<{
  spec: ServerSpecInput
  /** A staged modpack whose files go in too. */
  pack?: string
  /** How many pack files will be copied in, for the list. */
  packFiles?: number
}>()
const emit = defineEmits<{
  back: []
  created: [created: { jobId: number; name: string; hasContent: boolean; hasFiles: boolean }]
}>()

interface Preview {
  loader: LoaderId
  minecraft: string
  loaderVersion: string | null
  javaMajor: number
  memoryMb: number
  content: {
    title: string
    versionNumber: string
    kind: string
    size: number | null
    requiredBy: string[]
  }[]
  downloadBytes: number
  problems: string[]
  warnings: string[]
}
type Answer =
  | { ok: true; preview: Preview; yaml: string }
  | { ok: false; issues: { path: string; message: string }[] }

const {
  data: answer,
  status,
  error,
  refresh,
} = await useFetch<Answer>('/api/servers/preview', {
  method: 'POST',
  body: computed(() => ({ spec: props.spec })),
  server: false,
})

const preview = computed(() => (answer.value?.ok ? answer.value.preview : null))
const problems = computed(() =>
  answer.value && !answer.value.ok
    ? answer.value.issues.map((i) => i.message)
    : (preview.value?.problems ?? []),
)

const acceptEula = ref(false)
const creating = ref(false)
const toast = useToast()

async function create() {
  if (!answer.value?.ok) return
  creating.value = true
  try {
    const r = await $fetch<{
      ok: boolean
      jobId?: number
      hasContent?: boolean
      hasFiles?: boolean
      issues?: { message: string }[]
    }>('/api/servers/from-spec', {
      method: 'POST',
      body: { yaml: answer.value.yaml, acceptEula: acceptEula.value, pack: props.pack },
    })
    if (!r.ok) {
      toast.add({
        title: "Couldn't create the server",
        description: r.issues?.map((i) => i.message).join(' '),
        color: 'error',
      })
      return
    }
    if (r.jobId) {
      emit('created', {
        jobId: r.jobId,
        name: props.spec.name,
        hasContent: !!r.hasContent,
        hasFiles: !!r.hasFiles,
      })
    }
  } catch (err) {
    toast.add({
      title: "Couldn't create the server",
      description: errorMessage(err),
      color: 'error',
    })
  } finally {
    creating.value = false
  }
}

/** Opens From YAML with this spec, to change what the form doesn't cover. */
function editYaml() {
  if (!answer.value?.ok) return
  try {
    sessionStorage.setItem(SPEC_DRAFT_KEY, answer.value.yaml)
  } catch {
    // Without storage the page opens on its example instead.
  }
  navigateTo('/servers/from-yaml')
}

const loaderLine = computed(() => {
  const p = preview.value
  if (!p) return ''
  const name = LOADERS[p.loader].name
  const what = (LOADERS[p.loader].versionLabel ?? 'version').replace(`${name} `, '').toLowerCase()
  return p.loaderVersion
    ? `${name} ${p.minecraft}, ${what} ${p.loaderVersion}`
    : `${name} ${p.minecraft}`
})
</script>

<template>
  <div class="space-y-6">
    <div>
      <h2 class="font-display text-2xl tracking-wide uppercase">Review {{ spec.displayName }}</h2>
      <p v-if="preview" class="text-sm text-muted">
        {{ formatMemory(preview.memoryMb)
        }}<template v-if="spec.port"> · port {{ spec.port }}</template>
      </p>
    </div>

    <div v-if="status === 'pending'" class="flex items-center gap-2 text-sm text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Checking downloads
    </div>
    <UAlert
      v-else-if="error"
      color="error"
      variant="subtle"
      icon="i-lucide-cloud-alert"
      :title="errorMessage(error)"
      :actions="[{ label: 'Try again', onClick: () => refresh() }]"
    />

    <template v-else-if="answer">
      <UAlert
        v-for="p in problems"
        :key="p"
        color="error"
        variant="subtle"
        icon="i-lucide-octagon-alert"
        :title="p"
      />
      <UAlert
        v-for="w in preview?.warnings ?? []"
        :key="w"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="w"
      />

      <ul
        v-if="preview"
        class="divide-y divide-default rounded-md border border-default text-sm"
        data-e2e="review-list"
      >
        <li class="flex items-center gap-3 px-3 py-2">
          <UIcon name="i-lucide-server" class="size-4 shrink-0 text-muted" />
          <span class="flex-1">{{ loaderLine }}</span>
        </li>
        <li class="flex items-center gap-3 px-3 py-2">
          <UIcon name="i-lucide-coffee" class="size-4 shrink-0 text-muted" />
          <span class="flex-1">Java {{ preview.javaMajor }}</span>
        </li>
        <li v-if="packFiles" class="flex items-center gap-3 px-3 py-2">
          <UIcon name="i-lucide-folder-cog" class="size-4 shrink-0 text-muted" />
          <span class="flex-1"
            >{{ packFiles }} pack file{{ packFiles === 1 ? '' : 's' }}, such as configs</span
          >
        </li>
        <li v-for="c in preview.content" :key="c.title" class="flex items-center gap-3 px-3 py-2">
          <UIcon name="i-lucide-package" class="size-4 shrink-0 text-muted" />
          <span class="min-w-0 flex-1">
            <span class="font-medium">{{ c.title }}</span>
            <span class="ml-1.5 text-muted">{{ c.versionNumber }}</span>
            <span v-if="c.requiredBy.length" class="block text-xs text-dimmed">
              For {{ c.requiredBy.join(', ') }}
            </span>
          </span>
          <span v-if="c.size" class="shrink-0 text-muted">{{ humanBytes(c.size) }}</span>
        </li>
      </ul>
      <p v-if="preview?.downloadBytes" class="text-sm text-muted">
        {{ humanBytes(preview.downloadBytes) }} of content, plus the server.
      </p>

      <UCheckbox v-model="acceptEula" data-e2e="accept-eula">
        <template #label>
          I accept the
          <ULink to="https://aka.ms/MinecraftEULA" target="_blank" class="text-primary"
            >Minecraft EULA</ULink
          >
        </template>
      </UCheckbox>
    </template>

    <div class="flex flex-wrap gap-3">
      <UButton
        label="Back"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="outline"
        @click="emit('back')"
      />
      <UButton
        label="Create server"
        icon="i-lucide-hammer"
        data-doc="new-server.create"
        :loading="creating"
        :disabled="!answer?.ok || problems.length > 0 || !acceptEula"
        @click="create"
      />
      <UButton
        v-if="answer?.ok"
        label="Edit as YAML"
        icon="i-lucide-file-code"
        color="neutral"
        variant="ghost"
        @click="editYaml"
      />
    </div>
  </div>
</template>
