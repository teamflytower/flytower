<script setup lang="ts">
/** Links this panel to Flytower Connect: server addresses, uptime checks and off-site backups. */
import type { ConnectState } from '#shared/connect'

const toast = useToast()
const withElevation = useElevation()
const { data: connect, error } = await useFetch<ConnectState>('/api/system/connect')

const busy = ref<'link' | 'cancel' | 'unlink' | 'code' | null>(null)
const confirming = ref(false)
const recoveryCode = ref<string | null>(null)

const linking = computed(() =>
  connect.value && !connect.value.linked ? connect.value.linking : null,
)

// While a code waits for approval, hold a request open until it changes: no polling.
let waiting = false
async function waitForApproval() {
  if (waiting) return
  waiting = true
  try {
    while (linking.value) {
      connect.value = await $fetch<ConnectState>('/api/system/connect/link/wait')
    }
    if (connect.value?.linked)
      toast.add({ title: `Linked as ${connect.value.name}`, color: 'success' })
  } catch (err) {
    toast.add({ title: 'Lost track of the link', description: errorMessage(err), color: 'error' })
  } finally {
    waiting = false
  }
}
onMounted(() => {
  if (linking.value) void waitForApproval()
})

async function link() {
  busy.value = 'link'
  try {
    connect.value = await withElevation(() =>
      $fetch<ConnectState>('/api/system/connect/link', { method: 'POST' }),
    )
    void waitForApproval()
  } catch (err) {
    toast.add({ title: "Couldn't start linking", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = null
  }
}

async function cancel() {
  busy.value = 'cancel'
  try {
    connect.value = await $fetch<ConnectState>('/api/system/connect/link', { method: 'DELETE' })
  } finally {
    busy.value = null
  }
}

async function unlink() {
  busy.value = 'unlink'
  try {
    const res = await withElevation(() =>
      $fetch<ConnectState & { reached: boolean }>('/api/system/connect', { method: 'DELETE' }),
    )
    connect.value = res
    confirming.value = false
    recoveryCode.value = null
    toast.add({
      title: 'Unlinked',
      description: res.reached ? undefined : "Connect couldn't be reached. Remove it there too.",
      color: res.reached ? 'success' : 'warning',
    })
  } catch (err) {
    toast.add({ title: "Couldn't unlink", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = null
  }
}

async function showRecoveryCode() {
  busy.value = 'code'
  try {
    recoveryCode.value = (
      await withElevation(() => $fetch<{ code: string }>('/api/system/connect/recovery-code'))
    ).code
  } catch (err) {
    toast.add({ title: "Couldn't show the code", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = null
  }
}

const { copied, copy } = useCopyButton()

const outcomeText: Record<string, string> = {
  denied: 'The code was refused.',
  expired: 'The code ran out. Try again.',
  failed: "Linking didn't finish.",
}

const plan = computed(() => {
  if (!connect.value?.linked) return []
  const e = connect.value.entitlements
  const out: string[] = []
  if (e.hostnames) out.push(`${e.hostnames} ${e.hostnames === 1 ? 'address' : 'addresses'}`)
  if (e.uptime_interval) {
    out.push(
      e.uptime_interval < 120
        ? 'uptime checks every minute'
        : `uptime checks every ${Math.round(e.uptime_interval / 60)} minutes`,
    )
  }
  if (e.backup_gb) out.push(`${e.backup_gb} GB of backups`)
  return out
})
</script>

<template>
  <UCard data-doc="system.connect">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <h2 class="flex items-center gap-2 font-semibold">
          <UIcon name="i-lucide-cloud" class="size-5" />
          Flytower Connect
        </h2>
        <UBadge
          v-if="connect"
          variant="subtle"
          :color="!connect.linked ? 'neutral' : connect.online ? 'success' : 'warning'"
          :label="!connect.linked ? 'Not linked' : connect.online ? 'Online' : 'Offline'"
          data-e2e="connect-state"
        />
      </div>
    </template>

    <UAlert v-if="error" color="error" variant="subtle" :title="errorMessage(error)" />

    <div v-else-if="connect && !connect.linked" class="space-y-4 text-sm">
      <p>Server addresses, uptime checks and off-site backups, from your Connect account.</p>

      <div v-if="linking" class="space-y-3" data-e2e="connect-linking">
        <p class="text-muted">
          Approve this code in your Connect account. Rebuilt machine? Enter your recovery code there
          to keep the same box.
        </p>
        <p class="font-mono text-2xl font-semibold tracking-widest" data-e2e="connect-code">
          {{ linking.userCode }}
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton
            :to="linking.verificationUrl"
            target="_blank"
            label="Open Connect"
            icon="i-lucide-external-link"
          />
          <UButton
            label="Cancel"
            color="neutral"
            variant="ghost"
            :loading="busy === 'cancel'"
            @click="cancel"
          />
        </div>
      </div>

      <template v-else>
        <UAlert
          v-if="connect.lastOutcome"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="outcomeText[connect.lastOutcome]"
          :description="connect.error ?? undefined"
        />
        <UButton label="Link" icon="i-lucide-link" :loading="busy === 'link'" @click="link" />
      </template>
    </div>

    <div v-else-if="connect && connect.linked" class="space-y-4 text-sm">
      <dl class="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
        <dt class="text-muted">Name</dt>
        <dd class="font-medium" data-e2e="connect-name">{{ connect.name }}</dd>
        <dt class="text-muted">Addresses</dt>
        <dd class="font-mono break-all">
          <span v-if="connect.hostnames.length">{{ connect.hostnames.join(', ') }}</span>
          <span v-else class="text-muted">None yet</span>
        </dd>
        <template v-if="plan.length">
          <dt class="text-muted">Includes</dt>
          <dd>{{ plan.join(', ') }}</dd>
        </template>
        <dt class="text-muted">Linked</dt>
        <dd>{{ formatDateTime(connect.linkedAt) }}</dd>
      </dl>

      <UAlert
        v-if="!connect.online && connect.error"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="Can't reach Connect"
        :description="connect.error"
      />

      <UAlert
        v-if="recoveryCode"
        color="info"
        variant="subtle"
        icon="i-lucide-key-round"
        title="Recovery code"
        description="Keep it safe. It links a rebuilt panel back as this one."
        data-e2e="connect-recovery-code"
      >
        <template #actions>
          <span class="font-mono font-semibold">{{ recoveryCode }}</span>
          <UButton
            :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
            :aria-label="copied ? 'Copied' : 'Copy recovery code'"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="copy(recoveryCode, 'Recovery code')"
          />
        </template>
      </UAlert>

      <div class="flex flex-wrap gap-2">
        <UButton
          v-if="!recoveryCode"
          label="Show recovery code"
          icon="i-lucide-key-round"
          color="neutral"
          variant="outline"
          :loading="busy === 'code'"
          @click="showRecoveryCode"
        />
        <UButton
          label="Unlink"
          color="error"
          variant="ghost"
          :disabled="!!busy"
          @click="confirming = true"
        />
      </div>
    </div>

    <UModal
      :open="confirming"
      title="Unlink from Flytower Connect?"
      @update:open="(o: boolean) => !o && (confirming = false)"
    >
      <template #body>
        <p class="text-sm">
          Its addresses stop working and uptime checks stop. You can link again later.
        </p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="confirming = false" />
          <UButton label="Unlink" color="error" :loading="busy === 'unlink'" @click="unlink" />
        </div>
      </template>
    </UModal>
  </UCard>
</template>
