<script setup lang="ts">
/**
 * System's switch for Report a problem (#411): offer sending reports to Flytower and GitHub,
 * or leave people only Tell an admin.
 */
const { state, refresh } = useAuthState()
const toast = useToast()
const saving = ref(false)
const offered = computed(() => state.value?.reportsOffered !== false)

async function set(value: boolean) {
  saving.value = true
  try {
    await $fetch('/api/system/reports', { method: 'PUT', body: { offered: value } })
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't change it", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="flex items-start justify-between gap-4">
    <div>
      <h2 class="text-base font-semibold">Reports</h2>
      <p class="text-sm text-muted">
        Report a problem lets Owners and Admins send bugs and ideas to Flytower or open them on
        GitHub. Switched off, everyone can still tell an admin.
        <HelpLink to="reporting">How reports work</HelpLink>
      </p>
    </div>
    <USwitch
      :model-value="offered"
      :loading="saving"
      label="Offer reporting"
      class="shrink-0"
      data-e2e="reports-offered"
      @update:model-value="set"
    />
  </div>
</template>
