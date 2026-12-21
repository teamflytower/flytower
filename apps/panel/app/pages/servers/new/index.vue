<script setup lang="ts">
import type { StarterSummary } from '#shared/starters'

useHead({ title: 'New server' })

const { data: starters, refresh } = await useFetch<StarterSummary[]>('/api/starters', {
  default: () => [],
})
const mine = computed(() => starters.value.filter((s) => s.mine))
const builtIn = computed(() => starters.value.filter((s) => !s.mine))
const toast = useToast()

function menu(s: StarterSummary) {
  return [
    [
      { label: 'Rename', icon: 'i-lucide-pencil', onSelect: () => startRename(s) },
      {
        label: 'Download YAML',
        icon: 'i-lucide-download',
        to: `/api/starters/${s.id}/yaml`,
        external: true,
      },
    ],
    [
      {
        label: 'Delete',
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        onSelect: () => (deleting.value = s),
      },
    ],
  ]
}

const renaming = ref<StarterSummary | null>(null)
const renameForm = reactive({ title: '', description: '' })
function startRename(s: StarterSummary) {
  renameForm.title = s.title
  renameForm.description = s.description
  renaming.value = s
}
async function rename() {
  const s = renaming.value
  if (!s) return
  try {
    await $fetch(`/api/starters/${s.id}` as string, {
      method: 'PATCH',
      body: { title: renameForm.title.trim(), description: renameForm.description.trim() },
    })
    renaming.value = null
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't rename", description: errorMessage(err), color: 'error' })
  }
}

const deleting = ref<StarterSummary | null>(null)
async function remove() {
  const s = deleting.value
  if (!s) return
  try {
    await $fetch(`/api/starters/${s.id}` as string, { method: 'DELETE' })
    deleting.value = null
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't delete", description: errorMessage(err), color: 'error' })
  }
}

// Adding a starter downloaded from another panel.
const fileInput = ref<HTMLInputElement | null>(null)
async function upload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (fileInput.value) fileInput.value.value = ''
  if (!file) return
  if (file.size > 256 * 1024) {
    toast.add({ title: 'That file is too big for a starter', color: 'error' })
    return
  }
  try {
    const r = await $fetch<
      { ok: true } | { ok: false; issues: { path: string; message: string }[] }
    >('/api/starters', { method: 'POST', body: { yaml: await file.text() } })
    if (!r.ok) {
      const i = r.issues[0]
      toast.add({
        title: "That isn't a starter",
        description: i ? `${i.path ? `${i.path}: ` : ''}${i.message}` : undefined,
        color: 'error',
      })
      return
    }
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't add it", description: errorMessage(err), color: 'error' })
  }
}

const KIND = { vanilla: 'datapack', fabric: 'mod', paper: 'plugin' } as const
function tags(s: StarterSummary) {
  const out = [LOADERS[s.loader].label]
  if (s.memoryMb) out.push(`${s.memoryMb / 1024} GB`)
  if (s.content) out.push(`${s.content} ${KIND[s.loader]}${s.content === 1 ? '' : 's'}`)
  return out
}

/** The ways to start, each opening the wizard (or another page) at the right place. */
const others = [
  {
    title: 'Blank',
    description: 'Pick everything yourself.',
    icon: 'i-lucide-pencil-ruler',
    to: '/servers/new/blank',
  },
  {
    title: 'Modpack',
    description: 'From Modrinth or a .mrpack file.',
    icon: 'i-lucide-package',
    to: '/servers/new/modpack',
  },
  {
    title: 'Import',
    description: 'A world, a server folder or a deleted server.',
    icon: 'i-lucide-folder-input',
    to: '/servers/import',
  },
  {
    title: 'From YAML',
    description: 'Paste a spec.',
    icon: 'i-lucide-file-code',
    to: '/servers/from-yaml',
  },
]
</script>

<template>
  <UDashboardPanel id="new-server-start">
    <template #header>
      <UDashboardNavbar title="New server">
        <template #leading>
          <UButton
            icon="i-lucide-arrow-left"
            variant="ghost"
            color="neutral"
            to="/"
            aria-label="Back to servers"
          />
        </template>
        <template #right><HelpButton /></template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl space-y-6">
        <NewServerSteps :at="0" />
        <h2 class="font-display text-2xl tracking-wide uppercase">How do you want to start?</h2>
        <section v-if="mine.length" class="space-y-3" data-e2e="my-starters">
          <h3 class="text-sm font-medium text-muted">Yours</h3>
          <div class="grid gap-3 sm:grid-cols-2">
            <div v-for="s in mine" :key="s.id" class="relative">
              <NewServerChoice
                :title="s.title"
                :description="s.description"
                :icon="s.icon"
                :tags="tags(s)"
                :to="`/servers/new/${s.id}`"
                class="h-full pr-12"
              />
              <UDropdownMenu :items="menu(s)">
                <UButton
                  icon="i-lucide-ellipsis-vertical"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  class="absolute top-3 right-3"
                  :aria-label="`${s.title} options`"
                />
              </UDropdownMenu>
            </div>
          </div>
        </section>
        <section v-if="builtIn.length" class="space-y-3" data-e2e="starters">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-sm font-medium text-muted">Starters</h3>
            <UButton
              label="Add from file"
              icon="i-lucide-upload"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="fileInput?.click()"
            />
            <input
              ref="fileInput"
              type="file"
              accept=".yaml,.yml"
              class="hidden"
              data-e2e="starter-file"
              @change="upload"
            />
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <NewServerChoice
              v-for="s in builtIn"
              :key="s.id"
              :title="s.title"
              :description="s.description"
              :icon="s.icon"
              :tags="tags(s)"
              :to="`/servers/new/${s.id}`"
            />
          </div>
        </section>
        <section class="space-y-3">
          <h3 v-if="starters.length" class="text-sm font-medium text-muted">Other ways</h3>
          <div class="grid gap-3 sm:grid-cols-2">
            <NewServerChoice v-for="o in others" :key="o.to" v-bind="o" />
          </div>
        </section>
      </div>

      <UModal
        :open="!!renaming"
        title="Rename starter"
        @update:open="(o: boolean) => !o && (renaming = null)"
      >
        <template #body>
          <form id="rename-starter" class="space-y-4" @submit.prevent="rename">
            <UFormField label="Title" required>
              <UInput v-model="renameForm.title" class="w-full" maxlength="40" />
            </UFormField>
            <UFormField label="Description" required>
              <UInput v-model="renameForm.description" class="w-full" maxlength="80" />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="renaming = null" />
            <UButton
              type="submit"
              form="rename-starter"
              label="Save"
              :disabled="!renameForm.title.trim() || !renameForm.description.trim()"
            />
          </div>
        </template>
      </UModal>

      <UModal
        :open="!!deleting"
        :title="`Delete ${deleting?.title}?`"
        description="Servers made from it stay as they are."
        @update:open="(o: boolean) => !o && (deleting = null)"
      >
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="deleting = null" />
            <UButton
              label="Delete"
              color="error"
              data-e2e="confirm-delete-starter"
              @click="remove"
            />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
