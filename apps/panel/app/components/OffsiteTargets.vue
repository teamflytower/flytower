<script setup lang="ts">
/** S3-compatible buckets that servers can copy their backups to. */
interface Target {
  id: number
  name: string
  kind: string
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  encrypt: boolean
  servers: string[]
}
interface KeyState {
  publicKey: string
  createdAt: string
  kitAt: string | null
  imported: boolean
}
const toast = useToast()
const withElevation = useElevation()
const { data: targets, refresh } = await useFetch<Target[]>('/api/system/backup-targets', {
  default: () => [],
})
const { data: keyData, refresh: refreshKey } = await useFetch<{ key: KeyState | null }>(
  '/api/system/backup-key',
  { default: () => ({ key: null }) },
)
const key = computed(() => keyData.value?.key ?? null)
// Flytower Connect, offered once the linked plan includes backup storage.
const { data: connect } = await useFetch<{
  linked: boolean
  entitlements?: { backup_gb?: number }
}>('/api/system/connect', { default: () => ({ linked: false }) })
const connectTarget = computed(() => targets.value?.find((t) => t.kind === 'connect'))
const connectGb = computed(() =>
  connect.value?.linked ? (connect.value.entitlements?.backup_gb ?? 0) : 0,
)
const { data: usage, refresh: refreshUsage } = await useFetch<{
  usedBytes: number
  limitBytes: number
} | null>('/api/system/connect/backups', {
  default: () => null,
  immediate: !!connectTarget.value,
})
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`
const addingConnect = ref(false)
async function useConnectTarget() {
  addingConnect.value = true
  try {
    const added = await withElevation(() =>
      $fetch<{ keyMade: boolean }>('/api/system/backup-targets/connect' as string, {
        method: 'POST',
      }),
    )
    toast.add({ title: 'Added Flytower Connect', color: 'success' })
    await Promise.all([refresh(), refreshKey()])
    await refreshUsage()
    if (added?.keyMade) kitOpen.value = true
  } catch (err) {
    toast.add({ title: "Couldn't add it", description: errorMessage(err), color: 'error' })
  } finally {
    addingConnect.value = false
  }
}

const anyEncrypted = computed(() => targets.value?.some((t) => t.encrypt) ?? false)

const open = ref(false)
const blank = () => ({
  name: '',
  endpoint: '',
  region: 'auto',
  bucket: '',
  prefix: 'flytower',
  accessKeyId: '',
  secretAccessKey: '',
  encrypt: true,
})
const form = reactive(blank())
const testing = ref(false)
const saving = ref(false)
const result = ref<{ ok: boolean; message: string } | null>(null)

const examples = [
  { label: 'Backblaze B2', endpoint: 'https://s3.<region>.backblazeb2.com' },
  { label: 'Cloudflare R2', endpoint: 'https://<account id>.r2.cloudflarestorage.com' },
  { label: 'Wasabi', endpoint: 'https://s3.<region>.wasabisys.com' },
  { label: 'AWS S3', endpoint: 'https://s3.<region>.amazonaws.com' },
]

async function test() {
  testing.value = true
  result.value = null
  try {
    await $fetch<unknown>('/api/system/backup-targets/test' as string, {
      method: 'POST',
      body: form,
    })
    result.value = { ok: true, message: 'Connected: wrote, read and deleted a test file.' }
  } catch (err) {
    result.value = { ok: false, message: errorMessage(err) }
  } finally {
    testing.value = false
  }
}

async function add() {
  saving.value = true
  try {
    const added = await withElevation(() =>
      $fetch<{ keyMade: boolean }>('/api/system/backup-targets' as string, {
        method: 'POST',
        body: form,
      }),
    )
    toast.add({ title: `Added ${form.name}`, color: 'success' })
    open.value = false
    Object.assign(form, blank())
    result.value = null
    refresh()
    await refreshKey()
    if (added?.keyMade) kitOpen.value = true
  } catch (err) {
    result.value = { ok: false, message: errorMessage(err) }
  } finally {
    saving.value = false
  }
}

// ------------------------------------------------------------- encryption

const switching = ref<number | null>(null)
async function setEncrypt(t: Target, encrypt: boolean) {
  switching.value = t.id
  try {
    const out = await withElevation(() =>
      $fetch<{ keyMade: boolean }>(`/api/system/backup-targets/${t.id}` as string, {
        method: 'PATCH',
        body: { encrypt },
      }),
    )
    toast.add({
      title: encrypt
        ? `New copies to ${t.name} are encrypted`
        : `New copies to ${t.name} are not encrypted`,
      description: 'Existing copies are unchanged.',
      color: 'success',
    })
    await Promise.all([refresh(), refreshKey()])
    if (out?.keyMade) kitOpen.value = true
  } catch (err) {
    toast.add({ title: "Couldn't change it", description: errorMessage(err), color: 'error' })
  } finally {
    switching.value = null
  }
}

/** The recovery kit dialog, opened after a key is made and from the key card. */
const kitOpen = ref(false)
const downloading = ref(false)
async function downloadKit() {
  downloading.value = true
  try {
    const text = await withElevation(() =>
      $fetch<string>('/api/system/backup-key/kit' as string, {
        method: 'POST',
        responseType: 'text',
      }),
    )
    if (typeof text !== 'string') return
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'flytower-recovery-kit.txt'
    a.click()
    URL.revokeObjectURL(url)
    kitOpen.value = false
    await refreshKey()
  } catch (err) {
    toast.add({
      title: "Couldn't download the recovery kit",
      description: errorMessage(err),
      color: 'error',
    })
  } finally {
    downloading.value = false
  }
}

const importOpen = ref(false)
const kitText = ref('')
const importing = ref(false)
const importError = ref('')
async function importKit() {
  importing.value = true
  importError.value = ''
  try {
    await withElevation(() =>
      $fetch<unknown>('/api/system/backup-key/import' as string, {
        method: 'POST',
        body: { kit: kitText.value },
      }),
    )
    toast.add({
      title: 'Backup key added',
      description: 'Copies made with this key can be restored.',
      color: 'success',
    })
    importOpen.value = false
    kitText.value = ''
    await refreshKey()
  } catch (err) {
    importError.value = errorMessage(err)
  } finally {
    importing.value = false
  }
}

// A rebuilt machine finds the copies its old install made.
const finding = ref<number | null>(null)
async function findCopies(t: Target) {
  finding.value = t.id
  try {
    const out = await $fetch<{ found: number; added: number; skipped: number }>(
      `/api/system/backup-targets/${t.id}/discover` as string,
      { method: 'POST' },
    )
    toast.add({
      title: out.added
        ? `Found ${out.added} ${out.added === 1 ? 'backup' : 'backups'}`
        : 'No new backups found',
      description: out.skipped
        ? `${out.skipped} encrypted with another key. Add its recovery kit to use them.`
        : undefined,
      color: out.added ? 'success' : 'neutral',
    })
  } catch (err) {
    toast.add({ title: "Couldn't look", description: errorMessage(err), color: 'error' })
  } finally {
    finding.value = null
  }
}

const removing = ref<Target | null>(null)
async function remove() {
  const t = removing.value
  if (!t) return
  try {
    await withElevation(() =>
      $fetch<unknown>(`/api/system/backup-targets/${t.id}` as string, { method: 'DELETE' }),
    )
    toast.add({ title: `Removed ${t.name}`, color: 'success' })
    removing.value = null
    refresh()
  } catch (err) {
    toast.add({ title: "Couldn't remove it", description: errorMessage(err), color: 'error' })
  }
}
</script>

<template>
  <UCard data-e2e="offsite-targets">
    <template #header>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div class="min-w-0">
          <h2 class="text-base font-semibold">Off-site backups</h2>
          <p class="mt-1 text-sm text-muted">
            Buckets for off-site backup copies. Pick one per server under Backups.
            <HelpLink to="backups#off-site-copies" />
          </p>
        </div>
        <UButton
          icon="i-lucide-plus"
          label="Add storage"
          class="shrink-0 self-start"
          @click="open = true"
        />
      </div>
    </template>
    <UAlert
      v-if="key && !key.kitAt"
      color="warning"
      variant="subtle"
      icon="i-lucide-key-round"
      title="Download your recovery kit"
      description="Lose this machine and the recovery kit, and nobody can open encrypted copies."
      class="mb-4"
      data-e2e="recovery-kit-reminder"
      :actions="[
        {
          label: 'Download recovery kit',
          icon: 'i-lucide-download',
          loading: downloading,
          onClick: downloadKit,
        },
      ]"
    />
    <div
      v-if="connectGb && !connectTarget"
      class="mb-4 flex flex-col gap-3 rounded-md border border-default p-3 sm:flex-row sm:items-center sm:justify-between"
      data-e2e="connect-offer"
    >
      <div class="text-sm">
        <p class="font-medium">Flytower Connect</p>
        <p class="text-muted">{{ connectGb }} GB of encrypted storage in your plan.</p>
      </div>
      <UButton
        label="Use Connect"
        icon="i-lucide-cloud-upload"
        class="shrink-0 self-start sm:self-center"
        :loading="addingConnect"
        @click="useConnectTarget"
      />
    </div>
    <ul v-if="targets?.length" class="divide-y divide-default">
      <li v-for="t in targets" :key="t.id" class="flex items-center justify-between gap-4 py-2">
        <div class="min-w-0">
          <p class="font-medium">{{ t.name }}</p>
          <template v-if="t.kind === 'connect'">
            <p v-if="usage" class="text-xs text-muted" data-e2e="connect-usage">
              {{ gb(usage.usedBytes) }} of {{ gb(usage.limitBytes) }} used
            </p>
            <UProgress
              v-if="usage && usage.limitBytes"
              :model-value="Math.min(100, (usage.usedBytes / usage.limitBytes) * 100)"
              size="xs"
              class="my-1 max-w-48"
            />
          </template>
          <p v-else class="truncate font-mono text-xs text-muted">
            {{ t.bucket }}/{{ t.prefix }} · {{ t.endpoint }}
          </p>
          <p class="text-xs text-muted">
            {{
              t.servers.length ? `Used by ${t.servers.join(', ')}` : 'Not used by any server yet'
            }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <UBadge
            v-if="t.kind === 'connect'"
            icon="i-lucide-lock"
            label="Encrypted"
            color="neutral"
            variant="subtle"
          />
          <USwitch
            v-else
            :model-value="t.encrypt"
            :loading="switching === t.id"
            label="Encrypt"
            :aria-label="`Encrypt copies to ${t.name}`"
            :data-e2e="`encrypt-${t.name}`"
            @update:model-value="(v: boolean) => setEncrypt(t, v)"
          />
          <UTooltip text="Find copies">
            <UButton
              icon="i-lucide-search"
              color="neutral"
              variant="ghost"
              :loading="finding === t.id"
              :aria-label="`Find copies in ${t.name}`"
              :data-e2e="`find-copies-${t.name}`"
              @click="findCopies(t)"
            />
          </UTooltip>
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            :aria-label="`Remove ${t.name}`"
            @click="removing = t"
          />
        </div>
      </li>
    </ul>
    <p v-else class="text-sm text-muted">None yet. Any S3-compatible storage works.</p>

    <div
      class="mt-4 flex flex-col gap-3 border-t border-default pt-4 sm:flex-row sm:items-start sm:justify-between"
      data-e2e="backup-key"
    >
      <div class="min-w-0 text-sm">
        <p class="flex items-center gap-1.5 font-medium">
          <UIcon name="i-lucide-lock" class="size-4" /> Encryption key
        </p>
        <template v-if="key">
          <p class="mt-1 text-muted">
            Post-quantum (ML-KEM-768 with X25519), made
            {{ formatDateTime(key.createdAt) }}{{ key.imported ? ' from a recovery kit' : '' }}.
            {{
              key.kitAt
                ? `Recovery kit last downloaded ${formatDateTime(key.kitAt)}.`
                : 'Recovery kit not downloaded yet.'
            }}
            {{ anyEncrypted ? '' : 'Not in use.' }}
          </p>
          <p class="mt-1 truncate font-mono text-xs text-muted" :title="key.publicKey">
            {{ key.publicKey }}
          </p>
        </template>
        <p v-else class="mt-1 text-muted">
          None yet. Rebuilding a machine? Add the key from your recovery kit first.
        </p>
      </div>
      <UButton
        v-if="key"
        :label="key.kitAt ? 'Download again' : 'Download recovery kit'"
        icon="i-lucide-download"
        color="neutral"
        variant="outline"
        class="shrink-0 self-start"
        @click="kitOpen = true"
      />
      <UButton
        v-else
        label="Use a recovery kit"
        icon="i-lucide-key-round"
        color="neutral"
        variant="outline"
        class="shrink-0 self-start"
        @click="importOpen = true"
      />
    </div>

    <USlideover v-model:open="open" title="Add storage" :ui="{ content: 'w-full sm:max-w-lg' }">
      <template #body>
        <form class="space-y-4" @submit.prevent="add">
          <UFormField label="Name" required description="Just for you, like “B2” or “R2”.">
            <UInput v-model="form.name" class="w-full" maxlength="40" />
          </UFormField>
          <UFormField label="Endpoint" required>
            <UInput
              v-model="form.endpoint"
              class="w-full font-mono"
              placeholder="https://s3.eu-central-003.backblazeb2.com"
            />
            <template #help>
              <ul class="space-y-0.5 text-xs">
                <li v-for="e in examples" :key="e.label">
                  {{ e.label }}: <code>{{ e.endpoint }}</code>
                </li>
              </ul>
            </template>
          </UFormField>
          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField label="Bucket" description="Its name, as made with your provider." required>
              <UInput v-model="form.bucket" class="w-full font-mono" />
            </UFormField>
            <UFormField label="Region" description="“auto” suits most.">
              <UInput v-model="form.region" class="w-full font-mono" />
            </UFormField>
          </div>
          <UFormField label="Folder in the bucket">
            <UInput v-model="form.prefix" class="w-full font-mono" />
          </UFormField>
          <UFormField label="Access key ID" required>
            <UInput v-model="form.accessKeyId" class="w-full font-mono" autocomplete="off" />
          </UFormField>
          <UFormField
            label="Secret access key"
            required
            description="Stored encrypted, and never shown again."
          >
            <UInput
              v-model="form.secretAccessKey"
              type="password"
              class="w-full font-mono"
              autocomplete="off"
            />
          </UFormField>
          <UFormField
            description="Encrypted here before upload. File names and sizes stay visible."
          >
            <USwitch v-model="form.encrypt" label="Encrypt copies before upload" />
          </UFormField>
          <UAlert
            v-if="result"
            :color="result.ok ? 'success' : 'error'"
            variant="subtle"
            :icon="result.ok ? 'i-lucide-check' : 'i-lucide-circle-alert'"
            :title="result.message"
          />
          <div class="flex justify-end gap-2">
            <UButton
              label="Test"
              color="neutral"
              variant="outline"
              :loading="testing"
              @click="test"
            />
            <UButton type="submit" label="Add" :loading="saving" />
          </div>
        </form>
      </template>
    </USlideover>

    <UModal v-model:open="kitOpen" title="Download your recovery kit">
      <template #body>
        <div class="space-y-3 text-sm">
          <p>
            Off-site copies are now encrypted with a key that lives on this machine. The recovery
            kit is a small text file holding that key, with instructions.
          </p>
          <p>
            <strong>Keep it somewhere that isn't this machine</strong>, like a password manager. If
            this machine is lost without it, the encrypted copies can't be opened by anyone. Anyone
            who has both the kit and access to your storage can open them, so keep it private.
          </p>
          <p class="text-muted">You're asked for your passkey.</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Later" color="neutral" variant="ghost" @click="kitOpen = false" />
          <UButton
            label="Download recovery kit"
            icon="i-lucide-download"
            :loading="downloading"
            data-e2e="download-kit"
            @click="downloadKit"
          />
        </div>
      </template>
    </UModal>

    <UModal v-model:open="importOpen" title="Use a recovery kit">
      <template #body>
        <form class="space-y-3 text-sm" @submit.prevent="importKit">
          <p>
            Paste the recovery kit from your old panel, so copies it encrypted can be restored here.
            New encrypted copies use the same key. This only works before a key has been made here.
          </p>
          <UTextarea
            v-model="kitText"
            :rows="6"
            class="w-full font-mono"
            placeholder="# Flytower backup recovery kit …"
            autocomplete="off"
          />
          <UAlert
            v-if="importError"
            color="error"
            variant="subtle"
            icon="i-lucide-circle-alert"
            :title="importError"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="importOpen = false" />
          <UButton
            label="Add key"
            :loading="importing"
            :disabled="!kitText.trim()"
            @click="importKit"
          />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!removing"
      :title="`Remove ${removing?.name}?`"
      @update:open="(o: boolean) => !o && (removing = null)"
    >
      <template #body>
        <p class="text-sm">
          Servers using it stop copying backups off-site. Copies already in the bucket are left
          there, and you're asked for your passkey.
        </p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="removing = null" />
          <UButton label="Remove" color="error" @click="remove" />
        </div>
      </template>
    </UModal>
  </UCard>
</template>
