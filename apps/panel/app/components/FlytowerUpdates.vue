<script setup lang="ts">
/** Updating Flytower itself, and going back. Minecraft servers keep running throughout. */
interface Status {
  current: string
  channel: 'stable' | 'beta'
  nativeRetired?: boolean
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
  experiment: { build: string; version: string; from: string | null; since: string | null } | null
  experimentsEnabled: boolean
  checkError: string | null
}

const withElevation = useElevation()
const toast = useToast()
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
const channels = computed(() => [
  { value: 'stable', label: 'Stable', description: 'Only finished releases.' },
  {
    value: 'beta',
    label: 'Beta',
    description: 'Also betas, to try new features early. They may have rough edges.',
  },
  ...(data.value?.experimentsEnabled || onNightly.value
    ? [
        {
          value: 'nightly',
          label: 'Nightly',
          description:
            'Every experiment pull request together, built each night. Leaving puts the database back as it was.',
        },
      ]
    : []),
])
const channelValue = computed(() => (onNightly.value ? 'nightly' : data.value?.channel))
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

async function setChannel(channel: Status['channel'] | 'nightly') {
  if (channel === 'nightly') return joinNightly()
  // While the Native notice shows, choosing the channel already picked confirms it.
  if (!data.value || (channel === data.value.channel && !data.value.nativeRetired)) return
  savingChannel.value = true
  try {
    await $fetch('/api/system/updates/channel', { method: 'PUT', body: { channel } })
    data.value = await $fetch<Status>('/api/system/updates', { query: { check: true } })
  } catch (err) {
    toast.add({
      title: "Couldn't change the channel",
      description: errorMessage(err),
      color: 'error',
    })
  } finally {
    savingChannel.value = false
  }
}

/** Running a beta with Stable chosen: nothing is offered until a newer stable release. */
const onBetaStable = computed(
  () =>
    data.value?.channel === 'stable' &&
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

async function install(version: string, rollback = false) {
  const build = data.value?.latest?.version === version ? data.value.latest.build : undefined
  if (build) return testBuilds.tryBuild(build, 'the newest nightly', true, true)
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
          <p class="font-medium">Flytower {{ data.current }}</p>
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
        :model-value="channelValue"
        :items="channels"
        legend="Update channel"
        orientation="horizontal"
        variant="card"
        :ui="{ fieldset: 'grid gap-2 sm:auto-cols-fr sm:grid-flow-col', item: 'w-full' }"
        :disabled="savingChannel || !!working || !!testBuilds.working.value || !!data.experiment"
        data-e2e="update-channel"
        @update:model-value="(v) => setChannel(v as Status['channel'] | 'nightly')"
      />
      <p v-if="data.experiment" class="text-xs text-muted">
        {{
          onNightly
            ? 'On Nightly, each newer nightly is offered here.'
            : `Running a pull request's test build, so no updates are offered.`
        }}
        To change the channel, go back from it first (under Experiments).
      </p>
      <UAlert
        v-if="data.nativeRetired"
        color="info"
        variant="subtle"
        icon="i-lucide-info"
        title="The Native channel has ended"
        :description="`Since 1.5.0 every release has the Rust system helper that native builds were for, so there are no more native builds. You're now offered ${data.channel === 'beta' ? 'betas and stable releases' : 'stable releases'}, like the release you're running. Choose a channel above to keep it and hide this.`"
        :actions="[
          {
            label: `Keep ${data.channel === 'beta' ? 'Beta' : 'Stable'}`,
            color: 'neutral',
            variant: 'outline',
            disabled: savingChannel,
            onClick: () => setChannel(data!.channel),
          },
        ]"
        data-e2e="native-retired"
      />
      <p v-if="onBetaStable" class="text-xs text-muted">
        You're running a beta. Flytower will offer the next stable release that's newer than it; to
        leave the beta sooner, go back to the version you had before.
      </p>

      <div v-if="data.latest" class="space-y-3 rounded-md border border-default p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <ULink :to="data.latest.url" target="_blank" class="font-medium text-primary">
              What's new in {{ data.latest.version }}
            </ULink>
            <UBadge
              v-if="data.latest.prerelease"
              :label="data.latest.build ? 'Nightly' : 'Beta'"
              color="warning"
              variant="subtle"
            />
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
        <MarkdownNotes :source="data.latest.notes" class="max-h-64 overflow-auto" />
        <p v-if="data.latest.build" class="text-xs text-warning">
          A newer nightly. It keeps the data you have now; going back to a release later still puts
          the database back as it was before you joined Nightly.
        </p>
        <p v-else-if="data.latest.prerelease" class="text-xs text-warning">
          This is a beta, for trying new features before they're released. Take a backup of anything
          you care about first; you can go back afterwards.
        </p>
        <p class="text-xs text-muted">
          Minecraft servers keep running. The panel restarts and comes back in under a minute; if
          the new version doesn't start properly, Flytower goes back by itself.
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
