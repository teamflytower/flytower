<script setup lang="ts">
const { server, refresh } = useServerContext()
const toast = useToast()
const saving = ref(false)

async function set(on: boolean) {
  if (!server.value) return
  saving.value = true
  try {
    await $fetch(`/api/servers/${server.value.name}/recovery` as string, {
      method: 'PATCH',
      body: { restartWhenUnresponsive: on },
    })
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't save that", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section v-if="server" class="rounded-lg border border-default p-5">
    <h2 class="font-display text-lg tracking-wide uppercase">Crashes</h2>
    <p class="mt-1 text-sm text-muted">
      Restarts after a crash. Three crashes in ten minutes leaves it stopped.
      <HelpLink to="crashes#crash-loops" />
    </p>
    <USwitch
      class="mt-4"
      :model-value="server.restartWhenUnresponsive"
      :loading="saving"
      :disabled="saving"
      label="Restart it when it stops responding"
      description="Restart once if the console is silent for five minutes."
      data-e2e="restart-unresponsive"
      @update:model-value="(v: boolean) => set(v)"
    />
  </section>
</template>
