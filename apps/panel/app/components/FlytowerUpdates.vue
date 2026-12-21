<script setup lang="ts">
/** Updating Flytower itself, and going back. Minecraft servers keep running throughout. */
import ExperimentConfirmModal from '~/components/ExperimentConfirmModal.vue'

interface Status {
  current: string
  /** When `current` was released; null for a test build. */
  releasedAt: string | null
  installed: string[]
  last: {
    state: 'running' | 'succeeded' | 'rolled-back' | 'failed'
    from: string
    to: string
    reason: string | null
    at: string
    manual: boolean
  } | null
  latest: {
    version: string
    notes: string
    url: string
    publishedAt: string
    prerelease: boolean
    /** A newer nightly, while on Nightly. */
    build?: string
  } | null
  /** Breaking notes from every release the update takes in. */
  before: {
    notes: {
      version: string
      area: string
      text: string
      upgrade: string | null
      issues: number[]
      pr: number | null
    }[]
    unread: { version: string; url: string }[]
  } | null
  experiment: { build: string; version: string; from: string | null; since: string | null } | null
  experimentsEnabled: boolean
  checkError: string | null
}

const withElevation = useElevation()
const toast = useToast()
const confirm = useOverlay().create(ExperimentConfirmModal)
const { data, refresh } = await useFetch<Status>('/api/system/updates', { key: 'system-updates' })
const testBuilds = useTestBuilds()
const checking = ref(false)
const working = ref<string | null>(null)

async function check() {
  checking.value = true
  try {
    // Everything else (content, Minecraft, Java) is checked again in the background too.
    void $fetch('/api/updates/check', { method: 'POST' }).catch(() => {})
    data.value = await $fetch<Status>('/api/system/updates', { query: { check: true } })
  } finally {
    checking.value = false
  }
}

const onNightly = computed(() => !!data.value?.experiment?.build.startsWith('nightly-'))
// Every release is stable; Nightly (under Experiments) is the way to try features early.
const showChannels = computed(() => !!data.value?.experimentsEnabled || onNightly.value)
const channels = [
  { value: 'stable', label: 'Stable', description: 'Every release.' },
  { value: 'nightly', label: 'Nightly', description: 'Every experiment, built nightly.' },
]
const channelValue = computed(() => (onNightly.value ? 'nightly' : 'stable'))
const savingChannel = ref(false)

/** Joins the newest nightly, through the same path as trying a pull request. */
async function joinNightly() {
  savingChannel.value = true
  try {
    const s = await $fetch<{ nightly: { tag: string } | null }>('/api/system/experiments', {
      query: { check: true },
    })
    if (!s.nightly) {
      toast.add({ title: 'There is no nightly build yet', color: 'warning' })
      return
    }
    await testBuilds.tryBuild(s.nightly.tag, 'the Nightly channel', !!data.value?.experiment)
  } catch (err) {
    toast.add({ title: "Couldn't join Nightly", description: errorMessage(err), color: 'error' })
  } finally {
    savingChannel.value = false
  }
}

/** Running a beta from before the Beta channel ended: the next release is offered. */
const onBeta = computed(
  () =>
    !!data.value &&
    !data.value.experiment &&
    // A native build from 1.4 counts as the release it went with.
    data.value.current.replace(/[-.]native\.\d+$/, '').includes('-'),
)

// While on a test build, going back is through Experiments, which puts the database back.
const previous = computed(() =>
  data.value?.experiment?.from
    ? undefined
    : (data.value?.installed ?? []).filter((v) => v !== data.value?.current).at(-1),
)

/** The panel restarts during an update; wait for it to come back, then reload. */
async function follow(target: string) {
  const deadline = Date.now() + 4 * 60_000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000))
    const s = await $fetch<Status>('/api/system/updates').catch(() => null)
    if (!s?.last || s.last.to !== target || s.last.state === 'running') continue
    if (s.last.state === 'succeeded') {
      toast.add({ title: `Flytower ${target} is running`, color: 'success' })
      window.location.reload()
      return
    }
    data.value = s
    toast.add({
      title: s.last.state === 'rolled-back' ? 'Update rolled back' : 'Update failed',
      description: s.last.reason ?? undefined,
      color: 'error',
    })
    return
  }
  toast.add({ title: 'Still updating', description: 'Check back in a minute.', color: 'warning' })
}

/** "Before you update", as Markdown: each breaking note with the release it came in. */
const beforeNotes = computed(() => {
  const b = data.value?.before
  if (!b) return ''
  const several = new Set(b.notes.map((n) => n.version)).size > 1
  return [
    ...b.notes.map(
      (n) =>
        `- ${several ? `**${n.version}**, ` : ''}**${n.area}:** ${n.text}${n.upgrade ? ` **To update:** ${n.upgrade}` : ''}`,
    ),
    ...b.unread.map((u) => `- Couldn't check [${u.version}](${u.url}). Read its notes first.`),
  ].join('\n')
})

async function install(version: string, rollback = false) {
  const build = data.value?.latest?.version === version ? data.value.latest.build : undefined
  if (build) return testBuilds.tryBuild(build, 'the newest nightly', true, true)
  // Ask first when there are breaking notes, or releases whose notes couldn't be checked.
  const before = rollback ? null : data.value?.before
  const points = [
    ...(before?.notes ?? []).map(
      (n) => `${n.area}: ${n.text}${n.upgrade ? ` To update: ${n.upgrade}` : ''}`,
    ),
    ...(before?.unread ?? []).map((u) => `Couldn't check ${u.version}. Read its notes first.`),
  ]
  if (points.length) {
    const ok = await confirm.open({
      title: `Update to ${version}?`,
      description: 'Before you update:',
      confirmLabel: 'Update',
      points,
    }).result
    if (!ok) return
  }
  working.value = version
  try {
    await withElevation(() =>
      $fetch<{ started: boolean }>('/api/system/updates' as string, {
        method: 'POST',
        body: { version, rollback },
      }),
    )
    await follow(version)
  } catch (err) {
    toast.add({ title: "Couldn't update", description: errorMessage(err), color: 'error' })
  } finally {
    working.value = null
    await refresh().catch(() => {})
  }
}

const when = (at: string) => formatDateTime(at)
</script>

<template>
  <UCard v-if="data" data-e2e="updates">
    <div class="space-y-4 text-sm">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-medium" data-e2e="flytower-version">
            Flytower {{ data.current
            }}{{ data.releasedAt ? `, released ${formatDate(data.releasedAt)}` : '' }}
          </p>
          <p class="text-muted">
            {{ data.latest ? `${data.latest.version} is available.` : 'Up to date.' }}
          </p>
        </div>
        <UButton
          label="Check now"
          icon="i-lucide-refresh-cw"
          size="sm"
          color="neutral"
          variant="outline"
          :loading="checking"
          @click="check"
        />
      </div>
      <p v-if="data.checkError" class="text-xs text-muted">{{ data.checkError }}</p>

      <URadioGroup
        v-if="showChannels"
        :model-value="channelValue"
        :items="channels"
        legend="Update channel"
        orientation="horizontal"
        variant="card"
        :ui="{ fieldset: 'grid gap-2 sm:auto-cols-fr sm:grid-flow-col', item: 'w-full' }"
        :disabled="savingChannel || !!working || !!testBuilds.working.value || !!data.experiment"
        data-e2e="update-channel"
        @update:model-value="(v) => v === 'nightly' && joinNightly()"
      />
      <p v-else-if="onBeta && !data.latest" class="text-xs text-muted">
        Betas have ended. The next release will be offered.
      </p>
      <p v-else class="text-xs text-muted">
        Every release is stable. For features early, switch on Experiments.
      </p>
      <p v-if="data.experiment" class="text-xs text-muted">
        {{ onNightly ? 'Each newer nightly is offered here.' : `Test builds get no updates.` }}
        Go back under Experiments to change channel.
      </p>

      <div v-if="data.latest" class="space-y-3 rounded-md border border-default p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <ULink :to="data.latest.url" target="_blank" class="font-medium text-primary">
              What's new in {{ data.latest.version }}
            </ULink>
            <UBadge v-if="data.latest.build" label="Nightly" color="warning" variant="subtle" />
          </div>
          <UButton
            :label="`Update to ${data.latest.version}`"
            icon="i-lucide-arrow-up-circle"
            :loading="
              working === data.latest.version || testBuilds.working.value === data.latest.build
            "
            :disabled="!!working || !!testBuilds.working.value"
            @click="install(data.latest.version)"
          />
        </div>
        <UAlert
          v-if="beforeNotes"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          title="Before you update"
          data-e2e="before-update"
        >
          <template #description>
            <MarkdownNotes :source="beforeNotes" />
          </template>
        </UAlert>
        <MarkdownNotes :source="data.latest.notes" class="max-h-64 overflow-auto" />
        <p v-if="data.latest.build" class="text-xs text-warning">
          A newer nightly. It keeps the data you have now; going back to a release later still puts
          the database back as it was before you joined Nightly.
        </p>
        <p class="text-xs text-muted">
          Servers keep running. If the update fails, Flytower goes back by itself.
        </p>
      </div>

      <UAlert
        v-if="data.last && data.last.state !== 'succeeded' && data.last.state !== 'running'"
        color="warning"
        variant="subtle"
        icon="i-lucide-undo-2"
        :title="`Updating to ${data.last.to} ${data.last.state === 'rolled-back' ? 'was rolled back' : 'failed'}`"
        :description="`${data.last.reason ?? ''} (${when(data.last.at)})`"
      />

      <div v-if="previous" class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-muted">{{ previous }} is still installed, if you need to go back.</p>
        <UButton
          :label="`Go back to ${previous}`"
          size="sm"
          color="neutral"
          variant="ghost"
          :loading="working === previous"
          :disabled="!!working"
          @click="install(previous, true)"
        />
      </div>
      <p class="text-xs text-muted">Updating asks for your passkey.</p>
    </div>
  </UCard>
</template>
