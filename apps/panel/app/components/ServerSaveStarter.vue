<script setup lang="ts">
/** Saves this server as a starter for new servers: same loader, settings and content. */
const { server } = useServerContext()
const toast = useToast()
const can = useCan()

const open = ref(false)
const form = reactive({ title: '', description: '' })
const saving = ref(false)

function begin() {
  if (!server.value) return
  form.title = server.value.displayName.slice(0, 40)
  form.description = `Like ${server.value.displayName}.`.slice(0, 80)
  open.value = true
}

async function save() {
  if (!server.value) return
  saving.value = true
  try {
    await $fetch(`/api/servers/${server.value.name}/starter` as string, {
      method: 'POST',
      body: { title: form.title.trim(), description: form.description.trim() },
    })
    open.value = false
    toast.add({
      title: `Saved ${form.title.trim()}`,
      description: "It's on the New server page.",
      color: 'success',
      actions: [{ label: 'Open', to: '/servers/new' }],
    })
  } catch (err) {
    toast.add({ title: "Couldn't save", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section v-if="server && can('servers.create')" class="rounded-lg border border-default p-5">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 class="text-base font-semibold">Save as starter</h2>
        <p class="mt-1 max-w-lg text-sm text-muted">
          Start new servers like this one. The world isn't included.
        </p>
      </div>
      <UButton
        label="Save as starter"
        icon="i-lucide-bookmark-plus"
        color="neutral"
        variant="outline"
        data-e2e="save-starter"
        @click="begin"
      />
    </div>

    <UModal v-model:open="open" title="Save as starter">
      <template #body>
        <form id="save-starter" class="space-y-4" @submit.prevent="save">
          <UFormField label="Title" required>
            <UInput v-model="form.title" class="w-full" maxlength="40" />
          </UFormField>
          <UFormField label="Description" required>
            <UInput v-model="form.description" class="w-full" maxlength="80" />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="open = false" />
          <UButton
            type="submit"
            form="save-starter"
            label="Save"
            icon="i-lucide-bookmark-plus"
            :disabled="!form.title.trim() || !form.description.trim()"
            :loading="saving"
            data-e2e="confirm-save-starter"
          />
        </div>
      </template>
    </UModal>
  </section>
</template>
