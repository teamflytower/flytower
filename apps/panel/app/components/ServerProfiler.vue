<script setup lang="ts">
/**
 * The profiler (#423): record the server for a while with Java Flight Recorder, then open the
 * recording here. `open` is the recording being looked at, or '' for the list.
 */
import { PROFILE_SECONDS, type ProfileEntry } from '#shared/profiles'

const props = defineProps<{ server: string }>()
const open = defineModel<string>({ default: '' })
const toast = useToast()

const { data: entries, refresh } = await useFetch<ProfileEntry[]>(
  () => `/api/servers/${props.server}/profiles`,
  { default: () => [] },
)
useTopic<ProfileEntry[]>(
  () => `profiles:${props.server}`,
  (list) => (entries.value = list),
)

const lengths = PROFILE_SECONDS.map((s): { label: string; value: number } => ({
  label: s < 60 ? `${s} seconds` : `${s / 60} minute${s === 60 ? '' : 's'}`,
  value: s,
}))
const seconds = ref<number>(60)
const starting = ref(false)
const running = computed(() =>
  entries.value.find((e) => ['starting', 'recording', 'saving'].includes(e.state)),
)

async function record() {
  starting.value = true
  try {
    await $fetch(`/api/servers/${props.server}/profiles`, {
      method: 'POST',
      body: { seconds: seconds.value },
    })
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't start recording", description: errorMessage(err), color: 'error' })
  } finally {
    starting.value = false
  }
}

async function act(e: ProfileEntry, what: 'stop' | 'delete') {
  try {
    await $fetch(`/api/servers/${props.server}/profiles/${e.id}${what === 'stop' ? '/stop' : ''}`, {
      method: what === 'stop' ? 'POST' : 'DELETE',
    })
    await refresh()
  } catch (err) {
    toast.add({
      title: what === 'stop' ? "Couldn't stop it" : "Couldn't delete it",
      description: errorMessage(err),
      color: 'error',
    })
  }
}

/** Counts down while recording, from when the probe said it started. */
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
watch(
  () => running.value?.state === 'recording',
  (on) => {
    clearInterval(timer)
    if (on) timer = setInterval(() => (now.value = Date.now()), 1000)
  },
  { immediate: true },
)
onBeforeUnmount(() => clearInterval(timer))

function status(e: ProfileEntry) {
  switch (e.state) {
    case 'starting':
      return 'Starting'
    case 'recording': {
      const left = Math.max(
        0,
        Math.ceil((e.startedAt + (e.seconds ?? 0) * 1000 - now.value) / 1000),
      )
      return `Recording, ${left} s left`
    }
    case 'saving':
      return 'Saving'
    case 'failed':
      return e.error ?? 'Failed'
    default:
      return e.bytes === null ? '' : humanBytes(e.bytes)
  }
}
</script>

<template>
  <ProfileViewer v-if="open" :server="server" :id="open" />
  <div v-else class="space-y-5" data-e2e="profiler">
    <div class="flex flex-wrap items-end gap-2">
      <UFormField label="Record for">
        <USelect v-model="seconds" :items="lengths" class="w-36" :disabled="!!running" />
      </UFormField>
      <UButton
        label="Record"
        icon="i-lucide-circle-dot"
        :loading="starting"
        :disabled="!!running || starting"
        data-e2e="profile-record"
        @click="record"
      />
    </div>
    <p class="text-sm text-muted">Recordings stay on this machine.</p>

    <p v-if="!entries.length" class="py-6 text-center text-sm text-muted">No recordings yet.</p>
    <ul v-else class="divide-y divide-default rounded-lg border border-default">
      <li
        v-for="e in entries"
        :key="e.id"
        class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
        :data-e2e="`profile-${e.state}`"
      >
        <UIcon
          :name="
            e.state === 'ready'
              ? 'i-lucide-flame'
              : e.state === 'failed'
                ? 'i-lucide-circle-alert'
                : 'i-lucide-loader-circle'
          "
          class="size-4 shrink-0"
          :class="{
            'animate-spin text-muted': !['ready', 'failed'].includes(e.state),
            'text-error': e.state === 'failed',
          }"
        />
        <span class="font-medium">{{ formatWeekdayTime(e.startedAt) }}</span>
        <span class="min-w-0 flex-1 truncate text-sm text-muted">{{ status(e) }}</span>
        <div class="flex gap-1">
          <UButton v-if="e.state === 'ready'" size="xs" label="Open" @click="open = e.id" />
          <UButton
            v-if="e.state === 'ready'"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-download"
            aria-label="Download .jfr"
            :to="`/api/servers/${server}/profiles/${e.id}/download`"
            external
            download
          />
          <UButton
            v-if="e.state === 'recording' || e.state === 'starting'"
            size="xs"
            color="neutral"
            variant="outline"
            label="Stop now"
            @click="act(e, 'stop')"
          />
          <UButton
            v-if="e.state === 'ready' || e.state === 'failed'"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-trash-2"
            :aria-label="e.state === 'failed' ? 'Clear' : 'Delete'"
            @click="act(e, 'delete')"
          />
        </div>
        <ProfileLive v-if="e.state === 'recording' && e.live" :live="e.live" />
      </li>
    </ul>
  </div>
</template>
