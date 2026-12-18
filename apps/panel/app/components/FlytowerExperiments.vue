<script setup lang="ts">
/**
 * Experiments: pull requests labelled `experiment` that have a test build, to try one at a time,
 * and what the newest nightly has. Off until switched on.
 */
import type { ExperimentsStatus } from '~~/shared/experiments'

const toast = useToast()
const withElevation = useElevation()
const { working, tryBuild, leave, channelName } = useTestBuilds()
const { data, refresh } = await useFetch<ExperimentsStatus>('/api/system/experiments')
const saving = ref(false)
const checking = ref(false)

async function setEnabled(enabled: boolean) {
  saving.value = true
  try {
    await withElevation(() =>
      $fetch<{ enabled: boolean }>('/api/system/experiments' as string, {
        method: 'PUT',
        body: { enabled },
      }),
    )
    await refresh()
    await refreshNuxtData('system-updates')
  } catch (err) {
    toast.add({
      title: enabled ? "Couldn't switch Experiments on" : "Couldn't switch Experiments off",
      description: errorMessage(err),
      color: 'error',
    })
  } finally {
    saving.value = false
  }
}

async function check() {
  checking.value = true
  try {
    data.value = await $fetch<ExperimentsStatus>('/api/system/experiments', {
      query: { check: true },
    })
  } finally {
    checking.value = false
  }
}

const running = computed(() => data.value?.running ?? null)
const runningPr = computed(() => (running.value?.kind === 'pr' ? running.value.number : null))
const summary = (body: string) => {
  // The first paragraph or so: pull request texts can be long.
  const text = body.replace(/<!--[\s\S]*?-->/g, '').trim()
  return text.length > 600 ? `${text.slice(0, 600).trimEnd()}…` : text
}
const when = (at: string) => formatDateTime(at)
</script>

<template>
  <UCard v-if="data" data-e2e="experiments">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="font-medium">Experiments</h2>
          <p class="text-sm text-muted">
            Try features before they're released: one pull request at a time, or the Nightly
            channel, which has them all.
          </p>
        </div>
        <USwitch
          :model-value="data.enabled"
          :loading="saving"
          :disabled="saving || (!!running && data.enabled)"
          aria-label="Experiments"
          data-e2e="experiments-switch"
          @update:model-value="(v) => setEnabled(v as boolean)"
        />
      </div>
    </template>

    <div class="space-y-4 text-sm">
      <div
        v-if="running"
        class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
      >
        <div>
          <p class="font-medium">
            {{
              running.kind === 'nightly'
                ? `On the nightly build of ${running.build.slice('nightly-'.length)}`
                : `Trying pull request #${running.number}${running.title ? `: ${running.title}` : ''}`
            }}
          </p>
          <p class="text-muted">
            {{ running.version
            }}{{ running.from ? `, since ${when(running.since!)}, from ${running.from}` : '' }}.
            {{
              running.from
                ? `Going back installs ${data.backTo.version ?? `the newest ${data.backTo.channel} release`} and puts the database back as it was then.`
                : 'Installed by hand, so there is no copy of the database to go back to.'
            }}
          </p>
        </div>
        <UButton
          v-if="running.from"
          :label="`Back to ${channelName(data.backTo.channel)}`"
          icon="i-lucide-undo-2"
          color="neutral"
          :loading="working === 'leave'"
          :disabled="!!working"
          data-e2e="experiment-leave"
          @click="leave(data.backTo.channel, running.since)"
        />
      </div>

      <template v-if="data.enabled">
        <div class="flex items-center justify-between gap-2">
          <p class="font-medium">Pull requests to try</p>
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
        <p v-else-if="!data.offered.length" class="text-muted">
          No pull requests are labelled <code>experiment</code> with a build right now.
        </p>
        <ul v-else class="space-y-3">
          <li
            v-for="p in data.offered"
            :key="p.number"
            class="space-y-2 rounded-md border border-default p-3"
            :data-e2e="`experiment-pr-${p.number}`"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <ULink :to="p.url" target="_blank" class="font-medium text-primary">
                  #{{ p.number }} {{ p.title }}
                </ULink>
                <p class="text-xs text-muted">
                  By {{ p.author }}. Built {{ when(p.build.publishedAt) }} as {{ p.build.version }}.
                </p>
                <div class="mt-1 flex flex-wrap gap-1">
                  <UBadge
                    v-if="p.behind !== null"
                    :label="
                      p.behind === 0
                        ? 'Up to date with main'
                        : `${p.behind} commit${p.behind === 1 ? '' : 's'} behind main`
                    "
                    :color="p.behind > 20 ? 'warning' : 'neutral'"
                    variant="subtle"
                  />
                  <UBadge v-if="p.draft" label="Draft" color="neutral" variant="outline" />
                  <UBadge
                    v-if="p.stale"
                    label="New build on its way"
                    color="info"
                    variant="subtle"
                  />
                  <UBadge
                    v-if="runningPr === p.number"
                    label="Running"
                    color="warning"
                    variant="solid"
                  />
                </div>
              </div>
              <UButton
                v-if="runningPr !== p.number"
                label="Try this"
                icon="i-lucide-flask-conical"
                size="sm"
                :loading="working === p.build.tag"
                :disabled="!!working"
                @click="tryBuild(p.build.tag, `pull request #${p.number}`, !!running)"
              />
            </div>
            <MarkdownNotes
              v-if="summary(p.body)"
              :source="summary(p.body)"
              class="max-h-40 overflow-auto text-muted"
            />
          </li>
        </ul>

        <div v-if="data.nightly" class="space-y-1 rounded-md border border-default p-3">
          <p class="font-medium">Newest nightly: {{ data.nightly.tag.slice('nightly-'.length) }}</p>
          <p class="text-muted">
            {{
              data.nightly.includes.length
                ? `Has ${data.nightly.includes.map((p) => `#${p.number}${p.title ? ` ${p.title}` : ''}`).join(', ')}.`
                : 'Has no pull requests.'
            }}
            <template v-if="data.nightly.skipped.length">
              Left out:
              {{ data.nightly.skipped.map((p) => `#${p.number} (${p.reason})`).join(', ') }}.
            </template>
          </p>
          <p class="text-xs text-muted">Choose Nightly as the update channel above to use it.</p>
        </div>
      </template>
      <p v-else class="text-muted">
        Switch on to see pull requests that are ready to try, and the Nightly channel. Switching on
        asks for your passkey.
      </p>
    </div>
  </UCard>
</template>
