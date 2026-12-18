<script setup lang="ts">
import {
  impliedBy,
  PERMISSION_AREAS,
  PERMISSION_LABELS,
  type Permission,
} from '#shared/permissions'
import { KEY_EXPIRY_LABELS, type ApiKeyView, type KeyExpiry } from '#shared/api-keys'
/**
 * API keys for one owner: yourself (no `owner`) or a service account. Lists them, makes one
 * (shown once) and revokes them.
 */
const props = defineProps<{ owner?: number; ownerName?: string }>()

interface KeysView {
  keys: ApiKeyView[]
  choices: { permissions: Permission[]; servers: { name: string; displayName: string }[] }
}

const toast = useToast()
const copy = useCopy()
const withElevation = useElevation()
const { data, refresh } = await useFetch<KeysView>('/api/keys', {
  query: computed(() => (props.owner ? { owner: props.owner } : {})),
  key: `api-keys-${props.owner ?? 'me'}`,
})

// Only shown once a key is made, in the browser, so this is the address people use.
const mcpUrl = computed(() => `${import.meta.client ? location.origin : ''}/api/mcp`)
const serverName = (name: string) =>
  data.value?.choices.servers.find((s) => s.name === name)?.displayName ?? name

function scopeText(k: ApiKeyView) {
  const ps = k.permissions
  const what =
    ps === null
      ? 'Everything the owner can do'
      : ps.length <= 3
        ? ps.map((p) => PERMISSION_LABELS[p].label).join(', ')
        : `${ps.length} permissions`
  const where = k.servers === null ? 'all servers' : k.servers.map(serverName).join(', ')
  return `${what}, on ${where}`
}

// ------------------------------------------------------------------ make

const making = ref(false)
const busy = ref(false)
const made = ref<string | null>(null)
const form = reactive({
  name: '',
  expires: '90d' as KeyExpiry,
  everything: true,
  permissions: [] as Permission[],
  allServers: true,
  servers: [] as string[],
  destructive: false,
})
const expiryItems = Object.entries(KEY_EXPIRY_LABELS).map(([value, label]) => ({ value, label }))
const serverItems = computed(() =>
  (data.value?.choices.servers ?? []).map((s) => ({ label: s.displayName, value: s.name })),
)

/** The areas, with only the permissions this owner has. */
const areas = computed(() => {
  const held = new Set(data.value?.choices.permissions ?? [])
  return PERMISSION_AREAS.map((a) => ({
    ...a,
    permissions: a.permissions.filter((p) => held.has(p)),
  })).filter((a) => a.permissions.length)
})
const locked = computed(() => impliedBy(form.permissions))

function startMaking() {
  Object.assign(form, {
    name: '',
    expires: '90d',
    everything: true,
    permissions: [],
    allServers: true,
    servers: [],
    destructive: false,
  })
  made.value = null
  making.value = true
}

function toggle(p: Permission, on: boolean | 'indeterminate') {
  form.permissions =
    on === true ? [...form.permissions, p] : form.permissions.filter((x) => x !== p)
}

async function make() {
  busy.value = true
  try {
    const res = await withElevation(() =>
      $fetch<{ token: string }>('/api/keys', {
        method: 'POST',
        body: {
          owner: props.owner,
          name: form.name.trim(),
          expires: form.expires,
          permissions: form.everything ? null : form.permissions,
          servers: form.allServers ? null : form.servers,
          destructive: form.destructive,
        },
      }),
    )
    made.value = res.token
    await refresh()
  } catch (e) {
    toast.add({ title: errorMessage(e), color: 'error' })
  } finally {
    busy.value = false
  }
}

const canMake = computed(
  () =>
    form.name.trim() &&
    (form.everything || form.permissions.length) &&
    (form.allServers || form.servers.length),
)

// ------------------------------------------------------------------ revoke

const revoking = ref<ApiKeyView | null>(null)

async function revoke() {
  const k = revoking.value
  if (!k) return
  try {
    await $fetch<unknown>(`/api/keys/${k.id}` as string, { method: 'DELETE' })
    toast.add({ title: `Revoked ${k.name}`, color: 'success' })
    revoking.value = null
    await refresh()
  } catch (e) {
    toast.add({ title: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <div data-e2e="api-keys">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <slot name="intro" />
      <UButton
        icon="i-lucide-key-round"
        label="New key"
        class="shrink-0 self-start"
        data-e2e="api-key-new"
        @click="startMaking"
      />
    </div>

    <p v-if="!data?.keys.length" class="mt-3 text-sm text-muted">No keys yet.</p>
    <ul v-else class="mt-3 divide-y divide-default">
      <li
        v-for="k in data.keys"
        :key="k.id"
        class="flex items-center justify-between gap-4 py-2"
        :data-e2e="`api-key-${k.name}`"
      >
        <div class="min-w-0 text-sm">
          <p class="flex flex-wrap items-center gap-2 font-medium">
            {{ k.name }}
            <code class="text-xs text-muted">{{ k.prefix }}…</code>
            <UBadge
              v-if="k.destructive"
              label="Destructive actions"
              color="warning"
              variant="subtle"
              size="sm"
            />
          </p>
          <p class="text-muted">{{ scopeText(k) }}</p>
          <p class="text-xs text-muted">
            Made {{ formatDate(k.createdAt) }}{{ k.createdBy ? ` by ${k.createdBy}` : '' }} ·
            {{
              k.lastUsedAt
                ? `Last used ${formatDateTime(k.lastUsedAt)}${k.lastUsedIp ? ` from ${k.lastUsedIp}` : ''}`
                : 'Never used'
            }}
            ·
            {{ k.expiresAt ? `Expires ${formatDate(k.expiresAt)}` : 'Never expires' }}
          </p>
        </div>
        <UButton
          label="Revoke"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="`Revoke ${k.name}`"
          @click="revoking = k"
        />
      </li>
    </ul>

    <UModal
      v-model:open="making"
      :title="ownerName ? `New key for ${ownerName}` : 'New API key'"
      :dismissible="!made"
    >
      <template #body>
        <div v-if="made" class="space-y-3" data-e2e="api-key-made">
          <p class="text-sm">Copy the key now. This is the only time it's shown.</p>
          <div class="flex gap-2">
            <UInput :model-value="made" readonly class="w-full font-mono" />
            <UButton icon="i-lucide-copy" label="Copy" @click="copy(made, 'Key')" />
          </div>
          <p class="text-xs text-muted">
            Send it as <code>Authorization: Bearer …</code>. See
            <HelpLink to="api-keys">API keys</HelpLink> for examples. For an AI assistant, the MCP
            address is <code>{{ mcpUrl }}</code
            >.
          </p>
          <div class="flex justify-end">
            <UButton label="Done" @click="making = false" />
          </div>
        </div>
        <form v-else class="space-y-4" @submit.prevent="make">
          <UFormField label="Name" description="What uses it, so you know which to revoke.">
            <UInput
              v-model="form.name"
              maxlength="60"
              class="w-full"
              placeholder="Backup script"
              data-e2e="api-key-name"
            />
          </UFormField>
          <UFormField label="Expires">
            <USelect v-model="form.expires" :items="expiryItems" class="w-full" />
          </UFormField>

          <UFormField label="Can do">
            <URadioGroup
              v-model="form.everything"
              :items="[
                {
                  label: ownerName ? `Everything ${ownerName} can do` : 'Everything you can do',
                  value: true,
                },
                { label: 'Only what I pick', value: false },
              ]"
            />
          </UFormField>
          <div v-if="!form.everything" class="space-y-3 rounded-md border border-default p-3">
            <fieldset v-for="a in areas" :key="a.label" class="space-y-1">
              <legend class="text-sm font-medium">{{ a.label }}</legend>
              <UCheckbox
                v-for="p in a.permissions"
                :key="p"
                :label="PERMISSION_LABELS[p].label"
                :description="
                  locked[p]
                    ? `Comes with ${PERMISSION_LABELS[locked[p]!].label}`
                    : PERMISSION_LABELS[p].help
                "
                :model-value="form.permissions.includes(p) || !!locked[p]"
                :disabled="!!locked[p]"
                :data-e2e="`api-key-perm-${p}`"
                @update:model-value="(v: boolean | 'indeterminate') => toggle(p, v)"
              />
            </fieldset>
          </div>

          <UFormField label="On">
            <URadioGroup
              v-model="form.allServers"
              :items="[
                { label: 'All servers, including new ones', value: true },
                { label: 'Only the servers I pick', value: false },
              ]"
            />
          </UFormField>
          <USelectMenu
            v-if="!form.allServers"
            v-model="form.servers"
            :items="serverItems"
            value-key="value"
            multiple
            placeholder="Pick servers"
            class="w-full"
          />

          <USwitch
            v-model="form.destructive"
            label="Allow destructive actions"
            description="Things the panel asks a passkey for: restoring and deleting backups, deleting servers, system changes. Leave off unless the key needs them."
            data-e2e="api-key-destructive"
          />

          <p class="text-xs text-muted">
            A key never has more access than its owner, and can't manage people, roles or access, or
            open SSH. Making it asks for your passkey.
          </p>
          <div class="flex justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="making = false" />
            <UButton
              type="submit"
              label="Make key"
              :loading="busy"
              :disabled="!canMake"
              data-e2e="api-key-make"
            />
          </div>
        </form>
      </template>
    </UModal>

    <UModal
      :open="!!revoking"
      :title="`Revoke ${revoking?.name}?`"
      @update:open="(o: boolean) => !o && (revoking = null)"
    >
      <template #body>
        <p class="text-sm">
          Anything using it stops working straight away. This can't be undone; make a new key if you
          need one again.
        </p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="revoking = null" />
          <UButton label="Revoke" color="error" data-e2e="api-key-revoke" @click="revoke" />
        </div>
      </template>
    </UModal>
  </div>
</template>
