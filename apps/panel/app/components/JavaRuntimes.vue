<script setup lang="ts">
/**
 * The Java runtimes Flytower installed, whether Adoptium has a newer build of each, and an
 * Update button for those that have one. Updating installs the new build beside the old;
 * running servers keep theirs and switch at their next start.
 */
import { failedCheck } from '#shared/updates'

const updates = useLiveUpdates()
const can = useCan()
const withElevation = useElevation()
const toast = useToast()
const working = ref<number | null>(null)

/** "survival", "survival and lobby", "survival, lobby and creative". */
function names(list: string[]) {
  return list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`
}

async function update(major: number) {
  working.value = major
  try {
    const r = await withElevation(() =>
      $fetch<{ updated: boolean; version: string; waiting: string[] }>('/api/system/updates/java', {
        method: 'POST',
        body: { major },
      }),
    )
    toast.add({
      title: r.updated ? `Java ${major} updated to ${r.version}` : `Java ${major} is up to date`,
      description: r.waiting.length
        ? `${names(r.waiting)} keep${r.waiting.length === 1 ? 's' : ''} running and switch${r.waiting.length === 1 ? 'es' : ''} at the next restart.`
        : undefined,
      color: 'success',
    })
  } catch (err) {
    toast.add({ title: "Couldn't update Java", description: errorMessage(err), color: 'error' })
  } finally {
    working.value = null
  }
}
const runtimes = computed(() =>
  (updates.value?.java ?? []).flatMap((j) => (j.summary ? [{ ...j.summary, check: j }] : [])),
)
const failed = computed(() => failedCheck(updates.value?.java ?? []))
const lastRun = computed(() => updates.value?.lastRunAt ?? null)
</script>

<template>
  <UCard v-if="updates" data-e2e="java-runtimes">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-base font-semibold">Java</h2>
        <p class="text-xs text-muted">
          <template v-if="updates.checking">Checking for updates…</template>
          <template v-else-if="lastRun">Checked {{ formatDateTime(lastRun) }}</template>
        </p>
      </div>
    </template>
    <div class="space-y-3 text-sm">
      <p v-if="!runtimes.length" class="text-muted">
        No Java installed yet. Flytower installs the right one when you create a server.
      </p>
      <ul v-else class="divide-y divide-default">
        <li
          v-for="r in runtimes"
          :key="r.major"
          class="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
        >
          <div class="min-w-0">
            <p class="font-medium">
              Java {{ r.major }}
              <span class="font-mono text-xs text-muted">{{ r.installed }}</span>
            </p>
            <p class="text-xs text-muted">
              {{ r.servers.length ? `Used by ${r.servers.join(', ')}` : 'Not used by any server' }}
            </p>
            <p v-if="r.waiting?.length" class="text-xs text-muted" data-e2e="java-waiting">
              <UIcon name="i-lucide-rotate-cw" class="size-3 align-[-1px]" />
              {{ names(r.waiting) }} {{ r.waiting.length === 1 ? 'switches' : 'switch' }} to
              {{ r.installed }} at the next restart
            </p>
          </div>
          <div class="flex items-center gap-2">
            <UBadge
              v-if="r.latest"
              color="info"
              variant="subtle"
              icon="i-lucide-arrow-up-circle"
              :label="`${r.latest} available`"
            />
            <UBadge v-else color="neutral" variant="subtle" label="Up to date" />
            <UButton
              v-if="r.latest && can('system.updates')"
              size="xs"
              label="Update"
              icon="i-lucide-download"
              :loading="working === r.major"
              :disabled="working !== null && working !== r.major"
              :data-e2e="`java-update-${r.major}`"
              @click="update(r.major)"
            />
          </div>
        </li>
      </ul>
      <p v-if="runtimes.some((r) => r.latest)" class="text-xs text-muted">
        Newer Java builds bring security and bug fixes. Updating downloads the new build beside the
        old one; running servers keep going and switch at their next restart.
      </p>
      <p v-if="failed" class="text-xs text-muted">
        Couldn't check for newer Java: {{ failed.error.replace(/\.$/, '') }}.
      </p>
    </div>
  </UCard>
</template>
