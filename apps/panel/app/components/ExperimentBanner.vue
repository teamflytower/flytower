<script setup lang="ts">
/** Shown on every page while a test build runs, naming it, with a way back. */
import type { RunningExperiment } from '~~/shared/experiments'

const { data } = await useFetch<{
  running: RunningExperiment | null
  canLeave: boolean
  channel: 'stable' | 'beta' | null
}>('/api/experiment', {
  key: 'experiment',
  default: () => ({ running: null, canLeave: false, channel: null }),
})
const { working, leave, channelName } = useTestBuilds()
// Side by side on wide screens; on a phone the buttons go underneath.
const wide = ref(true)
onMounted(() => {
  const mq = window.matchMedia('(min-width: 768px)')
  wide.value = mq.matches
  mq.addEventListener('change', (e) => (wide.value = e.matches))
})

const title = computed(() => {
  const r = data.value?.running
  if (!r) return ''
  if (r.kind === 'nightly')
    return `Running the nightly build of ${r.build.slice('nightly-'.length)}`
  return `Trying pull request #${r.number}${r.title ? `: ${r.title}` : ''}`
})

const description = computed(() => {
  const r = data.value?.running
  if (!r) return ''
  if (r.state === 'merged')
    return "It's been merged, so it'll be in a coming release. Go back whenever you're ready."
  if (r.state === 'closed')
    return 'It was closed without being merged. Go back to carry on with a release.'
  if (!r.from)
    return 'A test build installed by hand. Reinstall a release with install.sh to leave it.'
  const has = r.includes.length
    ? ` It has ${r.includes.map((p) => `#${p.number}`).join(', ')}.`
    : ''
  return `A test build, not a release.${has} Going back puts the database back as it was before.`
})

const actions = computed(() => {
  const r = data.value?.running
  if (!r) return []
  return [
    {
      label: r.kind === 'nightly' ? 'What’s in it' : 'See the pull request',
      color: 'neutral' as const,
      variant: 'subtle' as const,
      to: r.url,
      target: '_blank',
    },
    ...(data.value?.canLeave && data.value.channel && r.from
      ? [
          {
            label: `Back to ${channelName(data.value.channel)}`,
            color: 'neutral' as const,
            variant: 'solid' as const,
            loading: working.value === 'leave',
            disabled: !!working.value,
            onClick: () => leave(data.value!.channel!, r.since),
          },
        ]
      : []),
  ]
})
</script>

<template>
  <UAlert
    v-if="data?.running"
    color="warning"
    :variant="data.running.state === 'open' ? 'subtle' : 'solid'"
    icon="i-lucide-flask-conical"
    :title="title"
    :description="description"
    :actions="actions"
    :orientation="wide ? 'horizontal' : 'vertical'"
    class="rounded-none"
    data-e2e="experiment-banner"
  />
</template>
