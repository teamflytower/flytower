<script setup lang="ts">
/**
 * System, Telemetry (#412): the Owner's two switches, what would be sent, the last 10 sends
 * exactly as they went, and Delete what was sent. Everything is off until switched on.
 */
interface Send {
  at: number
  kind: 'usage' | 'errors' | 'delete'
  status: number | null
  payload: unknown
}
interface State {
  available: boolean
  usage: boolean
  errors: boolean
  hasId: boolean
  log: Send[]
}

const toast = useToast()
const { data, refresh } = await useFetch<State>('/api/system/telemetry')
const saving = ref<'usage' | 'errors' | null>(null)

const confirmDelete = ref(false)
const deleting = ref(false)

async function set(key: 'usage' | 'errors', value: boolean) {
  saving.value = key
  try {
    const res = await $fetch<{ usage: boolean; errors: boolean; hasId: boolean }>(
      '/api/system/telemetry',
      { method: 'PUT', body: { [key]: value } },
    )
    await refresh()
    // Both off: offer to delete what went, once.
    if (!res.usage && !res.errors && res.hasId && data.value?.log.length) confirmDelete.value = true
  } catch (err) {
    toast.add({ title: "Couldn't change it", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = null
  }
}

async function deleteSent() {
  deleting.value = true
  try {
    await $fetch('/api/system/telemetry/delete', { method: 'POST' })
    confirmDelete.value = false
    toast.add({ title: 'Deleted', color: 'success' })
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't delete it", description: errorMessage(err), color: 'error' })
  } finally {
    deleting.value = false
  }
}

const previewOpen = ref(false)
const preview = ref<{ usage: unknown; errors: unknown[] } | null>(null)
const previewing = ref(false)
async function showPreview() {
  previewing.value = true
  try {
    preview.value = await $fetch<{ usage: unknown; errors: unknown[] }>(
      '/api/system/telemetry/preview',
    )
    previewOpen.value = true
  } catch (err) {
    toast.add({ title: "Couldn't build it", description: errorMessage(err), color: 'error' })
  } finally {
    previewing.value = false
  }
}

const json = (v: unknown) => JSON.stringify(v, null, 2)
const KIND = { usage: 'Usage statistics', errors: 'Error reports', delete: 'Delete' } as const
const open = ref<number | null>(null)
</script>

<template>
  <UCard v-if="data && !data.available">
    <p class="text-sm text-muted">This build doesn't send telemetry.</p>
  </UCard>
  <template v-else-if="data">
    <UCard data-doc="system.telemetry">
      <template #header>
        <h2 class="text-base font-semibold">Telemetry</h2>
        <p class="text-sm text-muted">
          Off unless you switch it on. Never names, addresses or anything typed.
          <HelpLink to="telemetry">What's sent</HelpLink>
        </p>
      </template>
      <div class="space-y-4">
        <div class="flex items-start justify-between gap-4">
          <div>
            <p class="font-medium">Usage statistics</p>
            <p class="text-sm text-muted">Versions and counts, once a day.</p>
          </div>
          <USwitch
            :model-value="data.usage"
            :loading="saving === 'usage'"
            aria-label="Usage statistics"
            data-e2e="telemetry-usage"
            @update:model-value="set('usage', $event)"
          />
        </div>
        <div class="flex items-start justify-between gap-4">
          <div>
            <p class="font-medium">Error reports</p>
            <p class="text-sm text-muted">Scrubbed errors, up to 20 a day.</p>
          </div>
          <USwitch
            :model-value="data.errors"
            :loading="saving === 'errors'"
            aria-label="Error reports"
            data-e2e="telemetry-errors"
            @update:model-value="set('errors', $event)"
          />
        </div>
      </div>
      <template #footer>
        <div class="flex flex-wrap gap-2">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-eye"
            label="See what's sent"
            :loading="previewing"
            @click="showPreview"
          />
          <UButton
            v-if="data.hasId"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            label="Delete what was sent"
            @click="confirmDelete = true"
          />
        </div>
      </template>
    </UCard>

    <UCard>
      <template #header><h2 class="text-base font-semibold">Last sends</h2></template>
      <p v-if="!data.log.length" class="text-sm text-muted">Nothing sent.</p>
      <ul v-else class="divide-y divide-default" data-e2e="telemetry-log">
        <li v-for="(s, i) in data.log" :key="s.at + s.kind" class="py-2">
          <button
            type="button"
            class="flex w-full items-center justify-between gap-3 text-left text-sm"
            :aria-expanded="open === i"
            @click="open = open === i ? null : i"
          >
            <span>{{ KIND[s.kind] }}</span>
            <span class="flex items-center gap-2 text-muted">
              {{ formatDateTime(s.at) }}
              <UBadge
                :color="s.status !== null && s.status < 300 ? 'success' : 'error'"
                variant="subtle"
                :label="s.status === null ? 'Not sent' : String(s.status)"
              />
              <UIcon
                :name="open === i ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
                class="size-4"
              />
            </span>
          </button>
          <pre
            v-if="open === i"
            class="mt-2 max-h-80 overflow-auto rounded-md bg-elevated p-3 font-mono text-xs"
            >{{ json(s.payload) }}</pre>
        </li>
      </ul>
    </UCard>

    <UModal v-model:open="previewOpen" title="What's sent" :ui="{ content: 'sm:max-w-2xl' }">
      <template #body>
        <div v-if="preview" class="space-y-4">
          <div>
            <p class="mb-1 text-sm font-medium">Usage statistics</p>
            <pre class="max-h-80 overflow-auto rounded-md bg-elevated p-3 font-mono text-xs">{{
              json(preview.usage)
            }}</pre>
          </div>
          <div>
            <p class="mb-1 text-sm font-medium">Error reports waiting</p>
            <p v-if="!preview.errors.length" class="text-sm text-muted">None.</p>
            <pre
              v-else
              class="max-h-80 overflow-auto rounded-md bg-elevated p-3 font-mono text-xs"
              >{{ json(preview.errors) }}</pre>
          </div>
        </div>
      </template>
    </UModal>

    <UModal
      v-model:open="confirmDelete"
      title="Delete what was sent?"
      description="Flytower deletes the error reports from this panel. Usage statistics aren't stored with its id."
    >
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Keep" @click="confirmDelete = false" />
        <UButton color="error" label="Delete" :loading="deleting" @click="deleteSent" />
      </template>
    </UModal>
  </template>
</template>
