<script setup lang="ts">
import { SLEEP_CHOICES, sleepAfterText } from '#shared/sleep'

/** Sleep when empty (#385): stop with nobody on, start again when someone joins. */
const { server, refresh } = useServerContext()
const toast = useToast()
const saving = ref(false)

const items = SLEEP_CHOICES.map((m) => ({
  value: m as number,
  label: `After ${sleepAfterText(m)}`,
}))
const after = ref<number>(server.value?.sleepAfter ?? 15)
watch(server, (s) => {
  if (s?.sleepAfter) after.value = s.sleepAfter
})

async function save(minutes: number | null) {
  if (!server.value) return
  saving.value = true
  try {
    await $fetch(`/api/servers/${server.value.name}/sleep` as string, {
      method: 'PATCH',
      body: { after: minutes },
    })
    await refresh()
  } catch (err) {
    toast.add({ title: "Couldn't save that", description: errorMessage(err), color: 'error' })
  } finally {
    saving.value = false
  }
}

function pick(minutes: number) {
  after.value = minutes
  if (server.value?.sleepAfter) void save(minutes)
}
</script>

<template>
  <section v-if="server" class="rounded-lg border border-default p-5">
    <h2 class="font-display text-lg tracking-wide uppercase">Sleep</h2>
    <p class="mt-1 text-sm text-muted">
      Stops when empty. Joining wakes it.
      <HelpLink to="sleep" />
    </p>
    <USwitch
      class="mt-4"
      :model-value="!!server.sleepAfter"
      :loading="saving"
      :disabled="saving || (!server.sleepAfter && !server.routed)"
      label="Sleep when empty"
      :description="
        server.routed ? undefined : 'Needs an address and One address for every server.'
      "
      data-e2e="sleep-when-empty"
      @update:model-value="(on: boolean) => save(on ? after : null)"
    />
    <USelect
      v-if="server.sleepAfter"
      class="mt-3 w-40"
      :model-value="after"
      :items="items"
      :disabled="saving"
      aria-label="Sleep after"
      data-e2e="sleep-after"
      @update:model-value="(v: number) => pick(v)"
    />
  </section>
</template>
