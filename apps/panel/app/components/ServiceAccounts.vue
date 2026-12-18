<script setup lang="ts">
import type { PeopleView, Person } from '~/utils/people'
/**
 * Members that aren't people: they never sign in, have roles like anyone else, and act
 * through API keys (#127).
 */
const toast = useToast()
const can = useCan()
const withElevation = useElevation()
const { data, refresh } = await useFetch<PeopleView>('/api/people')
const { data: servers } = await useFetch<Server[]>('/api/servers', { default: () => [] })

const accounts = computed(() => (data.value?.people ?? []).filter((p) => p.kind === 'service'))
const roleName = (id: string) => data.value?.roles.find((r) => r.id === id)?.name ?? id
const serverName = (name: string | null) =>
  name === null ? 'all servers' : (servers.value.find((s) => s.name === name)?.displayName ?? name)
// A service account can't be an Owner.
const roleItems = computed(() =>
  (data.value?.roles ?? [])
    .filter((r) => r.id !== 'owner')
    .map((r) => ({ label: r.name, value: r.id, description: roleHelp(r) })),
)
const scopeItems = computed(() => [
  { label: 'All servers', value: '*' },
  ...servers.value.map((s) => ({ label: s.displayName, value: s.name })),
])
const fromScope = (scope: string) => (scope === '*' ? null : scope)
const busy = ref(false)

async function act(fn: () => Promise<unknown>, done: string) {
  try {
    await withElevation(fn)
    toast.add({ title: done, color: 'success' })
    await refresh()
    return true
  } catch (e) {
    toast.add({ title: errorMessage(e), color: 'error' })
    return false
  }
}

// ------------------------------------------------------------------ make

const making = ref(false)
const newAccount = reactive({ name: '', roleId: 'operator', scope: '*' })

function startMaking() {
  Object.assign(newAccount, { name: '', roleId: 'operator', scope: '*' })
  making.value = true
}

async function make() {
  busy.value = true
  const name = newAccount.name.trim()
  const ok = await act(async () => {
    const { id } = await $fetch<{ id: number }>('/api/people/service-accounts', {
      method: 'POST',
      body: { name },
    })
    await $fetch<unknown>(`/api/people/${id}/grants` as string, {
      method: 'PUT',
      body: { grants: [{ roleId: newAccount.roleId, server: fromScope(newAccount.scope) }] },
    })
  }, `Made ${name}`)
  busy.value = false
  if (ok) making.value = false
}

// ------------------------------------------------------------------ roles

const editing = ref<Person | null>(null)
const rows = ref<{ roleId: string; scope: string }[]>([])

function edit(p: Person) {
  editing.value = p
  rows.value = p.grants.map((g) => ({ roleId: g.roleId, scope: g.server ?? '*' }))
  if (!rows.value.length) rows.value.push({ roleId: 'viewer', scope: '*' })
}

async function saveGrants() {
  const p = editing.value
  if (!p) return
  busy.value = true
  const ok = await act(
    () =>
      $fetch<unknown>(`/api/people/${p.id}/grants` as string, {
        method: 'PUT',
        body: { grants: rows.value.map((r) => ({ roleId: r.roleId, server: fromScope(r.scope) })) },
      }),
    `Saved what ${p.name} can do`,
  )
  busy.value = false
  if (ok) editing.value = null
}

// ------------------------------------------------------------------ keys and removing

const keysFor = ref<Person | null>(null)
const removing = ref<Person | null>(null)

async function remove() {
  const p = removing.value
  if (!p) return
  const ok = await act(
    () => $fetch<unknown>(`/api/people/${p.id}` as string, { method: 'DELETE' }),
    `Removed ${p.name}`,
  )
  if (ok) removing.value = null
}

async function closeKeys() {
  keysFor.value = null
  await refresh()
}
</script>

<template>
  <UCard data-e2e="service-accounts">
    <template #header>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div class="min-w-0">
          <h2 class="text-base font-semibold">Service accounts</h2>
          <p class="mt-1 text-sm text-muted">
            For scripts, bots and AI assistants that aren't tied to one person. They have roles like
            anyone else, never sign in, and act only through their API keys. Everything they do
            shows in Activity under their name.
            <HelpLink to="api-keys#service-accounts" />
          </p>
        </div>
        <UButton
          v-if="can('people.manage')"
          icon="i-lucide-bot"
          label="New service account"
          class="shrink-0 self-start"
          data-e2e="service-account-new"
          data-doc="access.new-service-account"
          @click="startMaking"
        />
      </div>
    </template>

    <p v-if="!accounts.length" class="text-sm text-muted">No service accounts yet.</p>
    <ul v-else class="divide-y divide-default">
      <li
        v-for="p in accounts"
        :key="p.id"
        class="flex items-center justify-between gap-4 py-2"
        :data-e2e="`service-account-${p.name}`"
      >
        <div class="min-w-0">
          <p class="font-medium">{{ p.name }}</p>
          <p class="flex flex-wrap gap-1 pt-0.5">
            <UBadge
              v-for="g in p.grants"
              :key="`${g.roleId}-${g.server}`"
              :label="`${roleName(g.roleId)} on ${serverName(g.server)}`"
              variant="subtle"
              color="neutral"
              size="sm"
            />
            <span v-if="!p.grants.length" class="text-xs text-warning">No access</span>
          </p>
          <p class="text-xs text-muted">
            Made {{ formatDate(p.joinedAt) }} · {{ p.apiKeys }}
            {{ p.apiKeys === 1 ? 'key' : 'keys' }}
          </p>
        </div>
        <div v-if="can('people.manage')" class="flex shrink-0 gap-1">
          <UButton
            icon="i-lucide-key-round"
            color="neutral"
            variant="ghost"
            :aria-label="`Keys for ${p.name}`"
            :data-e2e="`service-account-keys-${p.name}`"
            @click="keysFor = p"
          />
          <UButton
            icon="i-lucide-pencil"
            color="neutral"
            variant="ghost"
            :aria-label="`Change what ${p.name} can do`"
            @click="edit(p)"
          />
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            :aria-label="`Remove ${p.name}`"
            @click="removing = p"
          />
        </div>
      </li>
    </ul>

    <UModal v-model:open="making" title="New service account">
      <template #body>
        <form class="space-y-4" @submit.prevent="make">
          <UFormField label="Name" description="What it's for, as Activity will show it.">
            <UInput
              v-model="newAccount.name"
              maxlength="40"
              class="w-full"
              placeholder="Backup bot"
              data-e2e="service-account-name"
            />
          </UFormField>
          <UFormField label="Role">
            <USelect v-model="newAccount.roleId" :items="roleItems" class="w-full" />
          </UFormField>
          <UFormField label="On">
            <USelect v-model="newAccount.scope" :items="scopeItems" class="w-full" />
          </UFormField>
          <p class="text-xs text-muted">
            You can only give it access you have yourself. Then make it a key. Making it asks for
            your passkey.
          </p>
          <div class="flex justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="making = false" />
            <UButton
              type="submit"
              label="Make service account"
              :loading="busy"
              :disabled="!newAccount.name.trim()"
              data-e2e="service-account-make"
            />
          </div>
        </form>
      </template>
    </UModal>

    <UModal
      :open="!!editing"
      :title="`What ${editing?.name} can do`"
      @update:open="(o: boolean) => !o && (editing = null)"
    >
      <template #body>
        <form class="space-y-3" @submit.prevent="saveGrants">
          <div v-for="(r, n) in rows" :key="n" class="flex items-center gap-2">
            <USelect v-model="r.roleId" :items="roleItems" class="w-36" />
            <span class="text-sm text-muted">on</span>
            <USelect v-model="r.scope" :items="scopeItems" class="min-w-0 flex-1" />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              aria-label="Remove this role"
              @click="rows.splice(n, 1)"
            />
          </div>
          <UButton
            icon="i-lucide-plus"
            label="Add a role"
            color="neutral"
            variant="outline"
            size="sm"
            @click="rows.push({ roleId: 'viewer', scope: '*' })"
          />
          <p class="text-xs text-muted">
            Its keys follow straight away. Saving asks for your passkey.
          </p>
          <div class="flex justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="editing = null" />
            <UButton type="submit" label="Save" :loading="busy" />
          </div>
        </form>
      </template>
    </UModal>

    <USlideover
      :open="!!keysFor"
      :title="`Keys for ${keysFor?.name}`"
      description="Each key can do what the service account can, or less."
      @update:open="(o: boolean) => !o && closeKeys()"
    >
      <template #body>
        <ApiKeys v-if="keysFor" :owner="keysFor.id" :owner-name="keysFor.name" />
      </template>
    </USlideover>

    <UModal
      :open="!!removing"
      :title="`Remove ${removing?.name}?`"
      @update:open="(o: boolean) => !o && (removing = null)"
    >
      <template #body>
        <p class="text-sm">Its keys stop working straight away. You're asked for your passkey.</p>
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
